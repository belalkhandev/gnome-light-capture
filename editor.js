import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {paintMark} from './marks.js';
import {hexToRgb, paintToolIcon} from './tool-icons.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

const COLORS = {Red: '#ff3b30', Amber: '#ffb020', Green: '#2fbf71', Blue: '#3d8bfd',
    Purple: '#b56cff', White: '#ffffff', Black: '#17131a'};
const WIDTHS = [1, 2, 3, 5, 8];
const DRAWING_TOOLS = ['Pen', 'Highlighter', 'Line', 'Arrow', 'Rectangle', 'Ellipse', 'Text', 'Step', 'Blur'];
const FREEHAND = new Set(['Pen', 'Highlighter']);
const ACTOR_TOOLS = new Set(['Blur', 'Text']);
const LABELS = {
    Move: ['Move', 'H'], Pen: ['Pen', 'P'], Highlighter: ['Highlighter', 'M'], Line: ['Line', 'L'],
    Arrow: ['Arrow', 'A'], Rectangle: ['Rectangle', 'R'], Ellipse: ['Ellipse', 'E'], Text: ['Text', 'T'],
    Step: ['Numbered step', 'N'], Blur: ['Blur', 'B'], Color: ['Color', 'C'], Width: ['Line width', 'W'],
    Undo: ['Undo', 'Ctrl+Z'], Redo: ['Redo', 'Shift+Ctrl+Z'], Copy: ['Copy', 'Ctrl+C'],
    Save: ['Save', 'Ctrl+S'], Close: ['Close', 'Esc'],
};
const KEYS = Object.fromEntries(Object.entries(LABELS)
    .filter(([, [, key]]) => key.length === 1).map(([name, [, key]]) => [key.toLowerCase(), name]));
const THEME_ICONS = {Undo: 'edit-undo-symbolic', Redo: 'edit-redo-symbolic', Copy: 'edit-copy-symbolic',
    Save: 'document-save-symbolic', Close: 'window-close-symbolic'};
const ACCENTS = {blue: '#3584e4', teal: '#2190a4', green: '#3a944a', yellow: '#c88800', orange: '#ed5b00',
    red: '#e62d42', pink: '#d56199', purple: '#9141ac', slate: '#6f8396'};
const DEFAULT_ACCENT = '#e95420';
const CURSORS = {
    default: ['DEFAULT'], crosshair: ['CROSSHAIR'], text: ['TEXT', 'IBEAM'],
    grab: ['GRAB', 'MOVE_OR_RESIZE_WINDOW'], grabbing: ['GRABBING', 'MOVE_OR_RESIZE_WINDOW'],
    n: ['N_RESIZE', 'NORTH_RESIZE'], s: ['S_RESIZE', 'SOUTH_RESIZE'],
    e: ['E_RESIZE', 'EAST_RESIZE'], w: ['W_RESIZE', 'WEST_RESIZE'],
    ne: ['NE_RESIZE'], nw: ['NW_RESIZE'], se: ['SE_RESIZE'], sw: ['SW_RESIZE'],
};
const NUDGE = {
    [Clutter.KEY_Left]: [-1, 0], [Clutter.KEY_Right]: [1, 0],
    [Clutter.KEY_Up]: [0, -1], [Clutter.KEY_Down]: [0, 1],
};

function accentColor() {
    const schema = Gio.SettingsSchemaSource.get_default().lookup('org.gnome.desktop.interface', true);
    if (!schema?.has_key('accent-color'))
        return DEFAULT_ACCENT;
    const name = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'}).get_string('accent-color');
    return ACCENTS[name] ?? DEFAULT_ACCENT;
}

function rgba(color, alpha) {
    return `rgba(${hexToRgb(color).map(c => Math.round(c * 255)).join(', ')}, ${alpha})`;
}

function markBounds({points}) {
    const [x, y] = points[0];
    const [endX, endY] = points.at(-1);
    return [Math.min(x, endX), Math.min(y, endY), Math.max(1, Math.abs(endX - x)), Math.max(1, Math.abs(endY - y))];
}

// Full-screen overlay over a frozen picture of the stage: first you drag out an area, then
// (when editing) you annotate it. The picture is taken before the overlay opens, so menus
// and popups that close when the shell takes the input are still in it.
export class ScreenshotEditor {
    constructor(content, scale, settings, edit) {
        this.settings = settings;
        this.edit = edit;
        this.scale = scale;
        this.accent = accentColor();
        this.size = {width: global.stage.width, height: global.stage.height};
        this.area = null;
        this.selecting = true;
        this.marks = [];
        this.undoStack = [];
        this.redoStack = [];
        this.blurs = new Map();
        this.timeouts = new Set();
        this.thickness = clamp(settings.get_int('stroke-width'), 1, 8);
        this.color = COLORS.Red;
        this.tool = 'Pen';

        this.root = new St.Widget({...this.size, reactive: true, can_focus: true});
        this.background = new Clutter.Actor({...this.size, content,
            content_gravity: Clutter.ContentGravity.RESIZE_FILL});
        this.root.add_child(this.background);
        this.ink = new St.Widget(this.size);
        this.root.add_child(this.ink);
        this.blurLayer = new St.Widget(this.size);
        this.ink.add_child(this.blurLayer);
        this.canvas = new St.DrawingArea(this.size);
        this.ink.add_child(this.canvas);
        this.textLayer = new St.Widget(this.size);
        this.ink.add_child(this.textLayer);
        this.canvas.connect('repaint', actor => {
            const cr = actor.get_context();
            for (const mark of this.marks) {
                if (!ACTOR_TOOLS.has(mark.tool))
                    paintMark(cr, mark);
            }
            cr.$dispose();
        });

        this.chrome = new St.Widget(this.size);
        this.root.add_child(this.chrome);
        this.shade = [0, 1, 2, 3].map(() => {
            const shade = new St.Widget({style_class: 'lc-shade'});
            this.chrome.add_child(shade);
            return shade;
        });
        this.frame = new St.Widget({style_class: 'lc-frame'});
        this.chrome.add_child(this.frame);
        this.handles = [];
        for (const dx of [-1, 0, 1]) {
            for (const dy of [-1, 0, 1]) {
                if (!dx && !dy)
                    continue;
                const handle = new St.Widget({style_class: 'lc-handle', width: 10, height: 10,
                    style: `border-color: ${this.accent};`});
                this.chrome.add_child(handle);
                const cursor = (dy < 0 ? 'n' : dy > 0 ? 's' : '') + (dx < 0 ? 'w' : dx > 0 ? 'e' : '');
                this.handles.push({handle, dx, dy, cursor});
            }
        }
        this.badge = new St.Label({style_class: 'lc-badge'});
        this.chrome.add_child(this.badge);

        this.bar = new St.BoxLayout({style_class: 'lc-bar'});
        this.chrome.add_child(this.bar);
        this.buttons = {};
        this.addButton('Move', () => this.setTool('Move'));
        this.addSeparator();
        for (const tool of DRAWING_TOOLS)
            this.addButton(tool, () => this.setTool(tool));
        this.addSeparator();
        this.addButton('Color', () => this.togglePopup(this.palette, 'Color'));
        this.addButton('Width', () => this.togglePopup(this.widthPicker, 'Width'));
        this.addSeparator();
        this.addButton('Undo', () => this.history(this.undoStack, this.redoStack));
        this.addButton('Redo', () => this.history(this.redoStack, this.undoStack));
        this.addSeparator();
        this.addButton('Copy', () => this.finish('copy'));
        this.addButton('Save', () => this.finish('save'));
        this.addButton('Close', () => this.finish(false));
        this.buttons.Save.set_style(`background-color: ${rgba(this.accent, 0.35)};`);

        this.palette = new St.BoxLayout({style_class: 'lc-popup', visible: false});
        this.chrome.add_child(this.palette);
        this.swatches = new Map();
        for (const [name, value] of Object.entries(COLORS)) {
            const swatch = new St.Button({style_class: 'lc-swatch', accessible_name: name, can_focus: true,
                width: 28, height: 28});
            swatch.connect('clicked', () => {
                this.color = value;
                this.setTool(this.tool === 'Move' ? 'Pen' : this.tool);
            });
            this.palette.add_child(swatch);
            this.swatches.set(value, swatch);
        }
        this.widthPicker = new St.BoxLayout({style_class: 'lc-popup', visible: false});
        this.chrome.add_child(this.widthPicker);
        this.widthButtons = new Map();
        for (const width of WIDTHS) {
            const sample = new St.Widget({width: 26, height: width + 1, y_align: Clutter.ActorAlign.CENTER,
                x_align: Clutter.ActorAlign.CENTER, style: 'background-color: #f1eff4; border-radius: 2px;'});
            const button = new St.Button({style_class: 'lc-width', accessible_name: `${width} pixel line`,
                can_focus: true, width: 44, height: 36, child: sample});
            button.connect('clicked', () => {
                this.thickness = width;
                this.settings.set_int('stroke-width', width);
                this.setTool(this.tool === 'Move' ? 'Pen' : this.tool);
            });
            this.widthPicker.add_child(button);
            this.widthButtons.set(width, button);
        }
        this.tooltip = new St.Label({style_class: 'lc-tooltip', visible: false});
        this.chrome.add_child(this.tooltip);
        this.notice = new St.Label({style_class: 'lc-notice', visible: false});
        this.chrome.add_child(this.notice);

        this.setTool(this.tool);
        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', () => this.release());
        this.root.connect('captured-event', (_actor, e) =>
            e.type() === Clutter.EventType.KEY_PRESS ? this.key(e) : Clutter.EVENT_PROPAGATE);
    }

    addButton(name, action) {
        let child;
        if (THEME_ICONS[name]) {
            child = new St.Icon({icon_name: THEME_ICONS[name], icon_size: 18});
        } else {
            child = new St.DrawingArea({width: 20, height: 20,
                x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
            child.connect('repaint', actor => {
                const cr = actor.get_context();
                const [width, height] = actor.get_surface_size();
                cr.scale(width / 24, height / 24);
                paintToolIcon(cr, name, this.color);
                cr.$dispose();
            });
        }
        const [label, key] = LABELS[name];
        const button = new St.Button({style_class: 'lc-button', accessible_name: label, can_focus: true,
            child, width: 36, height: 36});
        button.connect('clicked', action);
        button.connect('notify::hover', () => this.hoverChanged(button, `${label}   ${key}`));
        this.bar.add_child(button);
        this.buttons[name] = button;
    }

    addSeparator() {
        this.bar.add_child(new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}));
    }

    open() {
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        this.setCursor('crosshair');
        this.layout();
        return new Promise(resolve => {
            this.resolve = resolve;
        });
    }

    later(ms, callback) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this.timeouts.delete(id);
            callback();
            return GLib.SOURCE_REMOVE;
        });
        this.timeouts.add(id);
        return id;
    }

    cancelLater(id) {
        if (id && this.timeouts.delete(id))
            GLib.Source.remove(id);
    }

    layout() {
        const {width: W, height: H} = this.size;
        const editing = this.area && !this.selecting;
        for (const {handle} of this.handles)
            handle.visible = editing;
        this.bar.visible = editing;
        if (!editing)
            this.hidePopups();
        if (!this.area) {
            this.shade[0].set_position(0, 0);
            this.shade[0].set_size(W, H);
            for (const shade of this.shade.slice(1))
                shade.set_size(0, 0);
            this.frame.hide();
            this.badge.hide();
            this.ink.set_clip(0, 0, 0, 0);
            return;
        }
        const {x, y, width, height} = this.area;
        for (const [shade, rect] of [
            [this.shade[0], [0, 0, W, y]],
            [this.shade[1], [0, y + height, W, H - y - height]],
            [this.shade[2], [0, y, x, height]],
            [this.shade[3], [x + width, y, W - x - width, height]],
        ]) {
            shade.set_position(rect[0], rect[1]);
            shade.set_size(Math.max(0, rect[2]), Math.max(0, rect[3]));
        }
        this.ink.set_clip(x, y, width, height);
        this.frame.show();
        this.frame.set_position(x, y);
        this.frame.set_size(width, height);
        for (const {handle, dx, dy} of this.handles)
            handle.set_position(x + (dx + 1) / 2 * width - 5, y + (dy + 1) / 2 * height - 5);
        this.badge.text = `${Math.round(width * this.scale)} × ${Math.round(height * this.scale)}`;
        this.badge.show();
        this.badge.set_position(x, y >= 32 ? y - 30 : y + 6);
        this.monitor = Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
        if (!editing)
            return;
        const {x: left, y: top, width: monitorWidth, height: monitorHeight} = this.monitor;
        const end = top + monitorHeight;
        const [, barWidth] = this.bar.get_preferred_width(-1);
        const [, barHeight] = this.bar.get_preferred_height(-1);
        const below = y + height + 8;
        let barY;
        if (below + barHeight <= end)
            barY = below;
        else if (y - barHeight - 8 >= top)
            barY = y - barHeight - 8;
        else
            barY = clamp(y + height - barHeight - 8, top, end - barHeight);
        this.bar.set_position(Math.round(clamp(x, left, left + monitorWidth - barWidth)), Math.round(barY));
        for (const popup of [this.palette, this.widthPicker]) {
            if (popup.visible)
                this.placePopup(popup);
        }
    }

    placePopup(popup) {
        const button = this.buttons[popup.owner];
        const [, popupWidth] = popup.get_preferred_width(-1);
        const [, popupHeight] = popup.get_preferred_height(-1);
        const [, barHeight] = this.bar.get_preferred_height(-1);
        const {x: left, y: top, width: monitorWidth, height: monitorHeight} = this.monitor;
        const belowY = this.bar.y + barHeight + 6;
        const y = belowY + popupHeight <= top + monitorHeight ? belowY : this.bar.y - popupHeight - 6;
        popup.set_position(Math.round(clamp(this.bar.x + button.x - 8, left, left + monitorWidth - popupWidth)),
            Math.round(y));
    }

    togglePopup(popup, owner) {
        this.commitText();
        const show = !popup.visible;
        this.hidePopups();
        if (!show)
            return;
        popup.owner = owner;
        popup.show();
        this.placePopup(popup);
    }

    hidePopups() {
        this.palette.hide();
        this.widthPicker.hide();
    }

    hoverChanged(button, text) {
        this.cancelLater(this.tooltipTimer);
        this.tooltipTimer = null;
        if (!button.hover) {
            this.tooltip.hide();
            return;
        }
        this.tooltipTimer = this.later(this.tooltip.visible ? 50 : 450, () => {
            this.tooltipTimer = null;
            this.tooltip.text = text;
            const [, width] = this.tooltip.get_preferred_width(-1);
            const [, height] = this.tooltip.get_preferred_height(-1);
            const [buttonX, buttonY] = button.get_transformed_position();
            const y = buttonY - height - 8 >= 0 ? buttonY - height - 8 : buttonY + button.height + 8;
            this.tooltip.set_position(Math.round(clamp(buttonX + button.width / 2 - width / 2, 0,
                this.size.width - width)), Math.round(y));
            this.tooltip.show();
        });
    }

    showNotice(text) {
        this.notice.text = text;
        const [, width] = this.notice.get_preferred_width(-1);
        const {x, y, width: areaWidth} = this.area;
        this.notice.set_position(Math.round(clamp(x + areaWidth / 2 - width / 2, 0, this.size.width - width)),
            Math.round(y + 12));
        this.notice.show();
        this.cancelLater(this.noticeTimer);
        this.noticeTimer = this.later(2500, () => {
            this.noticeTimer = null;
            this.notice.hide();
        });
    }

    setTool(tool) {
        this.commitText();
        this.hidePopups();
        this.tool = tool;
        for (const name of ['Move', ...DRAWING_TOOLS])
            this.buttons[name].set_style(name === tool ? `background-color: ${this.accent}; color: white;` : null);
        for (const [width, button] of this.widthButtons)
            button.set_style(width === this.thickness ? 'background-color: rgba(255, 255, 255, 0.15);' : null);
        for (const [value, swatch] of this.swatches) {
            swatch.set_style(`background-color: ${value};` +
                (value === this.color ? ' border-color: white; border-width: 3px;' : ''));
        }
        this.buttons.Color.child.queue_repaint();
    }

    setCursor(key) {
        if (this.cursor === key)
            return;
        this.cursor = key;
        const cursors = shellMajor >= 50 ? Clutter.CursorType : Meta.Cursor;
        const name = CURSORS[key].find(n => n in cursors) ?? 'DEFAULT';
        if (shellMajor >= 50)
            this.root.set_cursor_type(cursors[name]);
        else
            global.display.set_cursor(cursors[name]);
    }

    onControls(e) {
        const target = global.stage.get_event_actor(e);
        return target && (this.bar.contains(target) || this.palette.contains(target) ||
            this.widthPicker.contains(target) || (this.entry && this.entry.contains(target)));
    }

    inside(x, y) {
        const a = this.area;
        return x >= a.x && x < a.x + a.width && y >= a.y && y < a.y + a.height;
    }

    handleAt(x, y) {
        const a = this.area;
        return this.handles.find(({dx, dy}) =>
            Math.abs(x - a.x - (dx + 1) / 2 * a.width) <= 9 && Math.abs(y - a.y - (dy + 1) / 2 * a.height) <= 9);
    }

    snapshot() {
        this.undoStack.push(JSON.stringify(this.marks));
        this.redoStack = [];
    }

    history(from, to) {
        this.commitText();
        if (!from.length)
            return;
        to.push(JSON.stringify(this.marks));
        this.marks = JSON.parse(from.pop());
        this.renderInk();
    }

    clearForMove() {
        if (!this.marks.length)
            return;
        this.snapshot();
        this.marks = [];
        this.renderInk();
        this.showNotice('Drawings cleared. Ctrl+Z brings them back');
    }

    renderInk() {
        this.blurLayer.destroy_all_children();
        this.textLayer.destroy_all_children();
        this.blurs.clear();
        for (const mark of this.marks) {
            if (mark.tool === 'Blur')
                this.addBlur(mark);
            else if (mark.tool === 'Text')
                this.addText(mark);
        }
        this.canvas.queue_repaint();
    }

    addBlur(mark) {
        const box = new St.Widget({clip_to_allocation: true});
        box.add_child(new Clutter.Clone({source: this.background}));
        box.add_effect(new Shell.BlurEffect({radius: 18, brightness: 1, mode: Shell.BlurMode.ACTOR}));
        this.blurLayer.add_child(box);
        this.blurs.set(mark, box);
        this.placeBlur(mark);
    }

    placeBlur(mark) {
        const box = this.blurs.get(mark);
        const [x, y, width, height] = markBounds(mark);
        box.set_position(x, y);
        box.set_size(width, height);
        box.get_first_child().set_position(-x, -y);
    }

    textStyle(color, thickness) {
        return `font-size: ${14 + thickness * 3}px; font-weight: bold; color: ${color}; padding: 4px 6px;`;
    }

    addText(mark) {
        const label = new St.Label({text: mark.text,
            style: `${this.textStyle(mark.color, mark.thickness)} text-shadow: 0 1px 3px rgba(0, 0, 0, 0.6);`});
        this.textLayer.add_child(label);
        label.set_position(...mark.points[0]);
    }

    openText(x, y) {
        this.entry = new St.Entry({hint_text: 'Type text, then Enter', can_focus: true,
            style: `${this.textStyle(this.color, this.thickness)} background-color: rgba(0, 0, 0, 0.35);` +
                ' border: 1px solid rgba(255, 255, 255, 0.6); border-radius: 4px;'});
        this.textPoint = [x, y];
        this.root.add_child(this.entry);
        this.entry.set_position(x, y);
        this.entry.set_width(Math.min(320, this.size.width - x));
        this.entry.clutter_text.connect('activate', () => this.commitText());
        this.entry.grab_key_focus();
    }

    commitText() {
        if (!this.entry)
            return;
        const text = this.entry.get_text();
        if (text.trim()) {
            this.snapshot();
            this.marks.push({tool: 'Text', color: this.color, thickness: this.thickness,
                points: [this.textPoint], text});
            this.renderInk();
        }
        this.entry.destroy();
        this.entry = null;
        this.root.grab_key_focus();
    }

    press(e) {
        if (e.get_button() !== 1 || this.onControls(e))
            return Clutter.EVENT_PROPAGATE;
        this.commitText();
        this.hidePopups();
        const [x, y] = e.get_coords().map(Math.round);
        if (this.selecting) {
            this.drag = {select: true, fixedX: x, fixedY: y};
            this.area = {x, y, width: 0, height: 0};
            this.layout();
            return Clutter.EVENT_STOP;
        }
        const a = this.area;
        const handle = this.handleAt(x, y);
        if (handle) {
            this.drag = {handle, edges: [a.x, a.y, a.x + a.width, a.y + a.height]};
        } else if (this.inside(x, y)) {
            if (this.tool === 'Move') {
                this.drag = {move: true, dx: x - a.x, dy: y - a.y, cleared: false};
                this.setCursor('grabbing');
            } else if (this.tool === 'Text') {
                this.openText(x, y);
            } else {
                this.snapshot();
                const mark = {tool: this.tool, color: this.color, thickness: this.thickness, points: [[x, y]]};
                this.marks.push(mark);
                if (this.tool === 'Step')
                    mark.number = this.marks.filter(m => m.tool === 'Step').length;
                else
                    this.drag = {mark};
                if (this.tool === 'Blur')
                    this.addBlur(mark);
                this.canvas.queue_repaint();
            }
        }
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        const [x, y] = e.get_coords().map(Math.round);
        const {width: W, height: H} = this.size;
        if (!this.drag) {
            this.updateCursor(e, x, y);
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.drag.select) {
            const {fixedX, fixedY} = this.drag;
            const edgeX = clamp(x, 0, W), edgeY = clamp(y, 0, H);
            this.area = {x: Math.min(edgeX, fixedX), y: Math.min(edgeY, fixedY),
                width: Math.abs(edgeX - fixedX), height: Math.abs(edgeY - fixedY)};
            this.layout();
        } else if (this.drag.handle) {
            let [left, top, right, bottom] = this.drag.edges;
            const {dx, dy} = this.drag.handle;
            if (dx < 0)
                left = clamp(x, 0, right - 2);
            else if (dx > 0)
                right = clamp(x, left + 2, W);
            if (dy < 0)
                top = clamp(y, 0, bottom - 2);
            else if (dy > 0)
                bottom = clamp(y, top + 2, H);
            this.area = {x: left, y: top, width: right - left, height: bottom - top};
            this.layout();
        } else if (this.drag.move) {
            if (!this.drag.cleared) {
                this.drag.cleared = true;
                this.clearForMove();
            }
            const a = this.area;
            a.x = clamp(x - this.drag.dx, 0, W - a.width);
            a.y = clamp(y - this.drag.dy, 0, H - a.height);
            this.layout();
        } else {
            const mark = this.drag.mark;
            if (FREEHAND.has(mark.tool))
                mark.points.push([x, y]);
            else
                mark.points[1] = [x, y];
            if (mark.tool === 'Blur')
                this.placeBlur(mark);
            this.canvas.queue_repaint();
        }
        return Clutter.EVENT_STOP;
    }

    release() {
        const drag = this.drag;
        this.drag = null;
        if (!drag)
            return Clutter.EVENT_PROPAGATE;
        if (drag.select) {
            if (this.area.width < 4 || this.area.height < 4) {
                this.area = null;
                this.layout();
            } else if (!this.edit) {
                this.finish('save');
            } else {
                this.selecting = false;
                this.layout();
            }
        } else if (drag.move) {
            this.setCursor('grab');
        } else if (drag.mark && !FREEHAND.has(drag.mark.tool) && drag.mark.points.length < 2) {
            this.marks.pop();
            this.undoStack.pop();
            this.renderInk();
        }
        return Clutter.EVENT_STOP;
    }

    updateCursor(e, x, y) {
        if (this.selecting)
            this.setCursor('crosshair');
        else if (this.onControls(e))
            this.setCursor('default');
        else if (this.handleAt(x, y))
            this.setCursor(this.handleAt(x, y).cursor);
        else if (this.inside(x, y))
            this.setCursor(this.tool === 'Move' ? 'grab' : this.tool === 'Text' ? 'text' : 'crosshair');
        else
            this.setCursor('default');
    }

    key(e) {
        const symbol = e.get_key_symbol();
        if (this.entry) {
            if (symbol !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this.entry.destroy();
            this.entry = null;
            this.root.grab_key_focus();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Escape) {
            if (this.palette.visible || this.widthPicker.visible)
                this.hidePopups();
            else
                this.finish(false);
            return Clutter.EVENT_STOP;
        }
        if (this.selecting || !this.area)
            return Clutter.EVENT_STOP;
        const state = e.get_state();
        const letter = String.fromCodePoint(Clutter.keysym_to_unicode(symbol) || 32).toLowerCase();
        if (state & Clutter.ModifierType.CONTROL_MASK) {
            if (letter === 'z' && state & Clutter.ModifierType.SHIFT_MASK || letter === 'y')
                this.history(this.redoStack, this.undoStack);
            else if (letter === 'z')
                this.history(this.undoStack, this.redoStack);
            else if (letter === 's')
                this.finish('save');
            else if (letter === 'c')
                this.finish('copy');
            else
                return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        }
        if (NUDGE[symbol]) {
            const step = state & Clutter.ModifierType.SHIFT_MASK ? 10 : 1;
            const a = this.area;
            this.clearForMove();
            a.x = clamp(a.x + NUDGE[symbol][0] * step, 0, this.size.width - a.width);
            a.y = clamp(a.y + NUDGE[symbol][1] * step, 0, this.size.height - a.height);
            this.layout();
            return Clutter.EVENT_STOP;
        }
        const name = KEYS[letter];
        if (!name)
            return Clutter.EVENT_PROPAGATE;
        this.buttons[name].emit('clicked', 1);
        return Clutter.EVENT_STOP;
    }

    finish(action) {
        if (!this.resolve)
            return;
        this.commitText();
        this.hidePopups();
        this.chrome.hide();
        this.resolve(action);
        this.resolve = null;
    }

    close() {
        this.finish(false);
        for (const id of this.timeouts)
            GLib.Source.remove(id);
        this.timeouts.clear();
        this.setCursor('default');
        if (this.grab)
            Main.popModal(this.grab);
        this.grab = null;
        this.root.destroy();
    }
}
