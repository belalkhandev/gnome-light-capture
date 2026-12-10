import Clutter from 'gi://Clutter';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {paintToolIcon} from './tool-icons.js';

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

function icon(name) {
    if (name !== 'CopyText')
        return new St.Icon({icon_name: name, icon_size: 16});
    const area = new St.DrawingArea({width: 16, height: 16, y_align: Clutter.ActorAlign.CENTER});
    area.connect('repaint', actor => {
        const cr = actor.get_context();
        const [width, height] = actor.get_surface_size();
        cr.scale(width / 24, height / 24);
        paintToolIcon(cr, 'CopyText');
        cr.$dispose();
    });
    return area;
}

// A screenshot kept floating above the windows. Drag to move, scroll to resize.
// Hovering shows an options button and ×; options opens Edit, Copy text, Copy and Save.
export class Pin {
    // shot: {output, scale, area, last} as made by Screenshots; actions: {edit, text, copy, save}.
    constructor(shot, actions, onClose) {
        this.actions = actions;
        this.onClose = onClose;
        this.zoom = 1;
        this.actor = new St.Widget({style_class: 'lc-pin', reactive: true, track_hover: true,
            x: shot.area.x, y: shot.area.y});
        this.view = new St.Widget({clip_to_allocation: true});
        this.image = new Clutter.Actor();
        this.view.add_child(this.image);
        this.actor.add_child(this.view);

        this.controls = new St.BoxLayout({style_class: 'lc-pin-controls', opacity: 0});
        this.optionsButton = this.roundButton('view-more-symbolic', 'Show options', () => this.toggleOptions());
        this.controls.add_child(this.optionsButton);
        this.controls.add_child(this.roundButton('window-close-symbolic', 'Close pinned screenshot',
            () => this.destroy()));
        this.actor.add_child(this.controls);

        this.options = new St.BoxLayout({style_class: 'lc-bar', visible: false});
        for (const [name, label, action] of [
            ['document-edit-symbolic', 'Edit', 'edit'],
            ['CopyText', 'Copy text', 'text'],
            ['edit-copy-symbolic', 'Copy', 'copy'],
            ['document-save-symbolic', 'Save', 'save'],
        ]) {
            if (!actions[action])
                continue;
            const box = new St.BoxLayout({style: 'spacing: 6px;'});
            box.add_child(icon(name));
            box.add_child(new St.Label({text: label, y_align: Clutter.ActorAlign.CENTER}));
            const button = new St.Button({style_class: 'lc-pin-action', child: box, can_focus: true,
                accessible_name: label});
            button.connect('clicked', () => actions[action](this));
            this.options.add_child(button);
        }
        this.actor.add_child(this.options);

        this.actor.connect('notify::hover', () => this.syncControls());
        this.actor.connect('button-press-event', (_actor, e) => this.press(e));
        this.actor.connect('motion-event', (_actor, e) => this.motion(e));
        this.actor.connect('button-release-event', () => this.release());
        this.actor.connect('scroll-event', (_actor, e) => this.scroll(e));
        Main.layoutManager.addTopChrome(this.actor);
        this.update(shot);
    }

    roundButton(iconName, label, action) {
        const button = new St.Button({style_class: 'lc-pin-close', can_focus: true, accessible_name: label,
            child: new St.Icon({icon_name: iconName, icon_size: 14})});
        button.connect('clicked', action);
        return button;
    }

    update(shot) {
        this.shot = shot;
        this.image.content = shot.output;
        this.place();
    }

    toggleOptions() {
        this.options.visible = !this.options.visible;
        this.optionsButton.accessible_name = this.options.visible ? 'Hide options' : 'Show options';
        this.place();
        this.syncControls();
    }

    syncControls() {
        this.controls.opacity = this.actor.hover || this.options.visible ? 255 : 0;
    }

    place() {
        const {x, y, width, height} = this.shot.area;
        const zoom = this.zoom;
        const viewWidth = Math.round(width * zoom), viewHeight = Math.round(height * zoom);
        this.view.set_size(viewWidth, viewHeight);
        this.image.set_size(global.stage.width * zoom, global.stage.height * zoom);
        this.image.set_position(-x * zoom, -y * zoom);
        const [, controlsWidth] = this.controls.get_preferred_width(-1);
        this.controls.set_position(Math.max(6, viewWidth - controlsWidth - 6), 6);
        if (this.options.visible) {
            const [, optionsWidth] = this.options.get_preferred_width(-1);
            const [, optionsHeight] = this.options.get_preferred_height(-1);
            this.options.set_position(Math.round(Math.max(6, (viewWidth - optionsWidth) / 2)),
                Math.max(6, viewHeight - optionsHeight - 6));
        }
    }

    show() {
        this.actor?.show();
    }

    hide() {
        this.actor?.hide();
    }

    press(e) {
        const target = global.stage.get_event_actor(e);
        if (e.get_button() !== 1 || this.controls.contains(target) || this.options.contains(target))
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
