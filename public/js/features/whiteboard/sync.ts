// SPDX-License-Identifier: AGPL-3.0-only
// The whiteboard's messages (see public/js/features/whiteboard/whiteboard.ts): what's sent, and the checks everything that arrives
// passes before it reaches Excalidraw. No DOM access (unit tested in Node).
//   { type: 'elements', elements }  changed elements (deleted ones too, marked isDeleted)
//   { type: 'scene', elements, files }  the whole board, sent to someone who asked for it
//   { type: 'file', file }  an image on the board: { id, mimeType, dataURL, created }
//   { type: 'pointer', x, y, tool, button }  where someone's pointer is on the board
//   { type: 'request' }  asks the receiver for the whole board
import { isOneOf } from '../../../../shared/constants.ts';

// The shapes people can draw. Embedded web pages and iframes are left out: they'd load other sites.
export const ELEMENT_TYPES = new Set([
    'rectangle',
    'diamond',
    'ellipse',
    'arrow',
    'line',
    'freedraw',
    'text',
    'image',
    'frame',
]);
export const FILE_TYPES = new Set([
    'image/png',
    'image/jpeg',
    'image/gif',
    'image/webp',
    'image/svg+xml',
    'image/avif',
    'image/bmp',
]);

// Data messages above this go as a text stream instead (LiveKit's data packets are limited to ~15 KiB).
export const MAX_DATA_BYTES = 14_000;
// What anyone can make others process: elements per message, points per line, characters per text or link,
// characters per image (a data: URL) and per text stream.
export const MAX_ELEMENTS = 20_000;
export const MAX_POINTS = 20_000;
export const MAX_TEXT = 20_000;
export const MAX_FILE_CHARS = 8 * 1024 * 1024;
export const MAX_STREAM_CHARS = 48 * 1024 * 1024;
const MAX_ID = 128;
const MAX_LINK = 2048;

const POINTER_TOOLS = ['pointer', 'laser'] as const;
export type PointerTool = (typeof POINTER_TOOLS)[number];

// An Excalidraw element as sent: what isValidElement checks, plus Excalidraw's other properties as they are
// (restoreElements fills in and repairs the rest).
export interface BoardElement {
    id: string;
    type: string;
    version: number;
    versionNonce: number;
    isDeleted: boolean;
    x: number;
    y: number;
    width: number;
    height: number;
    points?: [number, number][];
    text?: string | null;
    originalText?: string | null;
    link?: string | null;
    index?: string | null;
    fileId?: string | null;
    [property: string]: unknown;
}

// An image on the board (a data: URL).
export interface BoardFile {
    id: string;
    mimeType: string;
    dataURL: string;
    created: number;
}

export interface PointerMessage {
    type: 'pointer';
    x: number;
    y: number;
    tool: PointerTool;
    button: 'up' | 'down';
}

export interface SceneMessage {
    type: 'scene';
    elements: BoardElement[];
    files: BoardFile[];
}

export type WhiteboardMessage =
    | { type: 'elements'; elements: BoardElement[] }
    | SceneMessage
    | { type: 'file'; file: BoardFile }
    | PointerMessage
    | { type: 'request' };

// Excalidraw's language codes for the app's languages.
const LANGUAGES: Partial<Record<string, string>> = {
    ar: 'ar-SA',
    bn: 'bn-BD',
    de: 'de-DE',
    en: 'en',
    es: 'es-ES',
    fr: 'fr-FR',
    hi: 'hi-IN',
    id: 'id-ID',
    it: 'it-IT',
    ja: 'ja-JP',
    ko: 'ko-KR',
    nl: 'nl-NL',
    pl: 'pl-PL',
    'pt-BR': 'pt-BR',
    ru: 'ru-RU',
    tr: 'tr-TR',
    uk: 'uk-UA',
    vi: 'vi-VN',
    'zh-Hans': 'zh-CN',
};

export const excalidrawLanguage = (locale: string): string => LANGUAGES[locale] || 'en';

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isInteger = (v: unknown): v is number => Number.isSafeInteger(v);
const isId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= MAX_ID;
const optionalString = (v: unknown, max: number): boolean =>
    v === undefined || v === null || (typeof v === 'string' && v.length <= max);
const isPoint = (p: unknown): boolean => Array.isArray(p) && p.length === 2 && isNumber(p[0]) && isNumber(p[1]);

// Enough to be safe to hand to Excalidraw, which fills in and repairs the rest (restoreElements).
export function isValidElement(el: unknown): el is BoardElement {
    return (
        isObject(el) &&
        isId(el.id) &&
        typeof el.type === 'string' &&
        ELEMENT_TYPES.has(el.type) &&
        isInteger(el.version) &&
        el.version > 0 &&
        isInteger(el.versionNonce) &&
        typeof el.isDeleted === 'boolean' &&
        [el.x, el.y, el.width, el.height].every(isNumber) &&
        (el.points === undefined ||
            (Array.isArray(el.points) && el.points.length <= MAX_POINTS && el.points.every(isPoint))) &&
        optionalString(el.text, MAX_TEXT) &&
        optionalString(el.originalText, MAX_TEXT) &&
        optionalString(el.link, MAX_LINK) &&
        optionalString(el.index, MAX_ID) &&
        (el.fileId === undefined || el.fileId === null || isId(el.fileId))
    );
}

export function isValidFile(file: unknown): file is Omit<BoardFile, 'created'> & { created?: unknown } {
    return (
        isObject(file) &&
        isId(file.id) &&
        typeof file.mimeType === 'string' &&
        FILE_TYPES.has(file.mimeType) &&
        typeof file.dataURL === 'string' &&
        file.dataURL.length <= MAX_FILE_CHARS &&
        file.dataURL.startsWith(`data:${file.mimeType};base64,`)
    );
}

const elementsOf = (list: unknown): BoardElement[] | null =>
    Array.isArray(list) && list.length <= MAX_ELEMENTS ? list.filter(isValidElement) : null;

const cleanFile = (file: Omit<BoardFile, 'created'> & { created?: unknown }): BoardFile => ({
    id: file.id,
    mimeType: file.mimeType,
    dataURL: file.dataURL,
    created: isNumber(file.created) ? file.created : Date.now(),
});

// A message as sent by another participant's app, or null if it isn't one.
export function parseWhiteboardMessage(raw: string): WhiteboardMessage | null {
    let msg: unknown;
    try {
        msg = JSON.parse(raw);
    } catch {
        return null;
    }
    if (!isObject(msg)) return null;
    switch (msg.type) {
        case 'elements': {
            const elements = elementsOf(msg.elements);
            return elements ? { type: 'elements', elements } : null;
        }
        case 'scene': {
            const elements = elementsOf(msg.elements);
            const files = Array.isArray(msg.files) ? msg.files.filter(isValidFile).map(cleanFile) : [];
            return elements ? { type: 'scene', elements, files } : null;
        }
        case 'file':
            return isValidFile(msg.file) ? { type: 'file', file: cleanFile(msg.file) } : null;
        case 'pointer':
            if (!isNumber(msg.x) || !isNumber(msg.y)) return null;
            return {
                type: 'pointer',
                x: msg.x,
                y: msg.y,
                tool: isOneOf(POINTER_TOOLS, msg.tool) ? msg.tool : 'pointer',
                button: msg.button === 'down' ? 'down' : 'up',
            };
        case 'request':
            return { type: 'request' };
        default:
            return null;
    }
}

// Whether an element (yours) is shared with the others.
export const isSyncable = (el: { type?: unknown } | null | undefined): boolean =>
    typeof el?.type === 'string' && ELEMENT_TYPES.has(el.type);

// What the version tracking reads of an element.
interface Versioned {
    id: string;
    version: number;
}

// The versions of the elements everyone already has (sent by you or received), so only what changed is sent and
// nothing received is echoed back.
export function createVersionTracker() {
    const versions = new Map<string, number>();
    return {
        // Notes elements as known to everyone.
        note(elements: readonly Versioned[]): void {
            for (const el of elements) {
                if (el.version > (versions.get(el.id) ?? 0)) versions.set(el.id, el.version);
            }
        },
        // The syncable elements newer than what everyone has, noted as sent.
        changed<T extends Versioned & { type?: unknown }>(elements: readonly T[]): T[] {
            const changed = elements.filter((el) => isSyncable(el) && el.version > (versions.get(el.id) ?? 0));
            this.note(changed);
            return changed;
        },
        clear(): void {
            versions.clear();
        },
    };
}

// The newest version of each element, for lists that may hold the same element more than once.
export function newestById<T extends Versioned>(elements: readonly T[]): T[] {
    const newest = new Map<string, T>();
    for (const el of elements) {
        if (el.version > (newest.get(el.id)?.version ?? 0)) newest.set(el.id, el);
    }
    return [...newest.values()];
}

// The ids of the images still on the board.
export function imageFileIds(elements: readonly Pick<BoardElement, 'type' | 'isDeleted' | 'fileId'>[]): Set<string> {
    const ids = new Set<string>();
    for (const el of elements) if (el.type === 'image' && !el.isDeleted && el.fileId) ids.add(el.fileId);
    return ids;
}

// What sceneSources reads of a participant.
interface SceneSource {
    identity: string;
    isAgent?: boolean;
    joinedAt?: Date;
}

// Who to ask for the board: the people (not agents) who may draw on it first, then whoever has been in the
// meeting longest, who's most likely to have all of it.
export function sceneSources<P extends SceneSource>(
    participants: readonly P[],
    mayDraw: (p: P) => boolean = () => true,
): string[] {
    const joined = (p: P): number => p.joinedAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
    return participants
        .filter((p) => !p.isAgent)
        .sort((a, b) => Number(mayDraw(b)) - Number(mayDraw(a)) || joined(a) - joined(b))
        .map((p) => p.identity);
}

export const byteLength = (text: string): number => new TextEncoder().encode(text).length;

// Counts failures in a row: `onStreak()` is called once when there have been `threshold` of them, and not again
// until something succeeds, so a lasting problem is reported once rather than on every attempt.
export function createFailureStreak({ threshold, onStreak }: { threshold: number; onStreak(): void }) {
    let count = 0;
    return {
        failed() {
            count += 1;
            if (count === threshold) onStreak();
        },
        succeeded() {
            count = 0;
        },
        reset() {
            count = 0;
        },
    };
}

// Getting the whole board when you open it: `sources()` (see sceneSources) are asked one at a time with
// `ask(identity)`, each given `timeoutMs` to answer. Someone whose board is empty may have joined after it was
// drawn, so the next one is asked then too. `present()` lists who's still in the meeting.
export function createSceneRequests({
    sources,
    present,
    ask,
    timeoutMs,
}: {
    sources(): string[];
    present(): string[];
    ask(identity: string): unknown;
    timeoutMs: number;
}) {
    let queue: string[] = [];
    let awaiting: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let synced = false;

    function next(): void {
        clearTimeout(timer);
        const here = new Set(present());
        queue = queue.filter((id) => here.has(id));
        awaiting = queue.shift() || null;
        if (!awaiting) {
            synced = true;
            return;
        }
        ask(awaiting);
        timer = setTimeout(next, timeoutMs);
    }

    return {
        start() {
            if (synced || awaiting) return;
            queue = sources();
            next();
        },
        // A board from `identity`: only the one asked for counts. `apply()` takes it in; `found` says whether there
        // was anything on it.
        received(identity: string, found: boolean, apply: () => void): void {
            if (identity !== awaiting) return;
            clearTimeout(timer);
            awaiting = null;
            apply();
            if (found) synced = true;
            else next();
        },
        // Someone left: if we were waiting for them, the next person is asked.
        left(identity: string): void {
            if (awaiting === identity) next();
        },
        reset() {
            clearTimeout(timer);
            queue = [];
            awaiting = null;
            synced = false;
        },
    };
}
