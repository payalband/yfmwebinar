// SPDX-License-Identifier: AGPL-3.0-only
import { locale, t } from '../common/i18n.ts';
import type {
    AttendanceReport,
    AuthStatus,
    AuthUser,
    ConnectionCheckInfo,
    CreateScheduledMeetingRequest,
    FeedbackRequest,
    HandResult,
    HostActionBody,
    HostActionName,
    HostActionResult,
    KnockStatus,
    RoomStatus,
    ScheduledMeeting,
    ScheduledMeetingList,
    TokenRequest,
    TokenResponse,
    WaitingList,
} from '../../../shared/api.ts';

export class ApiError extends Error {
    status?: number;
    // One of ERROR_CODES (shared/constants.ts), for the errors the app reacts to.
    code?: string;

    constructor(message: string, { status, code }: { status?: number; code?: string } = {}) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
    }
}

// The response's JSON as `T`, the server's side of the contract (shared/api.ts); an error response is thrown.
async function parseResponse<T>(res: Response): Promise<T> {
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok) {
        const body = typeof data === 'object' && data ? data : {};
        throw new ApiError(
            ('error' in body && typeof body.error === 'string' && body.error) ||
                t('errors:requestFailed', { status: res.status }),
            { status: res.status, code: 'code' in body && typeof body.code === 'string' ? body.code : undefined },
        );
    }
    // Trusted: the server answers with the contract's type (shared/api.ts).
    return data as T;
}

// The server answers with error messages in the UI language.
const languageHeader = () => ({ 'Accept-Language': locale() });

async function getJson<T>(url: string): Promise<T> {
    return parseResponse<T>(await fetch(url, { cache: 'no-store', headers: languageHeader() }));
}

async function postJson<T>(url: string, body: unknown, headers: Record<string, string> = {}): Promise<T> {
    const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...languageHeader(), ...headers },
        body: JSON.stringify(body),
    });
    return parseResponse<T>(res);
}

export const getAuthStatus = () => getJson<AuthStatus>('/api/auth');
export const signIn = (username: string, password: string) =>
    postJson<AuthUser>('/api/auth/login', { username, password });
export const signOut = () => postJson<AuthUser>('/api/auth/logout', {});
// Single sign-on is a page navigation (to the provider and back), not a fetch; `returnTo` is where it ends.
export const ssoSignInUrl = (returnTo: string) => `/api/auth/oidc/login?returnTo=${encodeURIComponent(returnTo)}`;
export const getScheduledMeetings = () => getJson<ScheduledMeetingList>('/api/scheduled-meetings');
export const createScheduledMeeting = (meeting: CreateScheduledMeetingRequest) =>
    postJson<ScheduledMeeting>('/api/scheduled-meetings', meeting);
export async function deleteScheduledMeeting(id: string): Promise<{ ok: true }> {
    const res = await fetch(`/api/scheduled-meetings/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: languageHeader(),
    });
    return parseResponse<{ ok: true }>(res);
}
export const getRoomStatus = (room: string) => getJson<RoomStatus>(`/api/rooms/${encodeURIComponent(room)}`);
// `{ url, token }` for the lobby's network check, in a throwaway room of its own.
export const getConnectionCheckToken = () => postJson<ConnectionCheckInfo>('/api/connection-check', {});

// `waitingRoom` turns the waiting room on, `webinar` turns webinar mode on, `moderation` sets the moderation
// settings and `e2ee` makes it end-to-end encrypted if this starts a new meeting (never the key itself). With the waiting room on, guests get `{ waiting: true, knock }` instead of
// a token and wait with pollKnock().
export function requestToken({
    name,
    room,
    password,
    hostKey,
    identity,
    waitingRoom,
    webinar,
    moderation,
    e2ee,
}: TokenRequest): Promise<TokenResponse> {
    return postJson<TokenResponse>('/api/token', {
        name,
        room,
        ...(password ? { password } : {}),
        ...(hostKey ? { hostKey } : {}),
        ...(identity ? { identity } : {}),
        ...(waitingRoom ? { waitingRoom: true } : {}),
        ...(webinar ? { webinar: true } : {}),
        ...(moderation ? { moderation } : {}),
        ...(e2ee ? { e2ee: true } : {}),
    });
}

export const pollKnock = (knock: string) => postJson<KnockStatus>('/api/knock', { knock });
export const cancelKnock = (knock: string) => postJson<{ ok: true }>('/api/knock/cancel', { knock });

// For a page that is unloading. A beacon is the most reliable way to get a request out then; its string
// body is sent as text/plain, which /api/knock/cancel accepts.
export function cancelKnockOnUnload(knock: string): void {
    const body = JSON.stringify({ knock });
    if (navigator.sendBeacon?.('/api/knock/cancel', body)) return;
    fetch('/api/knock/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        keepalive: true,
    }).catch(() => {});
}

export function hostAction<A extends HostActionName>(
    token: string,
    action: A,
    body: HostActionBody<A>,
): Promise<HostActionResult<A>> {
    return postJson<HostActionResult<A>>(`/api/host/${action}`, body, { Authorization: `Bearer ${token}` });
}

// The only host GET: who is in the waiting room.
export async function hostGet(token: string, action: 'waiting'): Promise<WaitingList> {
    const res = await fetch(`/api/host/${action}`, {
        cache: 'no-store',
        headers: { ...languageHeader(), Authorization: `Bearer ${token}` },
    });
    return parseResponse<WaitingList>(res);
}

export function setHand(token: string, raised: boolean): Promise<HandResult> {
    return postJson<HandResult>('/api/hand', { raised }, { Authorization: `Bearer ${token}` });
}

// With the token of the meeting you're in or just left (it stays valid after leaving).
export async function getAttendance(token: string): Promise<AttendanceReport> {
    const res = await fetch('/api/attendance', {
        cache: 'no-store',
        headers: { ...languageHeader(), Authorization: `Bearer ${token}` },
    });
    return parseResponse<AttendanceReport>(res);
}

// With the token of the meeting just left (it stays valid after leaving).
export function sendFeedback(token: string, feedback: FeedbackRequest): Promise<{ ok: true }> {
    return postJson<{ ok: true }>('/api/feedback', feedback, { Authorization: `Bearer ${token}` });
}
