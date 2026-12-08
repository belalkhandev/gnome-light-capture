#!/usr/bin/env -S gjs -m
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {exit, programArgs} from 'system';

const rate = 24000;
const [path, mode] = programArgs;

const input = GLib.IOChannel.unix_new(0);
const loop = new GLib.MainLoop(null, false);
const video = Gio.File.new_for_path(path);
const mp4 = path.endsWith('.mp4');
const id = GLib.uuid_string_random().slice(0, 8);
const track = video.get_parent().get_child(`.light-capture-${id}.pcm`);
const output = video.get_parent().get_child(`.light-capture-${id}.${mp4 ? 'mp4' : 'webm'}`);
let failure = null;

function writeTrack(clicks) {
    const tone = new Int16Array(480);
    for (let i = 0; i < tone.length; i++)
        tone[i] = Math.round(1700 * Math.sin(2 * Math.PI * 1250 * i / rate) * Math.exp(-i / 85));
    const bytes = new Uint8Array(tone.buffer);
    const stream = track.replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
    for (const timestamp of clicks) {
        stream.seek(2 * Math.round(timestamp * rate), GLib.SeekType.SET, null);
        stream.write_all(bytes, null);
    }
    stream.close(null);
}

function mix() {
    const filter = mode === 'mic'
        ? '[1:a]apad[clicks];[0:a][clicks]amix=inputs=2:duration=first:normalize=0[a]'
        : '[1:a]apad[a]';
    const ffmpeg = Gio.Subprocess.new(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', path,
        '-f', 's16le', '-ar', String(rate), '-ac', '1', '-i', track.get_path(),
        '-filter_complex', filter, '-map', '0:v:0', '-map', '[a]',
        '-c:v', 'copy', ...mp4 ? ['-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart'] : ['-c:a', 'libopus'],
        '-shortest', output.get_path()], Gio.SubprocessFlags.STDERR_PIPE);
    GLib.io_add_watch(input, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, () => {
        const [status, line] = input.read_line();
        if (line?.trim() === 'stop') {
            failure = 'Light Capture was turned off before the click sounds were added.';
            ffmpeg.force_exit();
            return GLib.SOURCE_REMOVE;
        }
        return status === GLib.IOStatus.NORMAL ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
    });
    ffmpeg.communicate_utf8_async(null, null, (proc, result) => {
        try {
            const [, , errors] = proc.communicate_utf8_finish(result);
            if (!proc.get_successful())
                failure ??= errors.trim().split('\n').pop() || 'ffmpeg could not add the click sounds.';
        } catch (error) {
            failure = error.message;
        }
        loop.quit();
    });
    loop.run();
}

try {
    const [, clicks] = input.read_line();
    writeTrack(JSON.parse(clicks));
    mix();
    if (!failure)
        output.move(video, Gio.FileCopyFlags.OVERWRITE, null, null);
} catch (error) {
    failure = error.message;
} finally {
    for (const file of [track, output]) {
        try {
            file.delete(null);
        } catch {
        }
    }
}

if (failure) {
    printerr(failure);
    exit(1);
}
