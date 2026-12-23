// SPDX-License-Identifier: AGPL-3.0-only
// Pure helpers for recording in the host's browser (no DOM access, so they can be unit tested in Node).
import { recordingExtension } from '../../../../shared/constants.ts';
import type { Rect } from '../../common/utils.ts';

// Best first: MP4 (H.264 Level 3.1+, which covers the 1280x720@30fps canvas) for wide playback support
// (Chrome 126+, Edge, Safari), with WebM as fallback for browsers that can't record MP4 (e.g. Firefox or older Chromium).
export const RECORDER_MIME_TYPES = Object.freeze([
    'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a.40.2',
    'video/mp4;codecs=avc1,opus',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=h264,opus',
    'video/webm',
]);

// The best format MediaRecorder can produce here (and the server accepts), or '' if none.
export function pickRecorderMimeType(isTypeSupported: (type: string) => unknown): string {
    return (
        RECORDER_MIME_TYPES.find((type) => {
            try {
                return Boolean(isTypeSupported(type)) && Boolean(recordingExtension(type));
            } catch {
                return false;
            }
        }) || ''
    );
}

// The browser APIs recording needs (the window, or a fake one).
export interface RecordingApis {
    MediaRecorder?: typeof MediaRecorder;
    HTMLCanvasElement?: { prototype?: { captureStream?: unknown } };
    AudioContext?: unknown;
    webkitAudioContext?: unknown;
}

// Whether this browser can record a meeting: canvas capture, Web Audio and a MediaRecorder format.
export function canRecordInBrowser(win: RecordingApis = globalThis): boolean {
    const Recorder = win.MediaRecorder;
    return Boolean(
        typeof Recorder === 'function' &&
        typeof Recorder.isTypeSupported === 'function' &&
        win.HTMLCanvasElement?.prototype?.captureStream &&
        (win.AudioContext || win.webkitAudioContext) &&
        pickRecorderMimeType((type) => Recorder.isTypeSupported(type)),
    );
}

const pad = (n: number): string => String(n).padStart(2, '0');

// "team-sync-2026-01-01-093000.mp4", in the host's local time.
export function recordingFileName(room: string, date: Date, mimeType: string): string {
    const ext = recordingExtension(mimeType) || 'webm';
    const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
    const time = `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
    return `${room || 'meeting'}-${day}-${time}.${ext}`;
}

const MAX_GRID = 25;
const ASPECT = 16 / 9;

const rect = (x: number, y: number, w: number, h: number): Rect => ({
    x: Math.round(x),
    y: Math.round(y),
    w: Math.round(w),
    h: Math.round(h),
});

// `count` 16:9 tiles as large as possible in `box`, rows centered (the last one too).
function grid(box: Rect, count: number, gap: number): Rect[] {
    if (!count) return [];
    let best: { cols: number; rows: number; w: number } | null = null;
    for (let cols = 1; cols <= count; cols++) {
        const rows = Math.ceil(count / cols);
        const w = Math.min((box.w - gap * (cols - 1)) / cols, ((box.h - gap * (rows - 1)) / rows) * ASPECT);
        if (w > 0 && (!best || w > best.w)) best = { cols, rows, w };
    }
    if (!best) return [];
    const { cols, rows, w } = best;
    const h = w / ASPECT;
    const top = box.y + (box.h - (rows * h + (rows - 1) * gap)) / 2;
    return Array.from({ length: count }, (_, i) => {
        const row = Math.floor(i / cols);
        const inRow = Math.min(cols, count - row * cols);
        const left = box.x + (box.w - (inRow * w + (inRow - 1) * gap)) / 2;
        return rect(left + (i % cols) * (w + gap), top + row * (h + gap), w, h);
    });
}

// Where everything goes on the recording (see recordingLayout).
export interface RecordingLayout {
    screens: Rect[];
    people: Rect[];
    // How many people don't fit (shown as a number in `more`).
    overflow: number;
    more: Rect | null;
}

export interface RecordingLayoutOptions {
    width: number;
    height: number;
    people: number;
    screens?: number;
    gap?: number;
}

// Splits the places into tiles for the first people and, when not everyone fits, a last place (`more`)
// that says how many more there are (`overflow`).
function assign(places: Rect[], people: number, screens: Rect[]): RecordingLayout {
    const shown = people > places.length ? places.length - 1 : people;
    return { screens, people: places.slice(0, shown), overflow: people - shown, more: places[shown] ?? null };
}

// Where everything goes on the recording: everyone in a grid or, while screens are shared, the screens large
// with everyone in a strip beside them.
export function recordingLayout({
    width,
    height,
    people,
    screens = 0,
    gap = 8,
}: RecordingLayoutOptions): RecordingLayout {
    const box: Rect = { x: gap, y: gap, w: width - 2 * gap, h: height - 2 * gap };
    if (!screens) return assign(grid(box, Math.min(people, MAX_GRID), gap), people, []);
    if (!people) return assign([], 0, grid(box, screens, gap));
    const stripW = Math.round(width * 0.2);
    const tileH = stripW / ASPECT;
    const places = Math.min(people, Math.max(1, Math.floor((box.h + gap) / (tileH + gap))));
    const top = box.y + (box.h - (places * tileH + (places - 1) * gap)) / 2;
    const stripX = box.x + box.w - stripW;
    const strip = Array.from({ length: places }, (_, i) => rect(stripX, top + i * (tileH + gap), stripW, tileH));
    const main: Rect = { x: box.x, y: box.y, w: box.w - stripW - gap, h: box.h };
    return assign(strip, people, grid(main, screens, gap));
}
