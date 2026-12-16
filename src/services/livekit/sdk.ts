// SPDX-License-Identifier: AGPL-3.0-only
// The LiveKit server SDK's types the other services use (egress requests and statuses). Only services/livekit/
// imports livekit-server-sdk, so an SDK upgrade touches this folder alone.
export {
    EgressStatus,
    EncodedFileOutput,
    EncodedFileType,
    EncodingOptionsPreset,
    S3Upload,
    StreamOutput,
    StreamProtocol,
} from 'livekit-server-sdk';

// Types only (erased at run time): what the rest of the server passes around or receives from LiveKit.
export type {
    AgentDispatchClient,
    ClaimGrants,
    EgressClient,
    EgressInfo,
    ParticipantInfo,
    Room,
    RoomServiceClient,
    TokenVerifier,
    TrackInfo,
    WebhookEvent,
    WebhookReceiver,
} from 'livekit-server-sdk';
