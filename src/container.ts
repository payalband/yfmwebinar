// SPDX-License-Identifier: AGPL-3.0-only
// Builds the app's services from the configuration, each given only what it needs (the routes get them from
// here, see routes/index.ts). Features that are turned off are null.
import path from 'node:path';
import { OIDC_CALLBACK_PATH, uploadStaging } from './config.ts';
import { createLogger } from './logger.ts';
import { createAttendance } from './services/attendance.ts';
import { createCaptions } from './services/captions.ts';
import { createCheckTokenIssuer } from './services/livekit/connection-check.ts';
import { createMeetingControls } from './services/host/meeting.ts';
import { createParticipantControls } from './services/host/participants.ts';
import { createRecordingControls } from './services/host/recording.ts';
import { createRoleControls } from './services/host/roles.ts';
import { createEgressEndedHandler, createStreamingControls } from './services/host/streaming.ts';
import { createWaitingRoomControls } from './services/host/waiting-room.ts';
import { createWebinarControls } from './services/host/webinar.ts';
import { createHostAuth } from './services/host-auth.ts';
import { createLivekitClients } from './services/livekit/clients.ts';
import { createRoomGateway } from './services/livekit/gateway.ts';
import { createFeedback } from './services/feedback.ts';
import { createMeetingLimit } from './services/meeting-limit.ts';
import { createLivekitProbe, createMetrics } from './services/metrics.ts';
import { createOidc } from './services/oidc.ts';
import { createRecorder } from './services/recording.ts';
import { createRecordingUploads } from './services/recording-uploads.ts';
import { createRoomAccess } from './services/room-access.ts';
import { createRoomMetaStore } from './services/room-meta-store.ts';
import { createRoomSettings } from './services/room-settings.ts';
import { createScheduledMeetings } from './services/scheduled-meetings.ts';
import { createS3Staging, createS3Storage } from './services/s3-storage.ts';
import { createSharedState } from './services/shared-state.ts';
import { createStreamer } from './services/streaming.ts';
import { createJoinIssuer, createTokenIssuer } from './services/livekit/tokens.ts';
import { createWaitingRoom } from './services/waiting-room.ts';
import { clientRecordingEvent, createWebhooks } from './services/webhooks.ts';
import { createWhiteboardBundle } from './services/whiteboard-bundle.ts';
import type { Config } from './config.ts';
import type { LivekitClientOverrides, LivekitClients } from './services/livekit/clients.ts';
import type { RoomGateway } from './services/livekit/gateway.ts';
import type { IssueJoin } from './services/livekit/tokens.ts';
import type { WebhookEvent } from './services/livekit/sdk.ts';
import type { SharedState } from './services/shared-state.ts';
import type { StoreInS3 } from './services/recording-uploads.ts';
import type { HostLookup } from './services/streaming.ts';
import type { Webhooks } from './services/webhooks.ts';
import type { RoomAccess } from './services/room-access.ts';
import type { RoomSettings } from './services/room-settings.ts';
import type { WaitingRoom } from './services/waiting-room.ts';
import type { Recorder } from './services/recording.ts';
import type { Streamer } from './services/streaming.ts';
import type { RecordingUploads } from './services/recording-uploads.ts';

// External services tests replace with in-memory fakes (see createServices).
export interface ServiceOverrides extends LivekitClientOverrides {
    storeInS3?: StoreInS3;
    lookup?: HostLookup;
    state?: SharedState;
}

const log = createLogger('app');

// Where uploaded in-browser recordings go: S3 when configured (`storeInS3(filePath, key, contentType)` can replace
// the S3 upload), and where the pieces collect until finished: on disk (the default) or, with
// CLIENT_RECORDING_STAGING=s3, in the bucket (see uploadStaging).
function uploadStorage(config: Config, storeInS3: StoreInS3 | undefined) {
    const s3 = config.recording?.s3;
    return {
        storeInS3: s3 ? storeInS3 || createS3Storage(s3) : null,
        ...(uploadStaging(config) === 's3' && s3 ? { staging: createS3Staging(s3) } : {}),
    };
}

// Recording and live streaming through LiveKit Egress, and recordings made in the host's browser (uploading
// them is optional, to S3 more so).
function createRecordingServices(
    config: Config,
    {
        state,
        livekit,
        webhooks,
        storeInS3,
        lookup,
    }: {
        state: SharedState;
        livekit: LivekitClients;
        webhooks: Webhooks;
        storeInS3: StoreInS3 | undefined;
        lookup: HostLookup | undefined;
    },
) {
    // There's an egress client whenever recording or live streaming is on (see createLivekitClients).
    const egress = livekit.egress;
    const recorder =
        config.recording?.enabled && egress
            ? createRecorder({ egressClient: egress, recording: config.recording, lock: state.lock('recorder') })
            : null;
    const streamer =
        config.streaming?.enabled && egress
            ? createStreamer({
                  egressClient: egress,
                  streaming: config.streaming,
                  lock: state.lock('streamer'),
                  ...(lookup ? { lookup } : {}),
              })
            : null;
    const clientRecording = config.clientRecording?.enabled ?? false;
    const uploads =
        clientRecording && config.clientRecording.uploads
            ? createRecordingUploads({
                  dir: config.clientRecording.dir,
                  maxBytes: config.clientRecording.maxBytes,
                  maxUploads: config.clientRecording.maxUploads,
                  minFreeBytes: config.clientRecording.minFreeBytes,
                  ...uploadStorage(config, storeInS3),
                  state,
                  onSaved: (saved) =>
                      webhooks
                          .send(clientRecordingEvent(saved))
                          .catch((err: unknown) => log.error('Webhook dispatch failed', { error: err })),
              })
            : null;
    uploads
        ?.recoverInterrupted()
        .catch((err: unknown) => log.error('Could not check interrupted uploads', { error: err }));
    return { recorder, streamer, clientRecording, uploads };
}

// Optional host sign-in. Its own secret, if set, so rotating the LiveKit keys doesn't sign hosts out (and the
// other way round).
function createAuthServices(config: Config) {
    const sessionSecret = config.hostAuth?.sessionSecret || config.livekit.apiSecret;
    const sso = config.hostAuth?.oidc
        ? createOidc(config.hostAuth.oidc, { secret: sessionSecret, callbackPath: OIDC_CALLBACK_PATH })
        : null;
    const hostAuth = createHostAuth({
        users: config.hostAuth?.users || [],
        secret: sessionSecret,
        sessionHours: config.hostAuth?.sessionHours,
        sso,
    });
    return { sso, hostAuth };
}

// What hosts and co-hosts do in a meeting, one service per area (services/host/).
function createHostServices({
    state,
    gateway,
    roomAccess,
    roomSettings,
    waitingRoom,
    recorder,
    streamer,
    uploads,
    issueJoin,
    onEnd,
}: {
    state: SharedState;
    gateway: RoomGateway;
    roomAccess: RoomAccess;
    roomSettings: RoomSettings;
    waitingRoom: WaitingRoom;
    recorder: Recorder | null;
    streamer: Streamer | null;
    uploads: RecordingUploads | null;
    issueJoin: IssueJoin;
    onEnd?: (room: string) => Promise<void>;
}) {
    return {
        participants: createParticipantControls({ gateway, roomAccess, roomSettings }),
        roles: createRoleControls({ gateway, roomAccess, roomSettings }),
        meeting: createMeetingControls({ gateway, roomSettings, waitingRoom, onEnd }),
        webinar: createWebinarControls({ gateway, roomAccess, roomSettings }),
        recording: createRecordingControls({
            gateway,
            roomAccess,
            roomSettings,
            recorder,
            uploads,
            lock: state.lock('recording-controls'),
        }),
        streaming: streamer
            ? createStreamingControls({ roomSettings, streamer, lock: state.lock('streaming-controls') })
            : null,
        waitingRoom: createWaitingRoomControls({ waitingRoom, roomAccess, roomSettings, issueJoin }),
    };
}

// The state app instances share (services/shared-state.ts): in memory standalone; with SCALING_MODE=distributed,
// the Redis one connectSharedState() returns, which must be passed in as `overrides.state`.
function sharedStateFor(config: Config, state: SharedState | undefined): SharedState {
    if (config.scaling?.distributed && !state?.distributed) {
        throw new Error('SCALING_MODE=distributed needs the shared state from connectSharedState() (Redis)');
    }
    return state ?? createSharedState();
}

// `overrides`: { roomService, egressClient, dispatchClient, storeInS3, lookup, state } (see above; `lookup`
// replaces node:dns for the hosts live streams go to, `state` is the shared state, see sharedStateFor).
export function createServices(config: Config, overrides: ServiceOverrides = {}) {
    const { url: livekitUrl, apiKey, apiSecret } = config.livekit;
    const state = sharedStateFor(config, overrides.state);
    const livekit = createLivekitClients(config, overrides);
    const gateway = createRoomGateway(livekit.rooms);
    const webhooks = createWebhooks(config.webhooks);
    const { recorder, streamer, clientRecording, uploads } = createRecordingServices(config, {
        state,
        livekit,
        webhooks,
        storeInS3: overrides.storeInS3,
        lookup: overrides.lookup,
    });
    const captions = config.captions?.enabled
        ? createCaptions({
              dispatchClient: livekit.dispatch(),
              gateway,
              captions: config.captions,
              lock: state.lock('captions'),
          })
        : null;
    const whiteboard = config.whiteboard?.enabled
        ? createWhiteboardBundle({ entry: path.join(config.rootDir, 'public/js/features/whiteboard/excalidraw.ts') })
        : null;
    const { sso, hostAuth } = createAuthServices(config);

    const waitingRoom = createWaitingRoom({ gateway, state });
    const meetingLimit = createMeetingLimit({
        gateway,
        waitingRoom,
        maxMinutes: config.meetingLimit?.maxMinutes,
        state,
    });
    const store = createRoomMetaStore(gateway, { lock: state.lock('room') });
    const roomAccess = createRoomAccess({
        gateway,
        store,
        kv: state.kv,
        hostRequired: hostAuth.enabled,
        meetingLimit,
    });
    const roomSettings = createRoomSettings({ gateway, store });
    const scheduledMeetings = createScheduledMeetings({
        kv: state.kv,
        lock: state.lock('scheduled-meetings'),
        filePath: config.scheduledMeetings?.file ?? '',
    });
    const attendance = config.attendance?.enabled ? createAttendance({ kv: state.kv }) : null;
    const issueToken = createTokenIssuer({ apiKey, apiSecret, ttl: config.tokenTtl });
    const issueJoin = createJoinIssuer({
        livekitUrl,
        issueToken,
        serverMedia: { recording: Boolean(recorder), streaming: Boolean(streamer), captions: Boolean(captions) },
        clientRecording: { enabled: clientRecording, uploads: Boolean(uploads) },
        whiteboardEnabled: Boolean(whiteboard),
        feedback: config.feedback?.enabled
            ? { minSeconds: config.feedback.minSeconds, url: config.feedback.url || null }
            : null,
        attendance: Boolean(attendance),
        meetingTitle: async (room) => (await scheduledMeetings.findByRoom(room))?.title ?? null,
    });
    const endedRoomKey = (room: string) => `ended-room:${room}`;
    const markRoomEnded = async (room: string): Promise<void> => {
        await state.kv.set(endedRoomKey(room), String(Date.now()));
        await scheduledMeetings.markEnded(room);
    };
    const isRoomEnded = async (room: string): Promise<boolean> =>
        Boolean(await state.kv.get(endedRoomKey(room))) || Boolean((await scheduledMeetings.findByRoom(room))?.endedAt);
    const host = createHostServices({
        state,
        gateway,
        roomAccess,
        roomSettings,
        waitingRoom,
        recorder,
        streamer,
        uploads,
        issueJoin,
        onEnd: markRoomEnded,
    });

    const probe = createLivekitProbe({
        roomService: livekit.rooms,
        egressClient: livekit.egress,
        cacheMs: config.metrics?.cacheMs,
    });
    const metrics = config.metrics?.enabled ? createMetrics({ probe, egressEnabled: Boolean(livekit.egress) }) : null;
    const feedback = config.feedback?.enabled ? createFeedback({ webhooks, metrics, kv: state.kv }) : null;

    // LiveKit's own events (routes/webhooks.ts): people joining and leaving are noted for the attendance report, and
    // a recording or live stream that ended is cleared from the room.
    const egressEnded = createEgressEndedHandler({ gateway, roomSettings });
    const onLivekitEvent = (event: WebhookEvent): void => {
        attendance
            ?.record(event)
            .catch((err: unknown) => log.warn('Could not note attendance', { room: event.room?.name, error: err }));
        const info = event.event === 'egress_ended' ? event.egressInfo : null;
        if (!info?.roomName || !info.egressId) return;
        egressEnded(info).catch((err: unknown) =>
            log.warn('Could not handle an ended egress', { room: info.roomName, error: err }),
        );
    };

    return {
        state,
        gateway,
        webhooks,
        recorder,
        streamer,
        clientRecording,
        uploads,
        captions,
        whiteboard,
        sso,
        hostAuth,
        scheduledMeetings,
        isRoomEnded,
        waitingRoom,
        roomAccess,
        issueJoin,
        host,
        probe,
        metrics,
        feedback,
        attendance,
        onLivekitEvent,
        verifier: livekit.verifier,
        // Whether a meeting is end-to-end encrypted, for the host routes that need to see or hear it.
        isE2ee: roomSettings.isE2ee,
        webhookReceiver: livekit.webhookReceiver,
        issueCheckToken: createCheckTokenIssuer({ gateway, livekitUrl, apiKey, apiSecret }),
    };
}

export type Services = ReturnType<typeof createServices>;
export type HostServices = Services['host'];
