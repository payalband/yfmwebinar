// SPDX-License-Identifier: AGPL-3.0-only
// Picture-in-picture with the Document Picture-in-Picture API: the video stage moves into a small
// always-on-top window with mic, camera and raise-hand buttons, so the meeting stays in view in other tabs
// and apps. It opens by itself when you switch tabs (Chrome's automatic picture-in-picture for sites using
// the camera or microphone) and can be opened with the Picture-in-picture button. LiveKit keeps streaming
// video to tiles in the PiP window while the meeting's own tab is hidden.
import { child, els, setPressed, targetElement } from '../../common/dom.ts';
import { applyDocumentLanguage, localize, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { applyTheme, onThemeChanged } from '../theme/index.ts';
import { leave } from '../meeting/index.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { toast } from '../../common/ui/toast.ts';
import { fireAndForget, remotePeople } from '../../common/utils.ts';

const supported = 'documentPictureInPicture' in window;
const PIP_SIZE = { width: 480, height: 360 };

let pipWindow: Window | null = null;
let miniOpen = false;
let historyArmed = false;
let gestureArmed = false;
let exitPromptOpen = false;
let openedAutomatically = false;
// Holds the stage's place in the page while the stage is in the PiP window.
let placeholder: HTMLElement | null = null;
// Keep the PiP window's buttons in step with the real ones.
let mirrors: MutationObserver[] = [];
// Removes the listeners on the PiP window when it closes.
let windowListeners: AbortController | null = null;

export const isPipOpen = (): boolean => Boolean(pipWindow) || miniOpen;

function pushBackGuard(fromGesture: boolean): void {
    try {
        history.pushState({ mirotalkMini: true }, '');
        historyArmed = true;
        gestureArmed = fromGesture;
    } catch {
        /* sandboxed iframe without history */
    }
}

function armBackMinimize(): void {
    if (historyArmed || !state.room) return;
    pushBackGuard(Boolean(navigator.userActivation?.isActive));
}

// Android Chrome skips history entries pushed without a real user gesture (History Manipulation Intervention).
// Re-arm once on the next tap, click, or keypress so Back reliably minimizes first and asks before leaving.
function armBackOnGesture(): void {
    if (!state.room || gestureArmed) return;
    pushBackGuard(true);
}

export function openMiniPip(): void {
    if (!state.room || pipWindow || miniOpen) return;
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    miniOpen = true;
    els.room.classList.add('is-minimized');
    els.miniBackdrop.hidden = false;
    els.btnExpandMini.hidden = false;
    updatePipButton();
    requestLayout();
}

export function closeMiniPip({ rearm = true }: { rearm?: boolean } = {}): void {
    if (!miniOpen) return;
    miniOpen = false;
    els.room.classList.remove('is-minimized');
    els.miniBackdrop.hidden = true;
    els.btnExpandMini.hidden = true;
    updatePipButton();
    requestLayout();
    if (rearm) armBackMinimize();
}

function updatePipButton(): void {
    const open = isPipOpen();
    setPressed(els.btnPip, open, 'active');
    const key = open ? 'room:pip.exit' : 'room:pip.open';
    setI18n(els.pipLabel, key);
    setI18n(els.btnPip, `[data-tooltip]${key}`);
}

function copyStyles(doc: Document): void {
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
        const copy = doc.createElement('link');
        copy.rel = 'stylesheet';
        copy.href = link.href;
        doc.head.append(copy);
    }
}

function createPlaceholder(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'pip-placeholder';
    const text = document.createElement('p');
    setI18n(text, 'room:pip.notice');
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'primary-btn';
    setI18n(back, 'room:pip.showHere');
    back.addEventListener('click', closePip);
    el.append(text, back);
    return el;
}

// Copies of the real buttons: clicking one clicks the real button, and its state follows the real one.
function createControls(doc: Document): HTMLElement {
    const bar = doc.createElement('nav');
    bar.className = 'controls pip-controls';
    setI18n(bar, '[aria-label]room:controls.label');
    const buttons: [HTMLButtonElement, boolean][] = [
        [els.btnMic, true],
        [els.btnCam, true],
        [els.btnHand, false],
    ];
    for (const [original, media] of buttons) {
        const copy = doc.importNode(original, true);
        copy.removeAttribute('id');
        copy.querySelectorAll('[id]').forEach((el: Element) => el.removeAttribute('id'));
        // The copy's texts follow the original's (below), not translation keys of their own.
        for (const el of [copy, ...copy.querySelectorAll('[data-i18n]')]) {
            el.removeAttribute('data-i18n');
            el.removeAttribute('data-i18n-options');
        }
        if (media) copy.dataset.media = '';
        copy.addEventListener('click', () => original.click());
        const sync = () => {
            copy.className = original.className;
            copy.disabled = original.disabled;
            copy.setAttribute('aria-pressed', original.getAttribute('aria-pressed') || 'false');
            copy.dataset.tooltip = original.dataset.tooltip || '';
            child(copy, '.label').textContent = child(original, '.label').textContent;
        };
        sync();
        const observer = new MutationObserver(sync);
        observer.observe(original, { attributes: true, subtree: true, childList: true, characterData: true });
        mirrors.push(observer);
        bar.append(copy);
    }
    return bar;
}

// Moves the stage back into the page. Runs when the PiP window closes, however that happens.
function onPipClosed(): void {
    mirrors.forEach((observer) => observer.disconnect());
    mirrors = [];
    windowListeners?.abort();
    windowListeners = null;
    placeholder?.replaceWith(els.stage);
    placeholder = null;
    pipWindow = null;
    openedAutomatically = false;
    updatePipButton();
    requestLayout();
}

async function openPip({ auto = false }: { auto?: boolean } = {}): Promise<void> {
    const api = window.documentPictureInPicture;
    if (!api || !state.room || pipWindow) return;
    let win: Window;
    try {
        win = await api.requestWindow(PIP_SIZE);
    } catch (err) {
        if (!auto)
            toast(
                t('room:pip.unavailable', { message: (err instanceof Error && err.message) || String(err) }),
                'error',
            );
        return;
    }
    if (!state.room || pipWindow) {
        win.close();
        return;
    }
    pipWindow = win;
    openedAutomatically = auto;
    const doc = win.document;
    copyStyles(doc);
    applyDocumentLanguage(doc);
    applyTheme(doc);
    doc.title = document.title;
    doc.body.classList.add('pip');
    placeholder = createPlaceholder();
    els.stage.before(placeholder);
    doc.body.append(els.stage, createControls(doc));
    windowListeners = new AbortController();
    const { signal } = windowListeners;
    win.addEventListener('pagehide', () => pipWindow === win && onPipClosed(), { once: true, signal });
    win.addEventListener('resize', () => requestLayout(), { signal });
    updatePipButton();
    requestLayout();
}

export function closePip(): void {
    closeMiniPip({ rearm: false });
    const win = pipWindow;
    if (!win) return;
    onPipClosed();
    win.close();
}

const togglePip = (): void | Promise<void> => {
    if (supported) return pipWindow ? closePip() : openPip();
    if (miniOpen) closeMiniPip();
    else openMiniPip();
    return undefined;
};

// Chrome's action for automatic picture-in-picture, not in TypeScript's MediaSessionAction yet.
type AutoPipMediaSession = Omit<MediaSession, 'setActionHandler'> & {
    setActionHandler(
        action: MediaSessionAction | 'enterpictureinpicture',
        handler: MediaSessionActionHandler | null,
    ): void;
};

function setAutoPip(handler: MediaSessionActionHandler | null): void {
    const mediaSession: AutoPipMediaSession | undefined = navigator.mediaSession;
    try {
        mediaSession?.setActionHandler('enterpictureinpicture', handler);
    } catch {
        /* this browser doesn't open picture-in-picture automatically */
    }
}

// While in a meeting, switching tabs opens picture-in-picture where the browser supports it,
// pressing Back once minimizes the screen, and pressing Back again asks before exiting the meeting.
export function enablePip(): void {
    armBackMinimize();
    if (supported) setAutoPip(() => void openPip({ auto: true }));
}

export function disablePip(): void {
    historyArmed = false;
    gestureArmed = false;
    exitPromptOpen = false;
    closeMiniPip({ rearm: false });
    if (supported) setAutoPip(null);
}

async function confirmExitOnBack(): Promise<void> {
    const room = state.room;
    if (!room || exitPromptOpen) return;
    exitPromptOpen = true;
    try {
        if (state.isHost && remotePeople(room).length) {
            await leave();
            return;
        }
        const ok = await confirmDialog({
            title: t('room:leave.exitTitle'),
            message: t('room:leave.exitMessage'),
            confirmText: t('room:leave.exitConfirm'),
            cancelText: t('room:leave.exitCancel'),
            danger: true,
        });
        if (ok && state.room === room) await leave();
    } finally {
        exitPromptOpen = false;
    }
}

export function initPip(): void {
    els.btnPip.hidden = false;
    els.btnPip.addEventListener('click', fireAndForget(togglePip));
    els.btnExpandMini.addEventListener('click', () => closeMiniPip());
    els.miniExpand.addEventListener('click', () => closeMiniPip());
    els.stage.addEventListener('click', (e) => {
        if (!miniOpen) return;
        if (targetElement(e)?.closest('button')) return;
        closeMiniPip();
    });
    for (const type of ['pointerup', 'click', 'keydown'] as const) {
        document.addEventListener(type, armBackOnGesture, { capture: true, passive: true });
    }
    window.addEventListener('popstate', () => {
        historyArmed = false;
        gestureArmed = false;
        if (!state.room) return;
        if (document.fullscreenElement) {
            void document.exitFullscreen().catch(() => {});
            armBackMinimize();
            return;
        }
        if (!miniOpen && !pipWindow) {
            openMiniPip();
            armBackMinimize();
            return;
        }
        armBackMinimize();
        void confirmExitOnBack();
    });
    if (supported) {
        // The stage (tiles) is in the picture-in-picture window's document while it's open.
        onLanguageChanged(() => {
            if (!pipWindow) return;
            applyDocumentLanguage(pipWindow.document);
            localize(pipWindow.document);
        });
        onThemeChanged(() => {
            if (pipWindow) applyTheme(pipWindow.document);
        });
        // Coming back to the tab closes a window that opened by itself.
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && openedAutomatically) closePip();
        });
    }
    updatePipButton();
}
