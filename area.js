import {SelectArea} from 'resource:///org/gnome/shell/ui/screenshot.js';

export class AreaPicker {
    constructor() {
        this.selector = null;
        this.cancel = null;
    }

    async pick() {
        if (this.selector)
            return null;
        const selector = new SelectArea();
        this.selector = selector;
        const cancelled = new Promise(resolve => {
            this.cancel = resolve;
        });
        try {
            const area = await Promise.race([selector.selectAsync(), cancelled]);
            if (!area || area.width < 2 || area.height < 2)
                return null;
            selector.hide();
            return area;
        } finally {
            if (this.selector === selector) {
                this.selector = null;
                this.cancel = null;
            }
        }
    }

    destroy() {
        if (!this.selector)
            return;
        this.cancel(null);
        this.selector.destroy();
        this.selector = null;
        this.cancel = null;
    }
}
