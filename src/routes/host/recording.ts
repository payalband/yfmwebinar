// SPDX-License-Identifier: AGPL-3.0-only
import { Router } from 'express';
import { noStore } from '../../util.ts';
import { parseClientRecordingStart, parseStreamTarget } from '../../validation.ts';
import { requireFeature } from '../../middleware/require-feature.ts';
import type { RequestHandler } from 'express';
import type { RecordingControls } from '../../services/host/recording.ts';
import type { StreamingControls } from '../../services/host/streaming.ts';
import { fieldsOf } from '../../util.ts';
import { HttpError } from '../../errors.ts';

// Recording (services/host/recording.ts) and live streaming (services/host/streaming.ts), for hosts and
// co-hosts. `serverRecording` (egress), `clientRecording` (in the host's browser), `uploads` (of those
// recordings to this server) and `streaming` say what's turned on.
export function createRecordingRouter({
    recording,
    streaming = null,
    serverRecording = false,
    clientRecording = false,
    uploads = false,
    limiter,
    requireModerator,
    requireParticipant,
    requireUnencrypted,
}: {
    recording: RecordingControls;
    streaming?: StreamingControls | null;
    serverRecording?: boolean;
    clientRecording?: boolean;
    uploads?: boolean;
    limiter: RequestHandler;
    requireModerator: RequestHandler;
    requireParticipant: RequestHandler;
    requireUnencrypted: RequestHandler;
}) {
    const router = Router();
    const moderatorOnly: RequestHandler[] = [limiter, requireModerator];
    const serverRecordingEnabled = requireFeature(serverRecording, 'recordingDisabled');
    const clientRecordingEnabled = requireFeature(clientRecording, 'recordingDisabled');
    const streamingEnabled = requireFeature(streaming, 'streamingDisabled');
    // Only reached with live streaming on (streamingEnabled answers 503 otherwise).
    const streamingOn = (): StreamingControls => {
        if (!streaming) throw new HttpError(503, 'streamingDisabled');
        return streaming;
    };

    router.post('/recording/start', ...moderatorOnly, serverRecordingEnabled, requireUnencrypted, async (req, res) => {
        res.json({ ok: true, ...(await recording.startServerRecording(res.locals.host.room)) });
    });

    router.post('/recording/stop', ...moderatorOnly, serverRecordingEnabled, async (req, res) => {
        res.json({ ok: true, ...(await recording.stopServerRecording(res.locals.host.room)) });
    });

    // Body `{ mode: 'local' | 'stream' | 'after', mimeType }`.
    router.post('/recording/client/start', ...moderatorOnly, clientRecordingEnabled, noStore, async (req, res) => {
        const options = parseClientRecordingStart(req.body, { uploads });
        const { room, identity } = res.locals.host;
        res.json({ ok: true, mode: options.mode, ...(await recording.startClientRecording(room, identity, options)) });
    });

    // Anyone in the meeting may ask; see stopClientRecording for who may stop whose recording. Body `{ id }`.
    router.post('/recording/client/stop', limiter, clientRecordingEnabled, requireParticipant, async (req, res) => {
        const { room, identity } = res.locals.participant;
        const requested = fieldsOf(req.body).id;
        const id = typeof requested === 'string' ? requested.slice(0, 64) : '';
        res.json({ ok: true, by: await recording.stopClientRecording(room, identity, id) });
    });

    // Body `{ url, key }`: the platform's RTMP(S) URL and the stream key (or `{ url }` with the key in it). Neither
    // is logged or kept.
    router.post('/stream/start', ...moderatorOnly, streamingEnabled, requireUnencrypted, noStore, async (req, res) => {
        const target = parseStreamTarget(req.body);
        res.json({ ok: true, ...(await streamingOn().startStream(res.locals.host.room, target)) });
    });

    router.post('/stream/stop', ...moderatorOnly, streamingEnabled, async (req, res) => {
        res.json({ ok: true, ...(await streamingOn().stopStream(res.locals.host.room)) });
    });

    return router;
}
