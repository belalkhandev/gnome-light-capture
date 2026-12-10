import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
const WINDOW_TYPES = new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);
const MODES = [['Screen', 's'], ['Window', 'w'], ['Area', 'a']];
const PROMPTS = {
    null: 'Choose what to record',
    Screen: 'Click a screen',
    Window: 'Click a window',
    Area: 'Drag an area',
};

function setCursor(actor, crosshair) {
    if (shellMajor >= 50)
        actor.set_cursor_type(crosshair ? Clutter.CursorType.CROSSHAIR : Clutter.CursorType.DEFAULT);
    else
        global.display.set_cursor(crosshair ? Meta.Cursor.CROSSHAIR : Meta.Cursor.DEFAULT);
}

// Chooses what to record on the live screen. First pick Screen, Window or Area in the bar, then click
// a screen, click a window or drag an area. Recording starts with the Start recording button (or Enter).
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
        this.mode = null;
        this.selection = null;
        this.root = new St.Widget({width, height, reactive: true, can_focus: true});
        this.hoverTarget = new St.Widget({style_class: 'lc-record-hover', visible: false});
        this.root.add_child(this.hoverTarget);
        this.chosenTarget = new St.Widget({style_class: 'lc-record-target', visible: false});
        this.root.add_child(this.chosenTarget);
        this.targetLabel = new St.Label({style_class: 'lc-notice', visible: false});
        this.root.add_child(this.targetLabel);

        this.bar = new St.BoxLayout({style_class: 'lc-bar lc-record-hint'});
        this.modeButtons = new Map();
        for (const [mode, key] of MODES) {
            const button = this.barButton(mode, () => this.setMode(mode));
            button.accessible_name = `${mode} (${key.toUpperCase()})`;
            this.modeButtons.set(mode, button);
        }
        this.bar.add_child(new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}));
        this.status = new St.Label({style_class: 'lc-record-hint-text', y_align: Clutter.ActorAlign.CENTER});
        this.bar.add_child(this.status);
        this.startButton = this.barButton('Start recording', () => this.start());
        this.startButton.add_style_class_name('lc-record-start');
        this.barButton('Cancel', () => this.done(null));
        this.root.add_child(this.bar);

        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', (_actor, e) => this.release(e));
        this.root.connect('key-press-event', (_actor, e) => this.key(e));
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        this.sync();
        const [x, y] = global.get_pointer();
        this.placeBar(x, y);
    }

    barButton(label, action) {
        const button = new St.Button({style_class: 'lc-pin-action', label, can_focus: true});
        button.connect('clicked', action);
        this.bar.add_child(button);
        return button;
    }

    setMode(mode) {
        this.mode = mode;
        this.selection = null;
        this.hoverTarget.hide();
        this.sync();
        const [x, y] = global.get_pointer();
        this.hover(x, y);
    }

    // Updates the bar and the chosen outline to match the mode and selection.
    sync() {
        for (const [mode, button] of this.modeButtons) {
            if (mode === this.mode)
                button.add_style_pseudo_class('checked');
            else
                button.remove_style_pseudo_class('checked');
        }
        const ready = Boolean(this.selection);
        this.startButton.reactive = ready;
        this.startButton.can_focus = ready;
        this.startButton.opacity = ready ? 255 : 110;
        this.status.text = ready ? this.selection.label : PROMPTS[this.mode];
        setCursor(this.root, this.mode === 'Area');
        if (ready) {
            this.chosenTarget.set_position(this.selection.rect.x, this.selection.rect.y);
            this.chosenTarget.set_size(this.selection.rect.width, this.selection.rect.height);
            this.chosenTarget.show();
            this.showLabel(this.selection.rect, this.selection.label);
        } else {
            this.chosenTarget.hide();
            this.targetLabel.hide();
        }
        if (this.hintMonitor)
            this.centerBar();
    }

    monitorAt(x, y) {
        return Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
    }

    placeBar(x, y) {
        const monitor = this.monitorAt(x, y);
        if (monitor === this.hintMonitor)
            return;
        this.hintMonitor = monitor;
        this.centerBar();
    }

    centerBar() {
        const monitor = this.hintMonitor;
        const [, barWidth] = this.bar.get_preferred_width(-1);
        this.bar.set_position(Math.round(monitor.x + (monitor.width - barWidth) / 2),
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

    // The screen or window a click at x, y would choose in the current mode.
    candidateAt(x, y) {
        if (this.mode === 'Screen') {
            const monitor = this.monitorAt(x, y);
            const number = Main.layoutManager.monitors.length > 1 ? ` ${monitor.index + 1}` : '';
            return {target: {mode: 'Screen', bounds: monitor}, rect: monitor,
                label: `Screen${number} · ${monitor.width} × ${monitor.height}`};
        }
        if (this.mode === 'Window') {
            const window = this.windowAt(x, y);
            return window ? {target: {mode: 'Window', window}, rect: window.get_frame_rect(),
                label: `Window · ${window.get_title() || 'Untitled'}`} : null;
        }
        return null;
    }

    showLabel(rect, text) {
        this.targetLabel.text = text;
        const [, labelWidth] = this.targetLabel.get_preferred_width(-1);
        const [, labelHeight] = this.targetLabel.get_preferred_height(-1);
        this.targetLabel.set_position(Math.round(rect.x + (rect.width - labelWidth) / 2),
            Math.round(rect.y + (rect.height - labelHeight) / 2));
        this.targetLabel.show();
    }

    hover(x, y) {
        const candidate = this.candidateAt(x, y);
        const same = candidate && this.selection &&
            (candidate.target.window ?? candidate.target.bounds) ===
            (this.selection.target.window ?? this.selection.target.bounds);
        this.hoverTarget.visible = Boolean(candidate) && !same;
        if (this.hoverTarget.visible) {
            this.hoverTarget.set_position(candidate.rect.x, candidate.rect.y);
            this.hoverTarget.set_size(candidate.rect.width, candidate.rect.height);
        }
    }

    onBar(e) {
        return this.bar.contains(global.stage.get_event_actor(e));
    }

    press(e) {
        if (e.get_button() !== 1 || this.onBar(e) || !this.mode)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this.drag = {x: Math.round(x), y: Math.round(y), moved: false};
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        const [x, y] = e.get_coords();
        this.placeBar(x, y);
        if (!this.drag) {
            if (this.onBar(e))
                this.hoverTarget.hide();
            else
                this.hover(x, y);
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.mode !== 'Area')
            return Clutter.EVENT_STOP;
        if (!this.drag.moved && Math.hypot(x - this.drag.x, y - this.drag.y) < 4)
            return Clutter.EVENT_STOP;
        this.drag.moved = true;
        const endX = Math.round(clamp(x, 0, global.stage.width)), endY = Math.round(clamp(y, 0, global.stage.height));
        const rect = {x: Math.min(endX, this.drag.x), y: Math.min(endY, this.drag.y),
            width: Math.abs(endX - this.drag.x), height: Math.abs(endY - this.drag.y)};
        this.selection = {target: {mode: 'Area', bounds: rect}, rect, label: `Area · ${rect.width} × ${rect.height}`};
        this.sync();
        return Clutter.EVENT_STOP;
    }

    release(e) {
        const drag = this.drag;
        this.drag = null;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        if (this.mode === 'Area') {
            if (drag.moved && (this.selection?.rect.width < 8 || this.selection?.rect.height < 8)) {
                this.selection = null;
                this.sync();
            }
        } else {
            const candidate = this.candidateAt(drag.x, drag.y);
            if (candidate) {
                this.selection = candidate;
                this.sync();
                this.hover(...e.get_coords());
            }
        }
        return Clutter.EVENT_STOP;
    }

    key(e) {
        const symbol = e.get_key_symbol();
        const letter = String.fromCodePoint(Clutter.keysym_to_unicode(symbol) || 32).toLowerCase();
        const mode = MODES.find(([, key]) => key === letter)?.[0];
        if (symbol === Clutter.KEY_Escape)
            this.done(null);
        else if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter)
            this.start();
        else if (mode)
            this.setMode(mode);
        else
            return Clutter.EVENT_PROPAGATE;
        return Clutter.EVENT_STOP;
    }

    start() {
        if (this.selection)
            this.done(this.selection.target);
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
