// SPDX-License-Identifier: AGPL-3.0-only
// Parsing what arrives over LiveKit data: host messages from the server, captions from the captions agent and
// screen share annotations from other participants. Anything malformed is dropped (null).
import { HOST_TOPIC } from '../../../../shared/constants.ts';
import { decodeJson } from '../../../../shared/protocol.ts';
import type { HostMessage } from '../../../../shared/protocol.ts';

// A caption from the captions agent: `id` names the utterance, whose text is updated until `final`.
export interface Caption {
    identity: string;
    id: string;
    text: string;
    final: boolean;
}

// 'p' moves the sender's pointer, 'd' adds points to their stroke `id` and 'x' hides their pointer.
export type AnnotationKind = 'p' | 'd' | 'x';

// An annotation on someone's screen share (`screen` is the sharer's identity); `points` is a flat [x, y, ...] list,
// as fractions (0–1) of the shared video.
export interface Annotation {
    screen: string;
    kind: AnnotationKind;
    id: number;
    points: number[];
}

const isAnnotationKind = (value: unknown): value is AnnotationKind => value === 'p' || value === 'd' || value === 'x';

// A message on HOST_TOPIC ({ type, ... }), or null. Only the server sends these: LiveKit reports no `participant`
// for them, so anything a participant sends on that topic is ignored.
export function parseHostMessage(
    payload: Uint8Array,
    participant: unknown,
    topic: string | undefined,
): HostMessage | null {
    if (topic !== HOST_TOPIC || participant) return null;
    const msg = decodeJson(payload);
    // From the server (see above), which only sends HostMessages; its type routes it.
    return typeof msg === 'object' && msg !== null && 'type' in msg && typeof msg.type === 'string'
        ? (msg as HostMessage)
        : null;
}

// The fields of a parsed message (untrusted JSON), or none when it isn't an object.
const fieldsOf = (value: unknown): Partial<Record<string, unknown>> =>
    typeof value === 'object' && value !== null ? value : {};

// Match TEXT_MAX in agent/main.py so downloads retain every character sent by the captioner.
export const CAPTION_MAX = 1000;

// A caption from the captions agent: { identity, id, text, final } (`id` names the utterance, whose text is
// updated until `final`), or null when malformed. Overlong text keeps its end, the words just spoken.
export function parseCaption(raw: string): Caption | null {
    try {
        const { identity, id, text, final } = fieldsOf(JSON.parse(raw) as unknown);
        if (typeof identity !== 'string' || typeof id !== 'string' || typeof text !== 'string') return null;
        if (!identity || !id) return null;
        const clean = text.replace(/\s+/g, ' ').trim();
        if (!clean) return null;
        const characters = Array.from(clean);
        return {
            identity,
            id,
            text: characters.length > CAPTION_MAX ? `…${characters.slice(-CAPTION_MAX).join('')}` : clean,
            final: final === true,
        };
    } catch {
        return null;
    }
}

// The most points one annotation message may carry.
export const ANNOTATION_MAX_POINTS = 64;

// An annotation on someone's screen share: { screen, kind, id, points }, or null when malformed.
// `screen` is the sharer's identity; kind 'p' moves the sender's pointer, 'd' adds points to their stroke `id`
// and 'x' hides their pointer. `points` is a flat [x, y, ...] list, as fractions (0–1) of the shared video.
export function parseAnnotation(raw: string): Annotation | null {
    try {
        const { s: screen, k: kind, id, p } = fieldsOf(JSON.parse(raw) as unknown);
        if (typeof screen !== 'string' || !screen || !isAnnotationKind(kind)) return null;
        if (kind === 'x') return { screen, kind, id: 0, points: [] };
        const strokeId = typeof id === 'number' && Number.isSafeInteger(id) && id >= 0 ? id : null;
        if (kind === 'd' && strokeId === null) return null;
        const max = kind === 'p' ? 2 : ANNOTATION_MAX_POINTS * 2;
        if (!Array.isArray(p) || p.length < 2 || p.length > max || p.length % 2) return null;
        if (!p.every((v): v is number => Number.isFinite(v))) return null;
        return {
            screen,
            kind,
            id: kind === 'd' ? (strokeId ?? 0) : 0,
            points: p.map((v) => Math.min(1, Math.max(0, v))),
        };
    } catch {
        return null;
    }
}
