import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {paintMark} from './marks.js';
import {paintToolIcon} from './tool-icons.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const TOOLS = [['Pen', 'Pen'], ['Highlighter', 'Highlighter'], ['Arrow', 'Arrow'], ['Rectangle', 'Box'],
    ['Ellipse', 'Ellipse']];
const COLORS = ['#ff3b30', '#ffd60a', '#2fbf71', '#3d8bfd'];
const KEEP_MS = 3000;
const FADE_MS = 600;

function setCursor(actor, crosshair) {
    if (shellMajor >= 50)
        actor.set_cursor_type(crosshair ? Clutter.CursorType.CROSSHAIR : Clutter.CursorType.DEFAULT);
    else
        global.display.set_cursor(crosshair ? Meta.Cursor.CROSSHAIR : Meta.Cursor.DEFAULT);
}

// Drawing on the live screen during a recording. The layer sits under the top bar, so the
// recording buttons stay usable. While drawing, clicks draw instead of reaching apps;
// Done or Esc gives the mouse back. Marks fade after 3 seconds unless fading is off.
export class LiveDrawing {
    constructor(settings, onChange) {
        this.settings = settings;
        this.onChange = onChange;
        this.strokes = [];
        this.tool = 'Pen';
        this.color = COLORS[0];
        this.active = false;
        const {width, height} = global.stage;
        this.layer = new St.Widget({width, height, reactive: false});
        Main.uiGroup.insert_child_below(this.layer, Main.layoutManager.panelBox);
        this.canvas = new St.DrawingArea({width, height});
        this.canvas.connect('repaint', area => this.paint(area));
        this.layer.add_child(this.canvas);
        this.hint = new St.Label({style_class: 'lc-notice', text: 'Drawing: clicks draw · Esc or Done to stop',
            visible: false});
        this.layer.add_child(this.hint);
        this.dock = new St.BoxLayout({style_class: 'lc-bar', visible: false, reactive: true});
        this.layer.add_child(this.dock);
        this.toolButtons = new Map(TOOLS.map(([tool, label]) => {
            const icon = new St.DrawingArea({width: 20, height: 20, y_align: Clutter.ActorAlign.CENTER,
                x_align: Clutter.ActorAlign.CENTER});
            icon.connect('repaint', area => {
                const cr = area.get_context();
                const [w, h] = area.get_surface_size();
                cr.scale(w / 24, h / 24);
                paintToolIcon(cr, tool);
                cr.$dispose();
            });
            return [tool, this.dockButton(icon, label, () => this.setTool(tool))];
        }));
        this.dock.add_child(new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}));
        this.swatches = new Map(COLORS.map(color => {
            const swatch = new St.Button({style_class: 'lc-swatch', width: 24, height: 24, can_focus: true,
                accessible_name: `Color ${color}`, y_align: Clutter.ActorAlign.CENTER});
            swatch.connect('clicked', () => this.setColor(color));
            this.dock.add_child(swatch);
            return [color, swatch];
        }));
        this.dock.add_child(new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}));
        this.fadeButton = this.dockButton(new St.Label({text: 'Fade', y_align: Clutter.ActorAlign.CENTER}),
            'Fade drawings after 3 seconds', () => this.settings.set_boolean('draw-fade', !this.fade));
        this.dockButton(new St.Label({text: 'Clear', y_align: Clutter.ActorAlign.CENTER}), 'Clear drawings',
            () => this.clear());
        this.dockButton(new St.Label({text: 'Done', y_align: Clutter.ActorAlign.CENTER}), 'Stop drawing',
            () => this.setActive(false));
        this.fadeChanged = this.settings.connect('changed::draw-fade', () => this.sync());
        this.layer.connect('button-press-event', (_actor, e) => this.press(e));
        this.layer.connect('motion-event', (_actor, e) => this.motion(e));
        this.layer.connect('button-release-event', () => this.release());
        this.layer.connect('key-press-event', (_actor, e) => {
            if (e.get_key_symbol() !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this.setActive(false);
            return Clutter.EVENT_STOP;
        });
        this.sync();
    }

    get fade() {
        return this.settings.get_boolean('draw-fade');
    }

    dockButton(child, label, action) {
        const button = new St.Button({style_class: 'lc-button', child, can_focus: true, accessible_name: label,
            height: 34, style: 'min-width: 34px; padding: 0 8px;'});
        button.connect('clicked', action);
        this.dock.add_child(button);
        return button;
    }

    setTool(tool) {
        this.tool = tool;
        this.sync();
    }

    setColor(color) {
        this.color = color;
        this.sync();
    }

    sync() {
        const accent = 'background-color: #2190a4; color: white;';
        for (const [tool, button] of this.toolButtons)
            button.set_style(`min-width: 34px; padding: 0 8px;${tool === this.tool ? ` ${accent}` : ''}`);
        for (const [color, swatch] of this.swatches) {
            swatch.set_style(`background-color: ${color};` +
                (color === this.color ? ' border-color: white; border-width: 3px;' : ''));
        }
        this.fadeButton.set_style(`min-width: 34px; padding: 0 8px;${this.fade ? ` ${accent}` : ''}`);
        if (this.fade) {
            const now = GLib.get_monotonic_time() / 1000;
            for (const stroke of this.strokes)
                stroke.time = now;
        }
        this.tick();
    }

    toggle() {
        this.setActive(!this.active);
    }

    setActive(active) {
        this.active = active;
        this.layer.reactive = active;
        this.dock.visible = active;
        this.hint.visible = active;
        setCursor(this.layer, active);
        if (active) {
            const [x, y] = global.get_pointer();
            const monitor = Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
                y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
            const [, dockWidth] = this.dock.get_preferred_width(-1);
            const [, dockHeight] = this.dock.get_preferred_height(-1);
            this.dock.set_position(Math.round(monitor.x + (monitor.width - dockWidth) / 2),
                monitor.y + monitor.height - dockHeight - 24);
            const [, hintWidth] = this.hint.get_preferred_width(-1);
            this.hint.set_position(Math.round(monitor.x + (monitor.width - hintWidth) / 2),
                monitor.y + Main.panel.height + 12);
            this.layer.grab_key_focus();
        } else {
            this.drag = null;
            if (global.stage.key_focus && this.layer.contains(global.stage.key_focus))
                global.stage.set_key_focus(null);
        }
        this.onChange();
    }

    onDock(e) {
        return this.dock.contains(global.stage.get_event_actor(e));
    }

    press(e) {
        if (!this.active || e.get_button() !== 1 || this.onDock(e))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this.drag = {tool: this.tool, color: this.color, thickness: this.tool === 'Highlighter' ? 5 : 4,
            points: [[x, y]], time: GLib.get_monotonic_time() / 1000};
        this.strokes.push(this.drag);
        this.canvas.queue_repaint();
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        if (!this.drag)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        if (this.drag.tool === 'Pen' || this.drag.tool === 'Highlighter')
            this.drag.points.push([x, y]);
        else
            this.drag.points[1] = [x, y];
        this.drag.time = GLib.get_monotonic_time() / 1000;
        this.canvas.queue_repaint();
        return Clutter.EVENT_STOP;
    }

    release() {
        if (!this.drag)
            return Clutter.EVENT_PROPAGATE;
        const stroke = this.drag;
        this.drag = null;
        if (stroke.points.length < 2 && stroke.tool !== 'Pen')
            this.strokes.splice(this.strokes.indexOf(stroke), 1);
        stroke.time = GLib.get_monotonic_time() / 1000;
        this.tick();
        return Clutter.EVENT_STOP;
    }

    // How visible a stroke is now: 1 while fresh, then fading to 0.
    alpha(stroke, now) {
        if (!this.fade || stroke === this.drag)
            return 1;
        return Math.max(0, Math.min(1, 1 - (now - stroke.time - KEEP_MS) / FADE_MS));
    }

    // Repaints while marks are fading, and drops the ones that are gone.
    tick() {
        this.canvas.queue_repaint();
        if (this.timer || !this.fade || !this.strokes.length)
            return;
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            const now = GLib.get_monotonic_time() / 1000;
            this.strokes = this.strokes.filter(stroke => this.alpha(stroke, now) > 0);
            this.canvas.queue_repaint();
            if (this.fade && this.strokes.length)
                return GLib.SOURCE_CONTINUE;
            this.timer = 0;
            return GLib.SOURCE_REMOVE;
        });
    }

    paint(area) {
        const cr = area.get_context();
        const now = GLib.get_monotonic_time() / 1000;
        for (const stroke of this.strokes) {
            const alpha = this.alpha(stroke, now);
            if (alpha <= 0)
                continue;
            cr.pushGroup();
            paintMark(cr, stroke);
            cr.popGroupToSource();
            cr.paintWithAlpha(alpha);
        }
        cr.$dispose();
    }

    clear() {
        this.strokes = [];
        this.canvas.queue_repaint();
    }

    destroy() {
        if (this.timer)
            GLib.Source.remove(this.timer);
        this.timer = 0;
        this.settings.disconnect(this.fadeChanged);
        if (this.active)
            setCursor(this.layer, false);
        if (global.stage.key_focus && this.layer.contains(global.stage.key_focus))
            global.stage.set_key_focus(null);
        this.layer.destroy();
    }
}
