import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ColorPicker, isHexColor} from './color-picker.js';
import {paintMark, stepRadius} from './marks.js';
import {findPrivate, hasTesseract} from './ocr.js';
import {hexToRgb, paintToolIcon} from './tool-icons.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

const COLORS = {Red: '#ff3b30', Amber: '#ffb020', Green: '#2fbf71', Blue: '#3d8bfd',
    Purple: '#b56cff', White: '#ffffff', Black: '#17131a'};
const WIDTHS = [1, 2, 3, 5, 8];
const DRAWING_TOOLS = ['Pen', 'Highlighter', 'Line', 'Arrow', 'Rectangle', 'Ellipse', 'Text', 'Step', 'Blur'];
const FREEHAND = new Set(['Pen', 'Highlighter']);
// Shown when the toolbar is collapsed; the rest appear with the More button.
const MAIN_BUTTONS = new Set(['Move', 'Pen', 'Arrow', 'Rectangle', 'Text', 'Color', 'Undo', 'More',
    'Copy', 'Save', 'Close']);
const ACTOR_TOOLS = new Set(['Blur', 'Text']);
const LOUPE_SIZE = 128;
const LOUPE_ZOOM = 8;
const LABELS = {
    Move: ['Move', 'H'], Select: ['Select', 'V'], Pen: ['Pen', 'P'], Highlighter: ['Highlighter', 'M'], Line: ['Line', 'L'],
    Arrow: ['Arrow', 'A'], Rectangle: ['Rectangle', 'R'], Ellipse: ['Ellipse', 'E'], Text: ['Text', 'T'], AutoBlur: ['Blur private details', 'Shift+B'],
    Step: ['Numbered step', 'N'], Blur: ['Blur', 'B'], Color: ['Color', 'C'], Width: ['Line width', 'W'],
    Undo: ['Undo', 'Ctrl+Z'], Redo: ['Redo', 'Shift+Ctrl+Z'], CopyText: ['Copy text', 'Shift+Ctrl+C'],
    Pin: ['Pin to screen', 'Ctrl+P'], More: ['More tools', ''], Copy: ['Copy', 'Ctrl+C'],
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

function distanceToSegment(px, py, [ax, ay], [bx, by]) {
    const dx = bx - ax, dy = by - ay;
    const t = dx || dy ? clamp(((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy), 0, 1) : 0;
    return Math.hypot(px - ax - t * dx, py - ay - t * dy);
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
    // windows: frame rectangles of the windows on screen when it froze, topmost last.
    // area and marks reopen an earlier frame (repeat last area, edit again).
    constructor(content, scale, settings, {edit = true, windows = [], area = null, marks = []} = {}) {
        this.settings = settings;
        this.edit = edit;
        this.windows = windows;
        this.scale = scale;
        this.accent = accentColor();
        this.size = {width: global.stage.width, height: global.stage.height};
        this.area = area ? {...area} : null;
        this.selecting = !area;
        this.marks = JSON.parse(JSON.stringify(marks));
        this.texts = new Map();
        this.selected = null;
        this.lastClick = null;
        this.undoStack = [];
        this.redoStack = [];
        this.blurs = new Map();
        this.timeouts = new Set();
        this.thickness = clamp(settings.get_int('stroke-width'), 1, 8);
        const savedColor = settings.get_string('stroke-color');
        this.color = isHexColor(savedColor) ? savedColor.toLowerCase() : COLORS.Red;
        this.tool = 'Pen';
        this.hasOcr = hasTesseract();
        this.content = content;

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
        this.windowHover = new St.Widget({style_class: 'lc-window-hover', visible: false,
            style: `border-color: ${this.accent}; background-color: ${rgba(this.accent, 0.12)};`});
        this.chrome.add_child(this.windowHover);
        this.selectionBox = new St.Widget({style_class: 'lc-selection', visible: false,
            style: `border-color: ${this.accent};`});
        this.chrome.add_child(this.selectionBox);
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
        this.loupe = new St.Widget({visible: false});
        this.chrome.add_child(this.loupe);
        const lens = new St.Widget({width: LOUPE_SIZE, height: LOUPE_SIZE, clip_to_allocation: true,
            style: 'background-color: black;'});
        this.loupe.add_child(lens);
        this.zoom = new Clutter.Actor({content, width: this.size.width * LOUPE_ZOOM,
            height: this.size.height * LOUPE_ZOOM});
        this.zoom.set_content_scaling_filters(Clutter.ScalingFilter.NEAREST, Clutter.ScalingFilter.NEAREST);
        lens.add_child(this.zoom);
        lens.add_child(new St.Widget({style_class: 'lc-loupe-pixel', width: LOUPE_ZOOM + 2,
            height: LOUPE_ZOOM + 2, x: (LOUPE_SIZE - LOUPE_ZOOM) / 2 - 1, y: (LOUPE_SIZE - LOUPE_ZOOM) / 2 - 1}));
        this.loupe.add_child(new St.Widget({style_class: 'lc-loupe-frame', width: LOUPE_SIZE, height: LOUPE_SIZE}));
        this.loupeLabel = new St.Label({style_class: 'lc-badge', y: LOUPE_SIZE + 6});
        this.loupe.add_child(this.loupeLabel);

        this.bar = new St.BoxLayout({style_class: 'lc-bar'});
        this.chrome.add_child(this.bar);
        this.buttons = {};
        this.expanded = false;
        this.groups = [
            [['Move', () => this.setTool('Move')], ['Select', () => this.setTool('Select')]],
            [...DRAWING_TOOLS.map(tool => [tool, () => this.setTool(tool)]),
                ...this.hasOcr ? [['AutoBlur', () => this.autoBlur()]] : []],
            [['Color', () => this.togglePopup(this.palette, 'Color')],
                ['Width', () => this.togglePopup(this.widthPicker, 'Width')]],
            [['Undo', () => this.history(this.undoStack, this.redoStack)],
                ['Redo', () => this.history(this.redoStack, this.undoStack)]],
            [...this.hasOcr ? [['CopyText', () => this.finish('text')]] : [], ['Pin', () => this.finish('pin')]],
            [['More', () => this.setExpanded(!this.expanded)]],
            [['Copy', () => this.finish('copy')], ['Save', () => this.finish('save')],
                ['Close', () => this.finish(false)]],
        ].map((items, i) => {
            const separator = i ? new St.Widget({style_class: 'lc-separator', y_align: Clutter.ActorAlign.CENTER}) : null;
            if (separator)
                this.bar.add_child(separator);
            const box = new St.BoxLayout({style_class: 'lc-group'});
            this.bar.add_child(box);
            for (const [name, action] of items)
                this.addButton(name, action, box);
            return {box, separator, names: items.map(([name]) => name)};
        });
        this.buttons.Save.set_style(`background-color: ${rgba(this.accent, 0.35)};`);

        this.palette = new St.BoxLayout({style_class: 'lc-popup', visible: false});
        this.chrome.add_child(this.palette);
        this.swatches = new Map();
        for (const [name, value] of Object.entries(COLORS)) {
            const swatch = new St.Button({style_class: 'lc-swatch', accessible_name: name, can_focus: true,
                width: 28, height: 28});
            swatch.connect('clicked', () => {
                this.color = value;
                this.settings.set_string('stroke-color', value);
                this.setTool(this.drawingTool());
            });
            this.palette.add_child(swatch);
            this.swatches.set(value, swatch);
        }
        // Last swatch: any color, from a picker with a hex field.
        const rainbow = new St.DrawingArea({width: 24, height: 24});
        rainbow.connect('repaint', actor => {
            const cr = actor.get_context();
            const [width, height] = actor.get_surface_size();
            const r = Math.min(width, height) / 2;
            for (let i = 0; i < 6; i++) {
                cr.moveTo(width / 2, height / 2);
                cr.arc(width / 2, height / 2, r, i * Math.PI / 3 - Math.PI / 2, (i + 1) * Math.PI / 3 - Math.PI / 2);
                cr.closePath();
                cr.setSourceRGB(...[[1, 0.23, 0.19], [1, 0.69, 0.13], [0.18, 0.75, 0.44], [0.24, 0.55, 0.99],
                    [0.71, 0.42, 1], [1, 0.4, 0.75]][i]);
                cr.fill();
            }
            if (this.isCustomColor()) {
                cr.arc(width / 2, height / 2, r * 0.5, 0, Math.PI * 2);
                cr.setSourceRGB(...hexToRgb(this.color));
                cr.fillPreserve();
                cr.setSourceRGB(1, 1, 1);
                cr.setLineWidth(r * 0.12);
                cr.stroke();
            }
            cr.$dispose();
        });
        this.customSwatch = new St.Button({style_class: 'lc-swatch', accessible_name: 'More colors',
            can_focus: true, width: 28, height: 28, child: rainbow});
        this.customSwatch.connect('clicked', () => {
            this.hidePopups();
            this.colorPicker.setColor(this.color);
            this.colorPicker.actor.owner = 'Color';
            this.colorPicker.actor.show();
            this.placePopup(this.colorPicker.actor);
            this.colorPicker.entry.grab_key_focus();
        });
        this.palette.add_child(this.customSwatch);
        this.colorPicker = new ColorPicker(this.accent, color => {
            this.color = color;
            this.settings.set_string('stroke-color', color);
            this.root.grab_key_focus();
            this.setTool(this.drawingTool());
        });
        this.chrome.add_child(this.colorPicker.actor);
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
                this.setTool(this.drawingTool());
            });
            this.widthPicker.add_child(button);
            this.widthButtons.set(width, button);
        }
        this.tooltip = new St.Label({style_class: 'lc-tooltip', visible: false});
        this.chrome.add_child(this.tooltip);
        this.notice = new St.Label({style_class: 'lc-notice', visible: false});
        this.chrome.add_child(this.notice);

        this.setTool(this.tool);
        this.renderInk();
        this.root.connect('button-press-event', (_actor, e) => this.press(e));
        this.root.connect('motion-event', (_actor, e) => this.motion(e));
        this.root.connect('button-release-event', () => this.release());
        this.root.connect('captured-event', (_actor, e) =>
            e.type() === Clutter.EventType.KEY_PRESS ? this.key(e) : Clutter.EVENT_PROPAGATE);
    }

    addButton(name, action, box) {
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
        button.connect('notify::hover', () => this.hoverChanged(button, key ? `${label}   ${key}` : label));
        box.add_child(button);
        this.buttons[name] = button;
    }

    drawingTool() {
        return this.tool === 'Move' || this.tool === 'Select' ? 'Pen' : this.tool;
    }

    setExpanded(expanded) {
        this.expanded = expanded;
        this.hidePopups();
        this.updateToolbar();
    }

    // Collapsed, the bar shows the main buttons and the tool in use; More shows the rest.
    updateToolbar() {
        for (const {box, separator, names} of this.groups) {
            for (const name of names)
                this.buttons[name].visible = this.expanded || MAIN_BUTTONS.has(name) || name === this.tool;
            box.visible = names.some(name => this.buttons[name].visible);
            if (separator)
                separator.visible = box.visible;
        }
        this.buttons.More.set_style(this.expanded ? 'background-color: rgba(255, 255, 255, 0.15);' : null);
        this.buttons.More.accessible_name = this.expanded ? 'Fewer tools' : 'More tools';
        if (this.root.get_parent())
            this.layout();
    }

    open() {
        Main.uiGroup.add_child(this.root);
        this.grab = Main.pushModal(this.root);
        this.root.grab_key_focus();
        this.setCursor(this.selecting ? 'crosshair' : 'default');
        this.layout();
        const [x, y] = global.get_pointer();
        this.hoverAt(x, y);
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
            // Before an area is chosen the screen is only dimmed when click-to-select-window is on.
            const dim = this.settings.get_boolean('select-windows');
            this.shade[0].set_position(0, 0);
            this.shade[0].set_size(dim ? W : 0, dim ? H : 0);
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
        for (const popup of [this.palette, this.widthPicker, this.colorPicker.actor]) {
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
        if (this.colorPicker?.actor.visible) {
            this.colorPicker.dismissGrab();
            this.colorPicker.actor.hide();
            this.root.grab_key_focus();
        }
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
        if (tool !== 'Select')
            this.select(null);
        for (const name of ['Move', 'Select', ...DRAWING_TOOLS])
            this.buttons[name].set_style(name === tool ? `background-color: ${this.accent}; color: white;` : null);
        for (const [width, button] of this.widthButtons)
            button.set_style(width === this.thickness ? 'background-color: rgba(255, 255, 255, 0.15);' : null);
        for (const [value, swatch] of this.swatches) {
            swatch.set_style(`background-color: ${value};` +
                (value === this.color ? ' border-color: white; border-width: 3px;' : ''));
        }
        this.customSwatch.set_style(this.isCustomColor() ? 'border-color: white; border-width: 3px;' : null);
        this.customSwatch.child.queue_repaint();
        this.buttons.Color.child.queue_repaint();
        this.updateToolbar();
    }

    isCustomColor() {
        return !Object.values(COLORS).includes(this.color);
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
            this.widthPicker.contains(target) || this.colorPicker.actor.contains(target) || (this.entry && this.entry.contains(target)));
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
        this.select(null);
        this.snapshot();
        this.marks = [];
        this.renderInk();
        this.showNotice('Drawings cleared. Ctrl+Z brings them back');
    }

    renderInk() {
        this.blurLayer.destroy_all_children();
        this.textLayer.destroy_all_children();
        this.blurs.clear();
        this.texts.clear();
        if (!this.marks.includes(this.selected))
            this.select(null);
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
        const label = new St.Label({text: mark.text, style: this.textStyle(mark.color, mark.thickness)});
        this.textLayer.add_child(label);
        label.set_position(...mark.points[0]);
        this.texts.set(mark, label);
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

    monitorAt(x, y) {
        return Main.layoutManager.monitors.find(m => x >= m.x && x < m.x + m.width &&
            y >= m.y && y < m.y + m.height) ?? Main.layoutManager.primaryMonitor;
    }

    windowAt(x, y) {
        if (!this.settings.get_boolean('select-windows'))
            return undefined;
        return this.windows.findLast(w => x >= w.x && x < w.x + w.width && y >= w.y && y < w.y + w.height);
    }

    // Shows which window a click would select while nothing is selected yet.
    hoverAt(x, y) {
        const window = this.selecting && !this.drag?.moved ? this.windowAt(x, y) : null;
        this.windowHover.visible = Boolean(window);
        if (window) {
            this.windowHover.set_position(window.x, window.y);
            this.windowHover.set_size(window.width, window.height);
        }
        this.updateLoupe(x, y);
    }

    updateLoupe(x, y) {
        const active = this.selecting || this.drag?.handle;
        if (!active || !this.settings.get_boolean('show-magnifier')) {
            this.loupe.hide();
            return;
        }
        const pixelX = clamp(Math.floor(x), 0, this.size.width - 1);
        const pixelY = clamp(Math.floor(y), 0, this.size.height - 1);
        this.zoom.set_position((LOUPE_SIZE - LOUPE_ZOOM) / 2 - pixelX * LOUPE_ZOOM,
            (LOUPE_SIZE - LOUPE_ZOOM) / 2 - pixelY * LOUPE_ZOOM);
        this.loupeLabel.text = `x ${Math.round(pixelX * this.scale)} · y ${Math.round(pixelY * this.scale)}`;
        const monitor = this.monitorAt(x, y);
        const height = LOUPE_SIZE + 32;
        const left = x + 24 + LOUPE_SIZE <= monitor.x + monitor.width ? x + 24 : x - 24 - LOUPE_SIZE;
        const top = y + 24 + height <= monitor.y + monitor.height ? y + 24 : y - 24 - height;
        this.loupe.set_position(Math.round(left), Math.round(top));
        this.loupe.show();
    }

    toggleLoupe() {
        this.settings.set_boolean('show-magnifier', !this.settings.get_boolean('show-magnifier'));
        const [x, y] = global.get_pointer();
        this.updateLoupe(x, y);
    }

    // Back to choosing an area, keeping the frozen picture. Drawings are cleared, Ctrl+Z restores them.
    reselect() {
        this.commitText();
        this.hidePopups();
        this.select(null);
        if (this.marks.length) {
            this.snapshot();
            this.marks = [];
            this.renderInk();
        }
        this.area = null;
        this.selecting = true;
        this.tooltip.hide();
        this.setCursor('crosshair');
        this.layout();
    }

    // Finds email addresses, phone numbers and card numbers in the area with OCR and blurs them.
    // The blur boxes are ordinary marks: undo, move or delete them like any other.
    async autoBlur() {
        if (this.autoBlurring || !this.area || this.selecting)
            return;
        this.autoBlurring = true;
        this.commitText();
        this.showNotice('Looking for private details…');
        try {
            const found = await findPrivate(this.content, this.area, this.scale);
            if (this.closed)
                return;
            if (!found.length) {
                this.showNotice('No email addresses, phone numbers or card numbers found');
                return;
            }
            this.snapshot();
            for (const {rect} of found) {
                const mark = {tool: 'Blur', color: this.color, thickness: this.thickness,
                    points: [[rect.x, rect.y], [rect.x + rect.width, rect.y + rect.height]]};
                this.marks.push(mark);
            }
            this.renderInk();
            const counts = {};
            for (const {kind} of found)
                counts[kind] = (counts[kind] ?? 0) + 1;
            this.showNotice(`Blurred ${Object.entries(counts)
                .map(([kind, n]) => `${n} ${kind}${n > 1 ? 's' : ''}`).join(', ')}. Ctrl+Z undoes it`);
        } catch (error) {
            if (!this.closed)
                this.showNotice(`Could not read the text: ${error.message}`);
        } finally {
            this.autoBlurring = false;
        }
    }

    commitSelection(area) {
        const left = Math.max(0, area.x), top = Math.max(0, area.y);
        this.area = {x: left, y: top,
            width: Math.min(this.size.width, area.x + area.width) - left,
            height: Math.min(this.size.height, area.y + area.height) - top};
        this.windowHover.hide();
        this.loupe.hide();
        if (!this.edit) {
            this.finish('save');
            return;
        }
        this.selecting = false;
        this.setCursor('default');
        this.layout();
    }

    markBox(mark) {
        const [x, y] = mark.points[0];
        if (mark.tool === 'Step') {
            const r = stepRadius(mark.thickness);
            return [x - r, y - r, 2 * r, 2 * r];
        }
        if (mark.tool === 'Text') {
            const label = this.texts.get(mark);
            return [x, y, label?.width ?? 1, label?.height ?? 1];
        }
        if (['Rectangle', 'Ellipse', 'Blur'].includes(mark.tool))
            return markBounds(mark);
        const pad = (mark.tool === 'Highlighter' ? mark.thickness * 3 + 8 : mark.thickness) / 2 +
            (mark.tool === 'Arrow' ? 12 + mark.thickness * 2.5 : 3);
        const xs = mark.points.map(p => p[0]), ys = mark.points.map(p => p[1]);
        const left = Math.min(...xs) - pad, top = Math.min(...ys) - pad;
        return [left, top, Math.max(...xs) + pad - left, Math.max(...ys) + pad - top];
    }

    hitTest(x, y) {
        return this.marks.findLast(mark => {
            const [left, top, width, height] = this.markBox(mark);
            if (x < left - 4 || x > left + width + 4 || y < top - 4 || y > top + height + 4)
                return false;
            if (!['Pen', 'Highlighter', 'Line', 'Arrow'].includes(mark.tool))
                return true;
            const reach = (mark.tool === 'Highlighter' ? mark.thickness * 3 + 8 : mark.thickness) / 2 + 6;
            const points = mark.points.length > 1 ? mark.points : [mark.points[0], mark.points[0]];
            return points.slice(1).some((point, i) => distanceToSegment(x, y, points[i], point) <= reach);
        }) ?? null;
    }

    select(mark) {
        this.selected = mark;
        this.selectionBox.visible = Boolean(mark);
        if (!mark)
            return;
        const [x, y, width, height] = this.markBox(mark);
        this.selectionBox.set_position(Math.round(x - 4), Math.round(y - 4));
        this.selectionBox.set_size(Math.round(width + 8), Math.round(height + 8));
    }

    moveMark(mark, dx, dy) {
        mark.points = mark.points.map(([x, y]) => [x + dx, y + dy]);
        if (mark.tool === 'Blur')
            this.placeBlur(mark);
        else if (mark.tool === 'Text')
            this.texts.get(mark)?.set_position(...mark.points[0]);
        else
            this.canvas.queue_repaint();
        this.select(mark);
    }

    deleteSelected() {
        if (!this.selected)
            return;
        this.snapshot();
        this.marks = this.marks.filter(mark => mark !== this.selected);
        this.renderInk();
    }

    press(e) {
        if (e.get_button() !== 1 || this.onControls(e))
            return Clutter.EVENT_PROPAGATE;
        this.commitText();
        this.hidePopups();
        const [x, y] = e.get_coords().map(Math.round);
        if (this.selecting) {
            const now = GLib.get_monotonic_time() / 1000;
            const doubleClick = this.lastClick && now - this.lastClick.time <= this.doubleClickTime() &&
                Math.hypot(x - this.lastClick.x, y - this.lastClick.y) <= 8;
            this.lastClick = {time: now, x, y};
            if (doubleClick) {
                this.cancelLater(this.windowTimer);
                this.windowTimer = null;
                this.lastClick = null;
                const {x: left, y: top, width, height} = this.monitorAt(x, y);
                this.commitSelection({x: left, y: top, width, height});
                return Clutter.EVENT_STOP;
            }
            this.drag = {select: true, fixedX: x, fixedY: y, moved: false};
            return Clutter.EVENT_STOP;
        }
        const a = this.area;
        const handle = this.handleAt(x, y);
        if (handle) {
            this.drag = {handle, edges: [a.x, a.y, a.x + a.width, a.y + a.height]};
            this.updateLoupe(x, y);
        } else if (this.inside(x, y)) {
            if (this.tool === 'Move') {
                this.drag = {move: true, dx: x - a.x, dy: y - a.y, cleared: false};
                this.setCursor('grabbing');
            } else if (this.tool === 'Select') {
                const mark = this.hitTest(x, y);
                this.select(mark);
                if (mark)
                    this.drag = {moveMark: mark, lastX: x, lastY: y, saved: false};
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
        } else {
            this.select(null);
            this.drag = {select: true, outside: true, fixedX: x, fixedY: y, moved: false};
        }
        return Clutter.EVENT_STOP;
    }

    doubleClickTime() {
        return Clutter.Settings.get_default().double_click_time || 400;
    }

    motion(e) {
        const [x, y] = e.get_coords().map(Math.round);
        const {width: W, height: H} = this.size;
        if (!this.drag) {
            this.updateCursor(e, x, y);
            this.hoverAt(x, y);
            return Clutter.EVENT_PROPAGATE;
        }
        if (this.drag.select) {
            const {fixedX, fixedY} = this.drag;
            if (!this.drag.moved && Math.hypot(x - fixedX, y - fixedY) < 4)
                return Clutter.EVENT_STOP;
            if (!this.drag.moved && this.drag.outside)
                this.reselect();
            this.drag.moved = true;
            this.windowHover.hide();
            const edgeX = clamp(x, 0, W), edgeY = clamp(y, 0, H);
            this.area = {x: Math.min(edgeX, fixedX), y: Math.min(edgeY, fixedY),
                width: Math.abs(edgeX - fixedX), height: Math.abs(edgeY - fixedY)};
            this.layout();
            this.updateLoupe(x, y);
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
            this.updateLoupe(x, y);
        } else if (this.drag.move) {
            if (!this.drag.cleared) {
                this.drag.cleared = true;
                this.clearForMove();
            }
            const a = this.area;
            a.x = clamp(x - this.drag.dx, 0, W - a.width);
            a.y = clamp(y - this.drag.dy, 0, H - a.height);
            this.layout();
        } else if (this.drag.moveMark) {
            const drag = this.drag;
            if (!drag.saved) {
                drag.saved = true;
                this.snapshot();
            }
            this.moveMark(drag.moveMark, x - drag.lastX, y - drag.lastY);
            drag.lastX = x;
            drag.lastY = y;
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
        if (drag.select && drag.outside && !drag.moved) {
            return Clutter.EVENT_STOP;
        } else if (drag.select) {
            if (drag.moved && this.area.width >= 4 && this.area.height >= 4) {
                this.commitSelection(this.area);
            } else if (!drag.moved) {
                // A click selects the window under it, after waiting to see if it becomes a double-click.
                this.area = null;
                this.layout();
                const window = this.windowAt(drag.fixedX, drag.fixedY);
                this.cancelLater(this.windowTimer);
                this.windowTimer = window ? this.later(this.doubleClickTime(), () => {
                    this.windowTimer = null;
                    if (this.selecting)
                        this.commitSelection(window);
                }) : null;
            } else {
                this.area = null;
                this.layout();
            }
        } else if (drag.move) {
            this.setCursor('grab');
        } else if (drag.handle) {
            this.loupe.hide();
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
            this.setCursor({Move: 'grab', Select: 'default', Text: 'text'}[this.tool] ?? 'crosshair');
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
        if (this.colorPicker.actor.visible && this.colorPicker.hasKeyFocus()) {
            if (symbol !== Clutter.KEY_Escape)
                return Clutter.EVENT_PROPAGATE;
            this.hidePopups();
            return Clutter.EVENT_STOP;
        }
        // PrtSc again while the editor is open: choose a new area on the same frozen screen.
        if (symbol === Clutter.KEY_Print) {
            this.reselect();
            return Clutter.EVENT_STOP;
        }
        if (symbol === Clutter.KEY_Escape) {
            if (this.palette.visible || this.widthPicker.visible || this.colorPicker.actor.visible)
                this.hidePopups();
            else if (this.selected)
                this.select(null);
            else
                this.finish(false);
            return Clutter.EVENT_STOP;
        }
        const state = e.get_state();
        const letter = String.fromCodePoint(Clutter.keysym_to_unicode(symbol) || 32).toLowerCase();
        const ctrl = state & Clutter.ModifierType.CONTROL_MASK;
        const shift = state & Clutter.ModifierType.SHIFT_MASK;
        if (letter === 'z' && !ctrl) {
            this.toggleLoupe();
            return Clutter.EVENT_STOP;
        }
        if (this.selecting || !this.area)
            return Clutter.EVENT_STOP;
        if (ctrl) {
            if (letter === 'z' && shift || letter === 'y')
                this.history(this.redoStack, this.undoStack);
            else if (letter === 'z')
                this.history(this.undoStack, this.redoStack);
            else if (letter === 's')
                this.finish('save');
            else if (letter === 'c' && shift && this.hasOcr)
                this.finish('text');
            else if (letter === 'c')
                this.finish('copy');
            else if (letter === 'p')
                this.finish('pin');
            else
                return Clutter.EVENT_PROPAGATE;
            return Clutter.EVENT_STOP;
        }
        if ((symbol === Clutter.KEY_Delete || symbol === Clutter.KEY_BackSpace) && this.selected) {
            this.deleteSelected();
            return Clutter.EVENT_STOP;
        }
        if (NUDGE[symbol]) {
            const step = shift ? 10 : 1;
            if (this.selected) {
                this.snapshot();
                this.moveMark(this.selected, NUDGE[symbol][0] * step, NUDGE[symbol][1] * step);
                return Clutter.EVENT_STOP;
            }
            const a = this.area;
            this.clearForMove();
            a.x = clamp(a.x + NUDGE[symbol][0] * step, 0, this.size.width - a.width);
            a.y = clamp(a.y + NUDGE[symbol][1] * step, 0, this.size.height - a.height);
            this.layout();
            return Clutter.EVENT_STOP;
        }
        if (letter === 'b' && shift && this.hasOcr) {
            this.autoBlur();
            return Clutter.EVENT_STOP;
        }
        const name = KEYS[letter];
        if (!name || !this.buttons[name])
            return Clutter.EVENT_PROPAGATE;
        if (name === 'Width' && !this.buttons.Width.visible)
            this.setExpanded(true);
        this.buttons[name].emit('clicked', 1);
        return Clutter.EVENT_STOP;
    }

    finish(action) {
        if (!this.resolve)
            return;
        this.commitText();
        this.hidePopups();
        this.select(null);
        this.chrome.hide();
        this.resolve(action);
        this.resolve = null;
    }

    close() {
        this.closed = true;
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
