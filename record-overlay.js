import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);

const FRAME_GAP = 6;

// Big 3, 2, 1 in the middle of a monitor before recording starts. Resolves false when Esc cancels it.
// onStart receives a function that cancels it, for when the extension is turned off meanwhile.
export function countdown(seconds, monitor, onStart = () => {}) {
    if (seconds <= 0)
        return Promise.resolve(true);
    return new Promise(resolve => {
        const root = new St.Widget({width: global.stage.width, height: global.stage.height,
            reactive: true, can_focus: true});
        const box = new St.BoxLayout({style_class: 'lc-countdown-box',
            ...shellMajor >= 48 ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true}});
        const number = new St.Label({style_class: 'lc-countdown-number', x_align: Clutter.ActorAlign.CENTER});
        box.add_child(number);
        box.add_child(new St.Label({style_class: 'lc-countdown-hint', text: 'Esc to cancel',
            x_align: Clutter.ActorAlign.CENTER}));
        root.add_child(box);
        Main.uiGroup.add_child(root);
        const grab = Main.pushModal(root);
        root.grab_key_focus();
        let left = seconds, timer = 0;
        const show = () => {
            number.text = String(left);
            const [, width] = box.get_preferred_width(-1);
            const [, height] = box.get_preferred_height(-1);
            box.set_position(Math.round(monitor.x + (monitor.width - width) / 2),
                Math.round(monitor.y + (monitor.height - height) / 2));
        };
        let ended = false;
        const end = result => {
            if (ended)
                return;
            ended = true;
            if (timer)
                GLib.Source.remove(timer);
            timer = 0;
            Main.popModal(grab);
            root.destroy();
            resolve(result);
        };
        root.connect('key-press-event', (_actor, e) => {
            if (e.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            end(false);
            return Clutter.EVENT_STOP;
        });
        root.connect('destroy', () => {
            if (timer)
                GLib.Source.remove(timer);
            timer = 0;
        });
        onStart(() => end(false));
        show();
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => {
            left--;
            if (left > 0) {
                show();
                return GLib.SOURCE_CONTINUE;
            }
            timer = 0;
            end(true);
            return GLib.SOURCE_REMOVE;
        });
    });
}

// A red frame just outside a recorded area or window, so it never shows in the video.
// It follows the window when it moves or changes size.
export class RecordFrame {
    constructor(window, bounds) {
        this.window = window;
        this.actor = new St.Widget({style_class: 'lc-record-frame', reactive: false});
        Main.uiGroup.add_child(this.actor);
        this.handlers = window
            ? ['position-changed', 'size-changed'].map(signal => window.connect(signal, () => this.follow()))
            : [];
        if (window)
            this.follow();
        else
            this.place(bounds);
    }

    follow() {
        this.place(this.window.get_frame_rect());
    }

    place({x, y, width, height}) {
        this.actor.set_position(x - FRAME_GAP, y - FRAME_GAP);
        this.actor.set_size(width + 2 * FRAME_GAP, height + 2 * FRAME_GAP);
    }

    destroy() {
        for (const id of this.handlers)
            this.window.disconnect(id);
        this.handlers = [];
        this.actor?.destroy();
        this.actor = null;
    }
}
