import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {paintMark} from './marks.js';
import {paintToolIcon} from './tool-icons.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

export class ScreenshotEditor {
    constructor(content, rect, settings) {
        this.settings = settings;
        this.area = {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
        this.size = {width: global.stage.width, height: global.stage.height};
        this.root = new St.Widget({...this.size, reactive: true, can_focus: true});
        this.root.add_child(new Clutter.Actor({...this.size, content,
            content_gravity: Clutter.ContentGravity.RESIZE_FILL}));
        this.ink = new St.Widget(this.size);
        this.root.add_child(this.ink);
        this.strokes = [];
        this.thickness = settings.get_int('stroke-width');
        this.color = '#ff3822';
        this.canvas = new St.DrawingArea(this.size);
        this.ink.add_child(this.canvas);
        this.canvas.connect('repaint', actor => {
            const cr = actor.get_context();
            cr.setSourceRGBA(1, 0.22, 0.13, 1);
            cr.setLineCap(1);
            cr.setLineJoin(1);
            for (const mark of this.strokes) paintMark(cr, mark);
            cr.$dispose();
        });
        this.chrome = new St.Widget(this.size);
        this.root.add_child(this.chrome);
        this.border = new St.Widget({style: 'border: 1px solid white; box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.7);'});
        this.chrome.add_child(this.border);
        this.handles = [];
        for (const right of [false, true]) {
            for (const bottom of [false, true]) {
                const handle = new St.Widget({width: 12, height: 12,
                    style: 'background-color: white; border: 2px solid #493853; border-radius: 3px;'});
                this.chrome.add_child(handle);
                const cursor = `${bottom ? 'S' : 'N'}${right ? 'E' : 'W'}_RESIZE`;
                this.handles.push({handle, right, bottom, cursor});
            }
        }
        this.bar = new St.BoxLayout({style: 'background-color: #342d38; padding: 4px; spacing: 3px; border-radius: 8px;'});
        this.chrome.add_child(this.bar);
        this.tools = {};
        for (const [label, action] of [
            ['Draw', () => this.setTool('Draw')],
            ['Ellipse', () => this.setTool('Ellipse')],
            ['Arrow', () => this.setTool('Arrow')],
            ['Rectangle', () => this.setTool('Rectangle')],
            ['Text', () => this.setTool('Text')],
            ['Color', () => { this.commitText(); this.widthPicker.hide(); this.palette.visible = !this.palette.visible; }],
            ['Thickness', () => { this.commitText(); this.palette.hide(); this.widthPicker.visible = !this.widthPicker.visible; }],
            ['Copy', () => this.finish('copy')],
            ['Save', () => this.finish('save')],
            ['Cancel', () => this.finish(false)],
        ]) {
            const icon = new St.DrawingArea({width: 22, height: 22,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            icon.connect('repaint', actor => {
                const cr = actor.get_context();
                const [width, height] = actor.get_surface_size();
                cr.scale(width / 24, height / 24);
                paintToolIcon(cr, label, this.color);
                cr.$dispose();
            });
            const button = new St.Button({accessible_name: label, can_focus: true,
                child: icon, width: 36, height: 34});
            this.bar.add_child(button);
            button.connect('clicked', action);
            this.tools[label] = button;
        }
        this.palette = new St.BoxLayout({visible: false, style: 'background-color: #342d38; padding: 4px; spacing: 3px; border-radius: 6px;'});
        this.chrome.add_child(this.palette);
        for (const [name, value] of Object.entries({Red: '#ff3822', Amber: '#ffbf47', Green: '#54d985',
            Blue: '#59aaff', Purple: '#cc87ff', White: '#ffffff', Black: '#17131a'})) {
            const swatch = new St.Button({accessible_name: name, can_focus: true, width: 24, height: 24,
                style: 'border-radius: 12px; border: 1px solid #aaa; background-color: ' + value + ';'});
            swatch.connect('clicked', () => {
                this.color = value;
                this.setTool(this.tool);
            });
            this.palette.add_child(swatch);
        }
        this.widthPicker = new St.BoxLayout({visible: false, style: 'background-color: #342d38; padding: 4px; spacing: 3px; border-radius: 6px;'});
        this.chrome.add_child(this.widthPicker);
        this.widthButtons = new Map();
        for (const width of [1, 2, 3, 5, 8]) {
            const button = new St.Button({label: width + ' px', accessible_name: width + ' pixel stroke',
                can_focus: true, width: 46, height: 26});
            button.connect('clicked', () => {
                this.thickness = width;
                this.settings.set_int('stroke-width', width);
                this.setTool(this.tool);
            });
            this.widthPicker.add_child(button);
            this.widthButtons.set(width, button);
        }
        this.setTool('Draw');
        this.layout();
        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', () => {
            this.drag = null;
            return Clutter.EVENT_PROPAGATE;
        });
        this.root.connect('captured-event', (_actor, e) => {
            if (e.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;
            const action = this.keyAction(e);
            if (action === null)
                return Clutter.EVENT_PROPAGATE;
            this.finish(action);
            return Clutter.EVENT_STOP;
        });
    }

    open() {
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        return new Promise(resolve => { this.resolve = resolve; });
    }

    layout() {
        const {x, y, width, height} = this.area;
        this.ink.set_clip(x, y, width, height);
        this.border.set_position(x, y);
        this.border.set_size(width, height);
        for (const {handle, right, bottom} of this.handles)
            handle.set_position(x + (right ? width : 0) - 6, y + (bottom ? height : 0) - 6);
        const monitor = Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
        const left = monitor.x, top = monitor.y, end = top + monitor.height;
        const barY = y + height + 8;
        this.bar.set_position(clamp(x, left, left + monitor.width - (Object.keys(this.tools).length * 39 + 5)),
            barY + 44 <= end ? barY : y - 52 >= top ? y - 52 : clamp(y + 12, top, end - 44));
        this.palette.set_position(this.bar.x, this.bar.y + 80 <= end ? this.bar.y + 44 : this.bar.y - 34);
        this.widthPicker.set_position(this.palette.x, this.palette.y);
    }

    setTool(tool) {
        this.commitText();
        this.palette.hide();
        this.widthPicker.hide();
        for (const [width, button] of this.widthButtons)
            button.set_style('color: white; border-radius: 4px; background-color: ' +
                (width === this.thickness ? '#795879;' : 'transparent;'));
        this.tool = tool;
        for (const [name, button] of Object.entries(this.tools))
            button.set_style('border-radius: 5px; color: white; background-color: ' +
                (name === tool ? '#795879;' : 'transparent;'));
        this.tools.Color.child.queue_repaint();
    }

    setCursor(name) {
        if (this.cursor === name)
            return;
        this.cursor = name;
        if (shellMajor >= 50)
            this.root.set_cursor_type(Clutter.CursorType[name]);
        else
            global.display.set_cursor(Meta.Cursor[name]);
    }

    onControls(e) {
        const target = global.stage.get_event_actor(e);
        return target && (this.bar.contains(target) || this.palette.contains(target) ||
            this.widthPicker.contains(target) || (this.entry && this.entry.contains(target)));
    }

    cornerAt(x, y) {
        const a = this.area;
        return this.handles.find(({right, bottom}) =>
            Math.abs(x - a.x - (right ? a.width : 0)) <= 9 &&
            Math.abs(y - a.y - (bottom ? a.height : 0)) <= 9);
    }

    press(e) {
        if (e.get_button() !== 1) return Clutter.EVENT_PROPAGATE;
        if (this.onControls(e))
            return Clutter.EVENT_PROPAGATE;
        this.commitText();
        this.palette.hide();
        this.widthPicker.hide();
        const [x, y] = e.get_coords();
        const a = this.area;
        const corner = this.cornerAt(x, y);
        if (corner) {
            this.drag = {corner, fixedX: a.x + (corner.right ? 0 : a.width),
                fixedY: a.y + (corner.bottom ? 0 : a.height)};
        } else if (x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height) {
            if (this.tool === 'Text') {
                this.entry = new St.Entry({hint_text: 'Type text', can_focus: true,
                    style: 'color: ' + this.color + '; background-color: #69616b; padding: 4px; font-size: 18px;'});
                this.textPoint = [x, y];
                this.root.add_child(this.entry);
                this.entry.set_position(x, y);
                this.entry.set_width(Math.min(240, this.size.width - x));
                this.entry.clutter_text.connect('activate', () => this.commitText());
                this.entry.grab_key_focus();
            } else {
                const points = [[x, y]];
                const mark = {points, thickness: this.thickness, color: this.color, tool: this.tool};
                this.strokes.push(mark);
                this.drag = {mark};
                this.canvas.queue_repaint();
            }
        }
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        const [x, y] = e.get_coords();
        if (!this.drag) {
            this.setCursor(this.onControls(e) ? 'DEFAULT' : this.cornerAt(x, y)?.cursor ?? 'DEFAULT');
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.drag.mark) {
            const mark = this.drag.mark;
            if (mark.tool === 'Draw') mark.points.push([x, y]);
            else mark.points[1] = [x, y];
            this.canvas.queue_repaint();
        } else {
            const {corner, fixedX, fixedY} = this.drag;
            const edgeX = Math.round(corner.right ? clamp(x, fixedX + 2, this.size.width) : clamp(x, 0, fixedX - 2));
            const edgeY = Math.round(corner.bottom ? clamp(y, fixedY + 2, this.size.height) : clamp(y, 0, fixedY - 2));
            this.area = {x: Math.min(edgeX, fixedX), y: Math.min(edgeY, fixedY),
                width: Math.abs(edgeX - fixedX), height: Math.abs(edgeY - fixedY)};
            this.layout();
        }
        return Clutter.EVENT_STOP;
    }

    keyAction(e) {
        const key = e.get_key_symbol();
        if (key === Clutter.KEY_Escape)
            return false;
        if (!(e.get_state() & Clutter.ModifierType.CONTROL_MASK))
            return null;
        if (key === Clutter.KEY_s || key === Clutter.KEY_S)
            return 'save';
        if ((key === Clutter.KEY_c || key === Clutter.KEY_C) && !this.entry?.clutter_text.get_selection())
            return 'copy';
        return null;
    }

    commitText() {
        if (!this.entry) return;
        const text = this.entry.get_text();
        if (text.trim()) {
            const label = new St.Label({text, style: 'font-size: 18px; font-weight: bold; color: ' + this.color + '; background-color: #69616b; padding: 4px;'});
            this.ink.add_child(label);
            label.set_position(...this.textPoint);
        }
        this.entry.destroy();
        this.entry = null;
        this.root.grab_key_focus();
    }

    finish(save) {
        if (!this.resolve) return;
        this.commitText();
        this.chrome.hide();
        this.resolve(save);
        this.resolve = null;
    }

    close() {
        this.finish(false);
        this.setCursor('DEFAULT');
        if (this.grab) Main.popModal(this.grab);
        this.grab = null;
        this.root.destroy();
    }
}
