import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {ScreenshotEditor} from './editor.js';
import {Pin} from './pin.js';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.File.prototype, 'trash_async');

const WINDOW_TYPES = new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);

function settle(resolve, reject, finish) {
    try {
        resolve(finish());
    } catch (error) {
        reject(error);
    }
}

async function makeDirectory(file, cancellable) {
    try {
        await new Promise((resolve, reject) => file.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable,
            (source, result) => settle(resolve, reject, () => source.make_directory_finish(result))));
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        await makeDirectory(file.get_parent(), cancellable);
        await makeDirectory(file, cancellable);
    }
}

function saveBytes(file, bytes, cancellable) {
    return new Promise((resolve, reject) => file.replace_contents_bytes_async(bytes, null, false,
        Gio.FileCreateFlags.PRIVATE, cancellable,
        (source, result) => settle(resolve, reject, () => source.replace_contents_finish(result))));
}

async function encodePng(texture, area, scale) {
    const geometry = [area.x, area.y, area.width, area.height].map(n => Math.round(n * scale));
    const stream = Gio.MemoryOutputStream.new_resizable();
    await Shell.Screenshot.composite_to_stream(texture, ...geometry, scale, null, 0, 0, 1, stream);
    stream.close(null);
    return stream.steal_as_bytes();
}

// Frames of the windows on the current workspace, bottom to top, for click-to-select.
function visibleWindows() {
    const workspace = global.workspace_manager.get_active_workspace();
    return global.get_window_actors()
        .map(actor => actor.meta_window)
        .filter(window => window && !window.minimized && window.showing_on_its_workspace() &&
            window.located_on_workspace(workspace) && WINDOW_TYPES.has(window.get_window_type()) &&
            !window.get_title()?.startsWith('@!'))
        .map(window => {
            const {x, y, width, height} = window.get_frame_rect();
            return {x, y, width, height};
        });
}

export class Screenshots {
    constructor(settings, onCountdown = () => {}) {
        this.settings = settings;
        this.onCountdown = onCountdown;
        this.cancellable = new Gio.Cancellable();
        this.editor = null;
        this.busy = false;
        this.delay = 0;
        this.delayDone = null;
        this.countdownLeft = 0;
        this.pins = new Set();
        this.last = null;
        this.source = null;
    }

    async run(job) {
        if (this.busy)
            return;
        this.busy = true;
        try {
            await job();
        } catch (error) {
            if (!this.cancellable.is_cancelled())
                Main.notifyError('Screenshot', error.message);
        } finally {
            this.busy = false;
            this.closeEditor();
        }
    }

    // delayMs lets a menu that started the screenshot finish closing before the screen is frozen.
    take(edit, delayMs = 0) {
        return this.run(async () => {
            if (delayMs)
                await this.wait(delayMs);
            if (!this.cancellable.is_cancelled())
                await this.capture({edit});
        });
    }

    // Opens the editor with the frame used last time already in place.
    repeat() {
        const [x, y, width, height] = this.settings.get_value('last-area').deepUnpack();
        const fits = width > 0 && height > 0 && x >= 0 && y >= 0 &&
            x + width <= global.stage.width && y + height <= global.stage.height;
        if (!fits)
            return this.take(true);
        return this.run(() => this.capture({edit: true, area: {x, y, width, height}}));
    }

    countdown(seconds) {
        return this.run(async () => {
            let cancelled = false;
            for (let left = seconds; left > 0 && !cancelled; left--) {
                this.countdownLeft = left;
                this.onCountdown(left);
                cancelled = !await this.wait(1000);
            }
            this.countdownLeft = 0;
            if (!this.cancellable.is_cancelled())
                this.onCountdown(0);
            if (!cancelled && !this.cancellable.is_cancelled())
                await this.capture({edit: true});
        });
    }

    cancelCountdown() {
        if (this.countdownLeft)
            this.stopWait();
    }

    // Resolves true when the time is up, false when stopped early.
    wait(ms) {
        return new Promise(resolve => {
            this.delayDone = resolve;
            this.delay = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this.delay = 0;
                this.delayDone = null;
                resolve(true);
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    stopWait() {
        if (this.delay)
            GLib.Source.remove(this.delay);
        this.delay = 0;
        this.delayDone?.(false);
        this.delayDone = null;
    }

    editAgain(last) {
        Main.panel.closeCalendar();
        return this.run(() => this.capture({...last, edit: true}));
    }

    // pin: when editing a pinned screenshot, the pin to update with the result.
    async capture({edit, area = null, marks = [], content = null, scale = 1, pin = null}) {
        // Freeze the screen before taking the input, so open menus and popups stay in the picture.
        const shooter = new Shell.Screenshot();
        let windows = [];
        if (!content) {
            windows = visibleWindows();
            [content, scale] = await shooter.screenshot_stage_to_content();
            if (this.cancellable.is_cancelled())
                return;
        }
        pin?.hide();
        try {
            this.editor = new ScreenshotEditor(content, scale, this.settings, {edit, windows, area, marks});
            const action = await this.editor.open();
            if (!action || this.cancellable.is_cancelled())
                return;
            const chosen = {...this.editor.area};
            const last = {content, scale, area: chosen, marks: JSON.parse(JSON.stringify(this.editor.marks))};
            let output = content, outputScale = scale;
            if (edit) {
                [output, outputScale] = await shooter.screenshot_stage_to_content();
                if (this.cancellable.is_cancelled())
                    return;
            }
            this.closeEditor();
            this.last = last;
            this.settings.set_value('last-area',
                new GLib.Variant('ai', [chosen.x, chosen.y, chosen.width, chosen.height].map(Math.round)));
            if (action === 'text') {
                await this.readText(content, chosen, scale);
                return;
            }
            const shot = {output, scale: outputScale, area: chosen, last};
            if (pin)
                pin.update(shot);
            else if (action === 'pin')
                this.addPin(shot);
            if (action !== 'pin')
                await this.deliver(action, shot);
        } finally {
            pin?.show();
        }
    }

    addPin(shot) {
        const pin = new Pin(shot, {
            edit: target => this.run(() => this.capture({...target.shot.last, edit: true, pin: target})),
            text: GLib.find_program_in_path('tesseract')
                ? target => this.readText(target.shot.last.content, target.shot.last.area, target.shot.last.scale)
                : null,
            copy: target => this.deliver('copy', target.shot),
            save: target => this.deliver('save', target.shot),
        }, () => this.pins.delete(pin));
        this.pins.add(pin);
    }

    // Copies the shot to the clipboard and, for 'save', also writes it to Pictures/Screenshots.
    async deliver(action, {output, scale, area, last}) {
        try {
            const bytes = await encodePng(output.get_texture(), area, scale);
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes);
            if (this.settings.get_boolean('shutter-sound'))
                global.display.get_sound_player().play_from_theme('screen-capture', 'Screenshot taken', null);
            const lockdown = new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'});
            if (action === 'copy' || lockdown.get_boolean('disable-save-to-disk')) {
                this.notify('Screenshot copied', 'You can paste it from the clipboard.', {last});
                return;
            }
            const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
            const folder = Gio.File.new_for_path(GLib.build_filenamev([pictures, 'Screenshots']));
            await makeDirectory(folder, this.cancellable);
            const time = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
            const file = folder.get_child(`Screenshot-${time}-${GLib.uuid_string_random().slice(0, 8)}.png`);
            await saveBytes(file, bytes, this.cancellable);
            this.notify('Screenshot copied and saved', file.get_basename(), {file, last});
        } catch (error) {
            if (!this.cancellable.is_cancelled())
                Main.notifyError('Screenshot', error.message);
        }
    }

    async readText(content, area, scale) {
        try {
            await this.recognize(content, area, scale);
        } catch (error) {
            if (!this.cancellable.is_cancelled())
                Main.notifyError('Copy text', error.message);
        }
    }

    async recognize(content, area, scale) {
        const bytes = await encodePng(content.get_texture(), area, scale);
        const [file, stream] = Gio.File.new_tmp('light-capture-XXXXXX.png');
        stream.close(null);
        try {
            await saveBytes(file, bytes, this.cancellable);
            const proc = Gio.Subprocess.new(['tesseract', file.get_path(), 'stdout'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
            const [stdout, stderr] = await proc.communicate_utf8_async(null, this.cancellable);
            if (!proc.get_successful())
                throw new Error(stderr.trim().split('\n').at(-1) || 'Tesseract could not read the area');
            const text = stdout.replace(/\f/g, '').trim();
            if (!text) {
                this.notify('No text found', 'No text could be read in that area.');
                return;
            }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
            this.notify('Text copied', text.length > 200 ? `${text.slice(0, 199)}…` : text);
        } finally {
            file.delete_async(GLib.PRIORITY_DEFAULT, null, null);
        }
    }

    getSource() {
        if (!this.source) {
            this.source = new MessageTray.Source({title: 'Light Capture', iconName: 'camera-photo-symbolic'});
            this.source.connect('destroy', () => {
                this.source = null;
            });
            Main.messageTray.add(this.source);
        }
        return this.source;
    }

    notify(title, body, {file = null, last = null} = {}) {
        const notification = new MessageTray.Notification({source: this.getSource(), title, body,
            gicon: file ? new Gio.FileIcon({file}) : null});
        if (file)
            notification.addAction('Open folder', () => this.showInFiles(file));
        if (last)
            notification.addAction('Edit again', () => this.editAgain(last));
        if (file)
            notification.addAction('Delete', () => this.trash(file));
        if (file) {
            notification.connect('activated', () => {
                Gio.app_info_launch_default_for_uri(file.get_uri(), global.create_app_launch_context(0, -1));
                Main.overview.hide();
                Main.panel.closeCalendar();
            });
        }
        this.getSource().addNotification(notification);
    }

    showInFiles(file) {
        Main.overview.hide();
        Main.panel.closeCalendar();
        Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
            'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[file.get_uri()], '']),
            null, Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                try {
                    connection.call_finish(result);
                } catch {
                    Gio.app_info_launch_default_for_uri(file.get_parent().get_uri(),
                        global.create_app_launch_context(0, -1));
                }
            });
    }

    async trash(file) {
        try {
            await file.trash_async(GLib.PRIORITY_DEFAULT, null);
            this.notify('Screenshot moved to the trash', `${file.get_basename()} can be restored from the trash in Files.`);
        } catch (error) {
            Main.notifyError('Could not delete the screenshot', error.message);
        }
    }

    closeEditor() {
        if (!this.editor)
            return;
        this.editor.close();
        this.editor = null;
    }

    destroy() {
        this.cancellable.cancel();
        this.stopWait();
        this.closeEditor();
        for (const pin of [...this.pins])
            pin.destroy();
        this.source?.destroy();
        this.source = null;
        this.last = null;
    }
}
