import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {AreaPicker} from './area.js';
import {RecordingEffects} from './effects.js';
import {HELPER_FLAGS, HelperProcesses} from './helper.js';
import {RecordTargetPicker} from './record-picker.js';
import {SourcePicker} from './source-picker.js';

function bufferSize(window) {
    const texture = window.get_compositor_private().get_texture().get_texture();
    return texture ? [texture.get_width(), texture.get_height()] : [0, 0];
}

function contains(rect, x, y) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

export class Recorder {
    constructor(settings, dir, onChange) {
        this.settings = settings;
        this.dir = dir;
        this.onChange = onChange;
        this.picker = new AreaPicker();
        this.sourcePicker = new SourcePicker();
        this.targetPicker = new RecordTargetPicker();
        this.helpers = new HelperProcesses();
        this.cancellable = new Gio.Cancellable();
        this.recording = null;
        this.busy = false;
    }

    get active() {
        return this.recording !== null;
    }

    get paused() {
        return this.recording?.paused ?? false;
    }

    // Seconds recorded so far, leaving out paused time.
    get elapsed() {
        const recording = this.recording;
        if (!recording)
            return 0;
        const now = GLib.get_monotonic_time();
        const paused = recording.pausedTotal + (recording.pausedAt ? now - recording.pausedAt : 0);
        return (now - recording.startedAt - paused) / 1000000;
    }

    async toggle(monitorsOnly = false) {
        if (this.busy)
            return;
        this.busy = true;
        try {
            if (this.recording)
                await this.stop();
            else
                await this.start(monitorsOnly);
        } catch (error) {
            Main.notifyError('Screen recording', error.message);
        } finally {
            this.busy = false;
            if (!this.cancellable.is_cancelled())
                this.onChange();
        }
    }

    async start(monitorsOnly) {
        // The recording shortcut picks a monitor; the menu lets you click a window, a screen or drag an area.
        const selection = monitorsOnly ? await this.sourcePicker.select(true) : await this.targetPicker.pick();
        if (!selection || this.cancellable.is_cancelled())
            return;
        const {mode, window} = selection;
        let bounds = selection.bounds;
        if (mode === 'Area' && !bounds) {
            bounds = await this.picker.pick();
            if (!bounds || this.cancellable.is_cancelled())
                return;
        }
        if (window && !window.get_compositor_private())
            throw new Error('Choose an open window from the recording menu.');
        const mic = this.settings.get_boolean('record-mic');
        const session = await this.startSession(window, bounds, mic);
        if (this.cancellable.is_cancelled()) {
            await this.finish(session, [], mic);
            return;
        }
        const effects = new RecordingEffects(this.settings.get_boolean('click-sound'), (x, y) => window
            ? global.display.focus_window === window && contains(window.get_frame_rect(), x, y)
            : contains(bounds, x, y), window ? session.wave : null);
        this.recording = {session, mic, effects, paused: false,
            startedAt: GLib.get_monotonic_time(), pausedAt: 0, pausedTotal: 0};
        session.done.then(() => {
            if (this.recording?.session === session)
                this.toggle();
        });
    }

    togglePause() {
        if (!this.recording || this.busy)
            return;
        const paused = !this.recording.paused;
        this.recording.paused = paused;
        const now = GLib.get_monotonic_time();
        if (paused) {
            this.recording.pausedAt = now;
        } else {
            this.recording.pausedTotal += now - this.recording.pausedAt;
            this.recording.pausedAt = 0;
        }
        this.recording.session.setPaused(paused);
        this.recording.effects.setPaused(paused);
        this.onChange();
    }

    async startSession(window, bounds, mic) {
        const videos = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) || GLib.get_home_dir();
        const time = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const output = GLib.build_filenamev([videos, 'Screencasts',
            `Capture-${time}-${GLib.uuid_string_random().slice(0, 8)}`]);
        const helper = this.helpers.track(Gio.Subprocess.new(['gjs', '-m', `${this.dir}/record.js`], HELPER_FLAGS));
        const source = window
            ? {window: window.get_id(), size: bufferSize(window)}
            : {area: [bounds.x, bounds.y, bounds.width, bounds.height]};
        helper.send(JSON.stringify({...source, output, cursor: this.settings.get_boolean('show-cursor'), mic,
            quality: this.settings.get_string('video-quality'), framerate: this.settings.get_int('video-framerate'),
            noise: this.settings.get_string('noise-reduction')}));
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
            setPaused(paused) {
                helper.send(paused ? 'pause' : 'resume');
            },
            async stop() {
                helper.stop();
                if (!await helper.done)
                    throw new Error(await helper.error || 'Recording ended unexpectedly.');
            },
        };
    }

    stop() {
        const {session, mic, effects} = this.recording;
        this.recording = null;
        return this.finish(session, effects.stop(), mic);
    }

    async finish(session, clicks, mic) {
        await session.stop();
        const {path} = session;
        if (!clicks.length) {
            Main.notify('Recording saved', path);
            return;
        }
        if (!GLib.find_program_in_path('ffmpeg')) {
            Main.notify('Recording saved without click sounds',
                `${path}\nInstall ffmpeg to add click sounds to recordings.`);
            return;
        }
        if (this.cancellable.is_cancelled()) {
            Main.notify('Recording saved without click sounds',
                `${path}\nLight Capture was turned off before the click sounds were added.`);
            return;
        }
        const mixer = this.helpers.track(Gio.Subprocess.new(['gjs', '-m', `${this.dir}/mix-clicks.js`], HELPER_FLAGS));
        mixer.send(JSON.stringify({path, mic, clicks}));
        if (!await mixer.done) {
            Main.notifyError('Video saved without click sounds',
                `${path}\n${await mixer.error || 'ffmpeg could not add the click sounds.'}`);
            return;
        }
        Main.notify('Recording saved', path);
    }

    destroy() {
        this.cancellable.cancel();
        this.sourcePicker.close();
        this.targetPicker.close();
        this.picker.destroy();
        this.helpers.stopAll();
        if (this.recording)
            this.stop().catch(error => console.error(error));
    }
}
