// SPDX-License-Identifier: AGPL-3.0-only
// The support widget: a "Need help?" card other sites put on their pages, whose buttons start a call with their
// team (docs/development.md, "Support widget"). The server sends it at /widget.js as a classic script (static.ts),
// for a plain <script src>, so it can't import anything: it's all here. Its styles live in a shadow root, so the
// page's CSS and its own don't mix.
// The call opens in an iframe in the widget when the site may show the app in one (EMBED_ALLOWED_ORIGINS, or the
// same site), otherwise in a new tab. With checkOnlineStatus, it asks the server every half minute whether a host
// or co-host is in the room (only for rooms in WIDGET_ONLINE_ROOMS).
import type { EmbedCommand, WidgetInfo } from '../../shared/api.ts';

export type Call = 'audio' | 'video' | 'join';
type Theme = 'dark' | 'light';
type WidgetState = 'normal' | 'minimized' | 'closed';
type Position = 'bottom-right' | 'bottom-left' | 'top-right' | 'top-left';
type OpenMode = 'auto' | 'iframe' | 'window';

const CALLS: readonly Call[] = ['audio', 'video', 'join'];
const THEMES: readonly Theme[] = ['dark', 'light'];
const STATES: readonly WidgetState[] = ['normal', 'minimized', 'closed'];
const POSITIONS: readonly Position[] = ['bottom-right', 'bottom-left', 'top-right', 'top-left'];
const OPEN_MODES: readonly OpenMode[] = ['auto', 'iframe', 'window'];

// The texts, in English unless the site gives its own (customMessages, or data-* attributes of the same names).
const MESSAGE_KEYS = [
    'heading',
    'subheading',
    'connectText',
    'onlineText',
    'offlineText',
    'poweredBy',
    'audioText',
    'videoText',
    'joinText',
    'minimizeText',
    'closeText',
    'popOutText',
    'endText',
] as const;
type Messages = Record<(typeof MESSAGE_KEYS)[number], string>;

const DEFAULT_MESSAGES: Messages = {
    heading: 'Need help?',
    subheading: 'Talk to our team in a call, right from this page.',
    connectText: 'Connects in a few seconds',
    onlineText: 'We are online',
    offlineText: 'We are offline',
    poweredBy: 'Powered by YFM Webinar',
    audioText: 'Audio call',
    videoText: 'Video call',
    joinText: 'Join',
    minimizeText: 'Minimize',
    closeText: 'Close',
    popOutText: 'Open in a new tab',
    endText: 'End call',
};

export interface WidgetOptions {
    theme: Theme;
    widgetState: WidgetState;
    widgetType: 'support';
    open: OpenMode;
    supportWidget: {
        position: Position;
        draggable: boolean;
        expertImages: string[];
        buttons: Record<Call, boolean>;
        checkOnlineStatus: boolean;
        isOnline: boolean;
        customMessages: Messages;
    };
}

// What a page passes to `new MiroTalkWidget(...)`. It's any site's JavaScript, so widgetOptions() checks it all.
export interface WidgetInit {
    theme?: string;
    widgetState?: string;
    widgetType?: string;
    open?: string;
    supportWidget?: {
        position?: string;
        draggable?: boolean;
        expertImages?: string[];
        buttons?: Partial<Record<string, boolean>>;
        checkOnlineStatus?: boolean;
        isOnline?: boolean;
        customMessages?: Partial<Record<string, string>>;
    };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
    allowed.find((item) => item === value) ?? fallback;
const bool = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback);
const httpUrls = (value: unknown): string[] =>
    Array.isArray(value)
        ? value.filter((url): url is string => typeof url === 'string' && /^https?:\/\//i.test(url))
        : [];

export function widgetOptions(init: unknown): WidgetOptions {
    const root = isRecord(init) ? init : {};
    const support = isRecord(root.supportWidget) ? root.supportWidget : {};
    const buttons = isRecord(support.buttons) ? support.buttons : {};
    const texts = isRecord(support.customMessages) ? support.customMessages : {};
    const customMessages = { ...DEFAULT_MESSAGES };
    for (const key of MESSAGE_KEYS) {
        const text = texts[key];
        if (typeof text === 'string') customMessages[key] = text;
    }
    return {
        theme: oneOf(root.theme, THEMES, 'dark'),
        widgetState: oneOf(root.widgetState, STATES, 'normal'),
        widgetType: 'support',
        open: oneOf(root.open, OPEN_MODES, 'auto'),
        supportWidget: {
            position: oneOf(support.position, POSITIONS, 'bottom-right'),
            draggable: bool(support.draggable, false),
            expertImages: httpUrls(support.expertImages),
            buttons: {
                audio: bool(buttons.audio, true),
                video: bool(buttons.video, true),
                join: bool(buttons.join, true),
            },
            checkOnlineStatus: bool(support.checkOnlineStatus, false),
            isOnline: bool(support.isOnline, true),
            customMessages,
        },
    };
}

// The settings of a `data-mirotalk-auto` element: data-domain, data-room, data-name, data-theme,
// data-widget-state, data-open, data-position, data-draggable, data-check-online, data-is-online,
// data-expert-images and data-buttons (comma-separated), and the texts (data-heading, data-online-text...).
export function datasetOptions(data: Readonly<Record<string, string | undefined>>): {
    domain: string;
    room: string;
    name: string;
    init: WidgetInit;
} {
    const flag = (value: string | undefined) => (value === undefined ? undefined : value === 'true');
    const list = (value: string | undefined) =>
        value
            ?.split(',')
            .map((item) => item.trim())
            .filter(Boolean);
    const buttons = list(data.buttons);
    const customMessages: Partial<Messages> = {};
    for (const key of MESSAGE_KEYS) {
        const text = data[key];
        if (text !== undefined) customMessages[key] = text;
    }
    return {
        domain: data.domain ?? '',
        room: data.room ?? '',
        name: data.name ?? '',
        init: {
            theme: data.theme,
            widgetState: data.widgetState,
            open: data.open,
            supportWidget: {
                position: data.position,
                draggable: flag(data.draggable),
                expertImages: list(data.expertImages),
                buttons: buttons && Object.fromEntries(CALLS.map((call) => [call, buttons.includes(call)])),
                checkOnlineStatus: flag(data.checkOnline),
                isOnline: flag(data.isOnline),
                customMessages,
            },
        },
    };
}

// The app's address: "meet.example.com", "https://meet.example.com/" or, when empty, where this script came from.
export function serverUrl(domain: string, scriptOrigin: string): string {
    const value = domain.trim();
    if (!value) return scriptOrigin;
    return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).origin;
}

// An empty room or "random" is a room of this visitor's own.
export function widgetRoom(room: string): string {
    const value = room.trim();
    if (value && value !== 'random') return value;
    const bytes = crypto.getRandomValues(new Uint8Array(6));
    return `support-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

// The lobby's launch options (js/features/lobby/launch.ts): audio and video calls join right away (only in an
// iframe), Join opens the lobby to choose.
const CALL_PARAMS: Record<Call, Record<string, string>> = {
    audio: { mic: '1', cam: '0', join: '1' },
    video: { mic: '1', cam: '1', join: '1' },
    join: {},
};

export function meetingUrl(base: string, { room, name, call }: { room: string; name: string; call: Call }): string {
    const params = new URLSearchParams({ room, ...(name.trim() && { name: name.trim() }), ...CALL_PARAMS[call] });
    return `${base}/?${params.toString()}`;
}

// Where a call opens. A site may only show the app in an iframe if it's the app's own or listed in
// EMBED_ALLOWED_ORIGINS (the server tells, see WidgetInfo); anywhere else the browser would show an error in it.
export function openMode(open: OpenMode, { sameOrigin, embed }: { sameOrigin: boolean; embed: boolean }) {
    if (open !== 'auto') return open;
    return sameOrigin || embed ? 'iframe' : 'window';
}

async function fetchWidgetInfo(base: string, room: string): Promise<WidgetInfo | null> {
    try {
        const res = await fetch(`${base}/api/widget?${new URLSearchParams({ room }).toString()}`, {
            credentials: 'omit',
        });
        const body: unknown = res.ok ? await res.json() : null;
        if (!isRecord(body)) return null;
        return { embed: body.embed === true, ...(typeof body.online === 'boolean' && { online: body.online }) };
    } catch {
        return null;
    }
}

const ONLINE_POLL_MS = 30_000;
const LEAVE_WAIT_MS = 2000;
// What the meeting in the iframe may use.
const FRAME_ALLOW =
    'camera; microphone; display-capture; fullscreen; autoplay; clipboard-write; picture-in-picture; ' +
    'screen-wake-lock; speaker-selection';

const ICONS = {
    audio: ['M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'],
    video: ['M5 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M15 10l6-3v10l-6-3'],
    join: ['M10 17l5-5-5-5', 'M15 12H3', 'M14 4h5a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-5'],
    minimize: ['M5 12h14'],
    close: ['M6 6l12 12', 'M18 6L6 18'],
    popOut: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5'],
    end: ['M3 15c5-5 13-5 18 0l-2.5 2.5-3-1.5v-2.5a11 11 0 0 0-7 0V16l-3 1.5z'],
};

const CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
.widget {
    --bg: #181b22; --surface: #222631; --border: #2c3140; --text: #e8eaf0; --muted: #9aa1b2;
    --primary: #5b5ef0; --primary-hover: #4f46e5; --on-primary: #fff; --online: #22c55e; --offline: #6e768a;
    --danger: #dc2626; --shadow: rgba(0, 0, 0, 0.5);
    position: fixed; z-index: 2147483000; display: flex; flex-direction: column; align-items: flex-end; gap: 12px;
    color: var(--text); font: 14px/1.45 system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif;
}
.widget[data-theme='light'] {
    --bg: #ffffff; --surface: #eceef3; --border: #d5d9e2; --text: #1a1d24; --muted: #565d6d;
    --online: #15803d; --offline: #737a8c; --shadow: rgba(15, 23, 42, 0.18);
}
.widget[data-position='bottom-right'] { right: 20px; bottom: 20px; }
.widget[data-position='bottom-left'] { left: 20px; bottom: 20px; align-items: flex-start; }
.widget[data-position='top-right'] { right: 20px; top: 20px; }
.widget[data-position='top-left'] { left: 20px; top: 20px; align-items: flex-start; }
.card, .call {
    background: var(--bg); border: 1px solid var(--border); border-radius: 16px;
    box-shadow: 0 12px 32px var(--shadow); overflow: hidden;
}
.card { width: 340px; max-width: calc(100vw - 40px); }
.call {
    display: flex; flex-direction: column;
    width: min(420px, calc(100vw - 40px)); height: min(640px, calc(100vh - 40px));
}
.bar { display: flex; align-items: center; gap: 4px; padding: 8px 8px 8px 16px; }
.widget[data-draggable] .bar { cursor: move; touch-action: none; user-select: none; }
.title { flex: 1; font-weight: 600; font-size: 15px; }
svg { width: 18px; height: 18px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; flex: none; }
button { font: inherit; color: inherit; cursor: pointer; }
button:focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
.icon { display: grid; place-items: center; width: 32px; height: 32px; border: 0; border-radius: 8px; background: none; }
.icon:hover { background: var(--surface); }
.icon.end { background: var(--danger); color: #fff; }
.body { padding: 0 16px 16px; }
.experts { display: flex; margin-bottom: 8px; }
.experts img { width: 36px; height: 36px; border-radius: 50%; border: 2px solid var(--bg); object-fit: cover; }
.experts img + img { margin-left: -10px; }
p { margin: 0 0 8px; }
.subheading { color: var(--muted); }
.status { display: flex; align-items: center; gap: 8px; font-weight: 500; }
.dot { width: 8px; height: 8px; border-radius: 50%; background: var(--online); }
.status[data-online='false'] .dot { background: var(--offline); }
.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
.action {
    flex: 1 1 calc(50% - 4px); display: inline-flex; align-items: center; justify-content: center; gap: 8px;
    min-width: 0; padding: 11px 16px; border: 1px solid var(--primary); border-radius: 10px; font-weight: 600;
    background: var(--primary); color: var(--on-primary); white-space: nowrap;
}
.action:hover { background: var(--primary-hover); }
.action[data-call='join'] { flex-basis: 100%; background: transparent; color: var(--text); border-color: var(--border); }
.action[data-call='join']:hover { background: var(--surface); }
.action:disabled { opacity: 0.5; cursor: not-allowed; }
.connect { margin: 10px 0 0; text-align: center; font-size: 12px; color: var(--muted); }
footer { padding: 8px 16px; border-top: 1px solid var(--border); text-align: center; font-size: 12px; color: var(--muted); }
.frame { flex: 1; display: flex; background: #000; }
iframe { flex: 1; width: 100%; height: 100%; border: 0; }
.launcher {
    position: relative; display: grid; place-items: center; width: 56px; height: 56px; border: 0; border-radius: 50%;
    background: var(--primary); color: var(--on-primary); box-shadow: 0 8px 24px var(--shadow);
}
.launcher:hover { background: var(--primary-hover); }
.launcher svg { width: 26px; height: 26px; }
.live { position: absolute; top: 2px; right: 2px; width: 14px; height: 14px; border-radius: 50%; background: var(--online); border: 2px solid var(--bg); }
@media (max-width: 600px) {
    .widget[data-view='call'] { inset: 0 !important; }
    .widget[data-view='call'] .call { width: 100%; height: 100%; border-radius: 0; border: 0; }
}
`;

const SVG_NS = 'http://www.w3.org/2000/svg';

function icon(paths: readonly string[]): SVGSVGElement {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of paths) {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        svg.append(path);
    }
    return svg;
}

function h<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    attributes: Record<string, string> = {},
    ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
    el.append(...children);
    return el;
}

function iconButton(paths: readonly string[], label: string, onClick: () => void, className = 'icon') {
    const button = h('button', { type: 'button', class: className, 'aria-label': label, title: label }, icon(paths));
    button.addEventListener('click', onClick);
    return button;
}

// Constructed stylesheets aren't subject to the page's Content-Security-Policy; a <style> is the fallback for
// browsers without them (Safari before 16.4).
function applyStyles(root: ShadowRoot) {
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(CSS);
        root.adoptedStyleSheets = [sheet];
    } catch {
        root.append(h('style', {}, CSS));
    }
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

// Where /widget.js was loaded from, the default server; read while the script runs (currentScript is null later).
function currentScriptOrigin(): string {
    const script = document.currentScript;
    return script instanceof HTMLScriptElement && script.src ? new URL(script.src).origin : location.origin;
}

const scriptOrigin = typeof document === 'undefined' ? '' : currentScriptOrigin();

export class MiroTalkWidget {
    readonly #base: string;
    readonly #room: string;
    readonly #name: string;
    readonly #options: WidgetOptions;
    readonly #host = document.createElement('div');
    readonly #widget = h('div', { class: 'widget' });
    readonly #launcher: HTMLButtonElement;
    readonly #live = h('span', { class: 'live' });
    readonly #card = h('section', { class: 'card' });
    readonly #call = h('section', { class: 'call' });
    readonly #frameBox = h('div', { class: 'frame' });
    readonly #status = h('p', { class: 'status' });
    readonly #statusText = h('span');
    readonly #actions: HTMLButtonElement[] = [];
    #state: WidgetState;
    #ready: boolean;
    #online: boolean;
    #embed = false;
    #frame: HTMLIFrameElement | null = null;
    #poll = 0;

    // The same arguments as MiroTalk SFU's widget, so pages can switch with only the script's address.
    constructor(domain = '', room = '', name = '', init: WidgetInit = {}) {
        this.#base = serverUrl(domain, scriptOrigin);
        this.#room = widgetRoom(room);
        this.#name = name;
        this.#options = widgetOptions(init);
        const support = this.#options.supportWidget;
        const texts = support.customMessages;
        this.#state = this.#options.widgetState;
        // Checking first: the widget shows once the server has answered, not as offline until then.
        this.#ready = !support.checkOnlineStatus;
        this.#online = support.isOnline;

        this.#widget.dataset.theme = this.#options.theme;
        this.#widget.dataset.position = support.position;
        if (support.draggable) this.#widget.dataset.draggable = '';
        this.#launcher = h('button', { type: 'button', class: 'launcher', 'aria-label': texts.heading });
        this.#launcher.append(icon(ICONS.video), this.#live);
        this.#launcher.addEventListener('click', () => this.show());
        this.#buildCard(texts);
        this.#buildCall(texts);
        this.#widget.append(this.#call, this.#card, this.#launcher);

        this.#host.dataset.mirotalkWidget = '';
        const shadow = this.#host.attachShadow({ mode: 'open' });
        applyStyles(shadow);
        shadow.append(this.#widget);
        document.body.append(this.#host);
        this.#render();

        void this.#refresh();
        if (support.checkOnlineStatus) {
            this.#poll = window.setInterval(() => {
                if (!document.hidden) void this.#refresh();
            }, ONLINE_POLL_MS);
        }
    }

    show(): void {
        this.#state = 'normal';
        this.#render();
    }

    minimize(): void {
        this.#state = 'minimized';
        this.#render();
    }

    // Hides the widget (ending a call in it); show() brings it back.
    close(): void {
        this.#endCall();
        this.#state = 'closed';
        this.#render();
    }

    destroy(): void {
        window.clearInterval(this.#poll);
        this.#endCall();
        this.#host.remove();
    }

    #buildCard(texts: Messages) {
        const support = this.#options.supportWidget;
        const bar = h('div', { class: 'bar' }, h('span', { class: 'title' }, texts.heading));
        bar.append(
            iconButton(ICONS.minimize, texts.minimizeText, () => this.minimize()),
            iconButton(ICONS.close, texts.closeText, () => this.close()),
        );
        this.#draggable(bar);
        const body = h('div', { class: 'body' });
        if (support.expertImages.length) {
            const images = support.expertImages.map((src) => h('img', { src, alt: '', referrerpolicy: 'no-referrer' }));
            body.append(h('div', { class: 'experts' }, ...images));
        }
        if (texts.subheading) body.append(h('p', { class: 'subheading' }, texts.subheading));
        this.#status.append(h('span', { class: 'dot' }), this.#statusText);
        body.append(this.#status);
        const labels: Record<Call, string> = { audio: texts.audioText, video: texts.videoText, join: texts.joinText };
        const actions = h('div', { class: 'actions' });
        for (const call of CALLS.filter((c) => support.buttons[c])) {
            const button = h('button', { type: 'button', class: 'action', 'data-call': call }, icon(ICONS[call]));
            button.append(labels[call]);
            button.addEventListener('click', () => this.#start(call));
            this.#actions.push(button);
            actions.append(button);
        }
        body.append(actions);
        if (texts.connectText) body.append(h('p', { class: 'connect' }, texts.connectText));
        this.#card.setAttribute('aria-label', texts.heading);
        this.#card.append(bar, body);
        if (texts.poweredBy) this.#card.append(h('footer', {}, texts.poweredBy));
    }

    #buildCall(texts: Messages) {
        const bar = h('div', { class: 'bar' }, h('span', { class: 'title' }, texts.heading));
        bar.append(
            iconButton(ICONS.popOut, texts.popOutText, () => this.#popOut()),
            iconButton(ICONS.minimize, texts.minimizeText, () => this.minimize()),
            iconButton(ICONS.end, texts.endText, () => this.#endCall(), 'icon end'),
        );
        this.#draggable(bar);
        this.#call.setAttribute('aria-label', texts.heading);
        this.#call.append(bar, this.#frameBox);
    }

    async #refresh() {
        const info = await fetchWidgetInfo(this.#base, this.#room);
        this.#embed = info?.embed ?? false;
        if (this.#options.supportWidget.checkOnlineStatus) {
            if (info && info.online === undefined) {
                console.warn(`MiroTalk widget: add "${this.#room}" to WIDGET_ONLINE_ROOMS to check if it's online`);
            }
            this.#online = info?.online ?? false;
        }
        this.#ready = true;
        this.#render();
    }

    #start(call: Call) {
        const url = meetingUrl(this.#base, { room: this.#room, name: this.#name, call });
        const sameOrigin = new URL(this.#base).origin === location.origin;
        if (openMode(this.#options.open, { sameOrigin, embed: this.#embed }) === 'window') {
            window.open(url, '_blank', 'noopener');
            return;
        }
        const heading = this.#options.supportWidget.customMessages.heading;
        this.#frame = h('iframe', { src: url, allow: FRAME_ALLOW, title: heading });
        this.#frameBox.replaceChildren(this.#frame);
        // The call is bigger than the card: start it back in its corner, where it fits.
        for (const side of ['left', 'top', 'right', 'bottom']) this.#widget.style.removeProperty(side);
        this.#state = 'normal';
        this.#render();
    }

    // The call disappears at once, but its iframe stays until the meeting has left (see js/features/embed/),
    // or for LEAVE_WAIT_MS at most.
    #endCall() {
        const frame = this.#frame;
        if (!frame) return;
        this.#frame = null;
        this.#render();
        const done = new AbortController();
        const remove = () => {
            done.abort();
            frame.remove();
        };
        const timer = window.setTimeout(remove, LEAVE_WAIT_MS);
        window.addEventListener(
            'message',
            (e) => {
                if (e.source !== frame.contentWindow || !isRecord(e.data) || e.data.type !== 'mirotalk:left') return;
                window.clearTimeout(timer);
                remove();
            },
            { signal: done.signal },
        );
        const leave: EmbedCommand = { type: 'mirotalk:leave' };
        frame.contentWindow?.postMessage(leave, this.#base);
    }

    #popOut() {
        const url = this.#frame?.src;
        this.#endCall();
        if (url) window.open(url, '_blank', 'noopener');
    }

    #draggable(handle: HTMLElement) {
        handle.addEventListener('pointerdown', (e) => {
            if (!this.#options.supportWidget.draggable || e.button !== 0) return;
            if (e.target instanceof Element && e.target.closest('button')) return;
            const rect = this.#widget.getBoundingClientRect();
            const offsetX = e.clientX - rect.left;
            const offsetY = e.clientY - rect.top;
            const drag = new AbortController();
            handle.setPointerCapture(e.pointerId);
            handle.addEventListener(
                'pointermove',
                (move) => {
                    const left = clamp(move.clientX - offsetX, 0, window.innerWidth - rect.width);
                    const top = clamp(move.clientY - offsetY, 0, window.innerHeight - rect.height);
                    Object.assign(this.#widget.style, {
                        left: `${left}px`,
                        top: `${top}px`,
                        right: 'auto',
                        bottom: 'auto',
                    });
                },
                { signal: drag.signal },
            );
            for (const type of ['pointerup', 'pointercancel']) {
                handle.addEventListener(type, () => drag.abort(), { signal: drag.signal });
            }
        });
    }

    #render() {
        const inCall = Boolean(this.#frame);
        const minimized = this.#state === 'minimized';
        this.#host.style.display = this.#ready && this.#state !== 'closed' ? '' : 'none';
        this.#widget.dataset.view = inCall && !minimized ? 'call' : 'card';
        this.#launcher.hidden = !minimized;
        this.#live.hidden = !inCall;
        this.#card.hidden = minimized || inCall;
        this.#call.hidden = minimized || !inCall;
        const texts = this.#options.supportWidget.customMessages;
        this.#status.dataset.online = String(this.#online);
        this.#statusText.textContent = this.#online ? texts.onlineText : texts.offlineText;
        for (const button of this.#actions) button.disabled = !this.#online;
    }
}

function startAll(): void {
    for (const el of document.querySelectorAll<HTMLElement>('[data-mirotalk-auto]')) {
        const { domain, room, name, init } = datasetOptions(el.dataset);
        new MiroTalkWidget(domain, room, name, init);
    }
}

// Run as /widget.js in a page; imported by the unit tests in Node, where there's no page.
if (typeof document !== 'undefined') {
    Object.assign(window, { MiroTalkWidget });
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startAll, { once: true });
    else startAll();
}
