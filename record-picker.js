import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
const WINDOW_TYPES = new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);

function setCursor(actor, crosshair) {
    if (shellMajor >= 50)
        actor.set_cursor_type(crosshair ? Clutter.CursorType.CROSSHAIR : Clutter.CursorType.DEFAULT);
    else
        global.display.set_cursor(crosshair ? Meta.Cursor.CROSSHAIR : Meta.Cursor.DEFAULT);
}

// Chooses what to record on the live screen: click a window to record it, click the desktop
// (or the Whole screen button) to record that monitor, or drag to record an area.
export class RecordTargetPicker {
    pick() {
        if (this.root)
            return Promise.resolve(null);
        return new Promise(resolve => {
            this.resolve = resolve;
            this.open();
        });
    }

    open() {
        const {width, height} = global.stage;
        this.root = new St.Widget({width, height, reactive: true, can_focus: true});
        this.target = new St.Widget({style_class: 'lc-record-target', visible: false});
        this.root.add_child(this.target);
        this.targetLabel = new St.Label({style_class: 'lc-notice', visible: false});
        this.root.add_child(this.targetLabel);
        this.hint = new St.BoxLayout({style_class: 'lc-bar lc-record-hint'});
        this.hint.add_child(new St.Label({style_class: 'lc-record-hint-text', y_align: Clutter.ActorAlign.CENTER,
            text: 'Click a window or the desktop, or drag an area'}));
        this.hintScreen = this.hintButton('Whole screen', () => this.done(this.screenTarget(this.hintMonitor)));
        this.hint.add_child(this.hintScreen);
        this.hint.add_child(this.hintButton('Cancel', () => this.done(null)));
        this.root.add_child(this.hint);
        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', (_actor, e) => this.release(e));
        this.root.connect('key-press-event', (_actor, e) => this.key(e));
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        setCursor(this.root, true);
        const [x, y] = global.get_pointer();
        this.placeHint(x, y);
        this.hover(x, y);
    }

    hintButton(label, action) {
        const button = new St.Button({style_class: 'lc-pin-action', label, can_focus: true});
        button.connect('clicked', action);
        return button;
    }

    monitorAt(x, y) {
        return Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
    }

    placeHint(x, y) {
        const monitor = this.monitorAt(x, y);
        if (monitor === this.hintMonitor)
            return;
        this.hintMonitor = monitor;
        const [, hintWidth] = this.hint.get_preferred_width(-1);
        this.hint.set_position(Math.round(monitor.x + (monitor.width - hintWidth) / 2),
            monitor.y + Main.panel.height + 16);
    }

    windowAt(x, y) {
        const workspace = global.workspace_manager.get_active_workspace();
        return global.get_window_actors().map(actor => actor.meta_window).reverse().find(window => {
            if (!window || window.minimized || !window.showing_on_its_workspace() ||
                !window.located_on_workspace(workspace) || !WINDOW_TYPES.has(window.get_window_type()) ||
                window.get_title()?.startsWith('@!'))
                return false;
            const rect = window.get_frame_rect();
            return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
        }) ?? null;
    }

    screenTarget(monitor) {
        return {mode: 'Screen', bounds: monitor};
    }

    targetAt(x, y) {
        const window = this.windowAt(x, y);
        return window ? {mode: 'Window', window} : this.screenTarget(this.monitorAt(x, y));
    }

    showTarget(rect, text) {
        this.target.set_position(rect.x, rect.y);
        this.target.set_size(rect.width, rect.height);
        this.target.show();
        this.targetLabel.text = text;
        const [, labelWidth] = this.targetLabel.get_preferred_width(-1);
        const [, labelHeight] = this.targetLabel.get_preferred_height(-1);
        this.targetLabel.set_position(Math.round(rect.x + (rect.width - labelWidth) / 2),
            Math.round(rect.y + (rect.height - labelHeight) / 2));
        this.targetLabel.show();
    }

    hover(x, y) {
        const target = this.targetAt(x, y);
        if (target.mode === 'Window')
            this.showTarget(target.window.get_frame_rect(), 'Click to record this window');
        else
            this.showTarget(target.bounds, 'Click to record this screen');
    }

    onHint(e) {
        return this.hint.contains(global.stage.get_event_actor(e));
    }

    press(e) {
        if (e.get_button() !== 1 || this.onHint(e))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this.drag = {x: Math.round(x), y: Math.round(y), moved: false};
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        const [x, y] = e.get_coords();
        this.placeHint(x, y);
        if (!this.drag) {
            if (this.onHint(e)) {
                this.target.hide();
                this.targetLabel.hide();
            } else {
                this.hover(x, y);
            }
            return Clutter.EVENT_PROPAGATE;
        }
        if (!this.drag.moved && Math.hypot(x - this.drag.x, y - this.drag.y) < 4)
            return Clutter.EVENT_STOP;
        this.drag.moved = true;
        const endX = Math.round(clamp(x, 0, global.stage.width)), endY = Math.round(clamp(y, 0, global.stage.height));
        this.area = {x: Math.min(endX, this.drag.x), y: Math.min(endY, this.drag.y),
            width: Math.abs(endX - this.drag.x), height: Math.abs(endY - this.drag.y)};
        this.showTarget(this.area, `${this.area.width} × ${this.area.height}`);
        return Clutter.EVENT_STOP;
    }

    release(e) {
        const drag = this.drag;
        this.drag = null;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        if (drag.moved) {
            if (this.area.width >= 8 && this.area.height >= 8)
                this.done({mode: 'Area', bounds: this.area});
            else
                this.hover(...e.get_coords());
        } else {
            this.done(this.targetAt(drag.x, drag.y));
        }
        return Clutter.EVENT_STOP;
    }

    key(e) {
        const symbol = e.get_key_symbol();
        if (symbol === Clutter.KEY_Escape)
            this.done(null);
        else if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter)
            this.done(this.screenTarget(this.monitorAt(...global.get_pointer())));
        else
            return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    done(result) {
        const resolve = this.resolve;
        this.resolve = null;
        this.close();
        resolve?.(result);
    }

    close() {
        if (!this.root)
            return;
        setCursor(this.root, false);
        if (this.grab)
            Main.popModal(this.grab);
        this.grab = null;
        this.root.destroy();
        this.root = null;
        this.hintMonitor = null;
        const resolve = this.resolve;
        this.resolve = null;
        resolve?.(null);
    }
}
