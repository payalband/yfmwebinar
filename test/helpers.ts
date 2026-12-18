// SPDX-License-Identifier: AGPL-3.0-only
// Shared fixtures for the server tests: in-memory LiveKit fakes and a throwaway HTTP server.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import i18next from 'i18next';
import type { i18n as I18n, ResourceLanguage } from 'i18next';
import {
    AccessToken,
    AgentDispatch,
    EgressInfo,
    EgressStatus,
    ParticipantInfo,
    ParticipantPermission,
    Room,
    TrackInfo,
} from 'livekit-server-sdk';
import type {
    CreateOptions,
    DataPacket_Kind,
    EncodedFileOutput,
    EncodedOutputs,
    ListEgressOptions,
    RoomCompositeOptions,
    SendDataOptions,
    StreamOutput,
    UpdateParticipantOptions,
} from 'livekit-server-sdk';
import { DEFAULT_LANGUAGE } from '../shared/languages.ts';
import type { Translate } from '../public/js/common/utils/format.ts';
import { createApp } from '../src/app.ts';
import { parseHostUsers } from '../src/config.ts';
import { loadConfig } from '../src/config/load.ts';
import type { Config } from '../src/config/load.ts';
import type { ServiceOverrides } from '../src/container.ts';
import type { RoomTimeouts } from '../src/services/livekit/gateway.ts';
import { configureLogger } from '../src/logger.ts';

configureLogger({ level: 'silent' });

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

// The value at `path` in parsed JSON (undefined where there's nothing), e.g. at(meta, 'live', 'id').
export const at = (value: unknown, ...path: (string | number)[]): unknown =>
    path.reduce<unknown>((v, key) => (isRecord(v) || Array.isArray(v) ? Reflect.get(v, key) : undefined), value);

// A source file by its JavaScript path (`x.js`), or its TypeScript twin (`x.ts`) once it has been migrated.
export function sourcePath(file: string): string {
    const ts = file.replace(/\.js$/, '.ts');
    return fs.existsSync(path.join(rootDir, ts)) ? ts : file;
}

// A source file (JavaScript or TypeScript) is a module, not a type declaration file.
export const isSourceFile = (file: string): boolean => /\.(?:js|ts)$/.test(file) && !file.endsWith('.d.ts');

export const clientLocalesDir = path.join(rootDir, 'public', 'locales');
export const serverLocalesDir = path.join(rootDir, 'src', 'locales');

// A JSON file of translations: keys to texts, or to more keys.
export interface LocaleTree {
    [key: string]: string | LocaleTree;
}

function isLocaleTree(value: unknown): value is LocaleTree {
    return isRecord(value) && Object.values(value).every((v) => typeof v === 'string' || isLocaleTree(v));
}

// { namespace: translations } for one language's JSON files in `dir`.
export function readLocale(dir: string, lng: string): Record<string, LocaleTree> {
    return Object.fromEntries(
        fs
            .readdirSync(path.join(dir, lng))
            .filter((file) => file.endsWith('.json'))
            .map((file) => {
                const json: unknown = JSON.parse(fs.readFileSync(path.join(dir, lng, file), 'utf8'));
                if (!isLocaleTree(json)) throw new Error(`${lng}/${file} is not a translation file`);
                return [path.basename(file, '.json'), json];
            }),
    );
}

// An i18next instance with the browser's translations, for testing client helpers that take `t`.
export function clientI18n(lng = DEFAULT_LANGUAGE): I18n {
    const i18n = i18next.createInstance();
    const resources: Record<string, ResourceLanguage> = Object.fromEntries(
        [...new Set([lng, DEFAULT_LANGUAGE])].map((l) => [l, readLocale(clientLocalesDir, l)]),
    );
    void i18n.init({
        initAsync: false,
        lng,
        fallbackLng: DEFAULT_LANGUAGE,
        resources,
        defaultNS: 'common',
        interpolation: { escapeValue: false },
    });
    return i18n;
}

// The browser's `t` in one language, as the client helpers take it.
export function clientT(lng = DEFAULT_LANGUAGE): Translate {
    const i18n = clientI18n(lng);
    return (key, options) => (options ? i18n.t(key, options) : i18n.t(key));
}

// The app's settings with every optional feature off (as when its settings are left out), for LiveKit at
// ws://localhost:7880.
export const config: Config = {
    ...loadConfig(
        {
            LIVEKIT_URL: 'ws://localhost:7880',
            LIVEKIT_API_KEY: 'testkey',
            LIVEKIT_API_SECRET: 'testsecret-testsecret-testsecret-1234',
            TOKEN_TTL: '1h',
            RATE_LIMIT_MAX: '50',
            CLIENT_RECORDING_ENABLED: 'false',
            WHITEBOARD_ENABLED: 'false',
            FEEDBACK_ENABLED: 'false',
            OG_ENABLED: 'false',
            HOST_USERS: '',
            SCHEDULED_MEETINGS_FILE: '',
        },
        { rootDir, version: 'test' },
    ),
    isProd: false,
    trustProxy: false,
};

// Test settings: the timings the services take from their settings (polling, timeouts) are short.
interface Timings {
    pollMs?: number;
    startTimeoutMs?: number;
    stopTimeoutMs?: number;
    redispatchMs?: number;
}

export const streamingConfig = (overrides: Partial<Config['streaming']> & Timings = {}, base: Config = config) => ({
    ...base,
    streaming: {
        enabled: true,
        layout: 'speaker',
        quality: '720p',
        allowedHosts: [],
        pollMs: 1,
        startTimeoutMs: 50,
        ...overrides,
    },
});

// Stands in for node:dns: every name is a public address, except names under .internal (private) and .invalid
// (unknown).
export async function fakeLookup(host: string): Promise<{ address: string; family: number }[]> {
    if (host.endsWith('.invalid'))
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' });
    return [{ address: host.endsWith('.internal') ? '10.0.0.5' : '142.250.80.46', family: 4 }];
}

export const recordingConfig = (overrides: Partial<Config['recording']> & Timings = {}) => ({
    ...config,
    recording: {
        enabled: true,
        layout: 'grid',
        quality: '720p',
        localDir: '/out',
        s3: null,
        pollMs: 1,
        startTimeoutMs: 50,
        stopTimeoutMs: 50,
        ...overrides,
    },
});

type TrackInit = NonNullable<ConstructorParameters<typeof TrackInfo>[0]>;

// A participant in the fake LiveKit room (`kind`: ParticipantInfo_Kind, e.g. 4 for an agent).
export interface FakeParticipant {
    identity: string;
    name?: string;
    kind?: ParticipantInfo['kind'];
    tracks?: TrackInit[];
    attributes: Record<string, string>;
    permission?: UpdateParticipantOptions['permission'];
}

export interface FakeRoom {
    metadata?: string;
    maxParticipants?: number;
    timeouts?: RoomTimeouts;
    participants: Map<string, FakeParticipant>;
}

// What a LiveKit token says about the participant who joins with it.
function tokenClaims(token: string): {
    room: string;
    identity: string;
    name: string;
    attributes: Record<string, string>;
} {
    const claims: unknown = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString());
    if (!isRecord(claims) || !isRecord(claims.video) || typeof claims.video.room !== 'string') {
        throw new Error('not a LiveKit room token');
    }
    const attributes: Record<string, string> = {};
    if (isRecord(claims.attributes)) {
        for (const [key, value] of Object.entries(claims.attributes))
            if (typeof value === 'string') attributes[key] = value;
    }
    return {
        room: claims.video.room,
        identity: typeof claims.sub === 'string' ? claims.sub : '',
        name: typeof claims.name === 'string' ? claims.name : '',
        attributes,
    };
}

const participantInfo = (p: FakeParticipant): ParticipantInfo =>
    new ParticipantInfo({
        identity: p.identity,
        name: p.name,
        kind: p.kind,
        tracks: (p.tracks ?? []).map((track) => new TrackInfo(track)),
        attributes: p.attributes,
        permission: p.permission ? new ParticipantPermission(p.permission) : undefined,
    });

// What the fakes were asked to do, e.g. ['kick', room, identity].
export type FakeCall = unknown[];

// In-memory stand-in for LiveKit's RoomServiceClient.
export function fakeRoomService() {
    const rooms = new Map<string, FakeRoom>();
    const calls: FakeCall[] = [];
    const notFound = () => Object.assign(new Error('not found'), { status: 404 });
    const roomOf = (name: string): FakeRoom => {
        const room = rooms.get(name);
        if (!room) throw notFound();
        return room;
    };
    return {
        rooms,
        calls,
        join(
            room: string,
            identity: string,
            tracks: TrackInit[] = [],
            attributes: Record<string, string> = {},
            name = '',
        ) {
            roomOf(room).participants.set(identity, { identity, name, tracks, attributes });
        },
        // Joins with a /api/token response the way LiveKit does: identity, name and attributes come from the token.
        connect({ token }: { token: string }, tracks: TrackInit[] = []) {
            const claims = tokenClaims(token);
            this.join(claims.room, claims.identity, tracks, { ...claims.attributes }, claims.name);
        },
        // Makes a claimed room look like its claim grace period has passed.
        expireClaim(room: string) {
            const meta: unknown = JSON.parse(roomOf(room).metadata ?? '{}');
            roomOf(room).metadata = JSON.stringify({
                ...(isRecord(meta) ? meta : {}),
                claimedAt: Date.now() - 120_000,
            });
        },
        async listRooms(names: string[] = [...rooms.keys()]): Promise<Room[]> {
            return names
                .filter((n) => rooms.has(n))
                .map((n) => {
                    const room = roomOf(n);
                    return new Room({
                        name: n,
                        metadata: room.metadata,
                        numParticipants: room.participants.size,
                        maxParticipants: room.maxParticipants ?? 0,
                    });
                });
        },
        async createRoom({ name, metadata, emptyTimeout, departureTimeout }: CreateOptions): Promise<Room> {
            rooms.set(name, { metadata, timeouts: { emptyTimeout, departureTimeout }, participants: new Map() });
            return new Room({ name, metadata });
        },
        async updateRoomMetadata(name: string, metadata: string): Promise<Room> {
            roomOf(name).metadata = metadata;
            return new Room({ name, metadata });
        },
        async listParticipants(room: string): Promise<ParticipantInfo[]> {
            return [...(rooms.get(room)?.participants.values() ?? [])].map(participantInfo);
        },
        async getParticipant(room: string, identity: string): Promise<ParticipantInfo> {
            const p = rooms.get(room)?.participants.get(identity);
            if (!p) throw notFound();
            return participantInfo(p);
        },
        async removeParticipant(room: string, identity: string): Promise<void> {
            if (!rooms.get(room)?.participants.delete(identity)) throw notFound();
            this.calls.push(['kick', room, identity]);
        },
        async deleteRoom(room: string): Promise<void> {
            if (!rooms.delete(room)) throw notFound();
            this.calls.push(['delete', room]);
        },
        async mutePublishedTrack(room: string, identity: string, sid: string, muted: boolean): Promise<TrackInfo> {
            this.calls.push(['mute', room, identity, sid, muted]);
            return new TrackInfo({ sid, muted });
        },
        // Like LiveKit, attributes are merged and an empty value removes the key; a permission replaces the old one.
        async updateParticipant(
            room: string,
            identity: string,
            { attributes, permission }: UpdateParticipantOptions = {},
        ): Promise<ParticipantInfo> {
            const p = rooms.get(room)?.participants.get(identity);
            if (!p) throw notFound();
            if (permission) {
                p.permission = permission;
                this.calls.push(['permission', room, identity, permission.canPublishSources]);
            }
            if (!attributes) return participantInfo(p);
            const merged = { ...p.attributes, ...attributes };
            p.attributes = Object.fromEntries(Object.entries(merged).filter(([, v]) => v !== ''));
            this.calls.push(['attributes', room, identity, attributes]);
            return participantInfo(p);
        },
        async sendData(room: string, data: Uint8Array, _kind: DataPacket_Kind, opts: SendDataOptions): Promise<void> {
            this.calls.push(['data', room, opts.destinationIdentities?.[0] ?? '*', new TextDecoder().decode(data)]);
        },
    };
}

export type FakeRoomService = ReturnType<typeof fakeRoomService>;

// The fake LiveKit room `name`, which must exist.
export function roomOf(svc: FakeRoomService, name: string): FakeRoom {
    const room = svc.rooms.get(name);
    if (!room) throw new Error(`no room ${name}`);
    return room;
}

// Someone in the fake LiveKit room `room`, who must be there.
export function participantOf(svc: FakeRoomService, room: string, identity: string): FakeParticipant {
    const p = roomOf(svc, room).participants.get(identity);
    if (!p) throw new Error(`${identity} is not in ${room}`);
    return p;
}

// The fake LiveKit room's metadata, parsed ({} without any).
export function roomMeta(svc: FakeRoomService, name: string): Record<string, unknown> {
    const meta: unknown = JSON.parse(roomOf(svc, name).metadata || '{}');
    return isRecord(meta) ? meta : {};
}

// LiveKit reports stream URLs with the stream key hidden.
const redact = (url: string): string => url.replace(/[^/]+$/, '{redacted}');

// An egress job in the fake EgressClient: what it was started with (`output`, `opts`) and what it reports.
export interface FakeEgress {
    egressId: string;
    roomName: string;
    status: EgressStatus;
    error?: string;
    output?: EncodedOutputs;
    opts?: RoomCompositeOptions;
    fileResults?: { filename: string; location: string }[];
    streamResults?: { url: string; status?: number }[];
}

// What an egress job was started with (the app must have started it).
export function startedWith(e: FakeEgress | undefined): { output: EncodedOutputs; opts: RoomCompositeOptions } {
    if (!e?.output) throw new Error('no egress was started');
    return { output: e.output, opts: e.opts ?? {} };
}

export function fileOutput(output: EncodedOutputs): EncodedFileOutput {
    if (!output.file) throw new Error('the egress has no file output');
    return output.file;
}

export function streamOutput(output: EncodedOutputs): StreamOutput {
    if (!output.stream) throw new Error('the egress has no stream output');
    return output.stream;
}

// What LiveKit reports about an egress job: the request (file or stream outputs) and its results.
const egressInfo = (e: FakeEgress): EgressInfo =>
    new EgressInfo({
        egressId: e.egressId,
        roomName: e.roomName,
        status: e.status,
        error: e.error,
        request: e.output
            ? {
                  case: 'roomComposite',
                  value: {
                      fileOutputs: e.output.file ? [e.output.file] : [],
                      streamOutputs: e.output.stream ? [e.output.stream] : [],
                  },
              }
            : undefined,
        fileResults: e.fileResults,
        streamResults: e.streamResults,
    });

// The app passes its outputs as { file } or { stream }.
const outputsOf = (output: EncodedOutputs | EncodedFileOutput | StreamOutput): EncodedOutputs =>
    'urls' in output ? { stream: output } : 'filepath' in output ? { file: output } : output;

// In-memory stand-in for LiveKit's EgressClient. Egress starts in `startStatus` and completes on stop. Like LiveKit,
// it reports the request (file or stream outputs) and, for a stream that runs, its stream results.
export function fakeEgressClient({
    startStatus = EgressStatus.EGRESS_ACTIVE,
    startError = '',
}: { startStatus?: EgressStatus; startError?: string } = {}) {
    const egresses: FakeEgress[] = [];
    // Set to make starting an egress fail with it.
    const failWith = (): Error | null => null;
    return {
        egresses,
        failWith: failWith(),
        async listEgress({ roomName, egressId, active }: ListEgressOptions = {}): Promise<EgressInfo[]> {
            return egresses
                .filter(
                    (e) =>
                        (!roomName || e.roomName === roomName) &&
                        (!egressId || e.egressId === egressId) &&
                        (!active || e.status <= EgressStatus.EGRESS_ENDING),
                )
                .map(egressInfo);
        },
        async startRoomCompositeEgress(
            roomName: string,
            output: EncodedOutputs | EncodedFileOutput | StreamOutput,
            opts?: RoomCompositeOptions,
        ): Promise<EgressInfo> {
            if (this.failWith) throw this.failWith;
            const outputs = outputsOf(output);
            const egress: FakeEgress = {
                egressId: `EG_${egresses.length}`,
                roomName,
                status: startStatus,
                error: startError,
                output: outputs,
                opts,
                fileResults: [],
                streamResults: [],
            };
            if (outputs.stream && startStatus === EgressStatus.EGRESS_ACTIVE) {
                egress.streamResults = outputs.stream.urls.map((url) => ({ url: redact(url), status: 0 }));
            }
            egresses.push(egress);
            return egressInfo({ ...egress, status: EgressStatus.EGRESS_STARTING, streamResults: [] });
        },
        async stopEgress(egressId: string): Promise<EgressInfo> {
            const egress = egresses.find((e) => e.egressId === egressId);
            if (!egress) throw new Error(`no egress ${egressId}`);
            egress.status = EgressStatus.EGRESS_COMPLETE;
            if (egress.output?.file) {
                const location = egress.output.file.filepath.replace('{time}', '2026-01-01T000000');
                egress.fileResults = [{ filename: location, location }];
            }
            return egressInfo(egress);
        },
    };
}

// In-memory stand-in for LiveKit's AgentDispatchClient. Unless `joins` is false (no worker running), a
// dispatched agent joins the room right away, as the captions agent does once a worker takes the job.
// The first `lost` dispatches are never taken by a worker (no job), as when LiveKit's job offer is turned down.
export function fakeDispatchClient(
    roomService: FakeRoomService,
    { joins = true, lost = 0 }: { joins?: boolean; lost?: number } = {},
) {
    const dispatches: AgentDispatch[] = [];
    let next = 0;
    return {
        dispatches,
        created: 0,
        async createDispatch(room: string, agentName: string): Promise<AgentDispatch> {
            const id = `AD_${next++}`;
            this.created++;
            const taken = joins && this.created > lost;
            const dispatch = new AgentDispatch({
                id,
                room,
                agentName,
                state: { jobs: taken ? [{ id: `AJ_${id}` }] : [] },
            });
            dispatches.push(dispatch);
            if (taken) {
                const identity = `agent-${dispatch.id}`;
                roomService.rooms.get(room)?.participants.set(identity, {
                    identity,
                    name: '',
                    kind: 4,
                    tracks: [],
                    attributes: { captions: 'whisper' },
                });
            }
            return dispatch;
        },
        async listDispatch(room: string): Promise<AgentDispatch[]> {
            return dispatches.filter((d) => d.room === room);
        },
        async deleteDispatch(id: string, room: string): Promise<void> {
            const i = dispatches.findIndex((d) => d.id === id && d.room === room);
            if (i >= 0) dispatches.splice(i, 1);
        },
    };
}

export const captionsConfig = () => ({
    ...config,
    captions: { enabled: true, agentName: 'mirotalk-lk-captions', pollMs: 1, startTimeoutMs: 50, redispatchMs: 5 },
});

// A server started by startServer: `request` sends JSON with an optional host token or cookie.
export interface TestServer {
    base: string;
    request(
        method: string,
        pathname: string,
        body?: unknown,
        options?: { token?: string; cookie?: string },
    ): Promise<Response>;
    post(pathname: string, body?: unknown, token?: string): Promise<Response>;
    close(): Promise<void>;
}

// Starts the app on a random port.
export async function startServer(appConfig: Config = config, deps: ServiceOverrides = {}): Promise<TestServer> {
    const server = createApp(appConfig, deps).listen(0);
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('the test server has no port');
    const base = `http://127.0.0.1:${address.port}`;
    const request: TestServer['request'] = (method, pathname, body, { token, cookie } = {}) =>
        fetch(`${base}${pathname}`, {
            method,
            headers: {
                'Content-Type': 'application/json',
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(cookie ? { Cookie: cookie } : {}),
            },
            ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
        });
    return {
        base,
        request,
        post: (pathname, body = {}, token) => request('POST', pathname, body, { token }),
        close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
}

// Sends a LiveKit webhook the way LiveKit does: JWT in Authorization with the body's sha256.
export async function sendLivekitEvent(
    base: string,
    event: Record<string, unknown>,
    { apiSecret = config.livekit.apiSecret }: { apiSecret?: string } = {},
) {
    const body = JSON.stringify(event);
    const at = new AccessToken(config.livekit.apiKey, apiSecret);
    at.sha256 = createHash('sha256').update(body).digest('base64');
    return fetch(`${base}/api/webhooks/livekit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/webhook+json', Authorization: await at.toJwt() },
        body,
    });
}

// Runs `fn(post)` against a server that is closed afterwards.
export async function withApp(
    appConfig: Config,
    deps: ServiceOverrides,
    fn: (post: TestServer['post'], server: TestServer) => Promise<void>,
): Promise<void> {
    const server = await startServer(appConfig, deps);
    try {
        await fn(server.post, server);
    } finally {
        await server.close();
    }
}

export const authConfig = (): Config => ({
    ...config,
    hostAuth: { ...config.hostAuth, users: parseHostUsers('alice:wonderland,bob:b:with:colons'), sessionHours: 1 },
});
