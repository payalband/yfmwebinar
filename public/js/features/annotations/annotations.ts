// SPDX-License-Identifier: AGPL-3.0-only
// Drawing on a screen share: turn on the pen on a screen share tile, then point at it or draw freehand.
// Everyone (the sharer too) sees each person's pointer with their name and their strokes in their colour; strokes
// fade a few seconds after they're drawn and nothing is kept. Sent as LiveKit data on ANNOTATION_TOPIC, with
// positions as fractions of the shared video, so they land on the same spot whatever the size of each tile.
// With the annotateHostsOnly setting, only hosts and co-hosts get the pen and everyone's app ignores the others.
import { ANNOTATION_TOPIC } from '../../../../shared/constants.ts';
import { canAnnotate } from '../../../../shared/room-meta.ts';
import { child, els, setPressed } from '../../common/dom.ts';
import { setI18n } from '../../common/i18n.ts';
import { onModerationChanged } from '../moderation/index.ts';
import { state } from '../../core/state.ts';
import { extendTiles } from '../tiles/index.ts';
import {
    ANNOTATION_MAX_POINTS,
    colorFor,
    createRateLimiter,
    displayName,
    isAttendee,
    parseAnnotation,
    roleOf,
    videoContentRect,
} from '../../common/utils.ts';
import { onDataMessage } from '../../core/messages.ts';
import type { DataMessageArgs } from '../../core/messages.ts';
import { publishData } from '../../infrastructure/livekit/index.ts';

// A stroke stays HOLD_MS after its last point, then fades out over FADE_MS.
const HOLD_MS = 3000;
const FADE_MS = 1000;
// A pointer that stops moving fades out after this.
const POINTER_MS = 2500;
// Points are sent in batches, at most one message per SEND_MS.
const SEND_MS = 50;
// At most RATE_MAX messages per sender per RATE_WINDOW_MS are shown, so nobody can flood the screen.
const RATE_MAX = 60;
const RATE_WINDOW_MS = 1000;
// Per person and screen share: the strokes shown at once, and the points in one stroke.
const MAX_STROKES = 50;
const MAX_STROKE_COORDS = 8000;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// A stroke on a screen share: `points` is a flat [x, y, ...] list, as fractions of the shared video.
interface Stroke {
    identity: string;
    color: string;
    points: number[];
    at: number;
}

interface Pointer {
    x: number;
    y: number;
    at: number;
    color: string;
    name: string;
}

// A screen share tile that can be drawn on. Strokes are keyed by strokeKey(), pointers by identity.
interface Board {
    el: HTMLElement;
    video: HTMLVideoElement;
    canvas: HTMLCanvasElement;
    button: HTMLButtonElement;
    strokes: Map<string, Stroke>;
    pointers: Map<string, Pointer>;
}

// Your stroke in progress.
interface LocalStroke {
    id: number;
    identity: string;
    key: string;
    pointerId: number;
}

// What is sent on ANNOTATION_TOPIC (read back by parseAnnotation): `s` is the sharer's identity, `k` the kind.
type AnnotationMessage =
    { s: string; k: 'd'; id: number; p: number[] } | { s: string; k: 'p'; p: number[] } | { s: string; k: 'x' };

// A position on the shared video, as fractions.
type Point = [x: number, y: number];

// What the annotations hold for one meeting; leaving replaces it as a whole (see resetAnnotations).
interface AnnotationSession {
    // sharer identity -> its board
    boards: Map<string, Board>;
    // The screen share you're drawing on (its sharer's identity), or null.
    active: string | null;
    drawing: LocalStroke | null;
    nextStrokeId: number;
    // Not sent yet: points of your stroke and your pointer's latest position.
    outPoints: number[];
    outStrokeId: number;
    outPointer: Point | null;
    sendTimer: number;
    raf: number;
    rafView: Window | null;
}

const newSession = (): AnnotationSession => ({
    boards: new Map(),
    active: null,
    drawing: null,
    nextStrokeId: 0,
    outPoints: [],
    outStrokeId: 0,
    outPointer: null,
    sendTimer: 0,
    raf: 0,
    rafView: null,
});

let ann = newSession();
const rate = createRateLimiter(RATE_MAX, RATE_WINDOW_MS);

const allowed = (): boolean => canAnnotate(state.moderation, state.role, state.attendee);
const round = (v: number): number => Math.round(v * 1e4) / 1e4;
const fade = (age: number, hold: number, length: number): number =>
    age < hold ? 1 : Math.max(0, 1 - (age - hold) / length);

async function send(message: AnnotationMessage, reliable: boolean): Promise<void> {
    try {
        if (state.room) {
            await publishData(state.room, encoder.encode(JSON.stringify(message)), {
                reliable,
                topic: ANNOTATION_TOPIC,
            });
        }
    } catch {
        // Best effort: a lost pointer move isn't worth an error.
    }
}

function flush(): void {
    clearTimeout(ann.sendTimer);
    ann.sendTimer = 0;
    if (!ann.active) return;
    if (ann.outPoints.length) void send({ s: ann.active, k: 'd', id: ann.outStrokeId, p: ann.outPoints }, true);
    else if (ann.outPointer) void send({ s: ann.active, k: 'p', p: ann.outPointer }, false);
    ann.outPoints = [];
    ann.outPointer = null;
}

function queueSend(): void {
    if (ann.outPoints.length >= ANNOTATION_MAX_POINTS * 2) flush();
    else if (!ann.sendTimer) ann.sendTimer = setTimeout(flush, SEND_MS);
}

// The stage moves to the picture-in-picture window while it's open, so frames are requested from its window.
function scheduleRender(): void {
    const view = els.stage.ownerDocument.defaultView || window;
    if (ann.raf && ann.rafView === view) return;
    if (ann.raf) ann.rafView?.cancelAnimationFrame(ann.raf);
    ann.rafView = view;
    ann.raf = view.requestAnimationFrame(render);
}

function render(): void {
    ann.raf = 0;
    const now = performance.now();
    let busy = false;
    for (const board of ann.boards.values()) busy = drawBoard(board, now) || busy;
    if (busy) scheduleRender();
}

// Draws one screen share's strokes and pointers; false once there's nothing left to show.
function drawBoard(board: Board, now: number): boolean {
    const { canvas, video, strokes, pointers } = board;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    const dpr = canvas.ownerDocument.defaultView?.devicePixelRatio || 1;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const r = videoContentRect(w, h, video.videoWidth, video.videoHeight);
    const at = (x: number, y: number): Point => [r.x + x * r.w, r.y + y * r.h];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.min(6, Math.max(2.5, r.w / 250));
    for (const [key, stroke] of strokes) {
        // Your own stroke doesn't fade while you're still drawing it.
        const alpha = key === ann.drawing?.key ? 1 : fade(now - stroke.at, HOLD_MS, FADE_MS);
        if (alpha <= 0) {
            strokes.delete(key);
            continue;
        }
        const { points } = stroke;
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = stroke.color;
        ctx.beginPath();
        ctx.moveTo(...at(points[0], points[1]));
        // A single point (a tap) still shows as a dot.
        if (points.length === 2) ctx.lineTo(...at(points[0] + 1e-4, points[1]));
        for (let i = 2; i < points.length; i += 2) ctx.lineTo(...at(points[i], points[i + 1]));
        ctx.stroke();
    }

    ctx.font = '600 12px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    // Names start at the pill's left edge, in right-to-left languages too.
    ctx.textAlign = 'left';
    for (const [identity, pointer] of pointers) {
        const alpha = fade(now - pointer.at, POINTER_MS - 500, 500);
        if (alpha <= 0) {
            pointers.delete(identity);
            continue;
        }
        const [x, y] = at(pointer.x, pointer.y);
        ctx.globalAlpha = alpha;
        ctx.fillStyle = pointer.color;
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        // The name in a pill below the pointer, kept inside the tile.
        const textW = ctx.measureText(pointer.name).width;
        const pillW = textW + 12;
        const px = Math.min(Math.max(0, x + 8), Math.max(0, w - pillW));
        const py = Math.min(y + 10, h - 20);
        ctx.beginPath();
        ctx.roundRect(px, py, pillW, 20, 10);
        ctx.fill();
        ctx.fillStyle = '#fff';
        ctx.fillText(pointer.name, px + 6, py + 10);
    }
    ctx.globalAlpha = 1;
    return strokes.size > 0 || pointers.size > 0;
}

const strokeKey = (identity: string, id: number): string => `${identity}:${id}`;

function addStrokePoints(board: Board, identity: string, id: number, points: number[], now: number): void {
    const key = strokeKey(identity, id);
    let stroke = board.strokes.get(key);
    if (!stroke) {
        stroke = { identity, color: colorFor(identity), points: [], at: now };
        board.strokes.set(key, stroke);
        // Too many strokes from one person: their oldest go first.
        const theirs = [...board.strokes].filter(([, s]) => s.identity === identity);
        theirs.slice(0, Math.max(0, theirs.length - MAX_STROKES)).forEach(([k]) => board.strokes.delete(k));
    }
    if (stroke.points.length + points.length <= MAX_STROKE_COORDS) stroke.points.push(...points);
    stroke.at = now;
}

function onAnnotationMessage(...[payload, participant, , topic]: DataMessageArgs): void {
    if (topic !== ANNOTATION_TOPIC || !participant) return;
    const message = parseAnnotation(decoder.decode(payload));
    if (!message) return;
    const board = ann.boards.get(message.screen);
    const canDraw = canAnnotate(state.moderation, roleOf(participant), isAttendee(participant));
    if (!board || !canDraw || !rate.allow(participant.identity)) return;
    const { identity } = participant;
    const { kind, id, points } = message;
    if (kind === 'x') {
        board.pointers.delete(identity);
    } else {
        const now = performance.now();
        const n = points.length;
        const pointer = { x: points[n - 2], y: points[n - 1], at: now };
        board.pointers.set(identity, { ...pointer, color: colorFor(identity), name: displayName(participant) });
        if (kind === 'd') addStrokePoints(board, identity, id, points, now);
    }
    scheduleRender();
}

// Where a pointer event is on the shared video, as fractions; null outside it unless `clamp`.
function videoPoint(board: Board, e: PointerEvent, clamp: boolean): Point | null {
    const box = board.canvas.getBoundingClientRect();
    const r = videoContentRect(box.width, box.height, board.video.videoWidth, board.video.videoHeight);
    const x = (e.clientX - box.left - r.x) / r.w;
    const y = (e.clientY - box.top - r.y) / r.h;
    if (!clamp && (x < 0 || x > 1 || y < 0 || y > 1)) return null;
    return [round(Math.min(1, Math.max(0, x))), round(Math.min(1, Math.max(0, y)))];
}

function drawLocal(board: Board, stroke: LocalStroke, points: number[]): void {
    addStrokePoints(board, stroke.identity, stroke.id, points, performance.now());
    ann.outPoints.push(...points);
    ann.outStrokeId = stroke.id;
    queueSend();
    scheduleRender();
}

function endStroke(): void {
    if (!ann.drawing) return;
    ann.drawing = null;
    flush();
}

function setActive(identity: string | null): void {
    if (ann.active === identity) return;
    if (ann.active) {
        endStroke();
        flush();
        void send({ s: ann.active, k: 'x' }, true);
    }
    ann.active = identity;
    ann.boards.forEach((board, id) => {
        const on = id === identity;
        board.el.classList.toggle('annotating', on);
        setPressed(board.button, on, 'active');
        const label = on ? 'room:tile.stopAnnotating' : 'room:tile.annotate';
        setI18n(board.button, `[title]${label};[aria-label]${label}`);
    });
}

function wireBoard(board: Board, identity: string): void {
    const { canvas, button, el } = board;
    button.addEventListener('click', () => setActive(ann.active === identity ? null : identity));
    el.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && ann.active === identity) setActive(null);
    });
    canvas.addEventListener('pointerdown', (e) => {
        if (ann.active !== identity || !e.isPrimary || e.button !== 0) return;
        const point = videoPoint(board, e, false);
        if (!point) return;
        e.preventDefault();
        canvas.setPointerCapture(e.pointerId);
        // Whatever is waiting belongs to the previous stroke.
        flush();
        const me = state.room?.localParticipant.identity || '';
        const id = ann.nextStrokeId++;
        ann.drawing = { id, identity: me, key: strokeKey(me, id), pointerId: e.pointerId };
        drawLocal(board, ann.drawing, point);
    });
    canvas.addEventListener('pointermove', (e) => {
        if (ann.active !== identity) return;
        if (ann.drawing?.pointerId === e.pointerId) {
            const events = e.getCoalescedEvents?.() || [];
            drawLocal(
                board,
                ann.drawing,
                (events.length ? events : [e]).flatMap((ev) => videoPoint(board, ev, true) ?? []),
            );
        } else if (!ann.drawing && e.pointerType !== 'touch') {
            ann.outPointer = videoPoint(board, e, false);
            if (ann.outPointer) queueSend();
        }
    });
    canvas.addEventListener('pointerup', endStroke);
    canvas.addEventListener('pointercancel', endStroke);
    canvas.addEventListener('pointerleave', () => {
        if (ann.active !== identity || ann.drawing) return;
        ann.outPointer = null;
        void send({ s: identity, k: 'x' }, true);
    });
}

// A screen share tile appeared: `el` is its tile, with the canvas and the pen button.
function attachAnnotations(identity: string, el: HTMLElement): void {
    const board: Board = {
        el,
        video: child<HTMLVideoElement>(el, 'video'),
        canvas: child<HTMLCanvasElement>(el, '.annotations'),
        button: child<HTMLButtonElement>(el, '.annotate-btn'),
        strokes: new Map(),
        pointers: new Map(),
    };
    board.button.hidden = !allowed();
    ann.boards.set(identity, board);
    wireBoard(board, identity);
}

function detachAnnotations(identity: string): void {
    if (ann.active === identity) setActive(null);
    ann.boards.delete(identity);
}

// Your role or the room's settings changed: the pen shows only while you may draw.
export function syncAnnotations(): void {
    const can = allowed();
    ann.boards.forEach((board) => (board.button.hidden = !can));
    if (!can) setActive(null);
}

export function initAnnotations(): void {
    onDataMessage(ANNOTATION_TOPIC, onAnnotationMessage);
    onModerationChanged(syncAnnotations);
    // Screen shares can be drawn on; camera tiles have no canvas or pen.
    extendTiles('annotations', {
        onTileCreated: (tile) => {
            if (tile.type === 'screen') return attachAnnotations(tile.identity, tile.el);
            child(tile.el, '.annotations').remove();
            child(tile.el, '.annotate-btn').remove();
        },
        onTileRemoved: (tile) => tile.type === 'screen' && detachAnnotations(tile.identity),
        onTilesCleared: resetAnnotations,
    });
}

function resetAnnotations(): void {
    setActive(null);
    clearTimeout(ann.sendTimer);
    if (ann.raf) ann.rafView?.cancelAnimationFrame(ann.raf);
    ann = newSession();
    rate.clear();
}
