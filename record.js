#!/usr/bin/env -S gjs -m
import Gst from 'gi://Gst?version=1.0';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import {exit} from 'system';
import {RIPPLE_COLOR, RIPPLE_DURATION, RIPPLE_SIZE, rippleRadii} from './ripple.js';

const service = 'org.gnome.Mutter.ScreenCast';
const root = '/org/gnome/Mutter/ScreenCast';
const sessionInterface = `${service}.Session`;
const framerate = 30;
const rippleFrames = 36;

Gst.init(null);
const bus = Gio.DBus.session;
const loop = new GLib.MainLoop(null, false);
const input = GLib.IOChannel.unix_new(0);
const config = JSON.parse(input.read_line()[1]);
const isWindow = 'window' in config;
const format = chooseFormat();
const path = `${config.output}.${format.extension}`;
let crop = config.size;
let stream = null;
let session = null;
let pipeline = null;
let failure = null;
let wave = null;
let ripples = null;
let stopping = false;
let closed = false;
let ready = false;
let pausedAt = null;
let pausedTotal = 0;

function available(...names) {
    return names.every(name => Gst.ElementFactory.find(name));
}

function chooseFormat() {
    const threads = GLib.get_num_processors();
    const aac = ['avenc_aac', 'fdkaacenc', 'voaacenc'].find(name => available(name)) ?? 'opusenc';
    const mp4 = 'mp4mux fragment-duration=500 fragment-mode=first-moov-then-finalise';
    if (available('x264enc', 'mp4mux')) {
        return {
            extension: 'mp4',
            video: 'x264enc speed-preset=superfast tune=zerolatency pass=qual quantizer=18',
            audio: aac,
            muxer: mp4,
        };
    }
    if (available('openh264enc', 'h264parse', 'mp4mux')) {
        return {
            extension: 'mp4',
            video: 'openh264enc deblocking=off background-detection=false complexity=low ' +
                `adaptive-quantization=false qp-max=20 qp-min=20 multi-thread=${threads} slice-mode=auto ! h264parse`,
            audio: aac,
            muxer: mp4,
        };
    }
    return {
        extension: 'webm',
        video: `vp8enc cpu-used=16 max-quantizer=17 deadline=1 keyframe-mode=disabled threads=${threads} ` +
            'static-threshold=1000 buffer-size=20000',
        audio: 'opusenc',
        muxer: 'webmmux',
    };
}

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

function ripple(progress) {
    const radii = rippleRadii(progress);
    const center = RIPPLE_SIZE / 2;
    const pixels = new Uint8Array(RIPPLE_SIZE * RIPPLE_SIZE * 4);
    for (let y = 0; y < RIPPLE_SIZE; y++) {
        for (let x = 0; x < RIPPLE_SIZE; x++) {
            const distance = Math.hypot(x + 0.5 - center, y + 0.5 - center);
            const coverage = Math.max(0, ...radii.map(radius => 1 - Math.abs(distance - radius)));
            pixels.set([...RIPPLE_COLOR, Math.round(255 * coverage * (1 - progress))], (y * RIPPLE_SIZE + x) * 4);
        }
    }
    return GdkPixbuf.Pixbuf.new_from_bytes(new GLib.Bytes(pixels), GdkPixbuf.Colorspace.RGB,
        true, 8, RIPPLE_SIZE, RIPPLE_SIZE, RIPPLE_SIZE * 4);
}

function onMessage(_bus, message) {
    if (message.type === Gst.MessageType.ERROR)
        finish(message.parse_error()[0].message);
    else if (message.type === Gst.MessageType.EOS)
        finish();
    else if (message.type === Gst.MessageType.STATE_CHANGED && message.src === pipeline &&
        message.parse_state_changed()[1] === Gst.State.PLAYING && !ready) {
        ready = true;
        print('ready');
    }
}

function frameSize() {
    if (!crop || !crop[0] || !crop[1])
        return stream;
    return [Math.min(crop[0], stream[0]), Math.min(crop[1], stream[1])];
}

function applyCrop() {
    const [width, height] = frameSize();
    const element = pipeline.get_by_name('crop');
    element.right = stream[0] - width;
    element.bottom = stream[1] - height;
}

function openGate() {
    const caps = pipeline.get_by_name('source').get_static_pad('src').get_current_caps();
    if (!caps || pausedAt !== null)
        return GLib.SOURCE_CONTINUE;
    const structure = caps.get_structure(0);
    stream = [structure.get_int('width')[1], structure.get_int('height')[1]];
    if (isWindow)
        applyCrop();
    const [width, height] = frameSize();
    pipeline.get_by_name('size').caps = Gst.Caps.from_string('video/x-raw,format=I420,pixel-aspect-ratio=1/1,' +
        `width=${width - width % 2},height=${height - height % 2}`);
    pipeline.get_by_name('gate').drop = false;
    return GLib.SOURCE_REMOVE;
}

function startStream(_connection, _sender, _path, _iface, _signal, parameters) {
    try {
        const [node] = parameters.deepUnpack();
        const window = isWindow
            ? '! videocrop name=crop ! videoconvert ! gdkpixbufoverlay name=wave positioning-mode=pixels-absolute alpha=0 '
            : '';
        const keepalive = isWindow ? Math.round(1000 / framerate) : 1000;
        const video = `pipewiresrc name=source path=${node} do-timestamp=true keepalive-time=${keepalive} resend-last=true ` +
            `! video/x-raw,max-framerate=${framerate}/1 ! valve name=gate drop=true ${window}! videoconvert ` +
            '! videoscale ! capsfilter name=size caps=video/x-raw,format=I420,pixel-aspect-ratio=1/1 ' +
            `! queue ! ${format.video} ! queue ! mux. `;
        const audio = config.mic
            ? 'pulsesrc do-timestamp=true ! audioconvert ! audioresample ! valve name=micgate ' +
              `! ${format.audio} ! queue ! mux. `
            : '';
        pipeline = Gst.parse_launch(`${video}${audio}${format.muxer} name=mux ! filesink name=file`);
        pipeline.use_clock(Gst.SystemClock.obtain());
        pipeline.get_by_name('file').location = path;
        if (isWindow) {
            ripples = Array.from({length: rippleFrames + 1}, (_, frame) => ripple(frame / rippleFrames));
            pipeline.get_by_name('wave').pixbuf = ripples[rippleFrames];
        }
        const pipelineBus = pipeline.get_bus();
        pipelineBus.add_signal_watch();
        pipelineBus.connect('message', onMessage);
        if (pipeline.set_state(Gst.State.PLAYING) === Gst.StateChangeReturn.FAILURE)
            finish('Could not start the capture pipeline.');
        else
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, openGate);
    } catch (error) {
        finish(error.message);
    }
}

function gates() {
    return ['gate', 'micgate'].map(name => pipeline.get_by_name(name)).filter(gate => gate);
}

function pause() {
    if (pausedAt !== null)
        return;
    pausedAt = GLib.get_monotonic_time();
    for (const gate of gates())
        gate.drop = true;
}

function resume() {
    if (pausedAt === null)
        return;
    pausedTotal += (GLib.get_monotonic_time() - pausedAt) * 1000;
    pausedAt = null;
    for (const gate of gates()) {
        gate.get_static_pad('src').set_offset(-pausedTotal);
        if (gate.name === 'micgate' || stream)
            gate.drop = false;
    }
}

function drawWave() {
    if (!wave)
        return GLib.SOURCE_REMOVE;
    const progress = Math.min(1, (now() - wave.started) * 1000 / RIPPLE_DURATION);
    const [width, height] = frameSize();
    const overlay = pipeline.get_by_name('wave');
    overlay.pixbuf = ripples[Math.round(progress * rippleFrames)];
    overlay.offset_x = Math.round(wave.x * width - RIPPLE_SIZE / 2);
    overlay.offset_y = Math.round(wave.y * height - RIPPLE_SIZE / 2);
    overlay.alpha = progress < 1 ? 1 : 0;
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
            resume();
            pipeline.send_event(Gst.Event.new_eos());
            GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 8, () => {
                finish('Recording did not finish saving.');
                return GLib.SOURCE_REMOVE;
            });
        } else {
            finish('Recording was cancelled before it started.');
        }
        return GLib.SOURCE_REMOVE;
    }
    if (command === 'pause' || command === 'resume') {
        if (command === 'pause')
            pause();
        else
            resume();
        return GLib.SOURCE_CONTINUE;
    }
    if (!isWindow)
        return GLib.SOURCE_CONTINUE;
    const [name, ...values] = command.split(/\s+/);
    if (name === 'size') {
        crop = values.map(Number);
        if (stream)
            applyCrop();
    } else if (stream) {
        const [x, y] = [name, ...values].map(Number);
        const idle = !wave;
        wave = {x, y, started: now()};
        if (idle)
            GLib.timeout_add(GLib.PRIORITY_DEFAULT, 16, drawWave);
    }
    return GLib.SOURCE_CONTINUE;
}

function onSessionClosed() {
    closed = true;
    if (pipeline && !stopping)
        pipeline.send_event(Gst.Event.new_eos());
    else if (!pipeline)
        finish(isWindow ? 'Window closed.' : 'Screen capture closed.');
}

function record() {
    const options = {
        'cursor-mode': new GLib.Variant('u', config.cursor ? 1 : 0),
        'is-recording': new GLib.Variant('b', true),
    };
    if (isWindow) {
        options['window-id'] = new GLib.Variant('t', config.window);
        return call(session, sessionInterface, 'RecordWindow', new GLib.Variant('(a{sv})', [options]));
    }
    const [x, y, width, height] = config.area;
    return call(session, sessionInterface, 'RecordArea',
        new GLib.Variant('(iiiia{sv})', [x, y, width, height, options]));
}

print(path);
try {
    GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
    [session] = call(root, service, 'CreateSession', new GLib.Variant('(a{sv})', [{}]));
    const [streamPath] = record();
    bus.signal_subscribe(service, `${service}.Stream`, 'PipeWireStreamAdded', streamPath, null,
        Gio.DBusSignalFlags.NONE, startStream);
    bus.signal_subscribe(service, sessionInterface, 'Closed', session, null,
        Gio.DBusSignalFlags.NONE, onSessionClosed);
    GLib.io_add_watch(input, GLib.PRIORITY_DEFAULT, GLib.IOCondition.IN | GLib.IOCondition.HUP, onCommand);
    call(session, sessionInterface, 'Start');
    GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
        if (!ready)
            finish('Screen capture timed out.');
        return GLib.SOURCE_REMOVE;
    });
    loop.run();
} catch (error) {
    failure = error.message;
} finally {
    pipeline?.set_state(Gst.State.NULL);
    if (session && !closed)
        call(session, sessionInterface, 'Stop');
}

if (failure) {
    printerr(failure);
    exit(1);
}
