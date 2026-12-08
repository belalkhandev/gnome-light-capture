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

export class SourcePicker {
    close() {
        this.dialog?.close();
    }

    async choose(title, choices) {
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
            return [`Monitor ${m.index + 1}${primary} · ${m.width} × ${m.height} (${m.x}, ${m.y})`, m];
        });
        const monitor = monitors.length === 1
            ? monitors[0]
            : await this.choose('Choose a monitor to record', choices);
        if (!monitor)
            return null;
        if (!Main.layoutManager.monitors.includes(monitor))
            throw new Error('The display layout changed. Choose a monitor again.');
        return {mode, bounds: monitor};
    }
}
