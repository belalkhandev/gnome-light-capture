import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {captureScreenshot} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {AreaPicker} from './area.js';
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
        this.picker = new AreaPicker();
        this.cancellable = new Gio.Cancellable();
        this.editor = null;
        this.busy = false;
    }

    async take(edit) {
        if (this.busy)
            return;
        this.busy = true;
        try {
            await this.capture(edit);
        } catch (error) {
            if (!this.cancellable.is_cancelled())
                Main.notifyError('Screenshot', error.message);
        } finally {
            this.busy = false;
            this.closeEditor();
        }
    }

    async capture(edit) {
        let area = await this.picker.pick();
        if (!area || this.cancellable.is_cancelled())
            return;
        const shooter = new Shell.Screenshot();
        let [content, scale] = await shooter.screenshot_stage_to_content();
        if (this.cancellable.is_cancelled())
            return;
        let action = 'save';
        if (edit) {
            this.editor = new ScreenshotEditor(content, area, this.settings);
            action = await this.editor.open();
            if (!action || this.cancellable.is_cancelled())
                return;
            area = this.editor.area;
            [content, scale] = await shooter.screenshot_stage_to_content();
            if (this.cancellable.is_cancelled())
                return;
            this.closeEditor();
        }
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
            Main.notify('Edited screenshot copied');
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
        this.picker.destroy();
        this.closeEditor();
    }
}
