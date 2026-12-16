// SPDX-License-Identifier: AGPL-3.0-only
import { child, els, setPressed, targetElement } from '../../common/dom.ts';
import {
    ALL_KINDS,
    DEVICE_KINDS,
    KIND_CONTEXT,
    canSelectSpeaker,
    getSelectedDevice,
    isBackCamera,
    listDevices,
    liveMediaTrack,
    onDevicesChanged,
    openCamera,
    saveDevice,
    stopStream,
} from '../media/index.ts';
import {
    MAX_CUSTOM_BACKGROUNDS,
    MAX_UPLOAD_MB,
    addCustomBackground,
    applyCameraEffect,
    applyMicEffect,
    canAddCustomBackground,
    customBackgroundsReady,
    customBackgroundsSupported,
    denoiseSupported,
    getBackground,
    getBackgroundImages,
    isDenoiseOn,
    removeCustomBackground,
    setBackground,
    setDenoise,
    videoEffectsSupported,
} from '../media/index.ts';
import type { BackgroundImage, CameraTrack } from '../media/index.ts';
import { bindLanguageSelect, locale, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import type { TranslateOptions } from '../../common/i18n.ts';
import type { LocalVideoTrack } from '../../infrastructure/livekit/index.ts';
import {
    localMicrophoneTrack,
    localCameraTrack as publishedCameraTrack,
    switchDevice,
} from '../../infrastructure/livekit/index.ts';
import { getPreviewTrack, restartPreviewIfOn, startPreviewMic } from '../media/index.ts';
import { state } from '../../core/state.ts';
import { requestLayout } from '../../common/ui/stage-layout.ts';
import { getToneUrl, setSoundsEnabled, soundsEnabled } from '../sounds/index.ts';
import { confirmDialog } from '../../common/ui/confirm.ts';
import { focusPanel, openModal, returnFocusFrom } from '../../common/ui/focus.ts';
import { closeOtherPanels, registerPanel } from '../../common/ui/panels.ts';
import { toast } from '../../common/ui/toast.ts';
import { fireAndForget, formatBytes, mediaErrorMessage } from '../../common/utils.ts';

let refreshSeq = 0;
let camPreviewSeq = 0;
let camPreviewKey: string | null = null;
let camPreviewStream: MediaStream | null = null;
let panelOpen = false;

// The same settings body is shown in a modal in the lobby and in a side panel in the room.
const isOpen = (): boolean => els.settingsDialog.open || panelOpen;

// The local camera track effects apply to: the published one in a room, the lobby preview otherwise.
const localCameraTrack = (): LocalVideoTrack | null | undefined =>
    state.room ? publishedCameraTrack(state.room) : getPreviewTrack();

// Reuse the camera that's already running (lobby preview or published track) instead of opening it twice.
const activeCameraTrack = (): MediaStreamTrack | null => liveMediaTrack(localCameraTrack());

// `key` names the message; anything else (an error message) is shown as is.
function showCameraPlaceholder({ key, text }: { key?: string; text?: string }): void {
    const el = child(els.settingsVideoPlaceholder, ':scope > :first-child');
    if (key) setI18n(el, key);
    else {
        el.removeAttribute('data-i18n');
        el.textContent = text ?? '';
    }
    els.settingsVideoPlaceholder.hidden = false;
}

// `camera` is the track the stream shows, to tell whether it's the back camera.
function showCameraStream(stream: MediaStream, camera: CameraTrack | null | undefined): void {
    els.settingsVideo.classList.toggle('back-camera', isBackCamera(camera));
    els.settingsVideo.srcObject = stream;
    els.settingsVideoPlaceholder.hidden = true;
}

function stopCameraPreview(): void {
    camPreviewSeq++;
    camPreviewKey = null;
    stopStream(camPreviewStream);
    camPreviewStream = null;
    els.settingsVideo.srcObject = null;
}

export async function updateCameraPreview(): Promise<void> {
    if (!isOpen()) return;
    const select = els.selects.videoinput;
    const shared = activeCameraTrack();
    // Only the running camera carries the effect; a camera opened just for this preview doesn't.
    els.backgroundHint.hidden = Boolean(shared) || getBackground() === 'none';
    // Respect the camera being turned off (in the room or the lobby) instead of opening it just for this preview.
    const camOff = !shared && (Boolean(state.room) || !state.camOn);
    const key = shared ? `shared:${shared.id}` : camOff ? 'off' : `own:${select.disabled ? '' : select.value}`;
    if (key === camPreviewKey) return;
    stopCameraPreview();
    camPreviewKey = key;
    if (shared) return showCameraStream(new MediaStream([shared]), localCameraTrack());
    if (camOff) return showCameraPlaceholder({ key: 'common:camera.off' });
    if (select.disabled || !select.value) return showCameraPlaceholder({ key: 'settings:camera.none' });

    const seq = camPreviewSeq;
    showCameraPlaceholder({ key: 'settings:camera.loading' });
    try {
        const stream = await openCamera(select.value);
        if (seq !== camPreviewSeq || !isOpen()) {
            stopStream(stream);
            return;
        }
        camPreviewStream = stream;
        showCameraStream(stream, stream.getVideoTracks()[0]);
    } catch (err) {
        if (seq === camPreviewSeq) showCameraPlaceholder({ text: mediaErrorMessage(err, 'camera', t) });
    }
}

function renderSelect(kind: MediaDeviceKind, devices: MediaDeviceInfo[]): boolean {
    const select = els.selects[kind];
    const ofKind = devices.filter((d) => d.kind === kind);
    const usable = ofKind.filter((d) => d.deviceId);
    const context = KIND_CONTEXT[kind];
    select.replaceChildren();
    if (!usable.length) {
        const hidden = ofKind.length > 0;
        select.append(messageOption(hidden ? 'settings:devices.blocked' : 'settings:devices.none', { context }));
        select.disabled = true;
        // Hidden ids mean permission is blocked (speakers are often hidden without it, so ignore them).
        return hidden && kind !== 'audiooutput';
    }
    usable.forEach((d, i) => {
        const option = new Option(d.label, d.deviceId);
        // Devices without a label (no permission yet) get a numbered name.
        if (!d.label) setI18n(option, 'settings:devices.numbered', { context, number: i + 1 });
        select.append(option);
    });
    const current = state.room?.getActiveDevice(kind) || getSelectedDevice(kind);
    select.value = current && usable.some((d) => d.deviceId === current) ? current : usable[0].deviceId;
    select.disabled = false;
    return false;
}

// A placeholder <option> (no device) showing a message.
function messageOption(key: string, values?: TranslateOptions): HTMLOptionElement {
    const option = new Option('', '');
    setI18n(option, key, values);
    return option;
}

async function refreshDevices(requestPermissions = false): Promise<void> {
    const seq = ++refreshSeq;
    if (requestPermissions) {
        DEVICE_KINDS.forEach((kind) => {
            els.selects[kind].replaceChildren(messageOption('settings:devices.loading'));
            els.selects[kind].disabled = true;
        });
    }
    let devices: MediaDeviceInfo[] = [];
    try {
        devices = await listDevices(requestPermissions);
    } catch (err) {
        console.warn('Unable to list media devices', err);
    }
    if (seq !== refreshSeq) return;

    const blocked = DEVICE_KINDS.map((kind) => renderSelect(kind, devices)).some(Boolean);
    els.settingsPermission.hidden = !blocked;
    els.testSpeaker.disabled = els.selects.audiooutput.disabled;
    void updateCameraPreview();
}

export function refreshDevicesIfOpen(): void {
    if (isOpen()) void refreshDevices();
}

function openSettingsDialog(): void {
    if (!els.settingsDialog.open) {
        els.settingsDialogHeader.after(els.settingsBody);
        showCameraPlaceholder({ key: 'settings:camera.loading' });
        openModal(els.settingsDialog);
    }
    void refreshDevices(true);
}

export function setSettingsOpen(value: boolean): void {
    if (value === panelOpen) return;
    panelOpen = value;
    // The Settings button is in the More menu, which is closed by then.
    if (!value) returnFocusFrom(els.settingsPanel, els.btnSettings, els.btnMore);
    els.settingsPanel.hidden = !value;
    setPressed(els.btnSettings, value, 'active');
    if (value) {
        closeOtherPanels('settings');
        els.settingsPanel.append(els.settingsBody);
        showCameraPlaceholder({ key: 'settings:camera.loading' });
        focusPanel(els.settingsPanel);
        void refreshDevices(true);
    } else {
        stopCameraPreview();
    }
    requestLayout();
}

async function selectDevice(kind: MediaDeviceKind, deviceId: string): Promise<void> {
    const prev = getSelectedDevice(kind);
    saveDevice(kind, deviceId);
    try {
        if (state.room) await switchDevice(state.room, kind, deviceId);
        else if (kind === 'videoinput') await restartPreviewIfOn();
        else if (kind === 'audioinput') await startPreviewMic();
    } catch (err) {
        saveDevice(kind, prev);
        toast(mediaErrorMessage(err, KIND_CONTEXT[kind], t), 'error');
        void refreshDevices();
    }
    if (kind === 'videoinput') void updateCameraPreview();
}

async function testSpeaker(): Promise<void> {
    const audio = new Audio(getToneUrl());
    const sinkId = els.selects.audiooutput.value;
    try {
        if (canSelectSpeaker && sinkId && audio.setSinkId) await audio.setSinkId(sinkId);
        await audio.play();
    } catch (err) {
        toast(
            t('settings:speaker.testFailed', { message: (err instanceof Error && err.message) || String(err) }),
            'error',
        );
    }
}

const BLUR_ICON =
    '<circle cx="12" cy="12" r="3"/><circle cx="6" cy="12" r="2"/><circle cx="18" cy="12" r="2"/>' +
    '<circle cx="12" cy="6" r="2"/><circle cx="12" cy="18" r="2"/><circle cx="6" cy="6" r="1.3"/>' +
    '<circle cx="18" cy="6" r="1.3"/><circle cx="6" cy="18" r="1.3"/><circle cx="18" cy="18" r="1.3"/>';
const NONE_ICON =
    '<path d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20ZM4 12a8 8 0 0 1 12.9-6.3L5.7 16.9A7.9 7.9 0 0 1 4 12Zm8 8a7.9 7.9 0 0 1-4.9-1.7L18.3 7.1A8 8 0 0 1 12 20Z"/>';

const UPLOAD_ICON = '<path d="M11 19v-6H5v-2h6V5h2v6h6v2h-6v6h-2Z"/>';
const DELETE_ICON =
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z"/></svg>';

function iconOption(labelKey: string, icon: string): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icon}</svg>`;
    const label = document.createElement('span');
    setI18n(label, labelKey);
    btn.append(label);
    return btn;
}

// Built-in images have a translated `labelKey`, uploads the `label` (file name) they were saved with.
function imageOption({
    label = '',
    labelKey,
    thumb,
}: Pick<BackgroundImage, 'label' | 'labelKey' | 'thumb'>): HTMLButtonElement {
    const btn = document.createElement('button');
    if (labelKey) setI18n(btn, `[title]${labelKey};[aria-label]${labelKey}`);
    else {
        btn.title = label;
        btn.setAttribute('aria-label', label);
    }
    btn.append(Object.assign(document.createElement('img'), { src: thumb, alt: '', loading: 'lazy' }));
    return btn;
}

function radioOption(id: string, btn: HTMLButtonElement): HTMLButtonElement {
    btn.type = 'button';
    btn.className = 'bg-option';
    btn.dataset.background = id;
    btn.setAttribute('role', 'radio');
    return btn;
}

// Uploaded backgrounds get a delete button in the top right corner (a sibling, as buttons can't nest).
function customOption(image: BackgroundImage): HTMLElement {
    const item = document.createElement('div');
    item.className = 'bg-item';
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'bg-delete';
    remove.dataset.delete = image.id;
    setI18n(remove, '[title]settings:background.delete;[aria-label]settings:background.deleteName', {
        name: image.label,
    });
    remove.innerHTML = DELETE_ICON;
    item.append(radioOption(image.id, imageOption(image)), remove);
    return item;
}

function uploadOption(): HTMLButtonElement {
    const btn = iconOption('settings:background.upload', UPLOAD_ICON);
    btn.type = 'button';
    btn.className = 'bg-option bg-upload';
    const key = 'settings:background.uploadTitle';
    setI18n(btn, `[title]${key};[aria-label]${key}`, {
        size: formatBytes(MAX_UPLOAD_MB * 1024 * 1024, locale()),
        max: MAX_CUSTOM_BACKGROUNDS,
    });
    btn.dataset.upload = '';
    return btn;
}

const radioOptions = (): HTMLButtonElement[] => [
    ...els.backgroundOptions.querySelectorAll<HTMLButtonElement>('.bg-option[role="radio"]'),
];

function renderBackgroundOptions(): void {
    const options = [
        radioOption('none', iconOption('settings:background.none', NONE_ICON)),
        radioOption('blur', iconOption('settings:background.blur', BLUR_ICON)),
        ...getBackgroundImages().map((image) =>
            image.custom ? customOption(image) : radioOption(image.id, imageOption(image)),
        ),
    ];
    if (canAddCustomBackground()) options.push(uploadOption());
    els.backgroundOptions.replaceChildren(...options);
    syncEffectsUi();
}

function syncEffectsUi(): void {
    const selected = getBackground();
    for (const btn of radioOptions()) {
        const checked = btn.dataset.background === selected;
        btn.setAttribute('aria-checked', String(checked));
        btn.tabIndex = checked ? 0 : -1;
    }
    els.denoiseToggle.checked = isDenoiseOn();
}

async function pickBackground(id: string): Promise<void> {
    if (id === getBackground()) return;
    setBackground(id);
    syncEffectsUi();
    const track = localCameraTrack();
    if (track) await applyCameraEffect(track);
    void updateCameraPreview();
}

async function uploadBackground(): Promise<void> {
    const file = els.backgroundUpload.files?.[0];
    els.backgroundUpload.value = '';
    if (!file) return;
    const tile = els.backgroundOptions.querySelector<HTMLButtonElement>('.bg-upload');
    if (tile) tile.disabled = true;
    try {
        const bg = await addCustomBackground(file);
        renderBackgroundOptions();
        await pickBackground(bg.id);
    } catch (err) {
        toast((err instanceof Error && err.message) || t('settings:background.uploadFailed'), 'error');
        if (tile) tile.disabled = false;
    }
}

async function deleteBackground(id: string): Promise<void> {
    const ok = await confirmDialog({
        title: t('settings:background.deleteTitle'),
        message: t('settings:background.deleteMessage'),
        confirmText: t('settings:background.deleteConfirm'),
        danger: true,
    });
    if (!ok) return;
    // Switch away first so the camera effect stops using the image.
    if (getBackground() === id) await pickBackground('none');
    try {
        await removeCustomBackground(id);
    } catch (err) {
        console.warn('Unable to delete background', err);
        toast(t('settings:background.deleteFailed'), 'error');
    }
    renderBackgroundOptions();
}

function onBackgroundClick(e: MouseEvent): void {
    const target = targetElement(e);
    const remove = target?.closest<HTMLElement>('.bg-delete');
    if (remove) {
        void deleteBackground(remove.dataset.delete ?? '');
        return;
    }
    if (target?.closest('.bg-upload')) return els.backgroundUpload.click();
    const btn = target?.closest<HTMLElement>('.bg-option[role="radio"]');
    if (btn) void pickBackground(btn.dataset.background ?? '');
}

const ARROW_STEPS: Partial<Record<string, number>> = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 };

// Radio group keyboard support: arrows move (and select) between backgrounds.
function onBackgroundKeydown(e: KeyboardEvent): void {
    const step = ARROW_STEPS[e.key];
    if (!step || !targetElement(e)?.matches('.bg-option[role="radio"]')) return;
    e.preventDefault();
    const options = radioOptions();
    const current = options.findIndex((btn) => btn.dataset.background === getBackground());
    const next = options[(current + step + options.length) % options.length];
    next.focus();
    void pickBackground(next.dataset.background ?? '');
}

function toggleDenoise(): void {
    setDenoise(els.denoiseToggle.checked);
    const mic = localMicrophoneTrack(state.room);
    if (mic) void applyMicEffect(mic);
}

function initEffects(): void {
    els.backgroundRow.hidden = !videoEffectsSupported;
    els.denoiseRow.hidden = !denoiseSupported;
    renderBackgroundOptions();
    if (customBackgroundsSupported) void customBackgroundsReady.then(renderBackgroundOptions);
    els.backgroundOptions.addEventListener('click', onBackgroundClick);
    els.backgroundOptions.addEventListener('keydown', onBackgroundKeydown);
    els.backgroundUpload.addEventListener('change', fireAndForget(uploadBackground));
    els.denoiseToggle.addEventListener('change', toggleDenoise);
}

export function initSettings(): void {
    initEffects();
    bindLanguageSelect(els.settingsLanguage);
    // The upload limit's size is formatted for the language.
    onLanguageChanged(renderBackgroundOptions);
    els.speakerRow.hidden = !canSelectSpeaker;
    els.speakerUnsupported.hidden = canSelectSpeaker;
    els.previewSettings.addEventListener('click', openSettingsDialog);
    els.btnSettings.addEventListener('click', () => setSettingsOpen(!panelOpen));
    els.settingsClose.addEventListener('click', () => setSettingsOpen(false));
    els.testSpeaker.addEventListener('click', fireAndForget(testSpeaker));
    els.soundsToggle.checked = soundsEnabled();
    els.soundsToggle.addEventListener('change', () => setSoundsEnabled(els.soundsToggle.checked));
    els.settingsDialog.addEventListener('close', stopCameraPreview);
    registerPanel('settings', { isOpen: () => panelOpen, close: () => setSettingsOpen(false) });
    for (const kind of ALL_KINDS) {
        const select = els.selects[kind];
        select.addEventListener('change', () => {
            if (select.value) void selectDevice(kind, select.value);
        });
    }
    onDevicesChanged(refreshDevicesIfOpen);
}
