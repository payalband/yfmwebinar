// SPDX-License-Identifier: AGPL-3.0-only
// LiveKit's server API clients, made from the configuration. `roomService` / `egressClient` / `dispatchClient` can
// be injected (e.g. in-memory fakes in tests) instead. The egress client is only made when recording or streaming
// is on.
import {
    AgentDispatchClient,
    EgressClient,
    RoomServiceClient,
    TokenVerifier,
    WebhookReceiver,
} from 'livekit-server-sdk';
import type {
    EgressInfo,
    EncodedFileOutput,
    EncodedOutputs,
    ListEgressOptions,
    RoomCompositeOptions,
    StreamOutput,
} from 'livekit-server-sdk';
import { toHttpUrl } from '../../config.ts';
import type { RoomService } from './gateway.ts';

// The egress and agent dispatch calls the app makes, in the form it makes them (tests pass in-memory fakes).
export interface EgressService {
    listEgress(options?: ListEgressOptions): Promise<EgressInfo[]>;
    startRoomCompositeEgress(
        roomName: string,
        output: EncodedOutputs | EncodedFileOutput | StreamOutput,
        opts?: RoomCompositeOptions,
    ): Promise<EgressInfo>;
    stopEgress(egressId: string): Promise<EgressInfo>;
}
export type DispatchService = Pick<AgentDispatchClient, 'listDispatch' | 'deleteDispatch' | 'createDispatch'>;

// The parts of the configuration the clients are made from.
export interface LivekitClientsConfig {
    livekit: { url: string; apiUrl?: string; apiKey: string; apiSecret: string };
    recording?: { enabled?: boolean };
    streaming?: { enabled?: boolean };
}

export interface LivekitClientOverrides {
    roomService?: RoomService;
    egressClient?: EgressService;
    dispatchClient?: DispatchService;
}

export interface LivekitClients {
    rooms: RoomService;
    // Only when recording or live streaming is on.
    egress: EgressService | null;
    dispatch: () => DispatchService;
    verifier: TokenVerifier;
    webhookReceiver: WebhookReceiver;
}

export function createLivekitClients(
    config: LivekitClientsConfig,
    { roomService, egressClient, dispatchClient }: LivekitClientOverrides = {},
): LivekitClients {
    const { url, apiUrl, apiKey, apiSecret } = config.livekit;
    const livekitApiUrl = apiUrl || toHttpUrl(url);
    const egressNeeded = config.recording?.enabled || config.streaming?.enabled;
    return {
        rooms: roomService || new RoomServiceClient(livekitApiUrl, apiKey, apiSecret),
        egress: egressNeeded ? egressClient || new EgressClient(livekitApiUrl, apiKey, apiSecret) : null,
        dispatch: () => dispatchClient || new AgentDispatchClient(livekitApiUrl, apiKey, apiSecret),
        // Checks the tokens participants send to the API, and that webhook requests come from LiveKit.
        verifier: new TokenVerifier(apiKey, apiSecret),
        webhookReceiver: new WebhookReceiver(apiKey, apiSecret),
    };
}
