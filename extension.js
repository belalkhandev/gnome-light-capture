import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {captureScreenshot, showScreenshotUI} from 'resource:///org/gnome/shell/ui/screenshot.js';
import {Indicator} from './indicator.js';
import {Recorder} from './recording.js';
import {Screenshots} from './screenshots.js';

const MENU_CLOSE_DELAY_MS = 300;
const UI_MODES = Shell.ActionMode.ALL & ~Shell.ActionMode.LOGIN_SCREEN;

// Rebinds one of GNOME's own screenshot shortcuts, keeping the key the user set for it.
function bindShellKey(name, handler) {
    Main.wm.removeKeybinding(name);
    Main.wm.addKeybinding(name, new Gio.Settings({schema_id: 'org.gnome.shell.keybindings'}),
        Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, UI_MODES, handler);
}

// GNOME's own handler for the 'screenshot' shortcut (Shift+Print): the whole screen, no UI.
async function screenshotScreen() {
    try {
        const [content] = await new Shell.Screenshot().screenshot_stage_to_content();
        await captureScreenshot(content.get_texture(), null, 1, null);
    } catch (error) {
        logError(error, 'Error capturing screenshot');
    }
}

export default class LightCapture extends Extension {
    enable() {
        this.settings = this.getSettings();
        this.screenshots = new Screenshots(this.settings, left => this.indicator?.setCountdown(left));
        this.recorder = new Recorder(this.settings, this.path,
            () => this.indicator.setRecording(this.recorder.active, this.recorder.paused, this.recorder.muted,
                this.recorder.hasMic, this.recorder.canDraw, this.recorder.drawing));
        this.indicator = new Indicator(this.settings, {
            screenshot: edit => this.screenshots.take(edit, MENU_CLOSE_DELAY_MS),
            repeat: () => this.screenshots.repeat(),
            delay: seconds => this.screenshots.countdown(seconds),
            cancelDelay: () => this.screenshots.cancelCountdown(),
            record: () => this.recorder.toggle(),
            pause: () => this.recorder.togglePause(),
            mute: () => this.recorder.toggleMute(),
            discard: () => this.recorder.discard(),
            draw: () => this.recorder.toggleDrawing(),
            elapsed: () => this.recorder?.elapsed ?? 0,
            preferences: () => this.openPreferences(),
        });
        Main.panel.addToStatusArea(this.uuid, this.indicator);
        Main.panel.addToStatusArea(`${this.uuid}-recording`, this.indicator.recordingItem);
        Main.wm.addKeybinding('quick-area-screenshot', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.screenshots.take(false));
        Main.wm.addKeybinding('record-monitor', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.recorder.toggle(true));
        Main.wm.addKeybinding('pause-recording', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.recorder.togglePause());
        Main.wm.addKeybinding('draw-on-screen', this.settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL, () => this.recorder.toggleDrawing());
        bindShellKey('show-screenshot-ui', () => {
            // Pressed again while choosing or editing: start a new selection on the same frozen screen.
            if (this.screenshots.editor)
                this.screenshots.editor.reselect();
            else if (Main.actionMode === Shell.ActionMode.NORMAL)
                this.screenshots.take(true);
            else
                showScreenshotUI();
        });
        bindShellKey('screenshot', () => {
            if (this.screenshots.editor)
                return;
            if (Main.actionMode === Shell.ActionMode.NORMAL)
                this.screenshots.repeat();
            else
                screenshotScreen();
        });
    }

    disable() {
        bindShellKey('show-screenshot-ui', showScreenshotUI);
        bindShellKey('screenshot', screenshotScreen);
        Main.wm.removeKeybinding('record-monitor');
        Main.wm.removeKeybinding('pause-recording');
        Main.wm.removeKeybinding('draw-on-screen');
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
