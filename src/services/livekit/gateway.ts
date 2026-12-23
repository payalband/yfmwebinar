// SPDX-License-Identifier: AGPL-3.0-only
import { DataPacket_Kind, TrackSource } from 'livekit-server-sdk';
import { ATTENDEE_ATTRIBUTE, HAND_ATTRIBUTE, ROLE_ATTRIBUTE, isModerator } from '../../../shared/constants.ts';
import type { MediaPerms } from '../../../shared/room-meta.ts';
import { isNotFound, livekitError } from '../../errors.ts';
import { createLogger } from '../../logger.ts';
import type { Logger } from '../../logger.ts';
import { errorMessage } from '../../util.ts';
import type {
    CreateOptions,
    DataPacket_Kind as DataKind,
    ParticipantInfo,
    Room,
    SendDataOptions,
    TrackInfo,
    UpdateParticipantOptions,
} from 'livekit-server-sdk';

// The LiveKit server API calls the gateway makes, in the form it makes them (RoomServiceClient has these; tests pass
// in-memory fakes).
export interface RoomService {
    listRooms(names?: string[]): Promise<Room[]>;
    createRoom(options: CreateOptions): Promise<Room>;
    updateRoomMetadata(room: string, metadata: string): Promise<Room>;
    listParticipants(room: string): Promise<ParticipantInfo[]>;
    getParticipant(room: string, identity: string): Promise<ParticipantInfo>;
    updateParticipant(room: string, identity: string, options: UpdateParticipantOptions): Promise<ParticipantInfo>;
    mutePublishedTrack(room: string, identity: string, trackSid: string, muted: boolean): Promise<TrackInfo>;
    removeParticipant(room: string, identity: string): Promise<void>;
    deleteRoom(room: string): Promise<void>;
    sendData(room: string, data: Uint8Array, kind: DataKind, options: SendDataOptions): Promise<void>;
}

// How long (seconds) a room stays open with nobody in it, and after the last person left.
export type RoomTimeouts = Pick<CreateOptions, 'emptyTimeout' | 'departureTimeout'>;

// Error message keys (src/locales/<lng>/errors.json).
const MEETING_NOT_FOUND = 'meetingNotFound';
const PARTICIPANT_NOT_FOUND = 'participantNotFound';

export const ALL_MEDIA_PERMS: MediaPerms = Object.freeze({ mic: true, camera: true, screen: true });

// What a participant may publish: an empty list allows every source, the same as a token without
// canPublishSources.
export const publishSources = ({ mic, camera, screen }: MediaPerms): TrackSource[] => {
    if (mic && camera && screen) return [];
    const sources: TrackSource[] = [];
    if (camera) sources.push(TrackSource.CAMERA);
    if (mic) sources.push(TrackSource.MICROPHONE);
    if (screen) sources.push(TrackSource.SCREEN_SHARE, TrackSource.SCREEN_SHARE_AUDIO);
    return sources;
};

// A participant's permission. LiveKit replaces the old one as a whole, so it repeats the token's grant
// (see tokens.ts).
const permissionFor = ({ publish, media }: { publish: boolean; media: MediaPerms }) => {
    const canPublish = publish && (media.mic || media.camera || media.screen);
    return {
        canSubscribe: true,
        canPublish,
        canPublishData: true,
        canUpdateMetadata: false,
        canPublishSources: canPublish ? publishSources(media) : [],
    };
};

type ParticipantKind = ParticipantInfo['kind'];

// ParticipantInfo.Kind values (livekit-server-sdk doesn't re-export the enum), typed as that enum.
export const PARTICIPANT_KINDS: Readonly<Record<'STANDARD' | 'INGRESS' | 'EGRESS' | 'SIP' | 'AGENT', ParticipantKind>> =
    Object.freeze({ STANDARD: 0, INGRESS: 1, EGRESS: 2, SIP: 3, AGENT: 4 });

// Recorders (egress) and agents (e.g. live captions) are in the room, but they aren't people: moderation
// actions skip them and, like LiveKit, they don't count toward a room's max_participants.
export const isServiceParticipant = (p: Pick<ParticipantInfo, 'kind'>): boolean =>
    p.kind === PARTICIPANT_KINDS.EGRESS || p.kind === PARTICIPANT_KINDS.AGENT;

const liveTracks = (participant: Pick<ParticipantInfo, 'tracks'>, source: TrackSource): TrackInfo[] =>
    (participant.tracks || []).filter((t) => t.source === source && !t.muted);

const MEDIA_SOURCE = { mic: TrackSource.MICROPHONE, camera: TrackSource.CAMERA } as const;

export const hasLiveTrack = (participant: Pick<ParticipantInfo, 'tracks'>, kind: 'mic' | 'camera'): boolean =>
    liveTracks(participant, MEDIA_SOURCE[kind]).length > 0;

// Thin wrapper over LiveKit's RoomServiceClient that maps SDK failures to HttpErrors.
export function createRoomGateway(
    roomService: RoomService,
    { logger: log = createLogger('livekit') }: { logger?: Logger } = {},
) {
    const call = async <T>(fn: () => Promise<T>, notFound?: string): Promise<T> => {
        try {
            return await fn();
        } catch (err) {
            throw livekitError(err, notFound);
        }
    };

    // Mutes one participant's live `source` tracks. Returns how many were muted.
    const muteTracks = async (room: string, identity: string, source: TrackSource): Promise<number> => {
        const participant = await call(() => roomService.getParticipant(room, identity), PARTICIPANT_NOT_FOUND);
        const tracks = liveTracks(participant, source);
        await call(
            () => Promise.all(tracks.map((t) => roomService.mutePublishedTrack(room, identity, t.sid, true))),
            PARTICIPANT_NOT_FOUND,
        );
        return tracks.length;
    };

    // Mutes every live `source` track except `exceptIdentity`'s and hosts/co-hosts'. Returns the identities that were muted.
    // Participants who leave mid-way are skipped rather than failing the whole request.
    const muteAllTracks = async (room: string, exceptIdentity: string, source: TrackSource): Promise<string[]> => {
        const participants = await call(() => roomService.listParticipants(room), MEETING_NOT_FOUND);
        const targets = participants
            .filter((p) => p.identity !== exceptIdentity && !isModerator(p.attributes?.[ROLE_ATTRIBUTE]))
            .map((p) => ({ identity: p.identity, tracks: liveTracks(p, source) }))
            .filter((t) => t.tracks.length);
        const results = await Promise.allSettled(
            targets.map(async ({ identity, tracks }) => {
                await Promise.all(tracks.map((t) => roomService.mutePublishedTrack(room, identity, t.sid, true)));
                return identity;
            }),
        );
        const failure = results.find(
            (r): r is PromiseRejectedResult => r.status === 'rejected' && !isNotFound(r.reason),
        );
        if (failure) throw livekitError(failure.reason);
        return results.filter((r): r is PromiseFulfilledResult<string> => r.status === 'fulfilled').map((r) => r.value);
    };

    return {
        async getRoom(name: string): Promise<Room | null> {
            const [room] = await call(() => roomService.listRooms([name]));
            return room || null;
        },

        listRooms() {
            return call(() => roomService.listRooms());
        },

        // Without `timeouts`, the room gets the LiveKit server's own (livekit.yaml).
        createRoom(name: string, metadata: string, timeouts: RoomTimeouts = {}) {
            return call(() => roomService.createRoom({ name, metadata, ...timeouts }));
        },

        updateRoomMetadata(name: string, metadata: string) {
            return call(() => roomService.updateRoomMetadata(name, metadata), MEETING_NOT_FOUND);
        },

        listParticipants(room: string) {
            return call(() => roomService.listParticipants(room), MEETING_NOT_FOUND);
        },

        getParticipant(room: string, identity: string) {
            return call(() => roomService.getParticipant(room, identity), PARTICIPANT_NOT_FOUND);
        },

        // Merged into the participant's existing attributes; an empty value removes that attribute.
        setParticipantAttributes(room: string, identity: string, attributes: Record<string, string>) {
            return call(() => roomService.updateParticipant(room, identity, { attributes }), PARTICIPANT_NOT_FOUND);
        },

        // Returns the number of microphone tracks that were muted.
        muteMicrophone(room: string, identity: string) {
            return muteTracks(room, identity, TrackSource.MICROPHONE);
        },

        // Returns the number of camera tracks that were turned off; the participant can turn theirs back on.
        muteCamera(room: string, identity: string) {
            return muteTracks(room, identity, TrackSource.CAMERA);
        },

        muteAllMicrophones(room: string, exceptIdentity: string) {
            return muteAllTracks(room, exceptIdentity, TrackSource.MICROPHONE);
        },

        // Turns off every camera except `exceptIdentity`'s; participants can turn theirs back on.
        muteAllCameras(room: string, exceptIdentity: string) {
            return muteAllTracks(room, exceptIdentity, TrackSource.CAMERA);
        },

        // Grants or revokes which media sources a participant may publish (and optionally updates attributes at the
        // same time). LiveKit stops any disallowed tracks.
        setMediaPermissions(room: string, identity: string, media: MediaPerms, attributes?: Record<string, string>) {
            const permission = permissionFor({ publish: true, media });
            return call(
                () =>
                    roomService.updateParticipant(room, identity, {
                        permission,
                        ...(attributes ? { attributes } : {}),
                    }),
                PARTICIPANT_NOT_FOUND,
            );
        },

        // Webinar mode: brings an attendee on stage (they may publish what `media` allows) or
        // moves someone to the audience (view-only; LiveKit unpublishes their tracks). Either way their hand goes
        // down.
        setOnStage(room: string, identity: string, onStage: boolean, { media = ALL_MEDIA_PERMS } = {}) {
            const permission = permissionFor({ publish: onStage, media });
            const attributes = { [ATTENDEE_ATTRIBUTE]: onStage ? '' : '1', [HAND_ATTRIBUTE]: '' };
            return call(
                () => roomService.updateParticipant(room, identity, { permission, attributes }),
                PARTICIPANT_NOT_FOUND,
            );
        },

        removeParticipant(room: string, identity: string) {
            return call(() => roomService.removeParticipant(room, identity), PARTICIPANT_NOT_FOUND);
        },

        // Disconnects everyone and closes the room (any recording of it stops too).
        deleteRoom(room: string) {
            return call(() => roomService.deleteRoom(room), MEETING_NOT_FOUND);
        },

        // Best effort: a failed notification must not fail the host action that triggered it.
        // `identity` is one identity or a list of them; without it the message goes to everyone in the room.
        async notifyParticipant(
            room: string,
            identity: string | string[] | null,
            topic: string,
            payload: unknown,
        ): Promise<void> {
            try {
                const data = new TextEncoder().encode(JSON.stringify(payload));
                await roomService.sendData(room, data, DataPacket_Kind.RELIABLE, {
                    ...(identity ? { destinationIdentities: [identity].flat() } : {}),
                    topic,
                });
            } catch (err) {
                log.warn('Notify failed', { room, topic, error: errorMessage(err) });
            }
        },

        broadcast(room: string, topic: string, payload: unknown): Promise<void> {
            return this.notifyParticipant(room, null, topic, payload);
        },
    };
}

export type RoomGateway = ReturnType<typeof createRoomGateway>;
