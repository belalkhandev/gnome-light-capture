#!/usr/bin/env -S gjs -m
import Gst from 'gi://Gst?version=1.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {exit, programArgs} from 'system';

const service = 'org.gnome.Mutter.ScreenCast';
const root = '/org/gnome/Mutter/ScreenCast';
const sessionInterface = `${service}.Session`;
const [windowId, path, cursor, mic] = programArgs;

Gst.init(null);
const bus = Gio.DBus.session;
const loop = new GLib.MainLoop(null, false);
const input = GLib.IOChannel.unix_new(0);
let session = null;
let pipeline = null;
let failure = null;
let wave = null;
let stopping = false;

function call(objectPath, iface, method, args = null) {
    return bus.call_sync(service, objectPath, iface, method, args, null,
        Gio.DBusCallFlags.NONE, 10000, null).deepUnpack();
}

function finish(error = null) {
    failure = error;
    loop.quit();
}

function now() {
    return GLib.get_monotonic_time() / 1000000;
}

function ring() {
    const pixels = new Uint8Array(64 * 64 * 4);
    for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
            const radius = Math.hypot(x - 31.5, y - 31.5);
            const alpha = Math.max(0, Math.min(1, radius - 27, 32 - radius));
            pixels.set([255, 189, 72, Math.round(255 * alpha)], (y * 64 + x) * 4);
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels), GdkPixbuf.Colorspace.RGB,
        true, 8, 64, 64, 256);
}

function onMessage(_bus, message) {
    if (message.type === Gst.MessageType.ERROR)
        finish(message.parse_error()[0].message);
    else if (message.type === Gst.MessageType.EOS)
        finish();
    else if (message.type === Gst.MessageType.STATE_CHANGED && message.src === pipeline &&
        message.parse_state_changed()[1] === Gst.State.PLAYING)
        print('ready');
}

function startStream(_connection, _sender, _path, _iface, _signal, parameters) {
    try {
        const [node] = parameters.deepUnpack();
        const video = `pipewiresrc path=${node} do-timestamp=true keepalive-time=200 resend-last=true ` +
            '! videoconvert ! gdkpixbufoverlay name=wave positioning-mode=pixels-absolute alpha=0 ' +
            '! videoconvert ! queue ! vp8enc deadline=1 cpu-used=8 ! queue ! mux.video_0 ';
        const audio = mic === '1'
            ? 'pulsesrc do-timestamp=true ! audioconvert ! audioresample ! opusenc ! queue ! mux.audio_0 '
            : '';
        pipeline = Gst.parse_launch(`${video}${audio}webmmux name=mux ! filesink name=file`);
        pipeline.get_by_name('file').location = path;
        pipeline.get_by_name('wave').pixbuf = ring();
        const pipelineBus = pipeline.get_bus();
        pipelineBus.add_signal_watch();
        pipelineBus.connect('message', onMessage);
        if (pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE)
            finish('Could not start the window capture pipeline.');
    } catch (error) {
        finish(error.message);
    }
}

function drawWave() {
    if (!wave)
        return GLib.SOURCE_REMOVE;
    const progress = Math.min(1, (now() - wave.started) / 0.35);
    const size = Math.floor(34 + 38 * progress);
    const overlay = pipeline.get_by_name('wave');
    overlay.overlay_width = size;
    overlay.overlay_height = size;
    overlay.relative_x = wave.x;
    overlay.relative_y = wave.y;
    overlay.offset_x = Math.floor(-size / 2);
    overlay.offset_y = Math.floor(-size / 2);
    overlay.alpha = 1 - progress;
    if (progress >= 1) {
        wave = null;
        return GLib.SOURCE_REMOVE;
    }
    return GLib.SOURCE_CONTINUE;
}

function onCommand() {
    const [, line] = input.read_line();
    const command = line?.trim() ?? '';
    if (!command || command === 'stop') {
        stopping = true;
        if (pipeline) {
            pipeline.send_event(Gst.Event.new_eos());
            GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
                finish('Window recording did not finish saving.');
                return GLib.SOURCE_REMOVE;
            });
        } else {
            finish('Window selection closed before recording started.');
        }
        return GLib.SOURCE_REMOVE;
    }
    if (pipeline) {
        const [x, y] = command.split(/\s+/).map(Number);
        const idle = !wave;
        wave = {x, y, started: now()};
        if (idle)
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, drawWave);
    }
    return GLib.SOURCE_CONTINUE;
}

function onSessionClosed() {
    if (pipeline && !stopping)
        pipeline.send_event(Gst.Event.new_eos());
    else if (!pipeline)
        finish('Window closed.');
}

try {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    [session] = call(root, service, 'CreateSession', new GLib.Variant('(a{sv})', [{}]));
    const options = {
        'window-id': new GLib.Variant('t', Number(windowId)),
        'cursor-mode': new GLib.Variant('u', Number(cursor)),
        'is-recording': new GLib.Variant('b', true),
    };
    const [stream] = call(session, sessionInterface, 'RecordWindow', new GLib.Variant('(a{sv})', [options]));
    bus.signal_subscribe(service, `${service}.Stream`, 'PipeWireStreamAdded', stream, null,
        Gio.DBusSignalFlags.NONE, startStream);
    bus.signal_subscribe(service, sessionInterface, 'Closed', session, null,
        Gio.DBusSignalFlags.NONE, onSessionClosed);
    GLib.io_add_watch(input, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, onCommand);
    call(session, sessionInterface, 'Start');
    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
        if (!pipeline || pipeline.get_state(0)[1] !== Gst.State.PLAYING)
            finish('Window capture timed out.');
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
} catch (error) {
    failure = error.message;
} finally {
    pipeline?.set_state(Gst.State.NULL);
    if (session) {
        try {
            call(session, sessionInterface, 'Stop');
        } catch {
        }
    }
}

if (failure) {
    printerr(failure);
    exit(1);
}
