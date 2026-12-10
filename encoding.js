import Gst from 'gi://Gst?version=1.0';
import GLib from 'gi://GLib';

// Constant-quality settings per encoder: lower numbers keep more detail and make bigger files.
const QUALITY = {
    standard: {x264: 18, openh264: 20, vp8: 17},
    high: {x264: 14, openh264: 16, vp8: 10},
    best: {x264: 10, openh264: 12, vp8: 4},
};

// Our noise levels mapped to the WebRTC noise suppressor's levels.
const NOISE = {low: 'low', medium: 'high', high: 'very-high'};

export function available(...names) {
    return names.every(name => Gst.ElementFactory.find(name));
}

export function chooseFormat(quality = 'high', framerate = 30) {
    const q = QUALITY[quality] ?? QUALITY.high;
    const threads = GLib.get_num_processors();
    const aac = ['avenc_aac', 'fdkaacenc', 'voaacenc'].find(name => available(name)) ?? 'opusenc';
    const mp4 = 'mp4mux fragment-duration=500 fragment-mode=first-moov-then-finalise';
    if (available('x264enc', 'mp4mux')) {
        // A slower preset compresses better at the same quality; 60 fps keeps the fast one to keep up.
        const preset = quality === 'standard' || framerate > 30 ? 'superfast' : 'veryfast';
        return {
            extension: 'mp4',
            video: `x264enc speed-preset=${preset} tune=zerolatency pass=qual qp-min=0 quantizer=${q.x264}`,
            audio: aac,
            muxer: mp4,
        };
    }
    if (available('openh264enc', 'h264parse', 'mp4mux')) {
        return {
            extension: 'mp4',
            video: 'openh264enc deblocking=off background-detection=false complexity=low ' +
                `adaptive-quantization=false qp-max=${q.openh264} qp-min=${q.openh264} multi-thread=${threads} ` +
                'slice-mode=auto ! h264parse',
            audio: aac,
            muxer: mp4,
        };
    }
    return {
        extension: 'webm',
        video: `vp8enc cpu-used=16 max-quantizer=${q.vp8} deadline=1 keyframe-mode=disabled threads=${threads} ` +
            'static-threshold=1000 buffer-size=20000',
        audio: 'opusenc',
        muxer: 'webmmux',
    };
}

// Elements placed after the microphone source to reduce background noise, or '' when off or unavailable.
export function noiseFilter(level) {
    if (!NOISE[level] || !available('webrtcdsp'))
        return '';
    return 'audioconvert ! audioresample ! audio/x-raw,format=S16LE,rate=48000,channels=1 ' +
        `! webrtcdsp echo-cancel=false noise-suppression=true noise-suppression-level=${NOISE[level]} ` +
        'high-pass-filter=true gain-control=false ! ';
}

// Audio for the video: the microphone, the computer's sound (the default output's monitor), or both
// mixed. The microphone gets the noise filter and a volume element named micvol for muting.
// The valve named micgate is used to pause the sound together with the video.
export function audioChain({mic, system, noise}, encoder) {
    if (!mic && !system)
        return '';
    const raw = 'audio/x-raw,format=S16LE,rate=48000,channels=2';
    const micSource = `pulsesrc do-timestamp=true ! ${noiseFilter(noise)}audioconvert ! audioresample ` +
        `! volume name=micvol ! audioconvert ! ${raw} `;
    const systemSource = `pulsesrc device=@DEFAULT_MONITOR@ do-timestamp=true ! audioconvert ! audioresample ! ${raw} `;
    const output = `valve name=micgate ! audioconvert ! ${encoder} ! queue ! mux. `;
    if (mic && system)
        return `audiomixer name=amix ! ${output}${micSource}! queue ! amix. ${systemSource}! queue ! amix. `;
    return `${mic ? micSource : systemSource}! ${output}`;
}
