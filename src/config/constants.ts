// SPDX-License-Identifier: AGPL-3.0-only
// The values settings may take, shared by the configuration and the code that uses it.

export const RECORDING_LAYOUTS: readonly string[] = [
    'grid',
    'speaker',
    'single-speaker',
    'grid-light',
    'speaker-light',
];
// 720p uses about half the CPU of 1080p; audio-only is very cheap (no video encoding).
export const RECORDING_QUALITIES: readonly string[] = ['720p', '1080p', 'audio'];
export const STREAMING_QUALITIES: readonly string[] = ['720p', '1080p'];

export const LOG_LEVELS: readonly string[] = ['debug', 'info', 'warn', 'error', 'silent'];
export const LOG_FORMATS: readonly string[] = ['json', 'pretty'];

// Without WEBHOOK_EVENTS, every event but the participant ones, which can be many in a big meeting: ask for them.
export const DEFAULT_WEBHOOK_EVENTS: readonly string[] = [
    'room.started',
    'room.ended',
    'recording.finished',
    'stream.finished',
    'meeting.feedback',
];
export const WEBHOOK_EVENTS: readonly string[] = [...DEFAULT_WEBHOOK_EVENTS, 'participant.joined', 'participant.left'];

export const SCALING_MODES: readonly string[] = ['standalone', 'distributed'];
export const UPLOAD_STAGINGS: readonly string[] = ['auto', 'disk', 's3'];

export const HOST_USERNAME_RE = /^[\w.@-]{1,64}$/;

// Where the single sign-on provider sends the host back to (routes/auth.ts); OIDC_REDIRECT_URL must end with it.
export const OIDC_CALLBACK_PATH = '/api/auth/oidc/callback';
