import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import {RecordingEffects} from './effects.js';
import {HELPER_FLAGS, HelperProcesses} from './helper.js';
import {LiveDrawing} from './live-draw.js';
import {RecordFrame, countdown} from './record-overlay.js';
import {RecordTargetPicker} from './record-picker.js';
import {SourcePicker} from './source-picker.js';

Gio._promisify(Gio.File.prototype, 'delete_async');
Gio._promisify(Gio.File.prototype, 'query_info_async');

function bufferSize(window) {
    const texture = window.get_compositor_private().get_texture().get_texture();
    return texture ? [texture.get_width(), texture.get_height()] : [0, 0];
}

function formatDuration(seconds) {
    const total = Math.round(seconds);
    const hours = Math.floor(total / 3600), minutes = Math.floor(total / 60) % 60;
    const pad = n => String(n).padStart(2, '0');
    return hours ? `${hours}:${pad(minutes)}:${pad(total % 60)}` : `${minutes}:${pad(total % 60)}`;
}

function contains(rect, x, y) {
    return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height;
}

export class Recorder {
    constructor(settings, dir, onChange) {
        this.settings = settings;
        this.dir = dir;
        this.onChange = onChange;
        this.sourcePicker = new SourcePicker();
        this.targetPicker = new RecordTargetPicker(settings);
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

    get muted() {
        return this.recording?.muted ?? false;
    }

    get hasMic() {
        return this.recording?.mic ?? false;
    }

    // Drawing shows in screen and area recordings; a window recording only sees the window.
    get canDraw() {
        return Boolean(this.recording) && this.recording.mode !== 'Window' &&
            this.settings.get_boolean('draw-while-recording');
    }

    get drawing() {
        return this.recording?.drawing?.active ?? false;
    }

    toggleDrawing() {
        if (!this.canDraw || this.busy)
            return;
        this.recording.drawing ??= new LiveDrawing(this.settings, () => this.onChange());
        this.recording.drawing.toggle();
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
        const {mode, window, bounds} = selection;
        if (window && !window.get_compositor_private())
            throw new Error('Choose an open window from the recording menu.');
        const monitor = window
            ? Main.layoutManager.monitors[window.get_monitor()] ?? Main.layoutManager.primaryMonitor
            : Main.layoutManager.monitors.find(m => contains(m, bounds.x + bounds.width / 2,
                bounds.y + bounds.height / 2)) ?? Main.layoutManager.primaryMonitor;
        const counted = await countdown(this.settings.get_int('record-countdown'), monitor, cancel => {
            this.cancelCountdown = cancel;
        });
        this.cancelCountdown = null;
        if (!counted || this.cancellable.is_cancelled())
            return;
        if (window && !window.get_compositor_private())
            throw new Error('The window was closed before recording started.');
        const mic = this.settings.get_boolean('record-mic');
        const system = this.settings.get_boolean('record-system-sound');
        const session = await this.startSession(window, bounds, mic, system);
        if (this.cancellable.is_cancelled()) {
            await this.finish(session, [], mic || system, 0);
            return;
        }
        const effects = new RecordingEffects(this.settings.get_boolean('click-sound'), (x, y) => window
            ? global.display.focus_window === window && contains(window.get_frame_rect(), x, y)
            : contains(bounds, x, y), window ? session.wave : null, this.settings.get_boolean('show-click-ripple'));
        const frame = mode !== 'Screen' && this.settings.get_boolean('show-record-frame')
            ? new RecordFrame(window, bounds) : null;
        this.recording = {session, mode, mic, system, effects, frame, drawing: null, paused: false, muted: false,
            startedAt: GLib.get_monotonic_time(), pausedAt: 0, pausedTotal: 0};
        session.done.then(() => {
            if (this.recording?.session === session)
                this.toggle();
        });
    }

    toggleMute() {
        if (!this.recording?.mic || this.busy)
            return;
        this.recording.muted = !this.recording.muted;
        this.recording.session.setMuted(this.recording.muted);
        this.onChange();
    }

    // Stops without keeping the video.
    async discard() {
        if (!this.recording || this.busy)
            return;
        this.busy = true;
        const {session, effects, frame, drawing} = this.recording;
        this.recording = null;
        effects.stop();
        frame?.destroy();
        drawing?.destroy();
        try {
            await session.stop();
        } catch (error) {
            console.error(error);
        }
        try {
            await Gio.File.new_for_path(session.path).delete_async(GLib.PRIORITY_DEFAULT, null);
        } catch (error) {
            if (!error.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))
                console.error(error);
        }
        this.busy = false;
        if (!this.cancellable.is_cancelled()) {
            this.onChange();
            Main.notify('Recording discarded', 'Nothing was saved.');
        }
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

    async startSession(window, bounds, mic, system) {
        const videos = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_VIDEOS) || GLib.get_home_dir();
        const time = GLib.DateTime.new_now_local().format('%Y%m%d-%H%M%S');
        const output = GLib.build_filenamev([videos, 'Screencasts',
            `Capture-${time}-${GLib.uuid_string_random().slice(0, 8)}`]);
        const helper = this.helpers.track(Gio.Subprocess.new(['gjs', '-m', `${this.dir}/record.js`], HELPER_FLAGS));
        const source = window
            ? {window: window.get_id(), size: bufferSize(window)}
            : {area: [bounds.x, bounds.y, bounds.width, bounds.height]};
        helper.send(JSON.stringify({...source, output, cursor: this.settings.get_boolean('show-cursor'), mic, system,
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
            setMuted(muted) {
                helper.send(muted ? 'mute' : 'unmute');
            },
            async stop() {
                helper.stop();
                if (!await helper.done)
                    throw new Error(await helper.error || 'Recording ended unexpectedly.');
            },
        };
    }

    stop() {
        const {session, mic, system, effects, frame, drawing} = this.recording;
        const duration = this.elapsed;
        this.recording = null;
        frame?.destroy();
        drawing?.destroy();
        return this.finish(session, effects.stop(), mic || system, duration);
    }

    // audio: whether the video has a sound track, so click sounds are mixed into it.
    async finish(session, clicks, audio, duration) {
        await session.stop();
        const {path} = session;
        let title = 'Recording saved', note = '';
        if (clicks.length && !GLib.find_program_in_path('ffmpeg')) {
            title = 'Recording saved without click sounds';
            note = 'Install ffmpeg to add click sounds to recordings.';
        } else if (clicks.length && this.cancellable.is_cancelled()) {
            title = 'Recording saved without click sounds';
            note = 'Light Capture was turned off before the click sounds were added.';
        } else if (clicks.length) {
            const mixer = this.helpers.track(Gio.Subprocess.new(['gjs', '-m', `${this.dir}/mix-clicks.js`],
                HELPER_FLAGS));
            mixer.send(JSON.stringify({path, mic: audio, clicks}));
            if (!await mixer.done) {
                title = 'Recording saved without click sounds';
                note = await mixer.error || 'ffmpeg could not add the click sounds.';
            }
        }
        if (!this.cancellable.is_cancelled())
            this.notifySaved(Gio.File.new_for_path(path), duration, title, note);
    }

    getSource() {
        if (!this.source) {
            this.source = new MessageTray.Source({title: 'Light Capture', iconName: 'media-record-symbolic'});
            this.source.connect('destroy', () => {
                this.source = null;
            });
            Main.messageTray.add(this.source);
        }
        return this.source;
    }

    // "Recording saved" with the length and size, and Play, Show in Files, Copy and Delete buttons.
    async notifySaved(file, duration, title, note) {
        let size = '';
        try {
            const info = await file.query_info_async('standard::size', Gio.FileQueryInfoFlags.NONE,
                GLib.PRIORITY_DEFAULT, null);
            size = GLib.format_size(info.get_size());
        } catch (error) {
            console.error(error);
        }
        if (this.cancellable.is_cancelled())
            return;
        const details = [file.get_basename(), duration ? formatDuration(duration) : '', size].filter(Boolean).join(' · ');
        const notification = new MessageTray.Notification({source: this.getSource(), title,
            body: note ? `${details}\n${note}` : details});
        const context = () => global.create_app_launch_context(0, -1);
        const leave = () => {
            Main.overview.hide();
            Main.panel.closeCalendar();
        };
        notification.addAction('Play', () => {
            leave();
            Gio.app_info_launch_default_for_uri(file.get_uri(), context());
        });
        notification.addAction('Show in Files', () => {
            leave();
            Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
                'org.freedesktop.FileManager1', 'ShowItems', new GLib.Variant('(ass)', [[file.get_uri()], '']),
                null, Gio.DBusCallFlags.NONE, -1, null, (connection, result) => {
                    try {
                        connection.call_finish(result);
                    } catch {
                        Gio.app_info_launch_default_for_uri(file.get_parent().get_uri(), context());
                    }
                });
        });
        notification.addAction('Copy', () => {
            const uri = new TextEncoder().encode(`${file.get_uri()}\r\n`);
            St.Clipboard.get_default().set_content(St.ClipboardType.CLIPBOARD, 'text/uri-list', new GLib.Bytes(uri));
            Main.notify('Video copied', 'Paste it into a chat, an email or a folder.');
        });
        notification.addAction('Delete', () => {
            file.trash_async(GLib.PRIORITY_DEFAULT, null, (source, result) => {
                try {
                    source.trash_finish(result);
                    Main.notify('Recording moved to the trash', `${file.get_basename()} can be restored from the trash in Files.`);
                } catch (error) {
                    Main.notifyError('Could not delete the recording', error.message);
                }
            });
        });
        notification.connect('activated', () => {
            leave();
            Gio.app_info_launch_default_for_uri(file.get_uri(), context());
        });
        this.getSource().addNotification(notification);
    }

    destroy() {
        this.cancellable.cancel();
        this.cancelCountdown?.();
        this.cancelCountdown = null;
        this.sourcePicker.close();
        this.targetPicker.close();
        this.helpers.stopAll();
        if (this.recording)
            this.stop().catch(error => console.error(error));
        this.source?.destroy();
        this.source = null;
    }
}
