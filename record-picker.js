import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {paintToolIcon} from './tool-icons.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
const WINDOW_TYPES = new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);
const MODES = [['Screen', 's'], ['Window', 'w'], ['Area', 'a']];
const PROMPTS = {Window: 'Click a window', Area: 'Drag an area'};

function setCursor(actor, crosshair) {
    if (shellMajor >= 50)
        actor.set_cursor_type(crosshair ? Clutter.CursorType.CROSSHAIR : Clutter.CursorType.DEFAULT);
    else
        global.display.set_cursor(crosshair ? Meta.Cursor.CROSSHAIR : Meta.Cursor.DEFAULT);
}

function paintedIcon(name) {
    const area = new St.DrawingArea({width: 22, height: 22, x_align: Clutter.ActorAlign.CENTER,
        y_align: Clutter.ActorAlign.CENTER});
    area.connect('repaint', actor => {
        const cr = actor.get_context();
        const [width, height] = actor.get_surface_size();
        cr.scale(width / 24, height / 24);
        paintToolIcon(cr, name);
        cr.$dispose();
    });
    return area;
}

// Chooses what to record on the live screen, from a compact pill at the bottom:
// [Screen] [Window] [Area] | [Microphone] [System sound] | Record | ×
// It opens in the mode used last, with the screen under the pointer already chosen in Screen mode,
// so one click on Record is enough. Click a window, click a screen or drag an area to choose.
export class RecordTargetPicker {
    constructor(settings) {
        this.settings = settings;
    }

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
        this.hoverTarget = new St.Widget({style_class: 'lc-record-hover', visible: false});
        this.root.add_child(this.hoverTarget);
        this.chosenTarget = new St.Widget({style_class: 'lc-record-target', visible: false});
        this.root.add_child(this.chosenTarget);
        this.targetLabel = new St.Label({style_class: 'lc-notice', visible: false});
        this.root.add_child(this.targetLabel);
        this.prompt = new St.Label({style_class: 'lc-notice', visible: false});
        this.root.add_child(this.prompt);
        this.tooltip = new St.Label({style_class: 'lc-tooltip', visible: false});

        this.bar = new St.BoxLayout({style_class: 'lc-record-pill', reactive: true});
        this.modeButtons = new Map();
        for (const [mode, key] of MODES) {
            this.modeButtons.set(mode, this.pillButton(paintedIcon(mode), `${mode}   ${key.toUpperCase()}`,
                () => this.setMode(mode)));
        }
        this.separator();
        this.micIcon = new St.Icon({icon_size: 20});
        this.micButton = this.pillButton(this.micIcon, '', () => this.toggleSetting('record-mic'));
        this.systemIcon = new St.Icon({icon_size: 20});
        this.systemButton = this.pillButton(this.systemIcon, '', () => this.toggleSetting('record-system-sound'));
        const timerBox = new St.BoxLayout({style: 'spacing: 6px;'});
        timerBox.add_child(paintedIcon('Timer'));
        this.countdownLabel = new St.Label({y_align: Clutter.ActorAlign.CENTER});
        timerBox.add_child(this.countdownLabel);
        this.countdownButton = this.pillButton(timerBox, '', () => this.cycleCountdown());
        this.countdownButton.add_style_class_name('lc-pill-wide');
        this.separator();
        const recordBox = new St.BoxLayout({style: 'spacing: 8px;'});
        recordBox.add_child(new St.Widget({style_class: 'lc-pill-dot', width: 12, height: 12,
            y_align: Clutter.ActorAlign.CENTER}));
        recordBox.add_child(new St.Label({text: 'Record', y_align: Clutter.ActorAlign.CENTER}));
        this.startButton = new St.Button({style_class: 'lc-pill-record', child: recordBox, can_focus: true,
            accessible_name: 'Start recording'});
        this.startButton.connect('clicked', () => this.start());
        this.bar.add_child(this.startButton);
        const closeButton = new St.Button({style_class: 'lc-pill-close', can_focus: true, accessible_name: 'Close',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 16})});
        closeButton.connect('clicked', () => this.done(null));
        this.bar.add_child(closeButton);
        this.root.add_child(this.bar);
        this.root.add_child(this.tooltip);

        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', (_actor, e) => this.release(e));
        this.root.connect('key-press-event', (_actor, e) => this.key(e));
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        const [x, y] = global.get_pointer();
        this.placeBar(x, y);
        const last = this.settings.get_string('record-last-mode');
        this.setMode(MODES.some(([mode]) => mode === last) ? last : 'Screen');
    }

    pillButton(child, tip, action) {
        const button = new St.Button({style_class: 'lc-pill-button', child, can_focus: true});
        button.connect('clicked', action);
        button.connect('notify::hover', () => this.showTip(button));
        button.tip = tip;
        if (tip)
            button.accessible_name = tip.replace(/\s+\S$/, '');
        this.bar.add_child(button);
        return button;
    }

    separator() {
        this.bar.add_child(new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}));
    }

    showTip(button) {
        if (!button.hover || !button.tip) {
            this.tooltip.hide();
            return;
        }
        this.tooltip.text = button.tip;
        const [, width] = this.tooltip.get_preferred_width(-1);
        const [, height] = this.tooltip.get_preferred_height(-1);
        const [x, y] = button.get_transformed_position();
        this.tooltip.set_position(Math.round(x + button.width / 2 - width / 2), Math.round(y - height - 10));
        this.tooltip.show();
    }

    toggleSetting(key) {
        this.settings.set_boolean(key, !this.settings.get_boolean(key));
        this.sync();
        this.showTip(key === 'record-mic' ? this.micButton : this.systemButton);
    }

    // Off, 3 seconds, 5 seconds, then off again.
    cycleCountdown() {
        const now = this.settings.get_int('record-countdown');
        this.settings.set_int('record-countdown', now === 0 ? 3 : now === 3 ? 5 : 0);
        this.sync();
        this.showTip(this.countdownButton);
    }

    setMode(mode) {
        this.mode = mode;
        this.settings.set_string('record-last-mode', mode);
        this.selection = null;
        this.hoverTarget.hide();
        const [x, y] = global.get_pointer();
        if (mode === 'Screen')
            this.selection = this.candidateAt(x, y);
        this.sync();
        this.hover(x, y);
    }

    // Updates the pill and the chosen outline to match the mode, the sound settings and the selection.
    sync() {
        for (const [mode, button] of this.modeButtons) {
            if (mode === this.mode)
                button.add_style_pseudo_class('checked');
            else
                button.remove_style_pseudo_class('checked');
        }
        const mic = this.settings.get_boolean('record-mic');
        const system = this.settings.get_boolean('record-system-sound');
        this.micIcon.icon_name = mic ? 'audio-input-microphone-symbolic' : 'microphone-sensitivity-muted-symbolic';
        this.systemIcon.icon_name = system ? 'audio-volume-high-symbolic' : 'audio-volume-muted-symbolic';
        this.micButton.tip = `Microphone ${mic ? 'on' : 'off'}`;
        this.systemButton.tip = `System sound ${system ? 'on' : 'off'}`;
        this.micButton.accessible_name = this.micButton.tip;
        this.systemButton.accessible_name = this.systemButton.tip;
        const countdown = this.settings.get_int('record-countdown');
        this.countdownLabel.text = countdown ? `${countdown} s` : 'Off';
        this.countdownButton.tip = countdown ? `Countdown ${countdown} seconds` : 'Countdown off';
        this.countdownButton.accessible_name = this.countdownButton.tip;
        for (const [button, on] of [[this.micButton, mic], [this.systemButton, system],
            [this.countdownButton, countdown > 0]]) {
            if (on)
                button.remove_style_pseudo_class('off');
            else
                button.add_style_pseudo_class('off');
        }
        const ready = Boolean(this.selection);
        this.startButton.reactive = ready;
        this.startButton.can_focus = ready;
        this.startButton.opacity = ready ? 255 : 110;
        setCursor(this.root, this.mode === 'Area');
        if (ready) {
            const {rect, label} = this.selection;
            this.chosenTarget.set_position(rect.x, rect.y);
            this.chosenTarget.set_size(rect.width, rect.height);
            this.chosenTarget.show();
            this.showLabel(rect, label);
            this.prompt.hide();
        } else {
            this.chosenTarget.hide();
            this.targetLabel.hide();
            this.prompt.text = PROMPTS[this.mode] ?? '';
            this.prompt.visible = Boolean(this.prompt.text);
        }
        this.centerBar();
    }

    monitorAt(x, y) {
        return Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
    }

    placeBar(x, y) {
        const monitor = this.monitorAt(x, y);
        if (monitor === this.barMonitor)
            return;
        this.barMonitor = monitor;
        this.centerBar();
    }

    centerBar() {
        const monitor = this.barMonitor;
        if (!monitor)
            return;
        const [, barWidth] = this.bar.get_preferred_width(-1);
        const [, barHeight] = this.bar.get_preferred_height(-1);
        this.bar.set_position(Math.round(monitor.x + (monitor.width - barWidth) / 2),
            monitor.y + monitor.height - barHeight - 28);
        this.placePrompt();
    }

    placePrompt() {
        if (!this.prompt.visible || !this.barMonitor)
            return;
        const [, width] = this.prompt.get_preferred_width(-1);
        const [, height] = this.prompt.get_preferred_height(-1);
        this.prompt.set_position(Math.round(this.bar.x + (this.bar.width - width) / 2),
            Math.round(this.bar.y - height - 12));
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
        if (e.get_button() !== 1 || this.onBar(e))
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
        this.barMonitor = null;
        const resolve = this.resolve;
        this.resolve = null;
        resolve?.(null);
    }
}
