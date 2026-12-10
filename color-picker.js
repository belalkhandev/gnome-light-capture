import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Config from 'resource:///org/gnome/shell/misc/config.js';

const shellMajor = parseInt(Config.PACKAGE_VERSION.split('.')[0]);
const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
const HEX = /^#?([0-9a-f]{6})$/i;

export function isHexColor(text) {
    return HEX.test(text.trim());
}

function hsvToRgb(h, s, v) {
    const f = n => {
        const k = (n + h / 60) % 6;
        return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)];
}

function rgbToHsv(r, g, b) {
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
        if (max === r)
            h = ((g - b) / d + 6) % 6;
        else if (max === g)
            h = (b - r) / d + 2;
        else
            h = (r - g) / d + 4;
    }
    return [h * 60, max ? d / max : 0, max];
}

function toHex(rgb) {
    return `#${rgb.map(c => Math.round(clamp(c, 0, 1) * 255).toString(16).padStart(2, '0')).join('')}`;
}

function fromHex(text) {
    const hex = HEX.exec(text.trim())[1];
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
}

// A popup with a saturation/brightness square, a hue bar and a hex field.
export class ColorPicker {
    constructor(accent, onPick) {
        this.onPick = onPick;
        this.hsv = [0, 1, 1];
        const vertical = shellMajor >= 48 ? {orientation: Clutter.Orientation.VERTICAL} : {vertical: true};
        this.actor = new St.BoxLayout({style_class: 'lc-popup lc-color-picker', visible: false, ...vertical});
        this.square = this.area(208, 140, (cr, width, height) => this.paintSquare(cr, width, height),
            (fx, fy) => this.set([this.hsv[0], fx, 1 - fy]));
        this.hue = this.area(208, 16, (cr, width, height) => this.paintHue(cr, width, height),
            fx => this.set([fx * 360, this.hsv[1], this.hsv[2]]));
        const row = new St.BoxLayout({style: 'spacing: 8px;'});
        this.preview = new St.Widget({style_class: 'lc-swatch', width: 28, height: 28,
            y_align: Clutter.ActorAlign.CENTER});
        row.add_child(this.preview);
        this.entry = new St.Entry({style_class: 'lc-hex-entry', can_focus: true, x_expand: true,
            hint_text: '#RRGGBB'});
        this.entry.clutter_text.max_length = 7;
        this.entry.clutter_text.connect('text-changed', () => {
            const text = this.entry.get_text();
            if (!this.syncing && isHexColor(text))
                this.set(rgbToHsv(...fromHex(text)), false);
        });
        this.entry.clutter_text.connect('activate', () => this.use());
        row.add_child(this.entry);
        const use = new St.Button({style_class: 'lc-pin-action lc-color-use', label: 'Use', can_focus: true,
            style: `background-color: ${accent};`});
        use.connect('clicked', () => this.use());
        row.add_child(use);
        this.actor.add_child(row);
    }

    area(width, height, paint, pick) {
        const area = new St.DrawingArea({width, height, reactive: true});
        area.connect('repaint', actor => {
            const cr = actor.get_context();
            const [surfaceWidth, surfaceHeight] = actor.get_surface_size();
            paint(cr, surfaceWidth, surfaceHeight);
            cr.$dispose();
        });
        const update = e => {
            const [x, y] = e.get_coords();
            const [left, top] = area.get_transformed_position();
            pick(clamp((x - left) / area.width, 0, 1), clamp((y - top) / area.height, 0, 1));
        };
        area.connect('button-press-event', (_actor, e) => {
            this.grab = global.stage.grab(area);
            update(e);
            return Clutter.EVENT_STOP;
        });
        area.connect('motion-event', (_actor, e) => {
            if (this.grab)
                update(e);
            return Clutter.EVENT_STOP;
        });
        area.connect('button-release-event', () => {
            this.grab?.dismiss();
            this.grab = null;
            return Clutter.EVENT_STOP;
        });
        this.actor.add_child(area);
        return area;
    }

    paintSquare(cr, width, height) {
        cr.setSourceRGB(...hsvToRgb(this.hsv[0], 1, 1));
        cr.rectangle(0, 0, width, height);
        cr.fill();
        for (const [x1, y1, from, to] of [[width, 0, [1, 1, 1, 1], [1, 1, 1, 0]], [0, height, [0, 0, 0, 0], [0, 0, 0, 1]]]) {
            const gradient = new Cairo.LinearGradient(0, 0, x1, y1);
            gradient.addColorStopRGBA(0, ...from);
            gradient.addColorStopRGBA(1, ...to);
            cr.setSource(gradient);
            cr.rectangle(0, 0, width, height);
            cr.fill();
        }
        this.marker(cr, this.hsv[1] * width, (1 - this.hsv[2]) * height);
    }

    paintHue(cr, width, height) {
        const gradient = new Cairo.LinearGradient(0, 0, width, 0);
        for (let i = 0; i <= 6; i++)
            gradient.addColorStopRGB(i / 6, ...hsvToRgb(i * 60 % 360, 1, 1));
        cr.setSource(gradient);
        cr.rectangle(0, 0, width, height);
        cr.fill();
        this.marker(cr, this.hsv[0] / 360 * width, height / 2);
    }

    marker(cr, x, y) {
        cr.arc(x, y, 6, 0, Math.PI * 2);
        cr.setSourceRGB(0, 0, 0);
        cr.setLineWidth(3);
        cr.strokePreserve();
        cr.setSourceRGB(1, 1, 1);
        cr.setLineWidth(1.5);
        cr.stroke();
    }

    get color() {
        return toHex(hsvToRgb(...this.hsv));
    }

    setColor(hex) {
        this.set(rgbToHsv(...fromHex(hex)));
    }

    set(hsv, updateEntry = true) {
        this.hsv = hsv;
        this.square.queue_repaint();
        this.hue.queue_repaint();
        this.preview.set_style(`background-color: ${this.color};`);
        if (updateEntry) {
            this.syncing = true;
            this.entry.set_text(this.color);
            this.syncing = false;
        }
    }

    hasKeyFocus() {
        return this.entry.clutter_text.has_key_focus();
    }

    use() {
        const text = this.entry.get_text();
        this.onPick(isHexColor(text) ? toHex(fromHex(text)) : this.color);
    }

    dismissGrab() {
        this.grab?.dismiss();
        this.grab = null;
    }
}
