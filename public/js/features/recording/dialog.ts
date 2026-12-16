// SPDX-License-Identifier: AGPL-3.0-only
// The recording dialog: how to record (on the server or in this browser, and how the file is kept), the recording
// in progress, and the recordings kept in this browser.
import { child, els, showError } from '../../common/dom.ts';
import { locale, setI18n, t } from '../../common/i18n.ts';
import { canStoreOnDisk } from './store.ts';
import { renderProgress, uploadText } from './saved-list.ts';
import { initialRecordingChoice } from './choice.ts';
import { state } from '../../core/state.ts';
import * as storage from '../../infrastructure/storage.ts';
import { openModal } from '../../common/ui/focus.ts';
import { formatBytes, formatDuration } from '../../common/utils.ts';
import { clientSupported, isRecording, local, meeting } from './session.ts';
import type { Item, MyRecording } from './session.ts';

// Shows the saved recordings in the dialog (see createSavedList).
let renderSaved: ((visible: readonly Item[]) => void) | null = null;
let dialogTimer: ReturnType<typeof setInterval> | undefined;

export const checked = (group: HTMLElement): string | undefined =>
    group.querySelector<HTMLInputElement>('input:checked')?.value;

function check(group: HTMLElement, value: string): void {
    const input = group.querySelector<HTMLInputElement>(`input[value="${value}"]`);
    if (input) input.checked = true;
}

const methodInput = (method: string): HTMLInputElement =>
    child<HTMLInputElement>(els.recordingMethods, `input[value="${method}"]`);

function showMethod(method: string, visible: boolean): void {
    const label = methodInput(method).closest('label');
    if (label) label.hidden = !visible;
}

// Your last choice, as far as this server and browser allow it.
function applyLastChoice(): void {
    const { method, mode } = initialRecordingChoice(storage.getRecordingChoice(), {
        clientSupported: clientSupported(),
        serverAvailable: state.capabilities.recording,
        uploadsAvailable: state.capabilities.recordingUploads,
    });
    check(els.recordingMethods, method);
    check(els.recordingModes, mode);
}

export function openRecordingDialog(): void {
    showError(els.recordingError, '');
    if (!els.recordingDialog.open) applyLastChoice();
    openModal(els.recordingDialog);
    renderDialog();
    clearInterval(dialogTimer);
    dialogTimer = setInterval(renderDialog, 1000);
}

function renderList(): void {
    const visible = local.items.filter((item) => item !== local.mine);
    renderSaved?.(visible);
    els.recordingSaved.hidden = !visible.length;
}

function renderSetup(): void {
    const client = checked(els.recordingMethods) === 'client';
    showMethod('server', state.capabilities.recording);
    showMethod('client', state.capabilities.clientRecording);
    methodInput('client').disabled = !clientSupported();
    setI18n(
        els.recordingClientText,
        clientSupported() ? 'room:recording.methodClientText' : 'room:recording.methodClientUnsupported',
    );
    els.recordingModes.hidden = !client;
    for (const label of els.recordingModes.querySelectorAll<HTMLElement>('[data-upload]')) {
        label.hidden = !state.capabilities.recordingUploads;
    }
    els.recordingNotice.hidden = !client;
    els.recordingMemory.hidden = !(client && !canStoreOnDisk() && checked(els.recordingModes) !== 'stream');
    const ready = client ? clientSupported() : state.capabilities.recording;
    els.recordingStart.disabled = Boolean(meeting.pending) || !ready;
}

function renderActive(rec: MyRecording): void {
    els.recordingActiveMode.textContent = t(`room:recording.modes.${rec.mode}`);
    const parts = [formatDuration(rec.duration ?? 0, locale()), formatBytes(rec.size, locale())];
    const upload = uploadText(rec);
    if (upload) parts.push(upload);
    els.recordingActiveStats.textContent = parts.join(' · ');
    renderProgress(els.recordingActiveProgress, rec);
    els.recordingStop.disabled = Boolean(meeting.pending) || rec.state !== 'recording';
}

export function renderDialog(): void {
    if (!els.recordingDialog.open) return;
    const setup = Boolean(state.room) && state.isModerator && !local.mine && !isRecording();
    els.recordingSetup.hidden = !setup;
    if (setup) renderSetup();
    els.recordingActive.hidden = !local.mine;
    if (local.mine) renderActive(local.mine);
    renderList();
    // Nothing left to show (e.g. someone else started recording).
    if (!setup && !local.mine && els.recordingSaved.hidden) els.recordingDialog.close();
}

export function initRecordingDialog(render: (visible: readonly Item[]) => void): void {
    renderSaved = render;
    els.recordingForm.addEventListener('change', renderDialog);
    els.recordingClose.addEventListener('click', () => els.recordingDialog.close());
    els.recordingDialog.addEventListener('close', () => clearInterval(dialogTimer));
}
