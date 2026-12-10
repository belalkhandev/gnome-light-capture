import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {captureScreenshot} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {ScreenshotEditor} from './editor.js';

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

export class Screenshots {
    constructor(settings) {
        this.settings = settings;
        this.cancellable = new Gio.Cancellable();
        this.editor = null;
        this.busy = false;
        this.delay = 0;
    }

    // delayMs lets a menu that started the screenshot finish closing before the screen is frozen.
    async take(edit, delayMs = 0) {
        if (this.busy)
            return;
        this.busy = true;
        try {
            if (delayMs)
                await this.wait(delayMs);
            if (this.cancellable.is_cancelled())
                return;
            await this.capture(edit);
        } catch (error) {
            if (!this.cancellable.is_cancelled())
                Main.notifyError('Screenshot', error.message);
        } finally {
            this.busy = false;
            this.closeEditor();
        }
    }

    wait(ms) {
        return new Promise(resolve => {
            this.delay = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this.delay = 0;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    async capture(edit) {
        // Freeze the screen before taking the input, so open menus and popups stay in the picture.
        const shooter = new Shell.Screenshot();
        let [content, scale] = await shooter.screenshot_stage_to_content();
        if (this.cancellable.is_cancelled())
            return;
        this.editor = new ScreenshotEditor(content, scale, this.settings, edit);
        const action = await this.editor.open();
        if (!action || this.cancellable.is_cancelled())
            return;
        const area = this.editor.area;
        if (edit) {
            [content, scale] = await shooter.screenshot_stage_to_content();
            if (this.cancellable.is_cancelled())
                return;
        }
        this.closeEditor();
        const shutter = this.settings.get_boolean('shutter-sound');
        const geometry = [area.x, area.y, area.width, area.height].map(n => Math.round(n * scale));
        const texture = content.get_texture();
        if (shutter && action === 'save') {
            await captureScreenshot(texture, geometry, scale, null);
            return;
        }
        const stream = Gio.MemoryOutputStream.new_resizable();
        await Shell.Screenshot.composite_to_stream(texture, ...geometry, scale, null, 0, 0, 1, stream);
        stream.close(null);
        const bytes = stream.steal_as_bytes();
        St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes);
        if (action === 'copy') {
            if (shutter)
                global.display.get_sound_player().play_from_theme('screen-capture', 'Screenshot copied', null);
            Main.notify('Screenshot copied');
            return;
        }
        if (new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'}).get_boolean('disable-save-to-disk'))
            return;
        const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
        const folder = Gio.File.new_for_path(GLib.build_filenamev([pictures, 'Screenshots']));
        await makeDirectory(folder, this.cancellable);
        const time = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const file = folder.get_child(`Screenshot-${time}-${GLib.uuid_string_random().slice(0, 8)}.png`);
        await saveBytes(file, bytes, this.cancellable);
        Main.notify('Screenshot copied and saved', file.get_path());
    }

    closeEditor() {
        if (!this.editor)
            return;
        this.editor.close();
        this.editor = null;
    }

    destroy() {
        this.cancellable.cancel();
        if (this.delay)
            GLib.Source.remove(this.delay);
        this.delay = 0;
        this.closeEditor();
    }
}
