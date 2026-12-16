// SPDX-License-Identifier: AGPL-3.0-only
import { createCameraTrack } from '../../infrastructure/livekit/index.ts';
import type { LocalVideoTrack } from '../../infrastructure/livekit/index.ts';
import { canSwitchCamera, countCameras, deviceOption, isBackCamera, switchCamera, watchCameras } from './devices.ts';
import { els, setPressed } from '../../common/dom.ts';
import { applyCameraEffect } from './effects.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { setState, state } from '../../core/state.ts';
import { toast } from '../../common/ui/toast.ts';
import { fieldOf, guarded, mediaErrorMessage } from '../../common/utils.ts';

let previewTrack: LocalVideoTrack | null = null;
let previewSeq = 0;

function showPlaceholder(key: string) {
    const label = els.previewPlaceholder.firstElementChild;
    if (label) setI18n(label, key);
    els.previewPlaceholder.hidden = false;
}

function syncSwitchButton() {
    els.previewSwitchCam.hidden = !canSwitchCamera();
    els.previewSwitchCam.disabled = !previewTrack;
    els.previewVideo.classList.toggle('back-camera', isBackCamera(previewTrack));
}

watchCameras(syncSwitchButton);

export async function startPreview(): Promise<void> {
    stopPreview();
    const seq = ++previewSeq;
    setPressed(els.previewMic, state.micOn);
    setPressed(els.previewCam, state.camOn);
    if (!state.camOn) {
        showPlaceholder('common:camera.off');
        return;
    }
    try {
        const track = await createCameraTrack(await deviceOption('videoinput'));
        if (seq !== previewSeq || !state.camOn || !els.room.hidden) {
            track.stop();
            return;
        }
        previewTrack = track;
        track.attach(els.previewVideo);
        els.previewPlaceholder.hidden = true;
        void countCameras();
        await applyCameraEffect(track);
    } catch (err) {
        console.warn('Preview failed', err);
        if (seq !== previewSeq) return;
        setState({ camOn: false });
        setPressed(els.previewCam, false);
        showPlaceholder(
            fieldOf(err, 'name') === 'NotAllowedError' ? 'lobby:preview.permissionDenied' : 'lobby:preview.unavailable',
        );
    }
}

export function stopPreview(): void {
    if (!previewTrack) return;
    previewTrack.detach(els.previewVideo);
    previewTrack.stop();
    previewTrack = null;
    syncSwitchButton();
}

export const getPreviewTrack = (): LocalVideoTrack | null => previewTrack;

// Hands the running preview track over (e.g. to publish it) without stopping it.
export function takePreviewTrack(): LocalVideoTrack | null {
    const track = previewTrack;
    previewTrack = null;
    track?.detach(els.previewVideo);
    syncSwitchButton();
    return track;
}

export function restartPreviewIfOn(): Promise<void> | undefined {
    if (state.camOn) return startPreview();
}

export const switchPreviewCamera = (): Promise<void> =>
    guarded('preview-switch-cam', async () => {
        const track = previewTrack;
        if (!track) return;
        els.previewSwitchCam.disabled = true;
        try {
            await switchCamera(track);
        } catch (err) {
            toast(mediaErrorMessage(err, 'camera', t), 'error');
        }
        syncSwitchButton();
    });
