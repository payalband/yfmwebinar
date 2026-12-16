// SPDX-License-Identifier: AGPL-3.0-only
import { EgressStatus } from 'livekit-server-sdk';
import { HttpError, livekitError } from '../../errors.ts';
import { createLogger } from '../../logger.ts';
import { fieldOf, sleep } from '../../util.ts';
import type { Logger } from '../../logger.ts';
import type { EgressInfo, ListEgressOptions } from 'livekit-server-sdk';
import type { EgressService } from './clients.ts';

// What recording.ts and streaming.ts share: both run a room composite egress (the whole meeting in one video),
// one writing a file, the other streaming it to an RTMP server.

const defaultLog = createLogger('egress');

// ENDING is excluded so a new egress can start while the previous one is finishing.
export const RUNNING: ReadonlySet<EgressStatus> = new Set([EgressStatus.EGRESS_STARTING, EgressStatus.EGRESS_ACTIVE]);
export const FINISHED: ReadonlySet<EgressStatus> = new Set([
    EgressStatus.EGRESS_COMPLETE,
    EgressStatus.EGRESS_FAILED,
    EgressStatus.EGRESS_ABORTED,
    EgressStatus.EGRESS_LIMIT_REACHED,
]);

// Whether an egress streams (RTMP...) rather than records a file. LiveKit reports the request in different
// shapes depending on how it was started, and the stream results once it runs.
export function isStreamEgress(info: EgressInfo | null | undefined): boolean {
    if (info?.streamResults?.length) return true;
    // One of several request types, read field by field.
    const request: unknown = info?.request?.value;
    if (!request) return false;
    const streamOutputs = fieldOf(request, 'streamOutputs');
    const outputs = fieldOf(request, 'outputs');
    return (
        (Array.isArray(streamOutputs) && streamOutputs.length > 0) ||
        fieldOf(fieldOf(request, 'output'), 'case') === 'stream' ||
        (Array.isArray(outputs) ? outputs : []).some((o) => fieldOf(fieldOf(o, 'config'), 'case') === 'stream')
    );
}

// Stream URLs carry the stream key: they're left out of anything that leaves the server (LiveKit already shows
// them redacted, but not every egress error says so).
export const withoutUrls = (text: string | null | undefined): string =>
    String(text || '').replace(/\b[a-z][a-z0-9+.-]*:\/\/\S*[^\s,;:.!?)\]'"]/gi, '<url>');

// `unavailable` is the message key for "no egress worker is running".
export function egressError(err: unknown, unavailable: string): unknown {
    if (err instanceof HttpError) return err;
    // LiveKit answers this when no egress worker is connected to its Redis bus (or all are busy).
    if (/no response from egress|no egress|resource exhausted/i.test(String(fieldOf(err, 'message') || ''))) {
        return new HttpError(503, unavailable);
    }
    return livekitError(err, 'meetingNotFound');
}

// The values for a "<what> could not start / was not saved: {{reason}}" message (with the `noMedia` context
// when egress couldn't reach LiveKit's media). `what` names the job in the logs.
export function failureReason(
    info: EgressInfo | null | undefined,
    what: string,
    log: Logger = defaultLog,
): Record<string, string> {
    const error = info?.error || 'unknown error';
    // Egress joined the room but never received media: LiveKit's advertised IP isn't reachable from egress.
    if (/start signal not received/i.test(error)) {
        log.error(`The ${what} could not reach LiveKit media`, {
            egressId: info?.egressId,
            error,
            hint: 'enable rtc.advertise_internal_ip or set LIVEKIT_NODE_IP to an address reachable from the egress container',
        });
        return { context: 'noMedia' };
    }
    log.error(`The ${what} failed`, { egressId: info?.egressId, error });
    return { reason: error };
}

// Lists and polls the egress jobs of one kind (`isMine(info)`): recordings or live streams.
export interface EgressJobsOptions {
    egressClient: Pick<EgressService, 'listEgress'>;
    isMine: (info: EgressInfo) => boolean;
    // The message key for "no egress worker is running".
    unavailable: string;
    pollMs?: number;
}

export function createEgressJobs({ egressClient, isMine, unavailable, pollMs = 1000 }: EgressJobsOptions) {
    async function list(options: ListEgressOptions): Promise<EgressInfo[]> {
        try {
            return await egressClient.listEgress(options);
        } catch (err) {
            throw egressError(err, unavailable);
        }
    }

    return {
        list,

        // This kind's egress jobs running in the room.
        running: async (room: string): Promise<EgressInfo[]> =>
            (await list({ roomName: room, active: true })).filter((e) => isMine(e) && RUNNING.has(e.status)),

        // Polls an egress until `done(info)` or the timeout; returns the last known info.
        async waitFor(
            egressId: string,
            done: (info: EgressInfo) => boolean,
            timeoutMs: number,
        ): Promise<EgressInfo | null> {
            const deadline = Date.now() + timeoutMs;
            let info: EgressInfo | null = null;
            for (;;) {
                [info = info] = await list({ egressId });
                if ((info && done(info)) || Date.now() >= deadline) return info;
                await sleep(pollMs);
            }
        },
    };
}
