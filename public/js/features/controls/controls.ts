// SPDX-License-Identifier: AGPL-3.0-only
import { els, setPressed, targetElement } from '../../common/dom.ts';
import { isHandRaised, setHandRaised, toggleHand } from '../hand/index.ts';
import { locale, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import {
    hasLocalScreenShareAudio,
    isCameraOn,
    isMicrophoneOn,
    isScreenSharing,
    localCameraTrack,
    setCamera,
    setMicrophone,
    setScreenShare,
} from '../../infrastructure/livekit/index.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';
import { localEffectiveMedia, onModerationChanged, requestMediaPermission } from '../moderation/index.ts';
import { isMeetingAudioHeld, resumeMeetingAudio, watchLocalMicForCall } from '../meeting/index.ts';
import { initMutedHint, syncMutedHint } from './muted-hint.ts';
import { initPushToTalk } from './push-to-talk.ts';
import { setState, state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { syncParticipant } from '../tiles/index.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf, fireAndForget, formatTime, guarded, mediaErrorMessage } from '../../common/utils.ts';
import { closeOnClickOutside, closeOnEscape } from '../../common/ui/menu.ts';
import {
    SCREEN_SHARE_OPTIONS,
    canSwitchCamera,
    fileShareSupported,
    pauseCameraEffect,
    resumeCameraEffect,
    screenShareFailed,
    shareVideoFile,
    switchCamera,
    unlockFileShareAudio,
    watchCameras,
} from '../media/index.ts';

// While the host restricts mic, camera, or screen share, the buttons stay focusable and explain why.
function setControlEnabled(btn: HTMLElement, allowed: boolean, enabledTooltip: string, disabledTooltip: string) {
    if (allowed) btn.removeAttribute('aria-disabled');
    else btn.setAttribute('aria-disabled', 'true');
    setI18n(btn, `[data-tooltip]room:${allowed ? enabledTooltip : disabledTooltip}`);
}

export function updateMediaButtons() {
    const perms = localEffectiveMedia();
    setControlEnabled(els.btnMic, perms.mic, 'controls.micTooltip', 'moderation.micHostsOnly');
    setControlEnabled(els.btnCam, perms.camera, 'controls.cameraTooltip', 'moderation.cameraHostsOnly');
    setControlEnabled(els.btnScreen, perms.screen, 'controls.screen', 'controls.screenHostsOnly');
    setControlEnabled(els.btnShareFile, perms.screen, 'controls.shareFile', 'controls.screenHostsOnly');
}

export function updateControls() {
    updateMediaButtons();
    const room = state.room;
    if (!room) return;
    watchLocalMicForCall(room);
    setPressed(els.btnMic, isMicrophoneOn(room));
    setPressed(els.btnCam, isCameraOn(room));
    els.btnSwitchCam.hidden = !canSwitchCamera();
    if (isCameraOn(room)) els.btnSwitchCam.removeAttribute('aria-disabled');
    else els.btnSwitchCam.setAttribute('aria-disabled', 'true');
    setPressed(els.btnScreen, isScreenSharing(room), 'active');
    syncMutedHint();
}

async function enforceMediaPermissions() {
    const room = state.room;
    if (room && !state.attendee) {
        const perms = localEffectiveMedia();
        if (!perms.mic && isMicrophoneOn(room)) await setMicrophone(room, false).catch(() => {});
        if (!perms.camera && isCameraOn(room)) {
            await pauseCameraEffect(localCameraTrack(room)).catch(() => {});
            await setCamera(room, false).catch(() => {});
        }
        if (!perms.screen && isScreenSharing(room)) await setScreenShare(room, false).catch(() => {});
        syncParticipant(room.localParticipant);
    }
    updateControls();
}

function savePrefs(room: Room) {
    setState({ micOn: isMicrophoneOn(room), camOn: isCameraOn(room) });
    storage.setMediaPrefs(state);
}

function toggleLocalMedia(key: string, toggle: (room: Room) => Promise<unknown>, onError: (err: unknown) => void) {
    // Webinar attendees have no media buttons, but the keyboard shortcuts still work.
    if (state.room && state.attendee) {
        toast(t('room:webinar.attendeeMedia'));
        return undefined;
    }
    return guarded(key, async () => {
        const room = state.room;
        if (!room) return;
        try {
            await toggle(room);
        } catch (err) {
            onError(err);
        }
        syncParticipant(room.localParticipant);
        updateControls();
    });
}

const toggleMic = () => {
    if (state.room && !state.attendee && !isMicrophoneOn(state.room) && !localEffectiveMedia().mic) {
        void requestMediaPermission('mic');
        return undefined;
    }
    return toggleLocalMedia(
        'mic',
        async (room) => {
            const turningOn = !isMicrophoneOn(room);
            if (turningOn && isMeetingAudioHeld()) await resumeMeetingAudio({ silent: true });
            await setMicrophone(room, turningOn);
            savePrefs(room);
            // Unmuting to speak answers a raised hand.
            if (isMicrophoneOn(room) && isHandRaised(room.localParticipant)) void setHandRaised(false);
        },
        (err) => toast(mediaErrorMessage(err, 'microphone', t), 'error'),
    );
};

const toggleCam = () => {
    if (state.room && !state.attendee && !isCameraOn(state.room) && !localEffectiveMedia().camera) {
        void requestMediaPermission('camera');
        return undefined;
    }
    return toggleLocalMedia(
        'cam',
        async (room) => {
            const on = !isCameraOn(room);
            // The background effect lets go of the camera before it stops (see pauseCameraEffect).
            const track = localCameraTrack(room);
            if (!on) await pauseCameraEffect(track);
            await setCamera(room, on);
            if (on) resumeCameraEffect(track);
            savePrefs(room);
        },
        (err) => toast(mediaErrorMessage(err, 'camera', t), 'error'),
    );
};

// In the meeting, turn yours on or off as the buttons would (for the Embed API), if it isn't already.
export function setMicrophoneOn(on: boolean) {
    return state.room && isMicrophoneOn(state.room) !== on ? toggleMic() : undefined;
}

export function setCameraOn(on: boolean) {
    return state.room && isCameraOn(state.room) !== on ? toggleCam() : undefined;
}

const switchCam = () =>
    toggleLocalMedia(
        'cam',
        async (room) => {
            const track = localCameraTrack(room);
            if (!track || !isCameraOn(room)) return;
            els.btnSwitchCam.disabled = true;
            try {
                await switchCamera(track);
            } finally {
                els.btnSwitchCam.disabled = false;
            }
        },
        (err) => toast(mediaErrorMessage(err, 'camera', t), 'error'),
    );

// Whether the host lets only hosts share (and says so). Attendees are told why by toggleLocalMedia.
function screenShareBlocked(): boolean {
    if (state.attendee || localEffectiveMedia().screen) return false;
    void requestMediaPermission('screen');
    return true;
}

function toggleScreen() {
    if (!isScreenSharing(state.room) && screenShareBlocked()) return undefined;
    if (!isScreenSharing(state.room) && !navigator.mediaDevices?.getDisplayMedia) {
        if (fileShareSupported()) {
            toast(t('room:moderation.screenShareMobileFallback'), 'info', 5000);
            pickVideoFile();
        } else {
            toast(t('room:moderation.screenShareUnsupported'), 'info', 5000);
        }
        return undefined;
    }
    return toggleLocalMedia(
        'screen',
        async (room) => {
            if (isScreenSharing(room)) {
                await setScreenShare(room, false);
                return;
            }
            try {
                await setScreenShare(room, true, SCREEN_SHARE_OPTIONS);
            } catch (err) {
                const name = fieldOf(err, 'name');
                if (name === 'NotAllowedError' || name === 'AbortError') throw err;
                try {
                    // Retry with plain audio: true for browsers that reject Chrome-only surface/systemAudio hints.
                    await setScreenShare(room, true, { audio: true });
                } catch (audioErr) {
                    const audioErrName = fieldOf(audioErr, 'name');
                    if (audioErrName === 'NotAllowedError' || audioErrName === 'AbortError') throw audioErr;
                    // Mobile browsers that implement getDisplayMedia often disallow system/tab audio capture.
                    await setScreenShare(room, true, { audio: false });
                }
            }
            if (isScreenSharing(room) && !hasLocalScreenShareAudio(room)) {
                toast(t('room:screenShareNoAudio'), 'info', 6000);
            }
        },
        screenShareFailed,
    );
}

function pickVideoFile() {
    if (!state.room || screenShareBlocked()) return;
    unlockFileShareAudio();
    els.shareFileInput.value = '';
    els.shareFileInput.click();
}

// A video file replaces whatever you're sharing.
function shareFile() {
    const file = els.shareFileInput.files?.[0];
    if (!file) return undefined;
    return toggleLocalMedia(
        'screen',
        async (room) => {
            if (isScreenSharing(room)) await setScreenShare(room, false);
            await shareVideoFile(room, file);
        },
        screenShareFailed,
    );
}

export function setMoreMenuOpen(open: boolean): void {
    els.moreMenu.classList.toggle('open', open);
    els.btnMore.setAttribute('aria-expanded', String(open));
}

function initMoreMenu() {
    els.btnMore.addEventListener('click', () => setMoreMenuOpen(!els.moreMenu.classList.contains('open')));
    // Any action picked from the menu closes it. Focus left on the picked item would be lost with the menu,
    // so it goes back to the More button (unless the action moved it, e.g. into a dialog or panel).
    els.moreMenu.addEventListener('click', (e) => {
        if (!targetElement(e)?.closest('button')) return;
        if (els.moreMenu.contains(document.activeElement)) els.btnMore.focus();
        setMoreMenuOpen(false);
    });
    const isOpen = () => els.moreMenu.classList.contains('open');
    const close = () => setMoreMenuOpen(false);
    closeOnClickOutside(() => [els.moreMenu, els.btnMore], isOpen, close);
    closeOnEscape(isOpen, close, els.btnMore);
}

// Keep in sync with the compact-bar media query in responsive.css.
const COMPACT_QUERY = '(max-width: 720px)';

// On compact screens these leave the bar for the top of the More menu, in this order.
// Screen share stays directly in the mobile control bar so users can find it without opening More.
const OVERFLOW = () => [
    els.btnReactions,
    els.btnHand,
    els.btnCaptions,
    els.btnWhiteboard,
    els.btnInvite,
    els.btnLock,
    els.btnRecord,
    els.btnLive,
];

function initOverflow() {
    const buttons = OVERFLOW();
    const homes = buttons.map((btn) => {
        const home = document.createComment(btn.id);
        btn.before(home);
        return home;
    });
    const query = window.matchMedia(COMPACT_QUERY);
    const place = () => {
        setMoreMenuOpen(false);
        if (query.matches) els.moreMenu.prepend(...buttons);
        else buttons.forEach((btn, i) => homes[i].after(btn));
    };
    query.addEventListener('change', place);
    place();
}

function initClock() {
    const tick = () => {
        els.barClock.textContent = formatTime(Date.now(), locale());
    };
    tick();
    setInterval(tick, 10_000);
    onLanguageChanged(tick);
}

export function initControls() {
    onModerationChanged(() => void enforceMediaPermissions());
    els.btnMic.addEventListener('click', fireAndForget(toggleMic));
    els.btnCam.addEventListener('click', fireAndForget(toggleCam));
    els.btnSwitchCam.addEventListener('click', fireAndForget(switchCam));
    watchCameras(updateControls);
    els.btnScreen.addEventListener('click', fireAndForget(toggleScreen));
    if (!fileShareSupported()) els.btnShareFile.hidden = true;
    els.btnShareFile.addEventListener('click', pickVideoFile);
    els.shareFileInput.addEventListener('change', fireAndForget(shareFile));
    initMoreMenu();
    initOverflow();
    initClock();
    initMutedHint(toggleMic);
    initPushToTalk(setMicrophoneOn);

    document.addEventListener('keydown', (e) => {
        if (!state.room || !(e.ctrlKey || e.metaKey)) return;
        // The whiteboard has its own shortcuts (Ctrl+D duplicates).
        if (els.whiteboard.contains(targetElement(e))) return;
        // e.code: with Alt (Option on macOS) held, e.key is a different character.
        if (e.ctrlKey && e.altKey && e.code === 'KeyH') {
            e.preventDefault();
            void toggleHand();
            return;
        }
        const key = e.key.toLowerCase();
        if (key === 'd') {
            e.preventDefault();
            void toggleMic();
        } else if (key === 'e') {
            e.preventDefault();
            void toggleCam();
        }
    });
}
