import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {RIPPLE_COLOR, RIPPLE_DURATION, RIPPLE_SIZE, RIPPLE_WIDTH, rippleRadii} from './ripple.js';

const masks = [Clutter.ModifierType.BUTTON1_MASK, Clutter.ModifierType.BUTTON2_MASK,
    Clutter.ModifierType.BUTTON3_MASK];

export class RecordingEffects {
    // showRipple: draw the red ring on screen (and, for windows, call onClick to draw it into the video).
    constructor(clickSound, acceptsClick, onClick, showRipple = true) {
        this.showRipple = showRipple;
        this.started = GLib.get_monotonic_time();
        this.pausedAt = null;
        this.clicks = [];
        this.waves = new Map();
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
        if (this.pausedAt !== null || !this.acceptsClick(x, y))
            return;
        if (this.clickSound)
            this.clicks.push((GLib.get_monotonic_time() - this.started) / 1000000);
        if (!this.showRipple)
            return;
        this.onClick?.(x, y);
        const wave = new St.DrawingArea({reactive: false, width: RIPPLE_SIZE, height: RIPPLE_SIZE});
        wave.set_position(Math.round(x - RIPPLE_SIZE / 2), Math.round(y - RIPPLE_SIZE / 2));
        const timeline = new Clutter.Timeline({actor: wave, duration: RIPPLE_DURATION});
        wave.connect('repaint', area => {
            const cr = area.get_context();
            const progress = timeline.get_progress();
            cr.setSourceRGBA(...RIPPLE_COLOR.map(value => value / 255), 1 - progress);
            cr.setLineWidth(RIPPLE_WIDTH);
            for (const radius of rippleRadii(progress)) {
                cr.newSubPath();
                cr.arc(RIPPLE_SIZE / 2, RIPPLE_SIZE / 2, radius, 0, Math.PI * 2);
            }
            cr.stroke();
            cr.$dispose();
        });
        timeline.connect('new-frame', () => wave.queue_repaint());
        timeline.connect('completed', () => {
            this.waves.delete(wave);
            wave.destroy();
        });
        Main.uiGroup.add_child(wave);
        this.waves.set(wave, timeline);
        timeline.start();
    }

    setPaused(paused) {
        const now = GLib.get_monotonic_time();
        if (paused) {
            this.pausedAt = now;
        } else {
            this.started += now - this.pausedAt;
            this.pausedAt = null;
        }
    }

    stop() {
        GLib.Source.remove(this.timer);
        this.timer = null;
        global.stage.disconnect(this.handler);
        this.handler = null;
        for (const [wave, timeline] of this.waves) {
            timeline.stop();
            wave.destroy();
        }
        this.waves.clear();
        return this.clicks;
    }
}
