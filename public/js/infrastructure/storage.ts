// SPDX-License-Identifier: AGPL-3.0-only
// All persisted client preferences live behind this module (localStorage keys are prefixed).
import type { JoinInfo } from '../../../shared/api.ts';
import type { ClientRecordingMode } from '../../../shared/constants.ts';
import type { RoomMeta } from '../../../shared/room-meta.ts';
import type { CameraReception } from './livekit/index.ts';

const PREFIX = 'mirotalk-lk';
const key = (...parts: string[]) => [PREFIX, ...parts].join(':');

export type Layout = 'grid' | 'speaker';
export type Theme = 'light' | 'dark' | '';

export interface MediaPrefs {
    micOn: boolean;
    camOn: boolean;
}

// How the host last recorded: on the server (egress) or in their browser, and the browser's mode.
export interface RecordingChoice {
    method?: 'server' | 'client';
    mode?: ClientRecordingMode;
}

// Where the host last streamed live: the platform, and the URL for a custom server. Never the stream key.
export interface LiveChoice {
    platform?: string;
    url?: string;
}

function read(k: string): string | null {
    try {
        return localStorage.getItem(k);
    } catch {
        return null;
    }
}

function write(k: string, value: string | boolean | null | undefined): void {
    try {
        if (value === null || value === undefined || value === '') localStorage.removeItem(k);
        else localStorage.setItem(k, String(value));
    } catch {
        /* storage unavailable (private mode / quota) */
    }
}

// A JSON value this module stored itself, or `fallback` (none, or unreadable).
function readJson<T>(k: string, fallback: T): T {
    try {
        // Written by this module only (see the setters below).
        return (JSON.parse(read(k) || 'null') as T | null) || fallback;
    } catch {
        return fallback;
    }
}

export const getName = (): string => read(key('name')) || '';
export const setName = (name: string): void => write(key('name'), name);

export const getMediaPrefs = (): MediaPrefs => ({
    micOn: read(key('mic')) !== 'false',
    camOn: read(key('cam')) !== 'false',
});
export function setMediaPrefs({ micOn, camOn }: MediaPrefs): void {
    write(key('mic'), micOn);
    write(key('cam'), camOn);
}

export const getDevice = (kind: MediaDeviceKind): string => read(key('device', kind)) || '';
export const setDevice = (kind: MediaDeviceKind, deviceId: string): void => write(key('device', kind), deviceId);

export const getBackground = (): string => read(key('effect', 'background')) || 'none';
export const setBackground = (id: string): void => write(key('effect', 'background'), id === 'none' ? '' : id);
export const getDenoise = (): boolean => read(key('effect', 'denoise')) !== 'false';
export const setDenoise = (on: boolean): void => write(key('effect', 'denoise'), on ? '' : 'false');

export const getLayout = (): Layout => (read(key('layout')) === 'speaker' ? 'speaker' : 'grid');
export const setLayout = (layout: Layout): void => write(key('layout'), layout === 'speaker' ? 'speaker' : '');

export const getSoundsOn = (): boolean => read(key('sounds')) === 'true';
export const setSoundsOn = (on: boolean): void => write(key('sounds'), on ? 'true' : '');

// Data saver: how you receive other people's cameras ('high' or 'low'; never 'off', so cameras stay visible even
// on slow connections), and whether you hide your own video from yourself.
export function getCameraReception(): CameraReception {
    const reception = read(key('data-saver', 'video'));
    if (reception === 'off') write(key('data-saver', 'video'), '');
    return reception === 'low' ? 'low' : 'high';
}
export const setCameraReception = (reception: CameraReception): void =>
    write(key('data-saver', 'video'), reception === 'low' ? 'low' : '');
export const getSelfViewHidden = (): boolean => read(key('data-saver', 'self-view')) === 'hidden';
export const setSelfViewHidden = (hidden: boolean): void =>
    write(key('data-saver', 'self-view'), hidden ? 'hidden' : '');

// 'light' or 'dark' once picked with the theme button; empty uses the light default.
// js/theme-init.ts reads the same key before the page renders.
export function getTheme(): Theme {
    const theme = read(key('theme'));
    return theme === 'light' || theme === 'dark' ? theme : '';
}
export const setTheme = (theme: Theme): void => write(key('theme'), theme);

// Whether you see live captions while they're on in a meeting.
export const getCaptionsShown = (): boolean => read(key('captions')) !== 'false';
export const setCaptionsShown = (on: boolean): void => write(key('captions'), on ? '' : 'false');

// The host's last waiting room choice, applied to the next meeting they start.
export const getWaitingRoom = (): boolean => read(key('waiting-room')) === 'true';
export const setWaitingRoom = (on: boolean): void => write(key('waiting-room'), on ? 'true' : '');

// The host's last webinar mode choice, applied to the next meeting they start.
export const getWebinar = (): boolean => read(key('webinar')) === 'true';
export const setWebinar = (on: boolean): void => write(key('webinar'), on ? 'true' : '');

// The host's last moderation settings ({ [MODERATION_KEYS]: true } for those on), applied to the next meeting
// they start.
export const getModeration = (): RoomMeta['mod'] | undefined =>
    readJson<RoomMeta['mod'] | undefined>(key('moderation'), undefined);
export const setModeration = (settings: RoomMeta['mod'] | undefined): void =>
    write(key('moderation'), settings ? JSON.stringify(settings) : '');

// The host's last recording choice: { method: 'server' | 'client', mode: CLIENT_RECORDING_MODES }.
export const getRecordingChoice = (): RecordingChoice => readJson<RecordingChoice>(key('recording'), {});
export const setRecordingChoice = (choice: RecordingChoice): void => write(key('recording'), JSON.stringify(choice));

// Where you last streamed live: { platform, url } (the URL only for a custom server). Never the stream key.
export const getLiveChoice = (): LiveChoice => readJson<LiveChoice>(key('live'), {});
export const setLiveChoice = (choice: LiveChoice): void => write(key('live'), JSON.stringify(choice));

export const getHostKey = (room: string): string => read(key('host', room)) || '';
export const setHostKey = (room: string, hostKey: string): void => write(key('host', room), hostKey);

// Your private notes for a room (sanitized HTML). They stay in this browser and are never sent anywhere.
export const getNotes = (room: string): string => read(key('notes', room)) || '';
export const setNotes = (room: string, html: string): void => write(key('notes', room), html);

// Per browser tab (sessionStorage survives a refresh but isn't shared with other tabs): the identity of
// this tab's last session in a room, so the host can resume it, and anyone joining again before their last
// session connected isn't refused as a duplicate name.
export function getSessionIdentity(room: string): string {
    try {
        return sessionStorage.getItem(key('identity', room)) || '';
    } catch {
        return '';
    }
}
export function setSessionIdentity(room: string, identity: string): void {
    try {
        sessionStorage.setItem(key('identity', room), identity);
    } catch {
        /* storage unavailable */
    }
}

export type ActiveMeeting = Pick<
    JoinInfo,
    | 'url'
    | 'token'
    | 'room'
    | 'title'
    | 'isHost'
    | 'recording'
    | 'clientRecording'
    | 'recordingUploads'
    | 'streaming'
    | 'captions'
    | 'whiteboard'
    | 'feedback'
    | 'attendance'
> & { e2eeKey?: string | null };

// Per browser tab: the active meeting's join info so a page refresh (F5 / pull-to-refresh) rejoins automatically
// with the same token instead of dropping back to the lobby or hitting "name taken". Cleared on manual leave.
export function getActiveMeeting(): ActiveMeeting | null {
    try {
        const raw = sessionStorage.getItem(key('active-meeting'));
        if (!raw) return null;
        // Written only by setActiveMeeting below.
        const parsed = JSON.parse(raw) as Partial<ActiveMeeting> | null;
        if (!parsed || typeof parsed.url !== 'string' || typeof parsed.token !== 'string' || !parsed.room) {
            return null;
        }
        return parsed as ActiveMeeting;
    } catch {
        return null;
    }
}
export function setActiveMeeting(info: ActiveMeeting): void {
    try {
        sessionStorage.setItem(key('active-meeting'), JSON.stringify(info));
    } catch {
        /* storage unavailable */
    }
}
export function clearActiveMeeting(): void {
    try {
        sessionStorage.removeItem(key('active-meeting'));
    } catch {
        /* storage unavailable */
    }
}

// Per browser tab: an end-to-end encryption key kept while single sign-on leaves the page (the link's fragment
// can't go along: it would be sent to the provider's page). Read back once, on return. Never sent anywhere.
export function keepE2eeKey(room: string, encryptionKey: string): void {
    try {
        sessionStorage.setItem(key('e2ee', room), encryptionKey);
    } catch {
        /* storage unavailable */
    }
}
export function takeE2eeKey(room: string): string {
    try {
        const kept = sessionStorage.getItem(key('e2ee', room)) || '';
        sessionStorage.removeItem(key('e2ee', room));
        return kept;
    } catch {
        return '';
    }
}
