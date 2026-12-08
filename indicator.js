import GObject from 'gi://GObject';
import St from 'gi://St';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    constructor(settings, actions) {
        super(0, 'Light Capture');
        this.settings = settings;
        this.settingsHandlers = [];
        this.icon = new St.Icon({icon_name: 'camera-photo-symbolic', style_class: 'system-status-icon'});
        this.add_child(this.icon);
        this.menu.addAction('Drag to screenshot', () => actions.screenshot(false));
        this.menu.addAction('Edit area screenshot', () => actions.screenshot(true));
        this.addSwitch('Screenshot shutter sound', 'shutter-sound');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.recordingSwitches = [
            this.addSwitch('Recording click sound', 'click-sound'),
            this.addSwitch('Record microphone', 'record-mic'),
            this.addSwitch('Show pointer in video', 'show-cursor'),
        ];
        this.recordItem = this.menu.addAction('Start recording…', () => actions.record());
        this.pauseItem = this.menu.addAction('Pause recording', () => actions.pause());
        this.pauseItem.visible = false;
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Settings…', () => actions.preferences());
    }

    addSwitch(label, key) {
        const item = new PopupMenu.PopupSwitchMenuItem(label, this.settings.get_boolean(key));
        item.connect('toggled', (_item, value) => this.settings.set_boolean(key, value));
        this.settingsHandlers.push(this.settings.connect(`changed::${key}`, () => {
            const value = this.settings.get_boolean(key);
            if (item.state !== value)
                item.setToggleState(value);
        }));
        this.menu.addMenuItem(item);
        return item;
    }

    setRecording(active, paused) {
        if (!active)
            this.icon.icon_name = 'camera-photo-symbolic';
        else
            this.icon.icon_name = paused ? 'media-playback-pause-symbolic' : 'media-record-symbolic';
        this.recordItem.label.text = active ? 'Stop recording' : 'Start recording…';
        this.pauseItem.visible = active;
        this.pauseItem.label.text = paused ? 'Resume recording' : 'Pause recording';
        for (const item of this.recordingSwitches)
            item.setSensitive(!active);
    }

    destroy() {
        for (const id of this.settingsHandlers)
            this.settings.disconnect(id);
        this.settingsHandlers = [];
        super.destroy();
    }
});
