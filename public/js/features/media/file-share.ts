// SPDX-License-Identifier: AGPL-3.0-only
// Sharing a video file: it plays here and goes out as your screen share, with its sound. So everyone sees it like a
// shared screen (tiles, spotlight, drawing, recordings), the host's screen sharing rules apply, and the screen share
// button stops it. It stops by itself when the video ends.
import { t } from '../../common/i18n.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf } from '../../common/utils.ts';
import {
    localScreenShareTrack,
    onRoomMediaChanged,
    publishAsScreenShare,
    setScreenShare,
} from '../../infrastructure/livekit/index.ts';
import type { Room } from '../../infrastructure/livekit/index.ts';

// Chrome and Edge capture a <video> itself (HTMLMediaElement.captureStream, missing from TypeScript's DOM types).
interface CapturingVideo extends HTMLVideoElement {
    captureStream(): MediaStream;
}
const canCapture = (video: HTMLVideoElement): video is CapturingVideo => 'captureStream' in video;

export const fileShareSupported = (): boolean =>
    typeof AudioContext === 'function' &&
    ('captureStream' in HTMLMediaElement.prototype || 'requestVideoFrameCallback' in HTMLVideoElement.prototype);

const AUDIO_RESUME_TIMEOUT_MS = 500;

// Stops the file being shared: set while one is.
let stopCurrent: (() => void) | null = null;
// Created and resumed inside the button tap, before the OS file picker opens, so mobile browsers keep it running.
let pendingAudio: AudioContext | null = null;

export function unlockFileShareAudio(): void {
    if (typeof AudioContext !== 'function') return;
    if (!pendingAudio || pendingAudio.state === 'closed') pendingAudio = new AudioContext();
    if (pendingAudio.state !== 'running') void pendingAudio.resume().catch(() => {});
}

function takePendingAudio(): AudioContext {
    const audio = pendingAudio;
    pendingAudio = null;
    return audio && audio.state !== 'closed' ? audio : new AudioContext();
}

function discardPendingAudio(): void {
    const audio = pendingAudio;
    pendingAudio = null;
    if (audio && audio.state !== 'closed') void audio.close();
}

const isAudioRunning = (audio: AudioContext): boolean => audio.state === 'running';

async function ensureAudioRunning(audio: AudioContext): Promise<boolean> {
    if (isAudioRunning(audio)) return true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        await Promise.race([
            audio.resume(),
            new Promise<void>((resolve) => {
                timer = setTimeout(resolve, AUDIO_RESUME_TIMEOUT_MS);
            }),
        ]);
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
    return isAudioRunning(audio);
}

export function stopFileShare(): void {
    stopCurrent?.();
}

// The picture (and optionally the sound) of the playing video. Elsewhere (Safari, Firefox) the picture is drawn on a
// canvas at each new frame, which the browser may slow down while the tab is in the background.
function captureMedia(
    video: HTMLVideoElement,
    includeAudio: boolean,
): { track: MediaStreamTrack; audioTrack?: MediaStreamTrack; stop: () => void } {
    if (canCapture(video)) {
        const stream = video.captureStream();
        const audioTracks = stream.getAudioTracks();
        const [track] = stream.getVideoTracks();
        if (includeAudio) {
            const [audioTrack, ...extraAudio] = audioTracks;
            extraAudio.forEach((mediaTrack) => mediaTrack.stop());
            return {
                track,
                audioTrack,
                stop: () => {
                    track.stop();
                    audioTrack?.stop();
                },
            };
        }
        // Its sound goes out through Web Audio instead (see shareVideoFile).
        audioTracks.forEach((mediaTrack) => mediaTrack.stop());
        return { track, stop: () => track.stop() };
    }
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    let frame = 0;
    const draw = () => {
        if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
        }
        ctx?.drawImage(video, 0, 0);
        frame = video.requestVideoFrameCallback(draw);
    };
    draw();
    const [track] = canvas.captureStream().getVideoTracks();
    return {
        track,
        stop: () => {
            video.cancelVideoFrameCallback(frame);
            track.stop();
        },
    };
}

function loadVideo(video: HTMLVideoElement, url: string): Promise<void> {
    return new Promise((resolve, reject) => {
        video.addEventListener('loadeddata', () => resolve(), { once: true });
        video.addEventListener('error', () => reject(new Error(t('room:controls.shareFileUnplayable'))), {
            once: true,
        });
        video.src = url;
    });
}

const IMAGE_MAX_W = 1920;
const IMAGE_MAX_H = 1080;
const IMAGE_FPS = 5;

function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(t('room:controls.shareFileUnplayable')));
        img.src = url;
    });
}

async function shareImageFile(room: Room, file: File): Promise<void> {
    stopFileShare();
    const url = URL.createObjectURL(file);
    let stopped = false;
    const cleanups: (() => void)[] = [];
    const onStop = (fn: () => void) => (stopped ? fn() : cleanups.push(fn));
    const stop = () => {
        stopped = true;
        if (stopCurrent === stop) stopCurrent = null;
        cleanups.splice(0).forEach((fn) => fn());
    };
    stopCurrent = stop;
    onStop(() => URL.revokeObjectURL(url));

    let shared: MediaStreamTrack | undefined;
    const ours = () => Boolean(shared) && localScreenShareTrack(room) === shared;
    try {
        const img = await loadImage(url);
        if (stopped || !img.naturalWidth || !img.naturalHeight) {
            throw new Error(t('room:controls.shareFileUnplayable'));
        }
        const scale = Math.min(1, IMAGE_MAX_W / img.naturalWidth, IMAGE_MAX_H / img.naturalHeight);
        const width = Math.max(2, Math.round((img.naturalWidth * scale) / 2) * 2);
        const height = Math.max(2, Math.round((img.naturalHeight * scale) / 2) * 2);
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        const draw = () => ctx?.drawImage(img, 0, 0, width, height);
        draw();
        const timer = setInterval(draw, Math.round(1000 / IMAGE_FPS));
        onStop(() => clearInterval(timer));
        const [track] = canvas.captureStream(IMAGE_FPS).getVideoTracks();
        onStop(() => track.stop());
        shared = track;
        await publishAsScreenShare(room, track);
        if (stopped) {
            if (ours()) await setScreenShare(room, false).catch(() => {});
            return;
        }
        onStop(onRoomMediaChanged(room, () => ours() || stop()));
    } catch (err) {
        stop();
        if (ours()) await setScreenShare(room, false).catch(() => {});
        throw err;
    }
}

// Plays `file` (video or image/screenshot) and publishes it as your screen share (stop any other screen share first).
export async function shareVideoFile(room: Room, file: File): Promise<void> {
    if (file.type.startsWith('image/')) {
        discardPendingAudio();
        await shareImageFile(room, file);
        return;
    }
    stopFileShare();
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.playsInline = true;
    video.muted = false;
    let stopped = false;
    const cleanups: (() => void)[] = [];
    // Runs `fn` when the share stops, or now if it already has (e.g. you left while it was starting).
    const onStop = (fn: () => void) => (stopped ? fn() : cleanups.push(fn));
    const stop = () => {
        stopped = true;
        if (stopCurrent === stop) stopCurrent = null;
        cleanups.splice(0).forEach((fn) => fn());
    };
    stopCurrent = stop;
    onStop(() => {
        video.pause();
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
    });
    // Consume and wake the AudioContext synchronously inside the picker's change event.
    const audio = takePendingAudio();
    onStop(() => {
        if (audio.state !== 'closed') void audio.close();
    });
    if (audio.state !== 'running') void audio.resume().catch(() => {});
    let shared: MediaStreamTrack | undefined;
    const ours = () => Boolean(shared) && localScreenShareTrack(room) === shared;
    try {
        await loadVideo(video, url);
        // Audio files have no picture to share.
        if (!video.videoWidth) throw new Error(t('room:controls.shareFileUnplayable'));
        const audioReady = await ensureAudioRunning(audio);
        if (stopped) return;
        let webAudioTrack: MediaStreamTrack | undefined;
        if (audioReady) {
            // The sound goes both to the meeting and to your speakers, so you hear what you share.
            const source = audio.createMediaElementSource(video);
            const out = audio.createMediaStreamDestination();
            source.connect(out);
            source.connect(audio.destination);
            [webAudioTrack] = out.stream.getAudioTracks();
        } else if (audio.state !== 'closed') {
            // Close the suspended context before playing so it doesn't hijack the element's audio output.
            void audio.close();
        }
        let playMuted = false;
        try {
            await video.play();
        } catch (err) {
            if (fieldOf(err, 'name') !== 'NotAllowedError') throw err;
            video.muted = true;
            playMuted = true;
            await video.play();
        }
        if (stopped) return;
        const media = captureMedia(video, !audioReady && !playMuted);
        onStop(media.stop);
        const audioTrack = playMuted ? undefined : audioReady ? webAudioTrack : media.audioTrack;
        if (!audioTrack) toast(t('room:controls.shareFileNoAudio'), 'info', 5000);
        shared = media.track;
        await publishAsScreenShare(room, media.track, audioTrack);
        if (stopped) {
            if (ours()) await setScreenShare(room, false).catch(() => {});
            return;
        }
        // Anything else that ends the screen share (its button, the host, a webinar's audience) stops the file.
        onStop(onRoomMediaChanged(room, () => ours() || stop()));
        video.addEventListener(
            'ended',
            () => {
                if (ours()) setScreenShare(room, false).catch(stop);
                else stop();
            },
            { once: true },
        );
    } catch (err) {
        stop();
        // E.g. the picture went out but not its sound.
        if (ours()) await setScreenShare(room, false).catch(() => {});
        throw err;
    }
}
