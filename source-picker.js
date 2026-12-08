import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ModalDialog} from 'resource:///org/gnome/shell/ui/modalDialog.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);

function verticalBox(params) {
    return new St.BoxLayout(shellMajor >= 48
        ? {...params, orientation: Clutter.Orientation.VERTICAL}
        : {...params, vertical: true});
}

const FRAME_STYLE = 'border: 6px solid rgba(255, 255, 255, 0.4); padding-top: 48px;';
const ACTIVE_STYLE = 'border: 6px solid #3584e4; padding-top: 48px;';
const NUMBER_STYLE = 'font-size: 72px; font-weight: bold; color: white; padding: 4px 40px; ' +
    'border-radius: 20px; background-color: rgba(0, 0, 0, 0.7);';

class MonitorLabels {
    constructor(monitors) {
        this.frames = new Map(monitors.map(monitor => {
            const frame = new St.Widget({
                style: FRAME_STYLE,
                layout_manager: new Clutter.BinLayout(),
                x: monitor.x,
                y: monitor.y,
                width: monitor.width,
                height: monitor.height,
            });
            frame.add_child(new St.Label({text: `${monitor.index + 1}`, style: NUMBER_STYLE,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.START, x_expand: true, y_expand: true}));
            Main.layoutManager.uiGroup.add_child(frame);
            return [monitor, frame];
        }));
    }

    highlight(monitor) {
        for (const [candidate, frame] of this.frames)
            frame.style = candidate === monitor ? ACTIVE_STYLE : FRAME_STYLE;
    }

    destroy() {
        for (const frame of this.frames.values())
            frame.destroy();
        this.frames.clear();
    }
}

export class SourcePicker {
    close() {
        this.dialog?.close();
        this.labels?.destroy();
    }

    async choose(title, choices, onHighlight) {
        const dialog = new ModalDialog({shouldFadeOut: false});
        this.dialog = dialog;
        dialog.contentLayout.add_child(new St.Label({text: title, style_class: 'headline'}));
        const scroll = new St.ScrollView({style: 'max-height: 300px; min-width: 280px;'});
        const list = verticalBox({});
        scroll.set_child(list);
        dialog.contentLayout.add_child(scroll);
        let selected = null;
        for (const [label, value] of choices) {
            const button = new St.Button({label, can_focus: true, style_class: 'button',
                style: 'margin: 3px; padding: 8px 14px;'});
            button.connect('clicked', () => {
                selected = value;
                dialog.close();
            });
            if (onHighlight) {
                button.connect('notify::hover', () => button.hover && onHighlight(value));
                button.connect('key-focus-in', () => onHighlight(value));
            }
            list.add_child(button);
        }
        dialog.addButton({label: 'Cancel', key: Clutter.KEY_Escape, action: () => dialog.close()});
        const result = new Promise(resolve => dialog.connect('closed', () => resolve(selected)));
        try {
            if (!dialog.open()) {
                dialog.destroy();
                throw new Error('Close the current dialog and try recording again.');
            }
            return await result;
        } finally {
            this.dialog = null;
        }
    }

    async select(monitorsOnly) {
        const mode = monitorsOnly ? 'Screen' : await this.choose('What would you like to record?',
            ['Screen', 'Window', 'Area'].map(name => [name, name]));
        if (!mode)
            return null;
        if (mode === 'Area')
            return {mode};
        if (mode === 'Window') {
            const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
            if (!windows.length)
                throw new Error('Open a window first, then start recording.');
            const window = await this.choose('Choose a window',
                windows.map(w => [w.get_title() || 'Untitled window', w]));
            return window ? {mode, window} : null;
        }
        const monitors = Main.layoutManager.monitors;
        if (!monitors.length)
            throw new Error('No display is available.');
        const choices = monitors.map(m => {
            const primary = m.index === Main.layoutManager.primaryIndex ? ' · Primary' : '';
            return [`Monitor ${m.index + 1}${primary} · ${m.width} × ${m.height}`, m];
        });
        const monitor = monitors.length === 1 ? monitors[0] : await this.chooseMonitor(monitors, choices);
        if (!monitor)
            return null;
        if (!Main.layoutManager.monitors.includes(monitor))
            throw new Error('The display layout changed. Choose a monitor again.');
        return {mode, bounds: monitor};
    }

    async chooseMonitor(monitors, choices) {
        const labels = new MonitorLabels(monitors);
        this.labels = labels;
        try {
            return await this.choose('Choose a monitor to record', choices, m => labels.highlight(m));
        } finally {
            labels.destroy();
            this.labels = null;
        }
    }
}
