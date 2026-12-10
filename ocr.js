import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const NUMBER = /\+?\d[\d ().-]{5,}\d/g;
const DATE = /^(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|\d{1,2}[-./]\d{1,2}[-./]\d{2,4})$/;
const PADDING = 3;

export function hasTesseract() {
    return GLib.find_program_in_path('tesseract') !== null;
}

// Runs Tesseract on an area of a frozen screen picture, all on this computer.
// format 'txt' returns the text; 'tsv' returns one row per word with its box.
// Small screen text reads much better enlarged, so 1x screens are read at 2x.
export async function ocr(content, area, scale, format = 'txt', cancellable = null) {
    const geometry = [area.x, area.y, area.width, area.height].map(n => Math.round(n * scale));
    const stream = Gio.MemoryOutputStream.new_resizable();
    const pixbuf = await Shell.Screenshot.composite_to_stream(content.get_texture(), ...geometry, scale,
        null, 0, 0, 1, stream);
    stream.close(null);
    const zoom = scale < 2 ? 2 : 1;
    const image = zoom > 1
        ? pixbuf.scale_simple(pixbuf.width * zoom, pixbuf.height * zoom, GdkPixbuf.InterpType.BILINEAR)
        : pixbuf;
    const [, png] = image.save_to_bufferv('png', [], []);
    const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_tmp_dir(),
        `light-capture-${GLib.uuid_string_random()}.png`]));
    try {
        await file.replace_contents_bytes_async(new GLib.Bytes(png), null, false,
            Gio.FileCreateFlags.PRIVATE, cancellable);
        const args = ['tesseract', file.get_path(), 'stdout'];
        if (format === 'tsv')
            args.push('tsv');
        const proc = Gio.Subprocess.new(args, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        const [stdout, stderr] = await proc.communicate_utf8_async(null, cancellable);
        if (!proc.get_successful())
            throw new Error(stderr.trim().split('\n').at(-1) || 'Tesseract could not read the area');
        return {text: stdout, factor: zoom * scale};
    } finally {
        file.delete_async(GLib.PRIORITY_DEFAULT, null, null);
    }
}

function luhn(digits) {
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
        let d = Number(digits[digits.length - 1 - i]);
        if (i % 2) {
            d *= 2;
            if (d > 9)
                d -= 9;
        }
        sum += d;
    }
    return sum % 10 === 0;
}

// What kind of private number a match is, or null for things like dates and short numbers.
function numberKind(text) {
    const digits = text.replace(/\D/g, '');
    if (DATE.test(text.trim()))
        return null;
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits))
        return 'card number';
    if (digits.length >= 7 && digits.length <= 15)
        return 'phone number';
    return null;
}

// Finds email addresses, phone numbers and card numbers in an area.
// Returns [{kind, rect}] with rects in stage coordinates, slightly padded.
export async function findPrivate(content, area, scale, cancellable = null) {
    const {text, factor} = await ocr(content, area, scale, 'tsv', cancellable);
    const lines = new Map();
    for (const row of text.split('\n').slice(1)) {
        const cols = row.split('\t');
        const word = cols[11]?.trim();
        if (cols[0] !== '5' || !word)
            continue;
        const key = cols.slice(1, 5).join('.');
        if (!lines.has(key))
            lines.set(key, []);
        lines.get(key).push({word, box: cols.slice(6, 10).map(Number)});
    }
    const found = [];
    for (const words of lines.values()) {
        let line = '';
        const spans = words.map(word => {
            if (line)
                line += ' ';
            const span = [line.length, line.length + word.word.length, word];
            line += word.word;
            return span;
        });
        const taken = [];
        const add = (start, end, kind) => {
            if (taken.some(([s, e]) => s < end && e > start))
                return;
            const hit = spans.filter(([s, e]) => s < end && e > start).map(([, , word]) => word.box);
            if (!hit.length)
                return;
            taken.push([start, end]);
            const left = Math.min(...hit.map(b => b[0])), top = Math.min(...hit.map(b => b[1]));
            const right = Math.max(...hit.map(b => b[0] + b[2])), bottom = Math.max(...hit.map(b => b[1] + b[3]));
            found.push({kind, rect: {
                x: Math.round(area.x + left / factor - PADDING),
                y: Math.round(area.y + top / factor - PADDING),
                width: Math.round((right - left) / factor + 2 * PADDING),
                height: Math.round((bottom - top) / factor + 2 * PADDING),
            }});
        };
        for (const match of line.matchAll(EMAIL))
            add(match.index, match.index + match[0].length, 'email address');
        for (const match of line.matchAll(NUMBER)) {
            const kind = numberKind(match[0]);
            if (kind)
                add(match.index, match.index + match[0].length, kind);
        }
    }
    return found;
}
