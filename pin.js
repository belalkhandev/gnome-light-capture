import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

// A screenshot kept floating above the windows. Drag to move, scroll to resize, × to close.
export class Pin {
    constructor(content, area, onClose) {
        this.area = area;
        this.onClose = onClose;
        this.zoom = 1;
        this.actor = new St.Widget({style_class: 'lc-pin', reactive: true, track_hover: true,
            x: area.x, y: area.y});
        this.view = new St.Widget({clip_to_allocation: true});
        this.image = new Clutter.Actor({content});
        this.view.add_child(this.image);
        this.actor.add_child(this.view);
        this.closeButton = new St.Button({style_class: 'lc-pin-close', opacity: 0, can_focus: true,
            accessible_name: 'Close pinned screenshot',
            child: new St.Icon({icon_name: 'window-close-symbolic', icon_size: 14})});
        this.actor.add_child(this.closeButton);
        this.closeButton.connect('clicked', () => this.destroy());
        this.actor.connect('notify::hover', () => {
            this.closeButton.opacity = this.actor.hover ? 255 : 0;
        });
        this.actor.connect('button-press-event', (_actor, e) => this.press(e));
        this.actor.connect('motion-event', (_actor, e) => this.motion(e));
        this.actor.connect('button-release-event', () => this.release());
        this.actor.connect('scroll-event', (_actor, e) => this.scroll(e));
        Main.layoutManager.addTopChrome(this.actor);
        this.place();
    }

    place() {
        const {x, y, width, height} = this.area;
        const zoom = this.zoom;
        this.view.set_size(Math.round(width * zoom), Math.round(height * zoom));
        this.image.set_size(global.stage.width * zoom, global.stage.height * zoom);
        this.image.set_position(-x * zoom, -y * zoom);
        this.closeButton.set_position(Math.round(width * zoom) - 30, 6);
    }

    press(e) {
        if (e.get_button() !== 1 || this.closeButton.contains(global.stage.get_event_actor(e)))
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this.drag = {dx: x - this.actor.x, dy: y - this.actor.y};
        this.grab = global.stage.grab(this.actor);
        return Clutter.EVENT_STOP;
    }

    motion(e) {
        if (!this.drag)
            return Clutter.EVENT_PROPAGATE;
        const [x, y] = e.get_coords();
        this.actor.set_position(Math.round(clamp(x - this.drag.dx, 0, global.stage.width - 40)),
            Math.round(clamp(y - this.drag.dy, 0, global.stage.height - 40)));
        return Clutter.EVENT_STOP;
    }

    release() {
        if (!this.drag)
            return Clutter.EVENT_PROPAGATE;
        this.drag = null;
        this.grab?.dismiss();
        this.grab = null;
        return Clutter.EVENT_STOP;
    }

    scroll(e) {
        const direction = e.get_scroll_direction();
        let factor;
        if (direction === Clutter.ScrollDirection.SMOOTH)
            factor = clamp(1 - e.get_scroll_delta()[1] * 0.1, 0.5, 1.5);
        else if (direction === Clutter.ScrollDirection.UP)
            factor = 1.1;
        else if (direction === Clutter.ScrollDirection.DOWN)
            factor = 1 / 1.1;
        else
            return Clutter.EVENT_PROPAGATE;
        this.zoom = clamp(this.zoom * factor, 0.2, 3);
        this.place();
        return Clutter.EVENT_STOP;
    }

    destroy() {
        if (!this.actor)
            return;
        this.grab?.dismiss();
        this.grab = null;
        Main.layoutManager.removeChrome(this.actor);
        this.actor.destroy();
        this.actor = null;
        this.onClose();
    }
}
