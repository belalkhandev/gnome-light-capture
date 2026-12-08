import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {HELPER_FLAGS} from './helper.js';

function bufferSize(window) {
    const texture = window.get_compositor_private()?.get_texture()?.get_texture();
    return texture ? [texture.get_width(), texture.get_height()] : [0, 0];
}

export async function startRecording(helpers, {window, bounds}, stem, cursor, mic) {
    const videos = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) || GLib.get_home_dir();
    const [kind, target] = window
        ? ['window', [window.get_id(), ...bufferSize(window)].join(',')]
        : ['area', [bounds.x, bounds.y, bounds.width, bounds.height].join(',')];
    const output = GLib.build_filenamev([videos, stem]);
    const helper = helpers.track(Gio.Subprocess.new(['gjs', '-m', `${helpers.dir}/record.js`, `${kind}`, `${target}`,
        `${output}`, `${cursor ? 1 : 0}`, `${mic ? 1 : 0}`], HELPER_FLAGS));
    if (window) {
        const actor = window.get_compositor_private();
        const texture = actor.get_texture();
        const handler = texture.connect('size-changed', () => helper.send(`size ${bufferSize(window).join(' ')}`));
        helper.done.then(() => {
            if (window.get_compositor_private() === actor)
                texture.disconnect(handler);
        });
    }
    const path = await helper.readLine();
    if (!path || (await helper.readLine()) !== 'ready')
        throw new Error(await helper.error || 'Recording could not start.');
    return {
        path,
        done: helper.done,
        wave(x, y) {
            const buffer = window.get_buffer_rect();
            helper.send(`${(x - buffer.x) / buffer.width} ${(y - buffer.y) / buffer.height}`);
        },
        async stop() {
            helper.stop();
            if (!await helper.done)
                throw new Error(await helper.error || 'Recording ended unexpectedly.');
        },
    };
}
