// SPDX-License-Identifier: AGPL-3.0-only
import { randomBytes } from 'node:crypto';
import { AccessToken } from 'livekit-server-sdk';
import { ATTENDEE_ATTRIBUTE, AVATAR_ATTRIBUTE, ROLE_ATTRIBUTE, ROLES } from '../../../shared/constants.ts';
import { ALL_MEDIA_PERMS, publishSources } from './gateway.ts';
import type { FeedbackSettings, JoinInfo } from '../../../shared/api.ts';
import type { MediaPerms } from '../../../shared/room-meta.ts';

export interface TokenRequest {
    name: string;
    room: string;
    isHost: boolean;
    // Reuses an existing participant's identity, which makes LiveKit replace that session.
    identity?: string;
    // Which media tracks this participant may publish initially.
    media?: MediaPerms;
    // A webinar attendee: may only watch and send data until a host brings them on stage.
    attendee?: boolean;
    // A signed-in host's picture (an https:// link from single sign-on), shown instead of their initials.
    picture?: string;
}

export type IssueToken = (request: TokenRequest) => Promise<{ identity: string; token: string }>;

export interface JoinRequest extends TokenRequest {
    locked: boolean;
    // The meeting is end-to-end encrypted: the server can't record, stream or caption it.
    e2ee?: boolean;
    hostKey?: string;
}

export type IssueJoin = (request: JoinRequest) => Promise<JoinInfo>;

export function makeIdentity(name: string): string {
    const slug =
        name
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-|-$/g, '') || 'guest';
    return `${slug}-${randomBytes(4).toString('hex')}`;
}

export function createTokenIssuer({
    apiKey,
    apiSecret,
    ttl,
}: {
    apiKey: string;
    apiSecret: string;
    ttl: string;
}): IssueToken {
    // `identity` reuses an existing participant's identity, which makes LiveKit replace that session.
    // Without `media` permissions, LiveKit refuses those tracks from this participant.
    // An `attendee` (webinar mode) may only watch and send data (chat, reactions) until a host brings them on stage.
    return async function issueToken({
        name,
        room,
        isHost,
        identity = makeIdentity(name),
        media = ALL_MEDIA_PERMS,
        attendee = false,
        picture = '',
    }) {
        const attributes: Record<string, string> = {
            ...(isHost ? { [ROLE_ATTRIBUTE]: ROLES.HOST } : {}),
            ...(attendee ? { [ATTENDEE_ATTRIBUTE]: '1' } : {}),
            ...(picture ? { [AVATAR_ATTRIBUTE]: picture } : {}),
        };
        const at = new AccessToken(apiKey, apiSecret, {
            identity,
            name,
            ttl,
            ...(Object.keys(attributes).length ? { attributes } : {}),
        });
        const allAllowed = media.mic && media.camera && media.screen;
        const canPublish = !attendee && (media.mic || media.camera || media.screen);
        at.addGrant({
            room,
            roomJoin: true,
            canPublish,
            canSubscribe: true,
            canPublishData: true,
            canUpdateOwnMetadata: false,
            ...(canPublish && !allAllowed ? { canPublishSources: publishSources(media) } : {}),
        });
        return { identity, token: await at.toJwt() };
    };
}

// What the server does with a meeting's audio and video, so it must see and hear it: `recording` (egress records it),
// `streaming` (egress streams it live) and `captions` (the captions agent transcribes it). None of it in an end-to-end
// encrypted meeting, which it can't decrypt; its host routes refuse them too (middleware/require-unencrypted.ts).
export interface ServerMedia {
    recording: boolean;
    streaming: boolean;
    captions: boolean;
}

const NO_SERVER_MEDIA: ServerMedia = Object.freeze({ recording: false, streaming: false, captions: false });

// Builds the response that lets a browser join a meeting (POST /api/token, or a guest let in from the waiting room).
// `serverMedia`: what the server can do with the meeting's media (see ServerMedia). `clientRecording`: hosts may
// record in their browser, and with `recordingUploads` upload the file to the server. `whiteboard`: hosts may open
// the shared whiteboard. `feedback`: everyone is asked to rate the meeting after leaving it. `attendance`: hosts
// and co-hosts may download the attendance report. `attendee`: joined a
// webinar as a view-only attendee. `e2ee`: the meeting is end-to-end encrypted.
export function createJoinIssuer({
    livekitUrl,
    issueToken,
    serverMedia,
    clientRecording = { enabled: false, uploads: false },
    whiteboardEnabled = false,
    feedback = null,
    attendance = false,
    meetingTitle = async () => null,
}: {
    livekitUrl: string;
    issueToken: IssueToken;
    serverMedia: ServerMedia;
    clientRecording?: { enabled: boolean; uploads: boolean };
    whiteboardEnabled?: boolean;
    feedback?: FeedbackSettings | null;
    attendance?: boolean;
    meetingTitle?: (room: string) => Promise<string | null>;
}): IssueJoin {
    return async function issueJoin({
        name,
        room,
        isHost,
        identity,
        locked,
        hostKey,
        media,
        attendee = false,
        e2ee = false,
        picture,
    }) {
        const [issued, title] = await Promise.all([
            issueToken({ name, room, isHost, identity, media, attendee, picture }),
            meetingTitle(room).catch(() => null),
        ]);
        return {
            token: issued.token,
            url: livekitUrl,
            identity: issued.identity,
            name,
            room,
            ...(title ? { title } : {}),
            isHost,
            locked,
            attendee,
            e2ee,
            ...(e2ee ? NO_SERVER_MEDIA : serverMedia),
            clientRecording: clientRecording.enabled,
            recordingUploads: clientRecording.enabled && clientRecording.uploads,
            whiteboard: whiteboardEnabled,
            feedback,
            attendance,
            ...(hostKey ? { hostKey } : {}),
        };
    };
}
