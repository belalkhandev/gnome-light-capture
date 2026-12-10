import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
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
        const box = new St.BoxLayout();
        this.icon = new St.Icon({icon_name: 'camera-photo-symbolic', style_class: 'system-status-icon'});
        box.add_child(this.icon);
        this.countdownLabel = new St.Label({style_class: 'lc-countdown', visible: false,
            y_align: Clutter.ActorAlign.CENTER});
        box.add_child(this.countdownLabel);
        // While recording, a separate top bar item without a menu replaces this one: a red stop-and-save
        // button with the elapsed time, and an orange pause button.
        this.recordingItem = new PanelMenu.Button(0, 'Light Capture recording', true);
        this.recordingItem.visible = false;
        this.recordControls = new St.BoxLayout({style_class: 'lc-record-controls',
            y_align: Clutter.ActorAlign.CENTER});
        this.recordingItem.add_child(this.recordControls);
        const stopBox = new St.BoxLayout({style: 'spacing: 5px;'});
        stopBox.add_child(new St.Icon({icon_name: 'media-playback-stop-symbolic', style_class: 'lc-record-icon'}));
        this.timeLabel = new St.Label({text: '0:00', y_align: Clutter.ActorAlign.CENTER});
        stopBox.add_child(this.timeLabel);
        this.stopButton = new St.Button({style_class: 'lc-record-stop', child: stopBox, can_focus: true,
            accessible_name: 'Stop and save recording'});
        this.stopButton.connect('clicked', () => actions.record());
        this.recordControls.add_child(this.stopButton);
        this.pauseIcon = new St.Icon({icon_name: 'media-playback-pause-symbolic', style_class: 'lc-record-icon'});
        this.pauseButton = new St.Button({style_class: 'lc-record-pause', child: this.pauseIcon, can_focus: true,
            accessible_name: 'Pause recording'});
        this.pauseButton.connect('clicked', () => actions.pause());
        this.recordControls.add_child(this.pauseButton);
        this.micIcon = new St.Icon({icon_name: 'microphone-sensitivity-high-symbolic', style_class: 'lc-record-icon'});
        this.micButton = new St.Button({style_class: 'lc-record-extra', child: this.micIcon, can_focus: true,
            accessible_name: 'Mute microphone'});
        this.micButton.connect('clicked', () => actions.mute());
        this.recordControls.add_child(this.micButton);
        const penIcon = new St.Icon({icon_name: 'document-edit-symbolic', style_class: 'lc-record-icon'});
        this.drawButton = new St.Button({style_class: 'lc-record-extra', child: penIcon, can_focus: true,
            accessible_name: 'Draw on screen'});
        this.drawButton.connect('clicked', () => actions.draw());
        this.recordControls.add_child(this.drawButton);
        // Discard asks once: the first click turns the button into "Discard?", a second click within 4 s discards.
        this.discardIcon = new St.Icon({icon_name: 'window-close-symbolic', style_class: 'lc-record-icon'});
        this.discardButton = new St.Button({style_class: 'lc-record-extra', child: this.discardIcon, can_focus: true,
            accessible_name: 'Discard recording'});
        this.discardButton.connect('clicked', () => {
            if (this.discardTimer) {
                this.resetDiscard();
                actions.discard();
                return;
            }
            this.discardButton.child = new St.Label({text: 'Discard?', y_align: Clutter.ActorAlign.CENTER});
            this.discardButton.add_style_pseudo_class('confirm');
            this.discardTimer = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
                this.discardTimer = 0;
                this.resetDiscard();
                return GLib.SOURCE_REMOVE;
            });
        });
        this.recordControls.add_child(this.discardButton);
        this.elapsed = actions.elapsed;
        this.clock = 0;
        this.add_child(box);
        this.menu.addAction('Drag to screenshot', () => actions.screenshot(false));
        this.menu.addAction('Edit area screenshot', () => actions.screenshot(true));
        this.menu.addAction('Repeat last area', () => actions.repeat());
        this.delayMenu = new PopupMenu.PopupSubMenuMenuItem('Screenshot after a delay');
        for (const seconds of [3, 5, 10])
            this.delayMenu.menu.addAction(`In ${seconds} seconds`, () => actions.delay(seconds));
        this.menu.addMenuItem(this.delayMenu);
        this.cancelDelayItem = this.menu.addAction('Cancel countdown', () => actions.cancelDelay());
        this.cancelDelayItem.visible = false;
        this.addSwitch('Screenshot shutter sound', 'shutter-sound');
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.recordingSwitches = [
            this.addSwitch('Recording click sound', 'click-sound'),
            this.addSwitch('Record microphone', 'record-mic'),
            this.addSwitch('Record system sound', 'record-system-sound'),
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

    setCountdown(left) {
        this.countdownLabel.text = String(left);
        this.countdownLabel.visible = left > 0;
        this.cancelDelayItem.visible = left > 0;
        this.delayMenu.visible = left === 0;
    }

    resetDiscard() {
        if (this.discardTimer)
            GLib.Source.remove(this.discardTimer);
        this.discardTimer = 0;
        this.discardButton.child = this.discardIcon;
        this.discardButton.remove_style_pseudo_class('confirm');
    }

    setRecording(active, paused, muted = false, mic = false, canDraw = false, drawing = false) {
        this.drawButton.visible = active && canDraw;
        this.drawButton.accessible_name = drawing ? 'Stop drawing' : 'Draw on screen';
        if (drawing)
            this.drawButton.add_style_pseudo_class('checked');
        else
            this.drawButton.remove_style_pseudo_class('checked');
        this.visible = !active;
        this.recordingItem.visible = active;
        const extras = this.settings.get_boolean('show-record-extras');
        this.micButton.visible = active && extras && mic;
        this.discardButton.visible = active && extras;
        this.micIcon.icon_name = muted ? 'microphone-sensitivity-muted-symbolic' : 'microphone-sensitivity-high-symbolic';
        this.micButton.accessible_name = muted ? 'Unmute microphone' : 'Mute microphone';
        if (muted)
            this.micButton.add_style_pseudo_class('muted');
        else
            this.micButton.remove_style_pseudo_class('muted');
        if (!active)
            this.resetDiscard();
        this.pauseIcon.icon_name = paused ? 'media-playback-start-symbolic' : 'media-playback-pause-symbolic';
        this.pauseButton.accessible_name = paused ? 'Resume recording' : 'Pause recording';
        if (paused)
            this.stopButton.add_style_pseudo_class('paused');
        else
            this.stopButton.remove_style_pseudo_class('paused');
        this.recordItem.label.text = active ? 'Stop recording' : 'Start recording…';
        this.pauseItem.visible = active;
        this.pauseItem.label.text = paused ? 'Resume recording' : 'Pause recording';
        for (const item of this.recordingSwitches)
            item.setSensitive(!active);
        this.updateTime();
        if (active && !this.clock) {
            this.clock = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
                this.updateTime();
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!active && this.clock) {
            GLib.Source.remove(this.clock);
            this.clock = 0;
        }
    }

    updateTime() {
        const total = Math.floor(this.elapsed());
        const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60, seconds = total % 60;
        const pad = n => String(n).padStart(2, '0');
        this.timeLabel.text = hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
    }

    destroy() {
        this.resetDiscard();
        this.recordingItem.destroy();
        if (this.clock)
            GLib.Source.remove(this.clock);
        this.clock = 0;
        for (const id of this.settingsHandlers)
            this.settings.disconnect(id);
        this.settingsHandlers = [];
        super.destroy();
    }
});
