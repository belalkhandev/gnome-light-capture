import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {SelectArea, captureScreenshot, showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {ScreenshotEditor} from './editor.js';
import {RecordingEffects} from './effects.js';
import {HelperProcesses} from './helper.js';
import {SourcePicker} from './source-picker.js';
import {recordWindow} from './window.js';

const service = 'org.gnome.Shell.Screencast';
const objectPath = '/org/gnome/Shell/Screencast';
const videoPipeline = 'videoconvert ! queue ! vp8enc deadline=1 cpu-used=8 ! webmmux';
const audioPipeline = 'videoconvert ! queue ! vp8enc deadline=1 cpu-used=8 ! queue ! mux.video_0 ' +
    'pulsesrc do-timestamp=true ! audioconvert ! audioresample ! opusenc ! queue ! mux.audio_0 webmmux name=mux';

function bindScreenshot(handler) {
    const key = 'show-screenshot-ui';
    Main.wm.removeKeybinding(key);
    Main.wm.addKeybinding(key, new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'}),
        Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.ALL & ~Shell.ActionMode.LOGIN_SCREEN,
        handler);
}

function finishWith(resolve, reject, finish) {
    try {
        resolve(finish());
    } catch (error) {
        reject(error);
    }
}

async function recorderCall(method, args) {
    const reply = await new Promise((resolve, reject) => Gio.DBus.session.call(service, objectPath,
        service, method, args, null, Gio.DBusCallFlags.NONE, -1, null,
        (bus, result) => finishWith(resolve, reject, () => bus.call_finish(result))));
    return reply.deepUnpack();
}

function renameToWebm(path) {
    const file = Gio.File.new_for_path(path);
    const name = `${file.get_basename().slice(0, -'.undefined'.length)}.webm`;
    return new Promise((resolve, reject) => file.set_display_name_async(name, GLib.PRIORITY_DEFAULT, null,
        (source, result) => finishWith(resolve, reject, () => source.set_display_name_finish(result).get_path())));
}

async function makeDirectory(file) {
    try {
        await new Promise((resolve, reject) => file.make_directory_async(GLib.PRIORITY_DEFAULT, null,
            (source, result) => finishWith(resolve, reject, () => source.make_directory_finish(result))));
    } catch (error) {
        if (error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.EXISTS))
            return;
        if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
            throw error;
        await makeDirectory(file.get_parent());
        await makeDirectory(file);
    }
}

function saveBytes(file, bytes) {
    return new Promise((resolve, reject) => file.replace_contents_bytes_async(bytes, null, false,
        Gio.FileCreateFlags.PRIVATE, null,
        (source, result) => finishWith(resolve, reject, () => source.replace_contents_finish(result))));
}

export default class LightCapture extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.settingsHandlers = [];
        this.helpers = new HelperProcesses(this.path);
        this.sourcePicker = new SourcePicker();
        this.recording = null;
        this.selector = null;
        this.cancelSelection = null;
        this.editor = null;
        this.shotRequest = null;
        const panel = new PanelMenu.Button(0, 'Light Capture');
        this.panel = panel;
        const icon = new St.Icon({icon_name: 'camera-photo-symbolic', style_class: 'system-status-icon'});
        panel.add_child(icon);
        Main.panel.addToStatusArea(this.uuid, panel);
        panel.menu.addAction('Drag to screenshot', () => this.screenshot(panel));
        panel.menu.addAction('Edit area screenshot', () => this.screenshot(panel, true));
        Main.wm.addKeybinding('quick-area-screenshot', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.screenshot(panel));
        const settingSwitch = (label, key) => {
            const item = new PopupMenu.PopupSwitchMenuItem(label, this.settings.get_boolean(key));
            item.connect('toggled', (_item, value) => this.settings.set_boolean(key, value));
            this.settingsHandlers.push(this.settings.connect(`changed::${key}`, () => {
                const value = this.settings.get_boolean(key);
                if (item.state !== value)
                    item.setToggleState(value);
            }));
            panel.menu.addMenuItem(item);
            return item;
        };
        this.shutter = settingSwitch('Screenshot shutter sound', 'shutter-sound');
        panel.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const clickSound = settingSwitch('Recording click sound', 'click-sound');
        const mic = settingSwitch('Record microphone', 'record-mic');
        const cursor = settingSwitch('Show pointer in video', 'show-cursor');
        bindScreenshot(() => {
            if (Main.actionMode === Shell.ActionMode.NORMAL)
                this.screenshot(panel, true);
            else
                showScreenshotUI();
        });
        let busy = false;
        const toggleRecording = async (monitorsOnly = false) => {
            if (busy)
                return;
            busy = true;
            try {
                if (this.recording) {
                    await this.stopRecording();
                    return;
                }
                panel.menu.close(false);
                const selection = await this.sourcePicker.select(monitorsOnly);
                if (!selection || this.panel !== panel)
                    return;
                const {mode, window: target} = selection;
                let bounds = selection.bounds;
                if (mode === 'Area') {
                    bounds = await this.pickArea(panel);
                    if (!bounds || this.panel !== panel)
                        return;
                }
                const recordMic = mic.state;
                const includeCursor = cursor.state;
                const includeClicks = clickSound.state;
                const stem = `Screencasts/Capture-${GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S')}-${
                    GLib.uuid_string_random().slice(0, 8)}`;
                let path;
                let session = null;
                if (mode === 'Window') {
                    if (!target?.get_compositor_private())
                        throw new Error('Choose an open window from the recording menu.');
                    session = await recordWindow(this.helpers, target, stem, includeCursor, recordMic);
                    path = session.path;
                } else {
                    const {x, y, width, height} = bounds;
                    const options = {
                        'draw-cursor': new GLib.Variant('b', includeCursor),
                        'pipeline': new GLib.Variant('s', recordMic ? audioPipeline : videoPipeline),
                    };
                    const [ok, file] = await recorderCall('ScreencastArea',
                        new GLib.Variant('(iiiisa{sv})', [x, y, width, height, stem, options]));
                    if (!ok)
                        throw new Error('Recording could not start.');
                    path = file;
                }
                if (this.panel !== panel) {
                    await this.stopVideo(path, [], recordMic, session);
                    return;
                }
                const effects = new RecordingEffects(includeClicks, (px, py) => {
                    if (session && global.display.focus_window !== target)
                        return false;
                    const r = session ? target.get_frame_rect() : bounds;
                    return !r || (px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height);
                }, session?.wave);
                this.recording = {path, mic: recordMic, session, effects};
                session?.done.then(() => {
                    if (this.recording?.session === session && !busy)
                        record.activate(null);
                });
            } catch (error) {
                Main.notifyError('Screen recording', error.message);
            } finally {
                busy = false;
                if (this.panel === panel) {
                    const active = Boolean(this.recording);
                    icon.icon_name = active ? 'media-record-symbolic' : 'camera-photo-symbolic';
                    record.label.text = active ? 'Stop recording' : 'Start recording';
                    clickSound.setSensitive(!active);
                    mic.setSensitive(!active);
                    cursor.setSensitive(!active);
                }
            }
        };
        const record = panel.menu.addAction('Start recording…', () => toggleRecording());
        Main.wm.addKeybinding('record-monitor', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => toggleRecording(true));
        panel.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        panel.menu.addAction('Settings…', () => this.openPreferences());
    }

    stopRecording() {
        const {path, mic, session, effects} = this.recording;
        this.recording = null;
        return this.stopVideo(path, effects.stop(), mic, session);
    }

    async stopVideo(path, clicks, mic, session) {
        if (session)
            await session.stop();
        else
            await recorderCall('StopScreencast', null);
        if (path.endsWith('.undefined'))
            path = await renameToWebm(path);
        if (!clicks.length) {
            Main.notify('Recording saved', path);
            return;
        }
        if (!GLib.find_program_in_path('ffmpeg')) {
            Main.notify('Recording saved without click sounds',
                `${path}\nInstall ffmpeg to add click sounds to recordings.`);
            return;
        }
        if (!this.helpers) {
            Main.notify('Recording saved without click sounds',
                `${path}\nLight Capture was turned off before the click sounds were added.`);
            return;
        }
        const mixer = this.helpers.start('mix-clicks.js', [path, mic ? 'mic' : 'silent']);
        mixer.send(JSON.stringify(clicks));
        if (!await mixer.done) {
            Main.notifyError('Video saved without click sounds',
                `${path}\n${await mixer.error || 'ffmpeg could not add the click sounds.'}`);
            return;
        }
        Main.notify('Recording saved', path);
    }

    async pickArea(panel) {
        if (this.selector)
            return null;
        panel.menu.close(false);
        const selector = new SelectArea();
        this.selector = selector;
        selector.get_children().find(child => child.has_style_class_name?.('select-area-rubberband'))
            ?.set_style('background-color: transparent; border: 1px solid white;');
        const cancelled = new Promise(resolve => {
            this.cancelSelection = resolve;
        });
        try {
            const area = await Promise.race([selector.selectAsync(), cancelled]);
            if (!area || this.panel !== panel || area.width < 2 || area.height < 2)
                return null;
            selector.hide();
            return area;
        } finally {
            if (this.selector === selector) {
                this.selector = null;
                this.cancelSelection = null;
            }
        }
    }

    async screenshot(panel, edit = false) {
        if (this.shotRequest)
            return;
        const request = {};
        this.shotRequest = request;
        let editor;
        let action = 'save';
        try {
            let area = await this.pickArea(panel);
            if (!area || this.panel !== panel)
                return;
            const shooter = new Shell.Screenshot();
            let [content, scale] = await shooter.screenshot_stage_to_content();
            if (this.panel !== panel)
                return;
            if (edit) {
                editor = new ScreenshotEditor(content, area);
                this.editor = editor;
                action = await editor.open();
                if (!action || this.panel !== panel)
                    return;
                area = editor.area;
                [content, scale] = await shooter.screenshot_stage_to_content();
                if (this.panel !== panel)
                    return;
                editor.close();
                this.editor = null;
                editor = null;
            }
            const geometry = [area.x, area.y, area.width, area.height].map(n => Math.round(n * scale));
            const texture = content.get_texture();
            if (this.shutter.state && action === 'save') {
                await captureScreenshot(texture, geometry, scale, null);
                return;
            }
            const stream = Gio.MemoryOutputStream.new_resizable();
            await Shell.Screenshot.composite_to_stream(texture, ...geometry, scale, null, 0, 0, 1, stream);
            stream.close(null);
            const bytes = stream.steal_as_bytes();
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'image/png', bytes);
            if (action === 'copy') {
                if (this.shutter.state)
                    global.display.get_sound_player().play_from_theme('screen-capture', 'Screenshot copied', null);
                Main.notify('Edited screenshot copied');
                return;
            }
            if (new Gio.Settings({schema_id: 'org.gnome.desktop.lockdown'}).get_boolean('disable-save-to-disk'))
                return;
            const pictures = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES) || GLib.get_home_dir();
            const folder = Gio.File.new_for_path(GLib.build_filenamev([pictures, 'Screenshots']));
            await makeDirectory(folder);
            const file = folder.get_child(`Screenshot-${GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S')}-${
                GLib.uuid_string_random().slice(0, 8)}.png`);
            await saveBytes(file, bytes);
            Main.notify('Screenshot copied and saved', file.get_path());
        } catch (error) {
            if (this.panel === panel)
                Main.notifyError('Screenshot', error.message);
        } finally {
            if (editor && this.editor === editor) {
                editor.close();
                this.editor = null;
            }
            if (this.shotRequest === request)
                this.shotRequest = null;
        }
    }

    disable() {
        Main.wm.removeKeybinding('quick-area-screenshot');
        Main.wm.removeKeybinding('record-monitor');
        bindScreenshot(showScreenshotUI);
        for (const id of this.settingsHandlers)
            this.settings.disconnect(id);
        this.settingsHandlers = null;
        this.settings = null;
        this.sourcePicker.close();
        this.sourcePicker = null;
        this.editor?.close();
        this.editor = null;
        this.cancelSelection?.(null);
        this.cancelSelection = null;
        this.selector?.destroy();
        this.selector = null;
        this.helpers.stopAll();
        if (this.recording)
            this.stopRecording().catch(error => console.error(error));
        this.helpers = null;
        this.shotRequest = null;
        this.shutter = null;
        this.panel.destroy();
        this.panel = null;
    }
}
