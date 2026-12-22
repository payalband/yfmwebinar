// SPDX-License-Identifier: AGPL-3.0-only
// The shared whiteboard (Excalidraw). A host or co-host opens it for everyone (room metadata, so people who join
// later see it too): it takes the stage's place and the tiles move to a strip beside it. Anyone can hide it for
// themselves. With the whiteboardHostsOnly setting only hosts and co-hosts can draw, and everyone's app ignores
// changes from the others.
// The board lives only in the participants' browsers. Changes go to everyone as LiveKit data (see
// sync.ts); someone who opens it later asks the people who've been in the meeting longest for the
// whole board (transport.ts carries the messages). Excalidraw (with React) is bundled by the server and
// loaded the first time the board opens.
import { WHITEBOARD_TOPIC } from '../../../../shared/constants.ts';
import { canDrawOnWhiteboard, isWhiteboardOpen, parseRoomMeta } from '../../../../shared/room-meta.ts';
import { hostAction } from '../../infrastructure/api.ts';
import { child, els, setPressed } from '../../common/dom.ts';
import { locale, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import { onModerationChanged } from '../moderation/index.ts';
import { state } from '../../core/state.ts';
import { currentTheme, onThemeChanged } from '../theme/index.ts';
import { setWhiteboardShown } from '../tiles/index.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { toast } from '../../common/ui/toast.ts';
import { errorMessage, fireAndForget, guarded, isAttendee, remotePeople, roleOf } from '../../common/utils.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';
import { createWhiteboardTransport } from './transport.ts';
import { createPointers } from './pointers.ts';
import type { BoardCollaborator } from './pointers.ts';
import {
    createSceneRequests,
    createVersionTracker,
    excalidrawLanguage,
    imageFileIds,
    isSyncable,
    newestById,
    sceneSources,
} from './sync.ts';
import type { BoardElement, BoardFile, PointerMessage, SceneMessage, WhiteboardMessage } from './sync.ts';
import { onDataMessage } from '../../core/messages.ts';
import type { DataMessageArgs } from '../../core/messages.ts';

// What this file uses of the Excalidraw bundle (excalidraw.ts with React, built by the server and loaded from
// BUNDLE_URL at run time), in this app's terms: elements and files are Excalidraw's, as sync.ts describes them.
interface BoardApi {
    getSceneElementsIncludingDeleted(): readonly BoardElement[];
    getAppState(): unknown;
    getFiles(): Partial<Record<string, BoardFile>>;
    addFiles(files: BoardFile[]): void;
    updateScene(scene: {
        elements?: readonly BoardElement[];
        collaborators?: Map<string, BoardCollaborator>;
        captureUpdate?: unknown;
    }): void;
    scrollToContent(target: undefined, options: { fitToContent: boolean }): void;
}

interface BoardContent {
    elements: readonly BoardElement[];
    files: Partial<Record<string, BoardFile>>;
}

interface MountOptions {
    onApi(api: BoardApi): void;
    initialData(): BoardContent;
    onChange(elements: readonly BoardElement[], appState: unknown, files: Partial<Record<string, BoardFile>>): void;
    onPointerUpdate(update: {
        pointer: Pick<PointerMessage, 'x' | 'y' | 'tool'>;
        button: PointerMessage['button'];
    }): void;
    canDraw: boolean;
    theme: string;
    langCode: string;
    name: string;
}

interface BoardView {
    update(changes: Partial<MountOptions>): void;
    unmount(): void;
}

interface WhiteboardLib {
    mountWhiteboard(container: HTMLElement, options: MountOptions): BoardView;
    restoreElements(elements: readonly BoardElement[], localElements: null): BoardElement[];
    reconcileElements(
        localElements: readonly BoardElement[],
        remoteElements: readonly BoardElement[],
        appState: unknown,
    ): BoardElement[];
    CaptureUpdateAction: { NEVER: unknown };
}

// Excalidraw once loaded: `view` is its mountWhiteboard handle, `api` its API once it has given it.
interface Board {
    lib: WhiteboardLib;
    api: BoardApi | null;
    view: BoardView | null;
    initialized: boolean;
    ready: boolean;
}

const BUNDLE_URL = '/vendor/whiteboard/whiteboard.js';
const STYLESHEET_URL = '/vendor/excalidraw/index.css';
// Excalidraw loads its fonts from here instead of its CDN.
const ASSET_PATH = '/vendor/excalidraw/';
// Your changes are sent at most every SEND_MS, your pointer every POINTER_MS.
const SEND_MS = 100;
const POINTER_MS = 50;
// How long to wait for the board from one person before asking the next.
const REQUEST_TIMEOUT_MS = 5000;

const transport = createWhiteboardTransport({
    getRoom: () => state.room,
    isEnabled: () => state.capabilities.whiteboard,
    onMessage: (message, identity) => handle(message, identity),
    onSendFailures: () => toast(t('room:whiteboard.syncFailed'), 'error', 6000),
});
const publish = transport.publish;

// What the whiteboard holds for one meeting; leaving replaces it as a whole (see resetWhiteboard).
interface WhiteboardSession {
    // Open for everyone (room metadata), and hidden just for you.
    open: boolean;
    hiddenForMe: boolean;
    // A host's open / close request is on its way.
    pending: boolean;
    // Excalidraw once loaded. It stays loaded (and keeps the board) until you leave the meeting, also while the board
    // is closed.
    board: Board | null;
    loading: Promise<void> | null;
    // What arrived before Excalidraw was ready.
    queuedElements: BoardElement[];
    queuedFiles: BoardFile[];
    // Images everyone already has (by file id).
    sharedFiles: Set<string>;
    latest: BoardContent | null;
    sendTimer: ReturnType<typeof setTimeout> | undefined;
    pointerOut: PointerMessage | null;
    pointerTimer: ReturnType<typeof setTimeout> | undefined;
    // The board is scrolled to the drawing the first time it's there.
    scrolled: boolean;
}

const newSession = (): WhiteboardSession => ({
    open: false,
    hiddenForMe: false,
    pending: false,
    board: null,
    loading: null,
    queuedElements: [],
    queuedFiles: [],
    sharedFiles: new Set(),
    latest: null,
    sendTimer: undefined,
    pointerOut: null,
    pointerTimer: undefined,
    scrolled: false,
});

let wb = newSession();

const versions = createVersionTracker();
// Everyone's pointer on the board.
const pointers = createPointers(() => (wb.board?.ready ? wb.board.api : null));
// Getting the board from the others.
const sceneRequests = createSceneRequests({
    sources: () =>
        sceneSources(remotePeople(state.room), (p) => canDrawOnWhiteboard(state.moderation, roleOf(p), isAttendee(p))),
    present: () => remotePeople(state.room).map((p) => p.identity),
    ask: (identity) => publish({ type: 'request' }, { to: identity }),
    timeoutMs: REQUEST_TIMEOUT_MS,
});

const allowed = (): boolean => canDrawOnWhiteboard(state.moderation, state.role, state.attendee);
const shown = (): boolean => wb.open && !wb.hiddenForMe;
const scene = (): readonly BoardElement[] => wb.board?.api?.getSceneElementsIncludingDeleted() ?? [];

export function renderWhiteboard(): void {
    const btn = els.btnWhiteboard;
    btn.hidden = !(state.capabilities.whiteboard && (state.isModerator || wb.open));
    btn.disabled = wb.pending;
    setPressed(btn, shown(), 'active');
    let tooltip = 'openHost';
    if (wb.open) tooltip = wb.hiddenForMe ? 'show' : state.isModerator ? 'manage' : 'hide';
    setI18n(btn, `[data-tooltip]room:whiteboard.${tooltip}`);
    els.whiteboard.hidden = !shown();
    els.whiteboardLoading.hidden = Boolean(wb.board?.ready);
    setWhiteboardShown(shown());
}

// ---------- Sending ----------

// Sends what changed since the last time, and any image the others don't have yet.
function flush(): void {
    clearTimeout(wb.sendTimer);
    wb.sendTimer = undefined;
    if (!wb.latest || !allowed()) return;
    const { elements, files } = wb.latest;
    wb.latest = null;
    const changed = versions.changed(elements);
    if (changed.length) void publish({ type: 'elements', elements: changed });
    for (const id of imageFileIds(elements)) {
        const file = files[id];
        if (wb.sharedFiles.has(id) || !file) continue;
        wb.sharedFiles.add(id);
        const { mimeType, dataURL, created } = file;
        void publish({ type: 'file', file: { id, mimeType, dataURL, created } });
    }
}

const onChange: MountOptions['onChange'] = (elements, _appState, files) => {
    if (!wb.board || !markReady()) return;
    wb.latest = { elements, files };
    if (!wb.sendTimer) wb.sendTimer = setTimeout(flush, SEND_MS);
};

const onPointerUpdate: MountOptions['onPointerUpdate'] = ({ pointer, button }) => {
    wb.pointerOut = { type: 'pointer', x: pointer.x, y: pointer.y, tool: pointer.tool, button };
    if (wb.pointerTimer) return;
    wb.pointerTimer = setTimeout(() => {
        wb.pointerTimer = undefined;
        if (wb.pointerOut && shown()) void publish(wb.pointerOut, { reliable: false });
        wb.pointerOut = null;
    }, POINTER_MS);
};

// ---------- Receiving ----------

// Merges elements from the others into the board (Excalidraw keeps the newest version of each), without adding
// them to your undo history.
function applyElements(elements: readonly BoardElement[]): void {
    if (!elements.length) return;
    if (!wb.board?.ready || !wb.board.api) {
        wb.queuedElements.push(...elements);
        return;
    }
    const { lib, api } = wb.board;
    const restored = lib.restoreElements(elements, null);
    versions.note(restored);
    api.updateScene({
        elements: lib.reconcileElements(scene(), restored, api.getAppState()),
        captureUpdate: lib.CaptureUpdateAction.NEVER,
    });
}

function applyFiles(files: BoardFile[]): void {
    if (!files.length) return;
    files.forEach((file) => wb.sharedFiles.add(file.id));
    if (wb.board?.ready && wb.board.api) wb.board.api.addFiles(files);
    else wb.queuedFiles.push(...files);
}

function scrollToDrawing(): void {
    if (wb.scrolled || !wb.board?.ready || !scene().some((el) => !el.isDeleted)) return;
    wb.scrolled = true;
    // Zoomed out if it doesn't fit, never in.
    wb.board.api?.scrollToContent(undefined, { fitToContent: true });
}

// The whole board, for someone who just opened it: elements (deleted ones too, so they're deleted there as well)
// and the images on it. Before Excalidraw is ready, what has arrived so far.
function sendScene(to: string): void {
    const elements = wb.board?.ready ? scene().filter(isSyncable) : newestById(wb.queuedElements);
    const files: Partial<Record<string, BoardFile>> = wb.board?.ready
        ? (wb.board.api?.getFiles() ?? {})
        : Object.fromEntries(wb.queuedFiles.map((f) => [f.id, f]));
    const images = [...imageFileIds(elements)].flatMap((id) => files[id] ?? []);
    const message: SceneMessage = {
        type: 'scene',
        elements,
        files: images.map(({ id, mimeType, dataURL, created }) => ({ id, mimeType, dataURL, created })),
    };
    void transport.sendScene(message, to);
}

function onScene(identity: string, { elements, files }: SceneMessage): void {
    sceneRequests.received(identity, elements.length > 0, () => {
        applyFiles(files);
        applyElements(elements);
        scrollToDrawing();
    });
}

// `identity` is the sender's (set by LiveKit). Their participant can still be unknown here: LiveKit tells the
// others about someone who joins once they're fully connected, and their first messages can come before that.
function handle(message: WhiteboardMessage, identity: string): void {
    const participant = state.room?.getParticipantByIdentity(identity);
    const canChange = canDrawOnWhiteboard(state.moderation, roleOf(participant), isAttendee(participant));
    switch (message.type) {
        case 'elements':
            if (canChange) applyElements(message.elements);
            break;
        case 'file':
            if (canChange) applyFiles([message.file]);
            break;
        case 'scene':
            onScene(identity, message);
            break;
        case 'pointer':
            if (participant && wb.board?.ready && shown()) pointers.move(participant, message);
            break;
        case 'request':
            if (transport.allowSceneRequest(identity)) sendScene(identity);
            break;
    }
}

function onWhiteboardMessage(...[payload, , , topic, , identity]: DataMessageArgs): void {
    transport.receiveData(payload, topic, identity);
}

export function registerWhiteboard(room: Room): void {
    transport.register(room);
}

export function unregisterWhiteboard(room: Room): void {
    transport.unregister(room);
}

// Someone left: their pointer goes, and if we were waiting for the board from them, the next person is asked.
export function onWhiteboardParticipantLeft(identity: string): void {
    pointers.remove(identity);
    sceneRequests.left(identity);
}

// ---------- Excalidraw ----------

// The first change after Excalidraw has taken its initial data means it's ready: what arrived in the meantime is
// merged in. Returns whether it's ready.
function markReady(): boolean {
    if (!wb.board) return false;
    if (wb.board.ready) return true;
    if (!wb.board.initialized) return false;
    wb.board.ready = true;
    const elements = wb.queuedElements;
    const files = wb.queuedFiles;
    wb.queuedElements = [];
    wb.queuedFiles = [];
    applyFiles(files);
    applyElements(newestById(elements));
    scrollToDrawing();
    renderWhiteboard();
    return true;
}

// What arrived before Excalidraw started is its initial board.
function initialData(): BoardContent {
    if (!wb.board) return { elements: [], files: {} };
    wb.board.initialized = true;
    const elements = wb.board.lib.restoreElements(newestById(wb.queuedElements), null);
    versions.note(elements);
    const files = wb.queuedFiles;
    wb.queuedElements = [];
    wb.queuedFiles = [];
    return { elements, files: Object.fromEntries(files.map((f) => [f.id, f])) };
}

function addStylesheet(): void {
    if (document.querySelector(`link[href="${STYLESHEET_URL}"]`)) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = STYLESHEET_URL;
    document.head.append(link);
}

function load(): Promise<void> {
    wb.loading ??= (async () => {
        setI18n(child(els.whiteboardLoading, ':scope > :first-child'), 'room:whiteboard.loading');
        addStylesheet();
        window.EXCALIDRAW_ASSET_PATH = ASSET_PATH;
        // Loaded by URL, so it can't be checked against excalidraw.ts here: WhiteboardLib is how it's used.
        const lib = (await import(BUNDLE_URL)) as WhiteboardLib;
        // The meeting may have ended while it was loading.
        if (!state.room || wb.board) return;
        const loaded: Board = { lib, api: null, view: null, initialized: false, ready: false };
        wb.board = loaded;
        loaded.view = lib.mountWhiteboard(els.whiteboardCanvas, {
            onApi: (api) => {
                if (wb.board) wb.board.api = api;
            },
            initialData,
            onChange,
            onPointerUpdate,
            canDraw: allowed(),
            theme: currentTheme(),
            langCode: excalidrawLanguage(locale()),
            name: t('room:whiteboard.fileName', { room: state.room?.name || els.roomName.textContent || '' }),
        });
    })().catch((err: unknown) => {
        // Tried again the next time the room's settings change.
        wb.loading = null;
        console.error('Could not load the whiteboard', err);
        setI18n(child(els.whiteboardLoading, ':scope > :first-child'), 'room:whiteboard.loadFailed');
    });
    return wb.loading;
}

// ---------- Opening and closing ----------

function setOpen(value: boolean, announce: boolean): void {
    if (value !== wb.open) {
        wb.open = value;
        // Everyone sees the board when it opens, also those who had hidden it.
        if (wb.open) wb.hiddenForMe = false;
        if (announce) toast(t(wb.open ? 'room:whiteboard.opened' : 'room:whiteboard.closed'), 'info', 5000);
    }
    if (wb.open) {
        void load();
        sceneRequests.start();
    }
    renderWhiteboard();
}

// Follows the room metadata, on joining and whenever it changes. With `announce`, a change is shown, except to
// the host who's making it.
export function syncWhiteboard({ announce = false }: { announce?: boolean } = {}): void {
    setOpen(
        state.capabilities.whiteboard && isWhiteboardOpen(parseRoomMeta(state.room?.metadata)),
        announce && !wb.pending,
    );
}

function setOpenForEveryone(value: boolean): Promise<void> {
    return guarded('whiteboard', async () => {
        wb.pending = true;
        renderWhiteboard();
        try {
            const res = await hostAction(state.token, 'whiteboard', { enabled: value });
            if (state.room) setOpen(res.open, false);
        } catch (err) {
            toast(errorMessage(err), 'error');
        } finally {
            wb.pending = false;
            renderWhiteboard();
        }
    });
}

function setHiddenForMe(value: boolean): void {
    wb.hiddenForMe = value;
    renderWhiteboard();
}

async function onWhiteboardClick(): Promise<void> {
    if (!state.room || wb.pending) return;
    if (!wb.open) return state.isModerator ? setOpenForEveryone(true) : undefined;
    if (wb.hiddenForMe || !state.isModerator) return setHiddenForMe(!wb.hiddenForMe);
    const choice = await confirmDialog({
        title: t('room:whiteboard.manageTitle'),
        message: t('room:whiteboard.manageMessage'),
        confirmText: t('room:whiteboard.closeForAll'),
        altText: t('room:whiteboard.hideForMe'),
        danger: true,
    });
    if (!state.room) return;
    if (choice === 'alt') setHiddenForMe(true);
    else if (choice) void setOpenForEveryone(false);
}

// Your role or the room's settings changed: you can draw, or only look.
function syncPermissions(): void {
    wb.board?.view?.update({ canDraw: allowed() });
    renderWhiteboard();
}

export function resetWhiteboard(): void {
    wb.board?.view?.unmount();
    clearTimeout(wb.sendTimer);
    clearTimeout(wb.pointerTimer);
    wb = newSession();
    versions.clear();
    pointers.clear();
    sceneRequests.reset();
    transport.reset();
    renderWhiteboard();
}

export function initWhiteboard(): void {
    onDataMessage(WHITEBOARD_TOPIC, onWhiteboardMessage);
    els.btnWhiteboard.addEventListener('click', fireAndForget(onWhiteboardClick));
    onModerationChanged(syncPermissions);
    onThemeChanged(() => wb.board?.view?.update({ theme: currentTheme() }));
    onLanguageChanged(() => wb.board?.view?.update({ langCode: excalidrawLanguage(locale()) }));
}
