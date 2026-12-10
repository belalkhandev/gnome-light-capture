import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Indicator} from './indicator.js';
import {Recorder} from './recording.js';
import {Screenshots} from './screenshots.js';

const MENU_CLOSE_DELAY_MS = 300;

function bindScreenshotKey(handler) {
    Main.wm.removeKeybinding('show-screenshot-ui');
    Main.wm.addKeybinding('show-screenshot-ui', new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'}),
        Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.ALL & ~Shell.ActionMode.LOGIN_SCREEN,
        handler);
}

export default class LightCapture extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.screenshots = new Screenshots(this.settings);
        this.recorder = new Recorder(this.settings, this.path,
            () => this.indicator.setRecording(this.recorder.active, this.recorder.paused));
        this.indicator = new Indicator(this.settings, {
            screenshot: edit => this.screenshots.take(edit, MENU_CLOSE_DELAY_MS),
            record: () => this.recorder.toggle(),
            pause: () => this.recorder.togglePause(),
            preferences: () => this.openPreferences(),
        });
        Main.panel.addToStatusArea(this.uuid, this.indicator);
        Main.wm.addKeybinding('quick-area-screenshot', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.screenshots.take(false));
        Main.wm.addKeybinding('record-monitor', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.recorder.toggle(true));
        Main.wm.addKeybinding('pause-recording', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.recorder.togglePause());
        bindScreenshotKey(() => {
            if (Main.actionMode === Shell.ActionMode.NORMAL)
                this.screenshots.take(true);
            else
                showScreenshotUI();
        });
    }

    disable() {
        bindScreenshotKey(showScreenshotUI);
        Main.wm.removeKeybinding('record-monitor');
        Main.wm.removeKeybinding('pause-recording');
        Main.wm.removeKeybinding('quick-area-screenshot');
        this.indicator.destroy();
        this.indicator = null;
        this.recorder.destroy();
        this.recorder = null;
        this.screenshots.destroy();
        this.screenshots = null;
        this.settings = null;
    }
}
