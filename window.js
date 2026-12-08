import GLib from 'gi://GLib';

export async function recordWindow(helpers, window, stem, cursor, mic) {
    const videos = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) || GLib.get_home_dir();
    const path = GLib.build_filenamev([videos, `${stem}.webm`]);
    const helper = helpers.start('window-record.js',
        [String(window.get_id()), path, cursor ? '1' : '0', mic ? '1' : '0']);
    if ((await helper.readLine()) !== 'ready')
        throw new Error(await helper.error || 'Window recording could not start.');
    return {
        path,
        done: helper.done,
        wave(x, y) {
            const bounds = window.get_frame_rect();
            helper.send(`${(x - bounds.x) / bounds.width} ${(y - bounds.y) / bounds.height}`);
        },
        async stop() {
            helper.stop();
            if (!await helper.done)
                throw new Error(await helper.error || 'Window recording ended unexpectedly.');
        },
    };
}
