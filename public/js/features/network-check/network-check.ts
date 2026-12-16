// SPDX-License-Identifier: AGPL-3.0-only
// The lobby's network check: can this browser reach the meeting server, how does media get there (direct UDP,
// TCP or a TURN relay) and how fast can it upload? Runs LiveKit's ConnectionCheck in a throwaway room of its own.
import { getConnectionCheckToken } from '../../infrastructure/api.ts';
import { child, els } from '../../common/dom.ts';
import { locale, onLanguageChanged, setI18n, t } from '../../common/i18n.ts';
import type { TranslateOptions } from '../../common/i18n.ts';
import { createConnectionCheck } from '../../infrastructure/livekit/index.ts';
import type { ConnectionCheckRun } from '../../infrastructure/livekit/index.ts';
import {
    assessCheck,
    formatDiagnosticReport,
    mediaDetail,
    mediaPath,
    qualityValues,
    rateConnection,
    readSample,
    summarizeSamples,
    turnDetail,
} from './report.ts';
import type { Assessment, CheckResult, CheckStats, DiagnosticReport, MediaPath, Rating, Sample } from './report.ts';
import type { ConnectionCheckInfo } from '../../../../shared/api.ts';
import { openModal } from '../../common/ui/focus.ts';

// How long the test video is sent, and what it looks like: hard to compress, so it needs this much upload.
const TEST_SECONDS = 6;
const TEST_VIDEO = { width: 960, height: 540, block: 8, fps: 30, maxBitrate: 2_500_000 };
// The checks, in the order they run (and are listed in the dialog).
const STEPS = ['server', 'media', 'quality', 'turn'] as const;
type StepName = (typeof STEPS)[number];
// A step's data-status, which picks its icon.
type StepStatus = 'idle' | 'running' | 'ok' | 'warn' | 'failed' | 'skipped';
// Step status for each rating.
const RATING_STATUS: Record<Rating, StepStatus> = { good: 'ok', fair: 'warn', poor: 'failed' };
const TURN_STATUS: Record<NonNullable<CheckResult['turn']>, StepStatus> = {
    ok: 'ok',
    unavailable: 'warn',
    failed: 'failed',
};

// What is shown at the end: an assessment, or 'error' when the check itself failed.
type Outcome = Assessment | { verdict: 'error'; hints: [] };

// Where runChecks shows its progress (see dialogView).
interface CheckView {
    setStep(name: StepName, status: StepStatus, detail?: string, options?: TranslateOptions): void;
    showOutcome(outcome: Outcome, result: CheckResult): void;
}

// The latest run.
let current: { controller: AbortController; done: Promise<void> } | null = null;
let completed: DiagnosticReport | null = null;

// A test video that is hard to compress (random blocks every frame), so the encoder uses all the bandwidth it gets.
function noiseVideo({ width, height, block, fps }: typeof TEST_VIDEO): { track: MediaStreamTrack; stop(): void } {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('No 2D canvas for the test video');
    ctx.imageSmoothingEnabled = false;
    const small = document.createElement('canvas');
    small.width = Math.ceil(width / block);
    small.height = Math.ceil(height / block);
    const smallCtx = small.getContext('2d');
    if (!smallCtx) throw new Error('No 2D canvas for the test video');
    const pixels = smallCtx.createImageData(small.width, small.height);
    const words = new Uint32Array(pixels.data.buffer);
    const draw = () => {
        crypto.getRandomValues(words);
        for (let i = 0; i < words.length; i++) words[i] |= 0xff000000; // opaque
        smallCtx.putImageData(pixels, 0, 0);
        ctx.drawImage(small, 0, 0, width, height);
    };
    draw();
    const timer = setInterval(draw, 1000 / fps);
    const track = canvas.captureStream(fps).getVideoTracks()[0];
    return {
        track,
        stop() {
            clearInterval(timer);
            track.stop();
        },
    };
}

// Sends the test video for a few seconds and reads its stats: the media path (mediaPath(), told to `onPath` as soon
// as it's known) and the upload, round trip and packet loss (summarizeSamples()).
async function measureMedia(
    check: ConnectionCheckRun,
    { signal, onPath }: { signal: AbortSignal; onPath(path: MediaPath): void },
): Promise<{ path: MediaPath | null; stats: CheckStats | null }> {
    const result: { path: MediaPath | null; stats: CheckStats | null } = { path: null, stats: null };
    const samples: Sample[] = [];
    const video = noiseVideo(TEST_VIDEO);
    let completed: boolean | undefined;
    try {
        completed = await check.checkMedia({
            track: video.track,
            encoding: { maxBitrate: TEST_VIDEO.maxBitrate, maxFramerate: TEST_VIDEO.fps },
            seconds: TEST_SECONDS,
            signal,
            onStats: async (trackReport, publisherStats) => {
                const report =
                    trackReport && mediaPath(trackReport) ? trackReport : (await publisherStats()) || trackReport;
                if (!report) return;
                samples.push(readSample(report));
                if (!result.path) {
                    result.path = mediaPath(report);
                    if (result.path) onPath(result.path);
                }
            },
        });
    } finally {
        video.stop();
    }
    result.stats = completed ? summarizeSamples(samples) : null;
    return result;
}

// Runs the checks one after another, telling `view` each result as it comes (see dialogView): setStep(name,
// status, detail, options) and showOutcome(assessment, result). Stops
// (without telling it anything more) once `signal` is aborted; a check already running finishes on its own.
// The connection check and the token for it can be replaced.
async function runChecks(
    signal: AbortSignal,
    { setStep, showOutcome }: CheckView,
    result: CheckResult,
    {
        getToken = getConnectionCheckToken,
        createCheck = createConnectionCheck,
    }: {
        getToken?: () => Promise<ConnectionCheckInfo>;
        createCheck?: (url: string, token: string) => ConnectionCheckRun;
    } = {},
): Promise<void> {
    const showMediaPath = (path: MediaPath): void => {
        setStep('media', path.via === 'udp' ? 'ok' : 'warn', ...mediaDetail(path));
    };
    const finish = (): void => showOutcome(assessCheck(result), result);

    setStep('server', 'running', 'lobby:netcheck.checking');
    const { url, token } = await getToken();
    signal.throwIfAborted();
    const check = createCheck(url, token);
    try {
        result.server = await check.checkServer();
        signal.throwIfAborted();
        setStep('server', result.server, `lobby:netcheck.server.${result.server}`);
        if (result.server !== 'ok') return finish();

        setStep('media', 'running', 'lobby:netcheck.checking');
        const { path, stats } = await measureMedia(check, {
            signal,
            onPath: (path) => {
                if (signal.aborted) return;
                result.media = 'ok';
                result.path = path;
                showMediaPath(path);
                setStep('quality', 'running', 'lobby:netcheck.measuring');
            },
        });
        signal.throwIfAborted();
        // Signalling can work while media can't get through: then there's no ICE path and nothing is sent.
        result.media = path || stats?.uploadKbps ? 'ok' : 'failed';
        result.path = path;
        if (result.media !== 'ok') {
            setStep('media', 'failed', 'lobby:netcheck.media.failed');
            setStep('turn', 'running', 'lobby:netcheck.checking');
            result.turn = await check.checkTurn();
            signal.throwIfAborted();
            return finish();
        }
        if (path) showMediaPath(path);
        else setStep('media', 'ok', 'lobby:netcheck.media.ok');
        result.stats = stats;
        if (stats) showQuality(stats, setStep);
        // Not needed here, but tried anyway: a broken relay would otherwise only show for the people who need it.
        if (path?.via !== 'relay') {
            setStep('turn', 'running', 'lobby:netcheck.checking');
            result.turn = await check.checkTurn();
            signal.throwIfAborted();
        }
        finish();
    } finally {
        console.info('Network check', check.results());
    }
}

// ---------- The dialog ----------

function step(name: StepName): HTMLElement {
    return child(els.netcheckSteps, `[data-step="${name}"]`);
}

function clearLocalizedText(el: HTMLElement): void {
    el.removeAttribute('data-i18n');
    el.removeAttribute('data-i18n-options');
    el.textContent = '';
}

function setStep(name: StepName, status: StepStatus, detail?: string, options?: TranslateOptions): void {
    const el = step(name);
    el.dataset.status = status;
    const detailEl = child(el, '.netcheck-detail');
    if (detail) setI18n(detailEl, detail, options);
    else clearLocalizedText(detailEl);
}

function showQuality(stats: CheckStats, renderStep: CheckView['setStep']): void {
    renderStep(
        'quality',
        RATING_STATUS[rateConnection(stats)],
        'lobby:netcheck.quality.detail',
        qualityValues(stats, t, locale()),
    );
}

// With media through, a blocked relay is only a warning, and having none is fine.
function turnStatus({ media, path, turn }: CheckResult): StepStatus {
    if (media !== 'ok') return turn ? TURN_STATUS[turn] : 'skipped';
    if (path?.via === 'relay' || turn === 'ok') return 'ok';
    return turn === 'failed' ? 'warn' : 'skipped';
}

function showOutcome({ verdict, hints }: Outcome, result: CheckResult): void {
    setStep('turn', turnStatus(result), turnDetail(result));
    for (const name of STEPS) {
        const status = step(name).dataset.status;
        if (status === 'idle' || status === 'running') {
            const missing = name === 'quality' && result.media === 'ok';
            setStep(name, 'skipped', missing ? 'lobby:netcheck.report.missing' : 'lobby:netcheck.report.skipped');
        }
    }
    completed = { result, verdict };
    els.netcheckResult.hidden = false;
    els.netcheckResult.dataset.verdict = verdict;
    setI18n(els.netcheckVerdict, `lobby:netcheck.verdict.${verdict}`);
    els.netcheckHints.replaceChildren(
        ...hints.map((hint) => {
            const li = document.createElement('li');
            setI18n(li, `lobby:netcheck.hint.${hint}`);
            return li;
        }),
    );
}

function resetSteps(): void {
    for (const name of STEPS) setStep(name, 'idle');
    completed = null;
    clearLocalizedText(els.netcheckCopyFeedback);
    els.netcheckResult.hidden = true;
    delete els.netcheckResult.dataset.verdict;
    clearLocalizedText(els.netcheckVerdict);
    els.netcheckHints.replaceChildren();
    els.netcheckAgain.disabled = true;
    els.netcheckCopy.disabled = true;
}

const dialogView: CheckView = { setStep, showOutcome };

async function copyReport(): Promise<void> {
    const report = completed;
    if (!report || els.netcheckCopy.disabled) return;
    els.netcheckCopy.disabled = true;
    clearLocalizedText(els.netcheckCopyFeedback);
    let message = 'lobby:netcheck.report.copied';
    try {
        await navigator.clipboard.writeText(formatDiagnosticReport(report, t, locale()));
    } catch {
        message = 'lobby:netcheck.report.copyFailed';
    }
    if (completed !== report) return;
    els.netcheckCopy.disabled = false;
    setI18n(els.netcheckCopyFeedback, message);
}

function startCheck(): void {
    current?.controller.abort();
    const controller = new AbortController();
    const previous = current?.done ?? Promise.resolve();
    resetSteps();
    const result: CheckResult = {};
    const done = previous
        .then(() => {
            controller.signal.throwIfAborted();
            return runChecks(controller.signal, dialogView, result);
        })
        .catch((err: unknown) => {
            if (controller.signal.aborted) return;
            console.warn('Network check failed', err);
            showOutcome({ verdict: 'error', hints: [] }, result);
            if (err instanceof Error && err.message) {
                const li = document.createElement('li');
                li.textContent = err.message;
                els.netcheckHints.append(li);
            }
        })
        .finally(() => {
            if (controller.signal.aborted) return;
            els.netcheckAgain.disabled = false;
            els.netcheckCopy.disabled = !completed;
        });
    current = { controller, done };
}

export function initNetworkCheck(): void {
    els.netcheckOpen.addEventListener('click', () => {
        openModal(els.netcheckDialog);
        startCheck();
    });
    els.netcheckAgain.addEventListener('click', startCheck);
    els.netcheckCopy.addEventListener('click', () => void copyReport());
    els.netcheckDialog.addEventListener('close', () => {
        current?.controller.abort();
        resetSteps();
    });
    onLanguageChanged(() => {
        const stats = completed?.result.stats;
        if (stats) showQuality(stats, setStep);
    });
}
