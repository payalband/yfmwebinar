// SPDX-License-Identifier: AGPL-3.0-only
import { ERROR_CODES, NAME_MAX, PASSWORD_MAX, ROOM_NAME_MAX, isValidRoomName } from '../../../../shared/constants.ts';
import { cancelKnock, cancelKnockOnUnload, getRoomStatus, pollKnock, requestToken } from '../../infrastructure/api.ts';
import { auth, onAuthChanged } from '../auth/index.ts';
import { e2eeJoinProblem, e2eeKey } from '../e2ee/index.ts';
import { els, hasHomePage, setPressed, showError } from '../../common/dom.ts';
import { unlockEffectsAudio } from '../media/index.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { openInvite } from '../invite/index.ts';
import { initLobbyScreen, stopPreview, stopPreviewMic } from '../media/index.ts';
import { launchOptions } from './launch.ts';
import { initScheduledMeetings, refreshScheduledMeetings } from './scheduled.ts';
import { startPreview, startPreviewMic, switchPreviewCamera } from '../media/index.ts';
import { cleanupRoom, connect } from '../meeting/index.ts';
import { setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf, fireAndForget, joinErrorMessage, randomRoom, sleep } from '../../common/utils.ts';
import type { JoinInfo, TokenRequest, TokenResponse } from '../../../../shared/api.ts';

const PASSWORD_ERRORS = new Set<unknown>([ERROR_CODES.PASSWORD_REQUIRED, ERROR_CODES.PASSWORD_INVALID]);
const WAIT_POLL_MS = 4000;
const KNOCK_POLL_MS = 2000;
const WAIT_TEXT = { host: 'lobby:wait.host', knock: 'lobby:wait.knock' };

// While a guest waits for the host (to start the meeting or let them in).
let waiting: AbortController | null = null;

function setJoining(joining: boolean) {
    els.joinBtn.disabled = joining;
    setI18n(els.joinBtn, joining ? 'lobby:joining' : 'lobby:join');
}

function setWaiting(controller: AbortController | null, text = WAIT_TEXT.host) {
    waiting = controller;
    els.joinWait.hidden = !controller;
    if (controller) {
        setI18n(els.joinWaitText, text);
        els.joinBtn.disabled = false;
        setI18n(els.joinBtn, 'common:cancel');
    }
}

// When host sign-in is enabled, guests can't start a meeting: wait (cheaply polling the room
// status) until the host has started it, or the user signs in as host or cancels.
async function requestTokenWhenStarted(params: TokenRequest): Promise<TokenResponse> {
    try {
        return await requestToken(params);
    } catch (err) {
        if (fieldOf(err, 'code') !== ERROR_CODES.MEETING_NOT_STARTED) throw err;
    }
    const controller = new AbortController();
    setWaiting(controller);
    try {
        for (;;) {
            await sleep(WAIT_POLL_MS, controller.signal);
            const { started } = await getRoomStatus(params.room).catch(() => ({ started: false }));
            controller.signal.throwIfAborted();
            if (!started && !auth.user) continue;
            try {
                const data = await requestToken(params);
                controller.signal.throwIfAborted();
                return data;
            } catch (err) {
                if (fieldOf(err, 'code') !== ERROR_CODES.MEETING_NOT_STARTED) throw err;
            }
        }
    } finally {
        setWaiting(null);
        setJoining(true);
    }
}

// With the waiting room on, a guest asks to join and waits until the host lets them in (resolves with
// the join response) or turns them away (throws). Cancelling or closing the page withdraws the request.
async function waitForAdmission(knock: string): Promise<JoinInfo> {
    const controller = new AbortController();
    setWaiting(controller, WAIT_TEXT.knock);
    const withdraw = () => cancelKnockOnUnload(knock);
    window.addEventListener('pagehide', withdraw);
    let settled = false;
    try {
        for (;;) {
            await sleep(KNOCK_POLL_MS, controller.signal);
            let result;
            try {
                result = await pollKnock(knock);
            } catch (err) {
                controller.signal.throwIfAborted();
                // Network hiccups and rate limiting: keep waiting. Anything else (denied, expired) ends the wait.
                const status = fieldOf(err, 'status');
                if (!status || status === 429) continue;
                settled = true;
                throw err;
            }
            controller.signal.throwIfAborted();
            if (result.status !== 'admitted') continue;
            settled = true;
            return result;
        }
    } finally {
        window.removeEventListener('pagehide', withdraw);
        if (!settled) cancelKnock(knock).catch(() => {});
        setWaiting(null);
        setJoining(true);
    }
}

function validateJoin(name: string, roomName: string): boolean {
    if (!name) {
        showError(els.joinError, t('lobby:nameRequired'));
        els.nameInput.focus();
        return false;
    }
    if (!isValidRoomName(roomName)) {
        showError(els.joinError, t('lobby:roomInvalid', { max: ROOM_NAME_MAX }));
        els.roomInput.focus();
        return false;
    }
    return true;
}

// What joining asks the server for. The host's last choices (waiting room, webinar mode, moderation) and end-to-end
// encryption only apply if this starts the meeting.
function tokenRequest(name: string, room: string, password: string, e2ee: boolean): TokenRequest {
    return {
        name,
        room,
        password,
        hostKey: storage.getHostKey(room),
        identity: storage.getSessionIdentity(room),
        waitingRoom: storage.getWaitingRoom(),
        webinar: storage.getWebinar(),
        moderation: storage.getModeration(),
        e2ee,
    };
}

const isGuestOnly = (): boolean => auth.enabled && !auth.user;

// Only signed-in hosts/admins may create or schedule meetings; guests on an invite link can only join that room.
function syncLobbyAccess(): void {
    const guestOnly = isGuestOnly();
    els.scheduleOpen.hidden = guestOnly;
    els.randomRoom.hidden = guestOnly;
    els.roomInput.readOnly = guestOnly;
    els.lobbyE2eeRow.hidden = guestOnly;
    if (guestOnly) {
        const urlRoom = new URLSearchParams(location.search).get('room');
        if (isValidRoomName(urlRoom)) els.roomInput.value = urlRoom;
        if (!els.lobbySecurity.open) els.lobbySecurity.hidden = true;
    } else {
        els.lobbySecurity.hidden = false;
    }
}

// Password and end-to-end encryption are folded away until you open them, or they matter: a link with an encryption
// key, or a join they stopped.
function showSecurityOptions() {
    els.lobbySecurity.hidden = false;
    els.lobbySecurity.open = true;
}

// End-to-end encryption that can't work stops the join (see e2eeJoinProblem).
function stoppedByE2ee(meetingE2ee?: boolean): boolean {
    const problem = e2eeJoinProblem(meetingE2ee);
    if (problem) {
        showError(els.joinError, problem);
        showSecurityOptions();
    }
    return Boolean(problem);
}

async function onJoin(e: SubmitEvent) {
    e.preventDefault();
    if (waiting) {
        waiting.abort();
        return;
    }
    showError(els.joinError, '');

    const name = els.nameInput.value.trim();
    const roomName = els.roomInput.value.trim();
    if (!validateJoin(name, roomName) || stoppedByE2ee()) return;

    setJoining(true);
    // Must run synchronously in the click, before any await.
    unlockEffectsAudio();
    storage.setName(name);
    // Ignore anything autofilled while the optional security section is closed so rooms don't silently lock.
    if (!els.lobbySecurity.open) els.passwordInput.value = '';
    const password = els.passwordInput.value;
    const key = e2eeKey();

    try {
        const response = await requestTokenWhenStarted(tokenRequest(name, roomName, password, Boolean(key)));
        // Kept even if this tab doesn't connect now: the server holds the name for it for a moment, and trying
        // again with this identity isn't refused as someone else with the same name.
        if (!('waiting' in response)) storage.setSessionIdentity(roomName, response.identity);
        // Whether the meeting is end-to-end encrypted is set when it starts, so it's known before knocking.
        if (stoppedByE2ee(response.e2ee)) {
            if ('waiting' in response) cancelKnock(response.knock).catch(() => {});
            return;
        }
        const data = 'waiting' in response ? await waitForAdmission(response.knock) : response;
        if (data.hostKey) storage.setHostKey(roomName, data.hostKey);
        storage.setSessionIdentity(roomName, data.identity);
        // The key matches the meeting (see stoppedByE2ee): there's one exactly when it's encrypted.
        await connect({ ...data, e2eeKey: key });
        els.passwordInput.value = '';
        if (password && !data.isHost && !data.locked) {
            toast(t('lobby:passwordNotApplied'), 'info', 6000);
        }
    } catch (err) {
        if (fieldOf(err, 'name') === 'AbortError') return;
        console.error('Join failed', err);
        cleanupRoom();
        showError(els.joinError, joinErrorMessage(err, t));
        const code = fieldOf(err, 'code');
        if (PASSWORD_ERRORS.has(code)) {
            showSecurityOptions();
            els.passwordInput.focus();
            els.passwordInput.select();
        } else if (code === ERROR_CODES.NAME_TAKEN) {
            els.nameInput.focus();
            els.nameInput.select();
        }
    } finally {
        setJoining(false);
    }
}

// "Schedule for later": invite people to the room in the form without joining it now.
function scheduleForLater() {
    if (isGuestOnly()) return;
    showError(els.joinError, '');
    const room = els.roomInput.value.trim();
    if (!isValidRoomName(room)) {
        showError(els.joinError, t('lobby:roomInvalid', { max: ROOM_NAME_MAX }));
        els.roomInput.focus();
        return;
    }
    // A password typed here locks the room when its host starts it.
    if (!els.lobbySecurity.open) els.passwordInput.value = '';
    openInvite({ room, locked: () => Boolean(els.passwordInput.value), canSave: true });
}

// A site embedding the app may load it in an iframe it keeps hidden (e.g. a tab not opened yet): wait until the
// page is on screen, so the browser asks for the camera and microphone when people see the lobby, not before.
function onScreen(): Promise<void> {
    return new Promise((resolve) => {
        const observer = new IntersectionObserver((entries) => {
            if (!entries.some((entry) => entry.isIntersecting)) return;
            observer.disconnect();
            resolve();
        });
        observer.observe(document.documentElement);
    });
}

// Settles once the lobby's camera and microphone previews have started (or couldn't), with the page on screen.
let previewsStarted: Promise<unknown> | null = null;
let pendingAutoJoin = false;

// Joins as the Join button would, for a link's join=1 and the Embed API, unless the lobby isn't open, already
// joining, waiting to be let in or in the meeting. It waits for the previews, so the browser asks for the camera and
// microphone first and the meeting takes over the camera already running.
export async function requestJoin(): Promise<void> {
    await (previewsStarted ?? Promise.resolve());
    if (els.lobby.hidden || state.room || waiting || els.joinBtn.disabled) return;
    els.joinForm.requestSubmit();
}

function toggleMediaPref(pref: 'micOn' | 'camOn') {
    setState({ [pref]: !state[pref] });
    storage.setMediaPrefs(state);
}

// Reveals the lobby and starts camera/mic previews only once the user is allowed past any first-page login gate.
export function enterLobby(): void {
    syncLobbyAccess();
    if (!els.lobbySecurity.open) els.passwordInput.value = '';
    void refreshScheduledMeetings();
    els.lobby.hidden = false;
    (els.nameInput.value ? els.joinBtn : els.nameInput).focus();
    previewsStarted = previewsStarted
        ? Promise.allSettled([startPreview(), startPreviewMic()])
        : onScreen().then(() => Promise.allSettled([startPreview(), startPreviewMic()]));
    if (pendingAutoJoin) {
        pendingAutoJoin = false;
        void requestJoin();
    }
}

export function leaveLobby(): void {
    els.lobby.hidden = true;
    stopPreview();
    stopPreviewMic();
}

export function initLobby(): void {
    els.nameInput.maxLength = NAME_MAX;
    els.roomInput.maxLength = ROOM_NAME_MAX;
    els.passwordInput.maxLength = PASSWORD_MAX;
    if (hasHomePage()) {
        els.lobbyHome.href = '/';
        setI18n(els.lobbyHome, '[title]lobby:home');
    }

    // The markup has the first year; later years show as a range up to this year (e.g. 2026–2028).
    const firstYear = Number(els.copyrightYears.textContent);
    const thisYear = new Date().getFullYear();
    if (thisYear > firstYear) els.copyrightYears.textContent = `${firstYear}–${thisYear}`;

    const urlRoom = new URLSearchParams(location.search).get('room');
    els.roomInput.value = isValidRoomName(urlRoom) ? urlRoom : randomRoom();
    const launch = launchOptions(location.search, { framed: window.self !== window.top });
    els.nameInput.value = launch.name ?? storage.getName();
    if (launch.micOn !== undefined) setState({ micOn: launch.micOn });
    if (launch.camOn !== undefined) setState({ camOn: launch.camOn });
    pendingAutoJoin = launch.join;

    els.randomRoom.addEventListener('click', () => {
        els.roomInput.value = randomRoom();
    });
    els.previewMic.addEventListener('click', () => {
        toggleMediaPref('micOn');
        setPressed(els.previewMic, state.micOn);
        void startPreviewMic();
    });
    els.previewCam.addEventListener('click', () => {
        toggleMediaPref('camOn');
        void startPreview();
    });
    els.previewSwitchCam.addEventListener('click', fireAndForget(switchPreviewCamera));
    initLobbyScreen();
    els.joinForm.addEventListener('submit', fireAndForget(onJoin));
    els.scheduleOpen.addEventListener('click', scheduleForLater);
    initScheduledMeetings({
        onStart: (room) => {
            if (isGuestOnly()) return;
            if (!els.lobbySecurity.open) els.passwordInput.value = '';
            els.roomInput.value = room;
            if (!els.nameInput.value.trim()) els.nameInput.value = auth.user || 'Admin';
            showError(els.joinError, '');
            els.joinForm.requestSubmit();
        },
    });
    onAuthChanged(() => {
        if (isGuestOnly()) {
            els.lobbySecurity.open = false;
            els.passwordInput.value = '';
        }
        syncLobbyAccess();
    });
    if (e2eeKey() && !isGuestOnly()) showSecurityOptions();
    window.addEventListener('hashchange', () => {
        if (e2eeKey() && !isGuestOnly()) showSecurityOptions();
    });
}
