// SPDX-License-Identifier: AGPL-3.0-only
import { CLIENT_RECORDING_MODES, isOneOf } from '../../../../shared/constants.ts';
import type { RecordingChoice } from '../../infrastructure/storage.ts';

// What this server and browser can do.
export interface RecordingAbilities {
    clientSupported: boolean;
    serverAvailable: boolean;
    uploadsAvailable: boolean;
}

// What the Record dialog starts with: your last choice ({ method, mode }), as far as this server and browser allow
// it. In-browser recording is picked when you chose it and the browser can, or when the server can't record;
// a mode that uploads only when uploads are on.
export function initialRecordingChoice(
    // Read back from storage, so its values may be anything.
    last: { [K in keyof RecordingChoice]?: unknown },
    { clientSupported, serverAvailable, uploadsAvailable }: RecordingAbilities,
): Required<RecordingChoice> {
    const method = (last.method === 'client' && clientSupported) || !serverAvailable ? 'client' : 'server';
    const mode = last.mode;
    const modeOk = isOneOf(CLIENT_RECORDING_MODES, mode) && (uploadsAvailable || mode === 'local');
    return { method, mode: modeOk ? mode : 'local' };
}
