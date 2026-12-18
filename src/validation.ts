// SPDX-License-Identifier: AGPL-3.0-only
import {
    CLIENT_RECORDING_MODES,
    NAME_MAX,
    PASSWORD_MAX,
    PASSWORD_MIN,
    ROOM_NAME_MAX,
    isValidPassword,
    isValidRoomName,
    isOneOf,
    recordingExtension,
} from '../shared/constants.ts';
import type { ClientRecordingMode } from '../shared/constants.ts';
import { MODERATION_KEYS, SPOTLIGHT_TYPES, storedModeration } from '../shared/room-meta.ts';
import type { ModerationKey, RoomMeta, Spotlight } from '../shared/room-meta.ts';
import { HttpError } from './errors.ts';
import { fieldsOf } from './util.ts';

// What POST /api/token asks for, checked.
export interface TokenRequestFields {
    room: string;
    name: string;
    password: string;
    hostKey: string;
    identity: string;
    waitingRoom: boolean;
    webinar: boolean;
    moderation: RoomMeta['mod'] | undefined;
    e2ee: boolean;
}

// Where to stream live (see parseStreamTarget).
export interface StreamTarget {
    url: string;
    host: string;
}

export interface ClientRecordingStart {
    mode: ClientRecordingMode;
    mimeType: string;
}

export function sanitizeName(value: unknown): string {
    if (typeof value !== 'string') return '';
    return value
        .replace(/[\u0000-\u001f\u007f<>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, NAME_MAX);
}

export const isValidRoom = isValidRoomName;

const optionalString = (value: unknown): string => (typeof value === 'string' ? value : '');

export function parseTokenRequest(input: unknown = {}): TokenRequestFields {
    const body = fieldsOf(input);
    const room = optionalString(body.room).trim();
    const name = sanitizeName(body.name);
    const password = optionalString(body.password);
    const hostKey = optionalString(body.hostKey);
    // The identity of this browser tab's previous session, if any (only honored for the host).
    const identity = optionalString(body.identity).slice(0, 128);
    // Only used when this request starts a new meeting.
    const waitingRoom = body.waitingRoom === true;
    const webinar = body.webinar === true;
    const moderation = storedModeration(fieldsOf(body.moderation));
    const e2ee = body.e2ee === true;

    if (!isValidRoom(room)) throw new HttpError(400, 'roomNameInvalid', { values: { max: ROOM_NAME_MAX } });
    if (!name) throw new HttpError(400, 'nameRequired', { values: { max: NAME_MAX } });
    if (password.length > PASSWORD_MAX) {
        throw new HttpError(400, 'passwordTooLong', { values: { max: PASSWORD_MAX } });
    }
    return { room, name, password, hostKey, identity, waitingRoom, webinar, moderation, e2ee };
}

// The body's boolean `field`.
export function parseBoolean(body: unknown, field: string): boolean {
    const value = fieldsOf(body)[field];
    if (typeof value !== 'boolean') throw new HttpError(400, 'mustBeBoolean', { values: { field } });
    return value;
}

// The moderation settings to change: { [MODERATION_KEYS]: boolean }, at least one.
export function parseModerationChanges(input: unknown = {}): Partial<Record<ModerationKey, boolean>> {
    const body = fieldsOf(input);
    const changes: Partial<Record<ModerationKey, boolean>> = {};
    for (const key of MODERATION_KEYS) {
        if (key in body) changes[key] = parseBoolean(body, key);
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'invalidRequest');
    return changes;
}

// Individual participant media permissions: { mic?, camera?, screen? }, at least one boolean.
export function parseMediaPermissions(input: unknown = {}): { mic?: boolean; camera?: boolean; screen?: boolean } {
    const body = fieldsOf(input);
    const changes: { mic?: boolean; camera?: boolean; screen?: boolean } = {};
    for (const key of ['mic', 'camera', 'screen'] as const) {
        if (key in body) changes[key] = parseBoolean(body, key);
    }
    if (!Object.keys(changes).length) throw new HttpError(400, 'invalidRequest');
    return changes;
}

// `allowEmpty` permits "" (used to remove a room password).
export function assertPassword(password: unknown, { allowEmpty = false } = {}): asserts password is string {
    if (typeof password === 'string' && ((allowEmpty && password === '') || isValidPassword(password))) return;
    throw new HttpError(400, 'passwordLength', { values: { min: PASSWORD_MIN, max: PASSWORD_MAX } });
}

export function parseIdentity(value: unknown): string {
    if (typeof value !== 'string' || !value || value.length > 128) throw new HttpError(400, 'invalidParticipant');
    return value;
}

// The participant a host action is for (the body's `identity`): anyone but the caller.
export function parseTargetIdentity(body: unknown, callerIdentity: string): string {
    const identity = parseIdentity(fieldsOf(body).identity);
    if (identity === callerIdentity) throw new HttpError(400, 'notYourself');
    return identity;
}

// The spotlight for everyone: { identity, type: SPOTLIGHT_TYPES (default 'camera') }, or null (`identity: null`)
// to clear it.
export function parseSpotlight(input: unknown = {}): Spotlight | null {
    const body = fieldsOf(input);
    if (body.identity === null) return null;
    const identity = parseIdentity(body.identity);
    const type = body.type ?? 'camera';
    if (!isOneOf(SPOTLIGHT_TYPES, type)) throw new HttpError(400, 'invalidRequest');
    return { identity, type };
}

// Waiting room request ids (host) and keys (guest). `message` is an error message key.
export function parseRequestId(value: unknown, message = 'invalidRequest'): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new HttpError(400, message);
    return value;
}

export function parseLogin(input: unknown = {}): { username: string; password: string } {
    const body = fieldsOf(input);
    const username = optionalString(body.username).trim();
    const password = optionalString(body.password);
    if (!username || !password || username.length > 64 || password.length > 256) {
        throw new HttpError(400, 'credentialsRequired');
    }
    return { username, password };
}

const STREAM_URL_MAX = 1024;
const STREAM_KEY_MAX = 512;

// Where to stream live: `url` is the platform's RTMP(S) server URL and `key` the stream key, added as the URL's
// last part (or `url` alone, with the key in it). Returns { url, host }: `host` as a resolver reads it
// ("2130706433" is 127.0.0.1), for streaming.checkHost.
export function parseStreamTarget(input: unknown = {}): StreamTarget {
    const body = fieldsOf(input);
    const server = optionalString(body.url).trim();
    const key = optionalString(body.key).trim();
    if (key.length > STREAM_KEY_MAX || /[\s\u0000-\u001f\u007f]/.test(key))
        throw new HttpError(400, 'streamKeyInvalid');
    const url = key ? `${server.replace(/\/+$/, '')}/${key}` : server;
    const parsed = url.length <= STREAM_URL_MAX && !/[\s\u0000-\u001f\u007f]/.test(url) ? URL.parse(url) : null;
    const valid =
        parsed &&
        /^rtmps?:$/.test(parsed.protocol) &&
        parsed.pathname.length > 1 &&
        !parsed.username &&
        !parsed.password &&
        !parsed.hash;
    const host = valid ? URL.parse(url.replace(/^rtmps?:/i, 'http:'))?.hostname : '';
    if (!host) throw new HttpError(400, 'streamUrlInvalid');
    return { url, host: host.replace(/^\[|\]$/g, '') };
}

// Starting an in-browser recording: { mode: CLIENT_RECORDING_MODES, mimeType: the MediaRecorder format }.
// Modes that upload need uploads to be enabled (CLIENT_RECORDING_UPLOADS).
export function parseClientRecordingStart(input: unknown = {}, { uploads = false } = {}): ClientRecordingStart {
    const body = fieldsOf(input);
    const mode = body.mode ?? 'local';
    if (!isOneOf(CLIENT_RECORDING_MODES, mode)) throw new HttpError(400, 'invalidRequest');
    if (mode !== 'local' && !uploads) throw new HttpError(503, 'recordingUploadsDisabled');
    const mimeType = optionalString(body.mimeType).slice(0, 100);
    if (!recordingExtension(mimeType)) throw new HttpError(400, 'recordingFormatUnsupported');
    return { mode, mimeType };
}

const SCHEDULE_TITLE_MAX = 200;
const SCHEDULE_TZ_MAX = 100;
const SCHEDULE_DURATION_MIN = 5;
const SCHEDULE_DURATION_MAX = 24 * 60;
const DEFAULT_SCHEDULE_TZ = 'Asia/Kolkata';

export function parseScheduledMeeting(input: unknown = {}) {
    const body = fieldsOf(input);
    const room = optionalString(body.room).trim();
    const title = optionalString(body.title)
        .replace(/[\u0000-\u001f\u007f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, SCHEDULE_TITLE_MAX);
    const startAt = typeof body.startAt === 'number' ? body.startAt : Number.NaN;
    // 0 means unlimited duration.
    const durationMinutes = body.durationMinutes === undefined ? 0 : body.durationMinutes;
    const timeZone = (optionalString(body.timeZone).trim() || DEFAULT_SCHEDULE_TZ).slice(0, SCHEDULE_TZ_MAX);
    const locked = body.locked === true;

    const validDuration =
        typeof durationMinutes === 'number' &&
        Number.isInteger(durationMinutes) &&
        (durationMinutes === 0 ||
            (durationMinutes >= SCHEDULE_DURATION_MIN && durationMinutes <= SCHEDULE_DURATION_MAX));

    if (!isValidRoom(room)) throw new HttpError(400, 'roomNameInvalid', { values: { max: ROOM_NAME_MAX } });
    if (!title || !Number.isFinite(startAt) || startAt <= 0 || !validDuration || !timeZone) {
        throw new HttpError(400, 'invalidRequest');
    }
    return { room, title, startAt, durationMinutes, timeZone, locked };
}

export function parseScheduledMeetingId(value: unknown): string {
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
        throw new HttpError(400, 'invalidRequest');
    }
    return value;
}
