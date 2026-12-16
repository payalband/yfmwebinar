// SPDX-License-Identifier: AGPL-3.0-only
// Virtual backgrounds and AI noise suppression powered by Longpipe (https://github.com/sb2702/longpipe),
// applied as LiveKit track processors. The SDK is only downloaded once an effect is turned on.
import {
    deleteStoredBackground,
    listStoredBackgrounds,
    prepareBackground,
    saveStoredBackground,
    storeSupported,
} from './background-store.ts';
import { countCameras } from './devices.ts';
import { locale, t } from '../../common/i18n.ts';
import { isCameraPublication, isMicrophonePublication } from '../../infrastructure/livekit/index.ts';
import * as storage from '../../infrastructure/storage.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf, formatBytes } from '../../common/utils.ts';
import type { LocalAudioTrack, LocalTrackPublication, LocalVideoTrack } from '../../infrastructure/livekit/index.ts';
import type { StoredBackground } from './background-store.ts';

// The effects SDK (@longpipe/livekit, served at SDK_URL). Types only: it's loaded by URL when first needed.
type EffectsSdk = typeof import('@longpipe/livekit');
type VideoEffect = InstanceType<EffectsSdk['LongpipeVideoProcessor']>;

// An uploaded background, with object URLs for its blobs.
export interface CustomBackground {
    id: string;
    label: string;
    url: string;
    thumbUrl: string;
}

// A background to pick: built in (its name translated from `labelKey`) or uploaded (its `label`).
export interface BackgroundImage {
    id: string;
    labelKey?: string;
    label?: string;
    thumb: string;
    custom: boolean;
}

const SDK_URL = '/vendor/longpipe-livekit.js';
const IMAGE_DIR = '/images/backgrounds';

// Their names are translated as settings:background.images.<id>.
export const BACKGROUND_IMAGES: readonly { id: string }[] = [
    { id: 'snowy-forest' },
    { id: 'modern-office' },
    { id: 'bookshelf' },
    { id: 'beach' },
    { id: 'mountain-lake' },
    { id: 'abstract-waves' },
    { id: 'living-room' },
    { id: 'cafe' },
    { id: 'minimal-wall' },
    { id: 'city-skyline' },
    { id: 'soft-gradient' },
    { id: 'dark-studio' },
];
const BUILT_IN_IDS = new Set(['none', 'blur', ...BACKGROUND_IMAGES.map((b) => b.id)]);
const CUSTOM_PREFIX = 'custom:';

export const MAX_CUSTOM_BACKGROUNDS = 6;
export const MAX_UPLOAD_MB = 10;
export const UPLOAD_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export const videoEffectsSupported = typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
export const denoiseSupported = typeof AudioWorkletNode !== 'undefined' && typeof WebAssembly !== 'undefined';
export const customBackgroundsSupported = videoEffectsSupported && storeSupported;

// Uploaded images: { id, label, url, thumbUrl } with object URLs for the IndexedDB blobs.
let customBackgrounds: CustomBackground[] = [];

// A guard on the prefix, so a string that isn't one stays a string (not `never`).
const isCustomId = (id: unknown): id is `${typeof CUSTOM_PREFIX}${string}` =>
    typeof id === 'string' && id.startsWith(CUSTOM_PREFIX);
const findCustom = (id: string): CustomBackground | undefined => customBackgrounds.find((b) => b.id === id);
const isKnownBackground = (id: string): boolean => BUILT_IN_IDS.has(id) || Boolean(findCustom(id));

function toCustomBackground({ id, label, image, thumb }: StoredBackground): CustomBackground {
    return { id, label, url: URL.createObjectURL(image), thumbUrl: URL.createObjectURL(thumb) };
}

function revokeCustom(bg: CustomBackground) {
    URL.revokeObjectURL(bg.url);
    URL.revokeObjectURL(bg.thumbUrl);
}

const storedBackground = storage.getBackground();
let background =
    videoEffectsSupported && (BUILT_IN_IDS.has(storedBackground) || isCustomId(storedBackground))
        ? storedBackground
        : 'none';
let denoise = denoiseSupported && storage.getDenoise();

// Resolves once uploaded backgrounds are loaded; a remembered upload that no longer exists falls back to none.
export const customBackgroundsReady: Promise<void> = (async () => {
    if (!customBackgroundsSupported) return;
    try {
        customBackgrounds = (await listStoredBackgrounds()).map(toCustomBackground);
    } catch (err) {
        console.warn('Unable to load uploaded backgrounds', err);
    }
    if (isCustomId(background) && !findCustom(background)) setBackground('none');
})();

// Built-in images have a `labelKey` (translated), uploads the `label` they were saved with.
export function getBackgroundImages(): BackgroundImage[] {
    return [
        ...BACKGROUND_IMAGES.map(({ id }) => ({
            id,
            labelKey: `settings:background.images.${id}`,
            thumb: `${IMAGE_DIR}/thumbs/${id}.jpg`,
            custom: false,
        })),
        ...customBackgrounds.map((b) => ({ id: b.id, label: b.label, thumb: b.thumbUrl, custom: true })),
    ];
}

export const canAddCustomBackground = (): boolean =>
    customBackgroundsSupported && customBackgrounds.length < MAX_CUSTOM_BACKGROUNDS;

function newCustomId() {
    const random = crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
    return `${CUSTOM_PREFIX}${random}`;
}

// Validates, resizes and stores an uploaded image. Errors carry a (translated) message suitable for the user.
export async function addCustomBackground(file: File): Promise<CustomBackground> {
    if (!canAddCustomBackground()) {
        throw new Error(t('errors:effects.tooManyBackgrounds', { max: MAX_CUSTOM_BACKGROUNDS }));
    }
    if (!UPLOAD_TYPES.includes(file.type)) throw new Error(t('errors:effects.badType'));
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
        throw new Error(t('errors:effects.tooLarge', { size: formatBytes(MAX_UPLOAD_MB * 1024 * 1024, locale()) }));
    }
    let blobs;
    try {
        blobs = await prepareBackground(file);
    } catch (err) {
        console.warn('Unable to read the image', err);
        throw new Error(t('errors:effects.unreadable'), { cause: err });
    }
    const record: StoredBackground = {
        id: newCustomId(),
        label: file.name.replace(/\.[^.]+$/, '').slice(0, 40) || t('settings:background.defaultName'),
        image: blobs.image,
        thumb: blobs.thumb,
        createdAt: Date.now(),
    };
    try {
        await saveStoredBackground(record);
    } catch (err) {
        console.warn('Unable to save the image', err);
        throw new Error(t('errors:effects.storageFull'), { cause: err });
    }
    const bg = toCustomBackground(record);
    customBackgrounds.push(bg);
    return bg;
}

// Callers switch away from the background first, so no processor still uses its URL.
export async function removeCustomBackground(id: string): Promise<void> {
    const bg = findCustom(id);
    if (!bg) return;
    await deleteStoredBackground(id);
    customBackgrounds = customBackgrounds.filter((b) => b !== bg);
    revokeCustom(bg);
    if (background === id) setBackground('none');
}

let sdk: EffectsSdk | null = null;
let sdkPromise: Promise<EffectsSdk> | null = null;

function loadSdk(): Promise<EffectsSdk> {
    sdkPromise ??= import(SDK_URL).then(
        (mod: EffectsSdk) => (sdk = mod),
        (err: unknown) => {
            sdkPromise = null;
            throw err;
        },
    );
    return sdkPromise;
}

export const getBackground = (): string => background;
export const isDenoiseOn = (): boolean => denoise;

export function setBackground(id: string): void {
    if (!isKnownBackground(id)) return;
    background = id;
    storage.setBackground(id);
    if (id !== 'none') loadSdk().catch(() => {});
}

export function setDenoise(on: boolean): void {
    denoise = denoiseSupported && on;
    storage.setDenoise(denoise);
    if (denoise) unlockEffectsAudio();
}

// Firefox keeps the denoise AudioContext suspended unless it's unlocked synchronously inside a user gesture.
export function unlockEffectsAudio(): void {
    if (!denoise) return;
    if (sdk) sdk.EffectsPipeline?.unlockAudio?.();
    else loadSdk().catch(() => {});
}

export function preloadEffects(): void {
    if (background !== 'none' || denoise) loadSdk().catch(() => {});
}

function backgroundInput(id: string): string {
    if (id === 'blur') return 'blur';
    if (isCustomId(id)) return findCustom(id)?.url ?? '';
    return new URL(`${IMAGE_DIR}/${id}.jpg`, location.href).href;
}

const reported = new Set<string>();
// `key`: a message in errors:effects.
function reportOnce(key: string) {
    if (reported.has(key)) return;
    reported.add(key);
    toast(t(`errors:effects.${key}`), 'error', 6000);
}

function onVideoError(err: unknown) {
    console.warn('Virtual background:', err);
    const type = fieldOf(err, 'type');
    if (type === 'no-backend') reportOnce('noBackend');
    else if (type === 'background-load') toast(t('errors:effects.backgroundLoad'), 'error');
    else if (fieldOf(err, 'fatal')) reportOnce('videoStopped');
}

function onDenoiseError(message: unknown) {
    console.warn('Noise suppression:', message);
    reportOnce('denoiseUnavailable');
}

// Processor changes on the same track must not interleave (e.g. quick clicks through backgrounds).
const queues = new WeakMap<object, Promise<unknown>>();
function enqueue(track: object, task: () => Promise<void>): Promise<void> {
    const run = (queues.get(track) || Promise.resolve()).then(task);
    queues.set(
        track,
        run.catch(() => {}),
    );
    return run;
}

// `key`: 'applyBackground' or 'applyDenoise' (errors:effects).
function handleApplyError(err: unknown, key: string) {
    // The track was stopped meanwhile (camera turned off, device switched, left the room).
    if (fieldOf(err, 'name') === 'TrackInvalidError') return;
    console.warn(`Unable to apply effect (${key})`, err);
    // Pipeline errors (they carry a `type`) were already reported through onError.
    if (!fieldOf(err, 'type')) toast(t(`errors:effects.${key}`), 'error');
}

const appliedBackground = new WeakMap<object, string>();

// The virtual background processor (named 'longpipe'), which can change its background in place.
const isVideoEffect = (processor: object): processor is VideoEffect => 'setBackground' in processor;

// Brings a local camera track (lobby preview or published) in line with the selected background.
export function applyCameraEffect(track: LocalVideoTrack | null | undefined): Promise<void> {
    if (!track) return Promise.resolve();
    return enqueue(track, async () => {
        await customBackgroundsReady;
        const id = background;
        const processor = track.getProcessor();
        if (id === 'none' || !videoEffectsSupported) {
            if (processor) await track.stopProcessor();
            return;
        }
        if (processor?.name === 'longpipe' && isVideoEffect(processor)) {
            if (appliedBackground.get(processor) === id) return;
            await processor.setBackground(backgroundInput(id));
            appliedBackground.set(processor, id);
            return;
        }
        const { LongpipeProcessor } = await loadSdk();
        const next = LongpipeProcessor({ background: backgroundInput(id), onError: onVideoError });
        await track.setProcessor(next);
        appliedBackground.set(next, id);
    }).catch((err: unknown) => handleApplyError(err, 'applyBackground'));
}

// A blank picture for the background effect to read while the camera is off.
function blankVideoTrack(): MediaStreamTrack | undefined {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 360 });
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return canvas.captureStream(1).getVideoTracks()[0];
}

// The blank picture each camera's effect reads while the camera is off.
const pausedInputs = new WeakMap<object, MediaStreamTrack>();

// Turning the camera off stops it. A background effect still reading it would be torn down mid-frame (its GPU
// pipeline ends with the camera), which can stall the page. So the effect first moves to a blank picture; when the
// camera comes back LiveKit hands it the new camera (setInputStream) and it carries on: nothing is rebuilt and the
// room is never shown without its background.
export function pauseCameraEffect(track: LocalVideoTrack | null | undefined): Promise<void> {
    if (!track) return Promise.resolve();
    return enqueue(track, async () => {
        const processor = track.getProcessor();
        const pipeline = processor && isVideoEffect(processor) ? processor.pipeline : undefined;
        if (!pipeline || pausedInputs.has(track)) return;
        const blank = blankVideoTrack();
        if (!blank) return;
        await pipeline.setInputStream(new MediaStream([blank]));
        pausedInputs.set(track, blank);
    }).catch((err: unknown) => console.warn('Could not pause the background effect', err));
}

// The camera is back on: the effect reads it again, so the blank picture goes.
export function resumeCameraEffect(track: LocalVideoTrack | null | undefined): void {
    if (!track) return;
    pausedInputs.get(track)?.stop();
    pausedInputs.delete(track);
}

// Brings a published microphone track in line with the noise suppression setting.
export function applyMicEffect(track: LocalAudioTrack | null | undefined): Promise<void> {
    if (!track) return Promise.resolve();
    return enqueue(track, async () => {
        const processor = track.getProcessor();
        if (!denoise) {
            if (processor) await track.stopProcessor();
            return;
        }
        if (processor?.name === 'longpipe-denoise') return;
        const { DenoiseProcessor } = await loadSdk();
        await track.setProcessor(DenoiseProcessor({ onError: onDenoiseError }));
    }).catch((err: unknown) => handleApplyError(err, 'applyDenoise'));
}

// Effects live on the track, so every camera / microphone you publish gets the selected ones.
export async function applyLocalEffects(pub: LocalTrackPublication): Promise<void> {
    if (isCameraPublication(pub)) {
        // Now that the camera runs, every camera is listed (for the switch camera button).
        void countCameras();
        await applyCameraEffect(pub.videoTrack);
    } else if (isMicrophonePublication(pub)) {
        await applyMicEffect(pub.audioTrack);
    }
}
