import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const masks = [Clutter.ModifierType.BUTTON1_MASK, Clutter.ModifierType.BUTTON2_MASK,
    Clutter.ModifierType.BUTTON3_MASK];

function circle(size, color) {
    return new St.Widget({
        reactive: false, width: size, height: size,
        style: `border: 2px solid ${color}; border-radius: ${size / 2}px; background-color: transparent;`,
    });
}

export class RecordingEffects {
    constructor(clickSound, acceptsClick, onClick) {
        this.started = GLib.get_monotonic_time();
        this.clicks = [];
        this.waves = new Set();
        this.clickSound = clickSound;
        this.acceptsClick = acceptsClick;
        this.onClick = onClick;
        this.buttons = global.get_pointer()[2];
        this.sample();
        this.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 12, () => {
            this.sample();
            return GLib.SOURCE_CONTINUE;
        });
        this.handler = global.stage.connect('captured-event', (_stage, event) => {
            const type = event.type();
            if (type !== Clutter.EventType.BUTTON_PRESS && type !== Clutter.EventType.BUTTON_RELEASE)
                return Clutter.EVENT_PROPAGATE;
            const mask = masks[event.get_button() - 1];
            if (mask && type === Clutter.EventType.BUTTON_PRESS && !(this.buttons & mask)) {
                this.click(...event.get_coords());
                this.buttons |= mask;
            } else if (type === Clutter.EventType.BUTTON_RELEASE) {
                this.buttons &= ~mask;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    sample() {
        const [x, y, buttons] = global.get_pointer();
        for (const mask of masks) {
            if ((buttons & mask) && !(this.buttons & mask))
                this.click(x, y);
        }
        this.buttons = buttons;
    }

    click(x, y) {
        if (!this.acceptsClick(x, y))
            return;
        if (this.clickSound)
            this.clicks.push((GLib.get_monotonic_time() - this.started) / 1000000);
        this.onClick?.(x, y);
        const wave = circle(34, '#ffbd48');
        wave.set_position(x - 17, y - 17);
        wave.set_pivot_point(0.5, 0.5);
        Main.uiGroup.add_child(wave);
        this.waves.add(wave);
        wave.ease({scale_x: 2.1, scale_y: 2.1, opacity: 0, duration: 350,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => { this.waves.delete(wave); wave.destroy(); }});
    }

    stop() {
        GLib.Source.remove(this.timer);
        this.timer = null;
        global.stage.disconnect(this.handler);
        this.handler = null;
        for (const wave of this.waves)
            wave.destroy();
        this.waves.clear();
        return this.clicks;
    }
}
