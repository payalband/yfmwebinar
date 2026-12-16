// SPDX-License-Identifier: AGPL-3.0-only
import { HOST_MESSAGES, HOST_TOPIC, isModerator } from '../../../shared/constants.ts';
import { HttpError } from '../../errors.ts';
import { createKeyedLock } from '../rooms.ts';
import { noteOrStop, notifier } from './helpers.ts';
import { fieldOf } from '../../util.ts';
import type { KeyedLock } from '../rooms.ts';
import type { ClientRecordingMode } from '../../../shared/constants.ts';
import type { RecordingUpload } from '../../../shared/api.ts';
import type { HostMessage } from '../../../shared/protocol.ts';
import type { RoomGateway } from '../livekit/gateway.ts';
import type { RoomAccess } from '../room-access.ts';
import type { RoomSettings } from '../room-settings.ts';
import type { Recorder } from '../recording.ts';
import type { RecordingUploads } from '../recording-uploads.ts';

// What recorder.stop throws when, either way, nothing is recording anymore: it wasn't, or the recording failed.
const NOTHING_RECORDING = new Set(['notRecording', 'recordingNotSaved']);

// One recording at a time: the server's (`recorder`, LiveKit Egress) or one made in a host's browser (`uploads`
// keeps those sent to this server). Starting either kind checks for the other one and starts as one step.
// `recorder` and `uploads` are null when turned off.
export function createRecordingControls({
    gateway,
    roomAccess,
    roomSettings,
    recorder = null,
    uploads = null,
    lock = createKeyedLock(),
}: {
    gateway: Pick<RoomGateway, 'broadcast' | 'notifyParticipant'>;
    roomAccess: Pick<RoomAccess, 'currentRole'>;
    roomSettings: RoomSettings;
    recorder?: Recorder | null;
    uploads?: Pick<RecordingUploads, 'create'> | null;
    lock?: KeyedLock;
}) {
    const withRecordingLock = lock;
    // The routes only call these while the feature is on (see requireFeature in routes/host/recording.ts).
    const serverRecorder = (): Recorder => {
        if (!recorder) throw new HttpError(503, 'recordingDisabled');
        return recorder;
    };
    const uploadsOn = (): Pick<RecordingUploads, 'create'> => {
        if (!uploads) throw new HttpError(503, 'recordingUploadsDisabled');
        return uploads;
    };
    const notify = notifier(gateway);

    // LiveKit's room.isRecording flag lags behind egress by several seconds, so tell everyone right away.
    const announceRecording = (room: string, active: boolean) => {
        const message: HostMessage = { type: HOST_MESSAGES.RECORDING, active };
        return gateway.broadcast(room, HOST_TOPIC, message);
    };

    // Noted in the room metadata too (see serverRecordingOf): while the meeting is streamed live, LiveKit's
    // room.isRecording is true either way.
    async function startServerRecording(room: string): Promise<{ egressId: string; active: boolean }> {
        const result = await withRecordingLock(room, async () => {
            if (await roomSettings.activeClientRecording(room)) throw new HttpError(409, 'alreadyRecording');
            const started = await serverRecorder().start(room);
            await noteOrStop(
                () => roomSettings.setServerRecording(room, started.egressId),
                () => serverRecorder().stop(room),
            );
            return started;
        });
        if (result.active) await announceRecording(room, true);
        return result;
    }

    async function stopServerRecording(room: string) {
        let result;
        try {
            result = await serverRecorder().stop(room);
        } catch (err) {
            if (NOTHING_RECORDING.has(String(fieldOf(err, 'key'))))
                await roomSettings.clearServerRecording(room).catch(() => {});
            throw err;
        }
        await roomSettings.clearServerRecording(room);
        await announceRecording(room, false);
        return result;
    }

    // The browser records; the server only tells everyone (room metadata, see clientRecordingOf) and, for the
    // modes that upload, opens an upload only this host can use (see routes/recordings.ts).
    // Returns { id, upload? }.
    async function startClientRecording(
        room: string,
        identity: string,
        { mode, mimeType }: { mode: ClientRecordingMode; mimeType: string },
    ): Promise<{ id: string; upload?: RecordingUpload }> {
        const recording = await withRecordingLock(room, async () => {
            if (await recorder?.active(room)) throw new HttpError(409, 'alreadyRecording');
            return roomSettings.startClientRecording(room, identity);
        });
        try {
            const upload = mode === 'local' ? null : await uploadsOn().create({ room, identity, mode, mimeType });
            return { id: recording.id, ...(upload ? { upload } : {}) };
        } catch (err) {
            await roomSettings.stopClientRecording(room, { id: recording.id }).catch(() => {});
            throw err;
        }
    }

    // The person recording may always stop (even if they're no longer a host); hosts and co-hosts may stop
    // anyone's recording, whose browser is then told to stop. With `id`, only that recording is stopped
    // (a late request can't end a newer one). Returns who was recording.
    async function stopClientRecording(room: string, identity: string, id: string): Promise<string> {
        const current = await roomSettings.getClientRecording(room);
        if (!current || (id && current.id !== id)) throw new HttpError(409, 'notRecording');
        if (current.by !== identity && !isModerator(await roomAccess.currentRole(room, identity))) {
            throw new HttpError(403, 'notHost');
        }
        // Scoped to the recording that was checked, in case it changed meanwhile.
        const stopped = await roomSettings.stopClientRecording(room, { id: current.id });
        if (!stopped) throw new HttpError(409, 'notRecording');
        if (stopped.by !== identity) await notify(room, stopped.by, HOST_MESSAGES.STOP_RECORDING);
        return stopped.by;
    }

    return { startServerRecording, stopServerRecording, startClientRecording, stopClientRecording };
}

export type RecordingControls = ReturnType<typeof createRecordingControls>;
