// SPDX-License-Identifier: AGPL-3.0-only
// Mixes the meeting into one stream for recording in the host's browser: everyone's camera and shared screen
// drawn on a canvas, and everyone's microphone and screen-share audio mixed with Web Audio. It follows the
// room (people joining and leaving, cameras, mutes, screen shares, device switches) through LiveKit's events.
import {
    keepReceiving,
    liveAudioTracks,
    liveCamera,
    liveScreenShare,
    onRoomMediaChanged,
    stopKeepingReceiving,
} from '../../infrastructure/livekit/index.ts';
import type { Participant, Room, Track, TrackPublication } from '../../infrastructure/livekit/index.ts';
import { colorFor, displayName, initials, pictureOf, remotePeople } from '../../common/utils.ts';
import type { Rect } from '../../common/utils.ts';
import { getStageSnapshot } from '../tiles/index.ts';
import type { StageSnapshot } from '../tiles/index.ts';
import { recordingLayout } from './media.ts';
import type { Compositor } from './browser-recording.ts';

// Translated texts drawn on the recording.
export interface CompositorLabels {
    screen(name: string): string;
    more(count: number): string;
}

// A canvas track whose frames are taken when asked for (where the browser can).
const isCanvasTrack = (track: MediaStreamTrack): track is CanvasCaptureMediaStreamTrack =>
    'requestFrame' in track && typeof track.requestFrame === 'function';

const WIDTH = 1280;
const HEIGHT = 720;
const FPS = 30;
const BACKGROUND = '#0b0f17';
const TILE = '#1f2633';
const SPEAKING = '#22c55e';

// Ticks from a worker: timers on the page itself slow down to once a second (or less) while the tab is in the
// background, which would freeze the recording. Returns a function that stops the ticks.
function startTicker(fps: number, onTick: () => void): () => void {
    const source =
        'let t; onmessage = (e) => { clearInterval(t); if (e.data) t = setInterval(() => postMessage(0), e.data); };';
    const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
    try {
        const worker = new Worker(url);
        worker.onmessage = onTick;
        worker.postMessage(Math.round(1000 / fps));
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
        return () => worker.terminate();
    } catch {
        URL.revokeObjectURL(url);
        const timer = setInterval(onTick, 1000 / fps);
        return () => clearInterval(timer);
    }
}

export function createCompositor(
    room: Room,
    {
        labels,
        width = WIDTH,
        height = HEIGHT,
        fps = FPS,
    }: { labels: CompositorLabels; width?: number; height?: number; fps?: number },
): Compositor {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { alpha: false });
    if (!context) throw new Error('No 2D canvas to record the meeting on');
    const ctx: CanvasRenderingContext2D = context;

    const AudioContextImpl = window.AudioContext || window.webkitAudioContext;
    const audio = new AudioContextImpl();
    const mix = audio.createMediaStreamDestination();
    // Without a user gesture the browser may keep it suspended: the recording then has no sound.
    audio.resume().catch((err: unknown) => console.warn('Recording audio could not start', err));

    // Video elements the tracks play in, off screen. Sized so adaptive stream asks for enough resolution.
    const holder = document.createElement('div');
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText =
        'position:fixed;left:-10000px;top:0;width:1px;height:1px;overflow:hidden;pointer-events:none';
    document.body.append(holder);

    interface StageItem {
        key: string;
        p: Participant;
        type: 'camera' | 'screen';
        videoKey: string | null;
    }

    const stageSignature = (snap: StageSnapshot): string =>
        `${snap.fullscreen ?? ''}|${snap.featured.join(',')}|${snap.side.join(',')}`;

    // By `${identity}:${source}`.
    const videos = new Map<string, { pub: TrackPublication; track: Track; el: HTMLVideoElement }>();
    const sounds = new Map<MediaStreamTrack, MediaStreamAudioSourceNode>();
    let fullscreenItem: StageItem | null = null;
    let featuredItems: StageItem[] = [];
    let sideItems: StageItem[] = [];
    let layout = recordingLayout({ width, height, people: 0 });
    let lastStageKey = '';
    let dirty = true;
    let frame = 0;

    function addVideo(key: string, pub: TrackPublication, highRes: boolean): void {
        const track = pub.track;
        if (!track) return;
        const el = document.createElement('video');
        el.muted = true;
        el.playsInline = true;
        el.autoplay = true;
        el.style.cssText = highRes ? 'width:1280px;height:720px' : 'width:640px;height:360px';
        holder.append(el);
        track.attach(el);
        keepReceiving(pub);
        el.play().catch((err: unknown) => console.warn('A video in the recording could not play', key, err));
        videos.set(key, { pub, track, el });
    }

    function removeVideo(key: string): void {
        const entry = videos.get(key);
        videos.delete(key);
        if (!entry) return;
        entry.track.detach(entry.el);
        entry.el.remove();
        stopKeepingReceiving(entry.pub, entry.track);
    }

    function sync(snap: StageSnapshot = getStageSnapshot()): void {
        dirty = false;
        lastStageKey = stageSignature(snap);
        const everyone: Participant[] = [room.localParticipant, ...remotePeople(room)].filter(Boolean);
        const wantedVideo = new Map<string, { pub: TrackPublication; isScreen: boolean }>();
        const wantedAudio = new Set<MediaStreamTrack>();
        const available = new Map<string, StageItem>();
        const defaultPeople: StageItem[] = [];
        const defaultScreens: StageItem[] = [];
        for (const p of everyone) {
            const camera = liveCamera(p);
            const screen = liveScreenShare(p);
            const camKey = `${p.identity}:camera`;
            const camItem: StageItem = { key: camKey, p, type: 'camera', videoKey: camera ? camKey : null };
            available.set(camKey, camItem);
            defaultPeople.push(camItem);
            if (camera) wantedVideo.set(camKey, { pub: camera, isScreen: false });
            if (screen) {
                const screenKey = `${p.identity}:screen`;
                const screenItem: StageItem = { key: screenKey, p, type: 'screen', videoKey: screenKey };
                available.set(screenKey, screenItem);
                defaultScreens.push(screenItem);
                wantedVideo.set(screenKey, { pub: screen, isScreen: true });
            }
            liveAudioTracks(p).forEach((track) => wantedAudio.add(track));
        }

        const pickItems = (keys: string[]): StageItem[] =>
            keys.map((key) => available.get(key)).filter((item): item is StageItem => Boolean(item));

        fullscreenItem = snap.fullscreen ? (available.get(snap.fullscreen) ?? null) : null;
        if (fullscreenItem) {
            featuredItems = [];
            sideItems = [];
            layout = recordingLayout({ width, height, people: 0, screens: 0 });
        } else if (snap.featured.length || snap.side.length) {
            featuredItems = pickItems(snap.featured);
            sideItems = pickItems(snap.side);
            layout = recordingLayout({ width, height, people: sideItems.length, screens: featuredItems.length });
        } else {
            featuredItems = defaultScreens;
            sideItems = defaultPeople;
            layout = recordingLayout({ width, height, people: sideItems.length, screens: featuredItems.length });
        }

        // Request HD from adaptive stream for the tile shown fullscreen or in the spotlight.
        const highResKeys = new Set<string>();
        if (fullscreenItem?.videoKey) highResKeys.add(fullscreenItem.videoKey);
        for (const item of featuredItems) {
            if (item.videoKey) highResKeys.add(item.videoKey);
        }

        for (const [key, entry] of videos) {
            const wanted = wantedVideo.get(key);
            if (!wanted || wanted.pub.track !== entry.track) removeVideo(key);
        }
        for (const [key, { pub, isScreen }] of wantedVideo) {
            const highRes = isScreen || highResKeys.has(key);
            const existing = videos.get(key);
            const css = highRes ? 'width:1280px;height:720px' : 'width:640px;height:360px';
            if (!existing) addVideo(key, pub, highRes);
            else if (existing.el.style.cssText !== css) existing.el.style.cssText = css;
        }
        for (const [mst, node] of sounds) {
            if (wantedAudio.has(mst)) continue;
            node.disconnect();
            sounds.delete(mst);
        }
        for (const mst of wantedAudio) {
            if (sounds.has(mst)) continue;
            const node = audio.createMediaStreamSource(new MediaStream([mst]));
            node.connect(mix);
            sounds.set(mst, node);
        }
    }

    // Draws `el` into `r`, filling it (cover) or whole (contain). False if it has no picture yet.
    function drawVideo(el: HTMLVideoElement, r: Rect, cover: boolean): boolean {
        const vw = el.videoWidth;
        const vh = el.videoHeight;
        if (!vw || !vh || el.readyState < 2) return false;
        const scale = cover ? Math.max(r.w / vw, r.h / vh) : Math.min(r.w / vw, r.h / vh);
        if (cover) {
            const sw = r.w / scale;
            const sh = r.h / scale;
            ctx.drawImage(el, (vw - sw) / 2, (vh - sh) / 2, sw, sh, r.x, r.y, r.w, r.h);
        } else {
            const dw = vw * scale;
            const dh = vh * scale;
            ctx.drawImage(el, r.x + (r.w - dw) / 2, r.y + (r.h - dh) / 2, dw, dh);
        }
        return true;
    }

    // Signed-in hosts' pictures (see pictureOf), by link, once loaded. They're asked for with CORS: a picture from
    // another site drawn without it would stop the canvas from being recorded. One that fails stays null (initials).
    const pictures = new Map<string, HTMLImageElement | null>();
    function loadedPicture(url: string): HTMLImageElement | null {
        if (!url) return null;
        if (pictures.has(url)) {
            const known = pictures.get(url);
            return known?.complete && known.naturalWidth ? known : null;
        }
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.referrerPolicy = 'no-referrer';
        img.addEventListener('error', () => pictures.set(url, null));
        img.src = url;
        pictures.set(url, img);
        return null;
    }

    function drawAvatar(p: Participant, r: Rect): void {
        const radius = Math.min(r.w, r.h) * 0.2;
        const cx = r.x + r.w / 2;
        const cy = r.y + r.h / 2;
        ctx.fillStyle = colorFor(p.identity);
        ctx.beginPath();
        ctx.arc(cx, cy, radius, 0, Math.PI * 2);
        ctx.fill();
        const picture = loadedPicture(pictureOf(p));
        if (picture) {
            const side = Math.min(picture.naturalWidth, picture.naturalHeight);
            ctx.save();
            ctx.clip();
            ctx.drawImage(
                picture,
                (picture.naturalWidth - side) / 2,
                (picture.naturalHeight - side) / 2,
                side,
                side,
                cx - radius,
                cy - radius,
                radius * 2,
                radius * 2,
            );
            ctx.restore();
            return;
        }
        ctx.fillStyle = '#fff';
        ctx.font = `600 ${Math.round(radius * 0.8)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(initials(displayName(p)), cx, cy);
    }

    function drawLabel(text: string, r: Rect): void {
        const size = Math.max(11, Math.min(18, Math.round(r.h / 12)));
        ctx.font = `500 ${size}px system-ui, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const pad = Math.round(size / 2);
        const maxW = r.w - 4 * pad;
        let label = text;
        while (label.length > 1 && ctx.measureText(label).width > maxW) label = label.slice(0, -1);
        if (label !== text) label = `${label.slice(0, -1)}…`;
        const w = ctx.measureText(label).width + 2 * pad;
        const h = size + pad;
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
        ctx.fillRect(r.x + pad, r.y + r.h - h - pad, w, h);
        ctx.fillStyle = '#fff';
        ctx.fillText(label, r.x + 2 * pad, r.y + r.h - pad - h / 2);
    }

    function drawTile(item: StageItem, r: Rect, { border = true } = {}): void {
        const entry = item.videoKey ? videos.get(item.videoKey) : null;
        if (item.type === 'screen') {
            ctx.fillStyle = '#000';
            ctx.fillRect(r.x, r.y, r.w, r.h);
            if (entry) drawVideo(entry.el, r, false);
            drawLabel(labels.screen(displayName(item.p)), r);
            return;
        }
        ctx.fillStyle = TILE;
        ctx.fillRect(r.x, r.y, r.w, r.h);
        if (!entry || !drawVideo(entry.el, r, true)) drawAvatar(item.p, r);
        if (border && item.p.isSpeaking) {
            ctx.strokeStyle = SPEAKING;
            ctx.lineWidth = 3;
            ctx.strokeRect(r.x + 1.5, r.y + 1.5, r.w - 3, r.h - 3);
        }
        drawLabel(displayName(item.p), r);
    }

    function draw(): void {
        ctx.fillStyle = BACKGROUND;
        ctx.fillRect(0, 0, width, height);
        if (fullscreenItem) {
            drawTile(fullscreenItem, { x: 0, y: 0, w: width, h: height }, { border: false });
            return;
        }
        layout.screens.forEach((r, i) => {
            drawTile(featuredItems[i], r);
        });
        layout.people.forEach((r, i) => {
            drawTile(sideItems[i], r);
        });
        if (layout.more) {
            const r = layout.more;
            ctx.fillStyle = TILE;
            ctx.fillRect(r.x, r.y, r.w, r.h);
            ctx.fillStyle = '#fff';
            ctx.font = `600 ${Math.round(r.h / 5)}px system-ui, sans-serif`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(labels.more(layout.overflow), r.x + r.w / 2, r.y + r.h / 2);
        }
    }

    // Frames are captured when drawn (requestFrame), which also works while the tab is in the background.
    const captured = canvas.captureStream(0);
    const firstTrack = captured.getVideoTracks()[0];
    // Null where frames can't be asked for: the canvas is then captured at `fps`.
    const manualTrack = firstTrack && isCanvasTrack(firstTrack) ? firstTrack : null;
    let videoTrack: MediaStreamTrack | undefined = manualTrack ?? undefined;
    if (!videoTrack) {
        firstTrack?.stop();
        videoTrack = canvas.captureStream(fps).getVideoTracks()[0];
    }
    const stream = new MediaStream([videoTrack, ...mix.stream.getAudioTracks()]);

    const markDirty = () => {
        dirty = true;
    };
    const stopFollowing = onRoomMediaChanged(room, markDirty);
    document.addEventListener('fullscreenchange', markDirty);

    // Also re-checks every frame for stage layout changes (fullscreen, pin, spotlight, active speaker)
    // and every second for changes without an event (e.g. a track restarted on another device).
    const stopTicker = startTicker(fps, () => {
        const snap = getStageSnapshot();
        if (dirty || stageSignature(snap) !== lastStageKey || ++frame % fps === 0) sync(snap);
        draw();
        manualTrack?.requestFrame();
    });
    sync();
    draw();

    let stopped = false;
    return {
        stream,
        stop() {
            if (stopped) return;
            stopped = true;
            stopTicker();
            stopFollowing();
            document.removeEventListener('fullscreenchange', markDirty);
            [...videos.keys()].forEach(removeVideo);
            sounds.forEach((node) => node.disconnect());
            sounds.clear();
            stream.getTracks().forEach((track) => track.stop());
            audio.close().catch(() => {});
            holder.remove();
        },
    };
}
