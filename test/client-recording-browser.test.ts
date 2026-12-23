// SPDX-License-Identifier: AGPL-3.0-only
// The browser side of in-browser recording (public/js/features/recording/*), with fakes for MediaRecorder, the
// compositor, the store and the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    UPLOAD_BACKLOG,
    restoreBrowserRecording,
    startBrowserRecording,
} from '../public/js/features/recording/browser-recording.ts';
import { pickRecorderMimeType, recordingFileName, recordingLayout } from '../public/js/features/recording/media.ts';
import { memoryStore } from '../public/js/features/recording/store.ts';
import { restoreLeftovers } from '../public/js/features/recording/recovery.ts';
import { initialRecordingChoice } from '../public/js/features/recording/choice.ts';
import { createUploader } from '../public/js/features/recording/uploader.ts';
import type { UploadTarget, Uploader } from '../public/js/features/recording/uploader.ts';
import type { Recorder } from '../public/js/features/recording/browser-recording.ts';
import type { RecordingInfo, RecordingStore } from '../public/js/features/recording/store.ts';
import type { ClientRecordingMode } from '../shared/constants.ts';
import type { Rect } from '../public/js/common/utils.ts';

test('the best MediaRecorder format the browser supports is picked', () => {
    assert.equal(
        pickRecorderMimeType(() => true),
        'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    );
    assert.equal(
        pickRecorderMimeType((type) => type.startsWith('video/webm')),
        'video/webm;codecs=vp9,opus',
    );
    assert.equal(
        pickRecorderMimeType((type) => type.startsWith('video/mp4')),
        'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    );
    assert.equal(
        pickRecorderMimeType((type) => type === 'video/webm;codecs=vp8,opus'),
        'video/webm;codecs=vp8,opus',
    );
    assert.equal(
        pickRecorderMimeType(() => false),
        '',
    );
    assert.equal(
        pickRecorderMimeType(() => {
            throw new Error('not supported');
        }),
        '',
    );
});

test('recording file names', () => {
    const date = new Date(2026, 0, 2, 9, 5, 7);
    assert.equal(
        recordingFileName('team-sync', date, 'video/webm;codecs=vp9,opus'),
        'team-sync-2026-01-02-090507.webm',
    );
    assert.equal(recordingFileName('', date, 'video/mp4'), 'meeting-2026-01-02-090507.mp4');
});

const inside = (r: Rect, width: number, height: number): boolean =>
    r.x >= 0 && r.y >= 0 && r.x + r.w <= width && r.y + r.h <= height;
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test('recording layout: a grid, or shared screens with everyone beside them, and "+N" when full', () => {
    const size = { width: 1280, height: 720 };
    for (const [people, screens] of [
        [1, 0],
        [2, 0],
        [5, 0],
        [25, 0],
        [3, 1],
        [2, 2],
        [0, 1],
        [0, 2],
    ]) {
        const layout = recordingLayout({ ...size, people, screens });
        const all = [...layout.screens, ...layout.people];
        assert.equal(layout.people.length, people, `${people}/${screens}`);
        assert.equal(layout.screens.length, screens);
        assert.equal(layout.overflow, 0);
        assert.ok(all.every((r) => inside(r, size.width, size.height) && r.w > 0 && r.h > 0));
        all.forEach((a, i) => all.slice(i + 1).forEach((b) => assert.ok(!overlap(a, b), `${people}/${screens}`)));
    }
    // As large as fits, centered.
    assert.deepEqual(recordingLayout({ ...size, people: 1 }).people, [{ x: 14, y: 8, w: 1252, h: 704 }]);
    // A featured tile with nobody in the side strip fills the whole frame.
    assert.deepEqual(recordingLayout({ ...size, people: 0, screens: 1 }).screens, [{ x: 14, y: 8, w: 1252, h: 704 }]);

    const crowded = recordingLayout({ ...size, people: 30 });
    assert.equal(crowded.people.length, 24);
    assert.equal(crowded.overflow, 6);
    assert.ok(crowded.more);

    const presenting = recordingLayout({ ...size, people: 9, screens: 1 });
    assert.equal(presenting.people.length, 3);
    assert.equal(presenting.overflow, 6);
    const [screen] = presenting.screens;
    const [person] = presenting.people;
    assert(screen && person);
    assert.ok(screen.w > person.w * 3);
});

// A fake fetch for the upload API: `script` answers each request in turn (a status, an Error, or a function).
type Answer = number | Error;

function fakeServer(script: Answer[] = []) {
    const requests: string[] = [];
    const received: string[] = [];
    let next = 0;
    const fetchFn = async (url: string, { method, body }: RequestInit) => {
        requests.push(`${method} ${url.replace('/api/recordings/up1', '')}`);
        const answer = script.shift();
        if (answer instanceof Error) throw answer;
        const index = Number(/chunks\/(\d+)/.exec(url)?.[1]);
        let status = typeof answer === 'number' ? answer : 200;
        let data: Record<string, unknown> = {};
        if (status === 200 && method === 'PUT') {
            if (index === next) {
                received.push(typeof body === 'string' ? body : body instanceof Blob ? await body.text() : '');
                next++;
            } else if (index > next) status = 409;
            data = { next };
        }
        if (status === 409) data = { error: 'out of order', next };
        if (status === 200 && method === 'POST') data = { file: 'room.webm', size: received.join('').length };
        if (status >= 400 && status !== 409) data = { error: `HTTP ${status}` };
        return { ok: status < 300, status, json: async () => data };
    };
    return { fetchFn, requests, received };
}

const upload: UploadTarget = { id: 'up1', token: 'secret', chunkBytes: 4 };
const noWait = async () => {};

test('uploads go in order and survive network failures and lost answers', async () => {
    const server = fakeServer([new Error('offline'), 503, 200, 200]);
    const statuses: string[] = [];
    const uploader: Uploader = createUploader({
        upload,
        fetchFn: server.fetchFn,
        sleep: noWait,
        onChange: () => statuses.push(uploader.status),
    });
    uploader.push(new Blob(['aa']));
    uploader.push(new Blob(['bb']));
    assert.deepEqual(await uploader.finish(), { file: 'room.webm', size: 4 });
    assert.deepEqual(server.received, ['aa', 'bb']);
    assert.ok(statuses.includes('retrying'));
    assert.equal(uploader.status, 'done');
    assert.deepEqual(uploader.progress, { done: 4, total: 4 });
    assert.equal(uploader.pending, 0);
    assert.deepEqual(server.requests, [
        'PUT /chunks/0',
        'PUT /chunks/0',
        'PUT /chunks/0',
        'PUT /chunks/1',
        'POST /finish',
    ]);
});

test('pieces the server already has are skipped', async () => {
    let answers = 0;
    const fetchFn = async (url: string) => {
        answers++;
        // The server got pieces 0 and 1 earlier, but its answers were lost.
        if (url.endsWith('/chunks/0')) return { ok: false, status: 409, json: async () => ({ next: 2 }) };
        return { ok: true, status: 200, json: async () => ({ next: 3, file: 'f' }) };
    };
    const uploader = createUploader({ upload, fetchFn, sleep: noWait });
    ['a', 'b', 'c'].forEach((s) => uploader.push(new Blob([s])));
    await uploader.finish();
    assert.equal(answers, 3); // piece 0 (skips 0 and 1), piece 2, finish
});

test('an upload the server refuses fails and stops sending', async () => {
    const server = fakeServer([404]);
    const uploader = createUploader({ upload, fetchFn: server.fetchFn, sleep: noWait });
    uploader.push(new Blob(['aa']));
    await assert.rejects(uploader.finish(), /HTTP 404/);
    assert.equal(uploader.status, 'failed');
    uploader.push(new Blob(['bb']));
    assert.equal(uploader.pending, 0);
    assert.deepEqual(server.requests, ['PUT /chunks/0']);
});

test('a whole file is sent in pieces, and cancelling deletes the upload', async () => {
    const server = fakeServer();
    const uploader = createUploader({ upload, fetchFn: server.fetchFn, sleep: noWait });
    uploader.pushFile(new Blob(['0123456789']));
    await uploader.finish();
    assert.deepEqual(server.received, ['0123', '4567', '89']);

    const waiting = fakeServer([503, 503, 503]);
    const cancelled = createUploader({ upload, fetchFn: waiting.fetchFn, sleep: () => new Promise(() => {}) });
    cancelled.push(new Blob(['aa']));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(cancelled.status, 'retrying');
    await cancelled.cancel();
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(waiting.requests.at(-1), 'DELETE ');
});

// MediaRecorder stand-in: emit() hands out a piece like `dataavailable` every timeslice.
class FakeMediaRecorder implements Recorder {
    static last: FakeMediaRecorder | null = null;
    stream: FakeStream;
    options: MediaRecorderOptions;
    state: Recorder['state'] = 'inactive';
    timeslice: number | undefined;
    readonly #onData: ((event: BlobEvent) => void)[] = [];
    readonly #onError: ((event: ErrorEvent) => void)[] = [];
    #onStop: { listener: () => void; once: boolean }[] = [];
    constructor(stream: FakeStream, options: MediaRecorderOptions) {
        this.stream = stream;
        this.options = options;
        FakeMediaRecorder.last = this;
    }
    addEventListener(
        ...args:
            | [type: 'dataavailable', listener: (event: BlobEvent) => void]
            | [type: 'error', listener: (event: ErrorEvent) => void]
            | [type: 'stop', listener: () => void, options?: AddEventListenerOptions]
    ): void {
        if (args[0] === 'dataavailable') this.#onData.push(args[1]);
        else if (args[0] === 'error') this.#onError.push(args[1]);
        else this.#onStop.push({ listener: args[1], once: Boolean(args[2]?.once) });
    }
    start(timeslice?: number) {
        this.timeslice = timeslice;
        this.state = 'recording';
    }
    emit(text: string) {
        const event = Object.assign(new Event('dataavailable'), { data: new Blob([text]), timecode: 0 });
        this.#onData.forEach((listener) => listener(event));
    }
    stop() {
        this.emit('end');
        this.state = 'inactive';
        queueMicrotask(() => {
            const listeners = this.#onStop;
            this.#onStop = listeners.filter(({ once }) => !once);
            listeners.forEach(({ listener }) => listener());
        });
    }
}

// The recorder the last recording made (see FakeMediaRecorder).
function recorder(): FakeMediaRecorder {
    const last = FakeMediaRecorder.last;
    if (!last) throw new Error('nothing is being recorded');
    return last;
}

// The compositor's stream, as far as the fake recorder looks at it.
interface FakeStream {
    id: string;
}

type ServerCall = [string, ...unknown[]];

function fakes({
    upload: uploadInfo = null,
    startError = null,
    storeFails = false,
}: { upload?: UploadTarget | null; startError?: Error | null; storeFails?: boolean } = {}) {
    const calls: ServerCall[] = [];
    const compositor = {
        stream: { id: 'mix' },
        stopped: false,
        stop: () => {
            compositor.stopped = true;
        },
    };
    const stores: RecordingStore[] = [];
    const server = fakeServer();
    const deps = {
        room: { name: 'room' },
        roomName: 'team',
        mimeType: 'video/webm;codecs=vp8,opus',
        api: {
            start: async (body: {
                mode: ClientRecordingMode;
                mimeType: string;
            }): Promise<{ id?: string; upload?: UploadTarget }> => {
                calls.push(['start', body]);
                if (startError) throw startError;
                return uploadInfo ? { upload: uploadInfo } : {};
            },
            stop: async (_id: string): Promise<unknown> => calls.push(['stop']),
        },
        createCompositor: (_room: { name: string }) => compositor,
        createStore: async (info: RecordingInfo, { memory }: { memory: boolean }): Promise<RecordingStore | null> => {
            const store = memory ? memoryStore(info) : null;
            if (store && storeFails) store.append = async () => Promise.reject(new Error('disk full'));
            if (store) stores.push(store);
            return store;
        },
        createUploader: (opts: { upload: UploadTarget; onChange(): void }): Uploader =>
            createUploader({ ...opts, fetchFn: server.fetchFn, sleep: noWait }),
        MediaRecorderImpl: FakeMediaRecorder,
        now: (() => {
            let t = 1_000;
            return () => (t += 1_000);
        })(),
    };
    return { deps, calls, compositor, stores, server };
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

test('kept on this device: recorded into the store, downloaded, then deleted', async () => {
    const { deps, calls, compositor, stores } = fakes();
    const rec = await startBrowserRecording({ ...deps, mode: 'local' });
    assert.deepEqual(calls, [['start', { mode: 'local', mimeType: 'video/webm;codecs=vp8,opus' }]]);
    assert.equal(rec.state, 'recording');
    assert.equal(rec.uploader, null);
    assert.equal(recorder().timeslice, 2000);
    assert.equal(recorder().stream, compositor.stream);
    assert.match(rec.name, /^team-\d{4}-\d\d-\d\d-\d{6}\.webm$/);
    assert.ok(rec.atRisk);

    recorder().emit('one,');
    recorder().emit('two,');
    await rec.stop();
    assert.equal(rec.state, 'stopped');
    assert.ok(compositor.stopped);
    assert.deepEqual(calls.at(-1), ['stop']);
    assert.equal(await (await stores[0].file()).text(), 'one,two,end');
    assert.equal(rec.size, 11);
    assert.ok((rec.duration ?? 0) > 0);
    // In memory and not saved yet: closing the page would lose it.
    assert.ok(rec.atRisk);

    const saved: [string, number][] = [];
    await rec.download((blob, name) => saved.push([name, blob.size]));
    assert.deepEqual(saved, [[rec.name, 11]]);
    assert.ok(!rec.atRisk);
    await rec.remove();
    assert.equal(rec.state, 'removed');
    assert.ok(!rec.hasLocalCopy);
});

test('MP4 recordings omit timeslice outside stream mode so players get one contiguous file', async () => {
    const localFakes = fakes();
    const localRec = await startBrowserRecording({
        ...localFakes.deps,
        mode: 'local',
        mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    });
    assert.equal(recorder().timeslice, undefined);
    await localRec.stop();

    const afterFakes = fakes();
    const afterRec = await startBrowserRecording({
        ...afterFakes.deps,
        mode: 'after',
        mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    });
    assert.equal(recorder().timeslice, undefined);
    await afterRec.stop();

    const streamFakes = fakes({ upload });
    const streamRec = await startBrowserRecording({
        ...streamFakes.deps,
        mode: 'stream',
        mimeType: 'video/mp4;codecs=avc1.42E01F,mp4a.40.2',
    });
    assert.equal(recorder().timeslice, 2000);
    await streamRec.stop();
});

test('uploaded while recording: every piece goes to the server, which saves the file on stop', async () => {
    const { deps, server, stores } = fakes({ upload });
    const rec = await startBrowserRecording({ ...deps, mode: 'stream' });
    // Without a disk to keep a backup on, nothing is kept in memory.
    assert.equal(rec.store, null);
    assert.equal(stores.length, 0);
    recorder().emit('aa');
    recorder().emit('bb');
    await rec.stop();
    await settle();
    assert.deepEqual(server.received, ['aa', 'bb', 'end']);
    assert.equal(rec.uploader?.status, 'done');
    assert.equal(server.requests.at(-1), 'POST /finish');
    assert.ok(!rec.atRisk);
});

test('uploaded when finished: kept on the device while recording, sent on stop', async () => {
    const { deps, server } = fakes({ upload });
    const rec = await startBrowserRecording({ ...deps, mode: 'after' });
    recorder().emit('abcdef');
    await settle();
    assert.deepEqual(server.requests, []);
    await rec.stop();
    await settle();
    assert.deepEqual(server.received, ['abcd', 'efen', 'd']);
    assert.equal(rec.uploader?.status, 'done');
    assert.equal(rec.info.uploaded, true);
    assert.ok(rec.hasLocalCopy);
});

test('a recording that could not start leaves nothing behind', async () => {
    const refused = fakes({ startError: new Error('This meeting is already being recorded.') });
    await assert.rejects(startBrowserRecording({ ...refused.deps, mode: 'local' }), /already being recorded/);
    assert.equal(refused.stores.length, 0);

    const broken = fakes();
    broken.deps.createCompositor = () => {
        throw new Error('no canvas');
    };
    await assert.rejects(startBrowserRecording({ ...broken.deps, mode: 'local' }), /no canvas/);
    // The server is told the recording isn't happening after all.
    assert.deepEqual(broken.calls.at(-1), ['stop']);
});

test('a recording whose only copy cannot be written stops with an error', async () => {
    const { deps, calls } = fakes({ storeFails: true });
    const rec = await startBrowserRecording({ ...deps, mode: 'local' });
    recorder().emit('aa');
    await settle();
    assert.equal(rec.state, 'stopped');
    assert.equal(rec.error, 'disk full');
    assert.deepEqual(calls.at(-1), ['stop']);
});

test('stopped by another host: the server already knows', async () => {
    const { deps, calls } = fakes();
    const rec = await startBrowserRecording({ ...deps, mode: 'local' });
    await rec.stop({ notify: false });
    assert.deepEqual(calls, [['start', { mode: 'local', mimeType: 'video/webm;codecs=vp8,opus' }]]);
    // Stopping twice does nothing more.
    await rec.stop();
    assert.equal(calls.length, 1);
});

test('a recording left by an earlier visit can still be downloaded', async () => {
    const store = memoryStore({ id: 'x', name: 'team.webm', mimeType: 'video/webm', startedAt: 1 });
    await store.append(new Blob(['left over']), 0);
    const rec = await restoreBrowserRecording(store);
    assert.equal(rec.state, 'stopped');
    assert.equal(rec.size, 9);
    assert.equal(rec.duration, null);
    const saved: string[] = [];
    await rec.download((_blob, name) => saved.push(name));
    assert.deepEqual(saved, ['team.webm']);
});

test('pieces larger than the server accepts are split', async () => {
    const server = fakeServer();
    const uploader = createUploader({ upload, fetchFn: server.fetchFn, sleep: noWait });
    uploader.push(new Blob(['0123456789']));
    await uploader.finish();
    assert.deepEqual(server.received, ['0123', '4567', '89']);
});

// Network that is down until `online` is set; failed requests are retried after 1ms.
function flakyNetwork() {
    const server = fakeServer();
    const net = {
        online: false,
        server,
        fetchFn: (...args: Parameters<typeof server.fetchFn>) =>
            net.online ? server.fetchFn(...args) : Promise.reject(new Error('offline')),
        createUploader: (opts: { upload: UploadTarget; onChange(): void }): Uploader =>
            createUploader({ ...opts, fetchFn: net.fetchFn, sleep: () => new Promise((r) => setTimeout(r, 1)) }),
    };
    return net;
}

test('uploads that fall behind continue from the copy on disk instead of piling up in memory', async () => {
    const { deps, stores } = fakes({ upload });
    const net = flakyNetwork();
    deps.createUploader = net.createUploader;
    deps.createStore = async (info) => {
        const store: RecordingStore = { ...memoryStore(info), persistent: true };
        stores.push(store);
        return store;
    };
    const rec = await startBrowserRecording({ ...deps, mode: 'stream', maxBacklogBytes: 4 });
    recorder().emit('aa');
    recorder().emit('bbb');
    recorder().emit('cc');
    // Only the piece being sent is still held for the upload.
    assert.equal(rec.uploader?.backlog, 2);
    net.online = true;
    await rec.stop();
    await settle();
    assert.equal(rec.uploader?.status, 'done');
    assert.equal(net.server.received.join(''), 'aabbbccend');
    assert.equal(rec.error, '');
});

test('without a copy on disk, uploads that fall behind stop the recording', async () => {
    const { deps } = fakes({ upload });
    const net = flakyNetwork();
    deps.createUploader = net.createUploader;
    const rec = await startBrowserRecording({ ...deps, mode: 'stream', maxBacklogBytes: 4 });
    recorder().emit('aa');
    recorder().emit('bbb');
    await settle();
    assert.equal(rec.error, UPLOAD_BACKLOG);
    assert.equal(rec.state, 'stopped');
    // What was waiting is still uploaded and saved.
    net.online = true;
    rec.uploader?.retryNow();
    await settle();
    assert.equal(rec.uploader?.status, 'done');
    assert.equal(net.server.received.join(''), 'aabbbend');
});

test('a recorder that fails to start leaves nothing behind', async () => {
    const { deps, calls, compositor } = fakes();
    deps.MediaRecorderImpl = class extends FakeMediaRecorder {
        override start() {
            throw new Error('encoder unavailable');
        }
    };
    deps.api.start = async (body) => {
        calls.push(['start', body]);
        return { id: 'rec1' };
    };
    deps.api.stop = async (id) => calls.push(['stop', id]);
    await assert.rejects(startBrowserRecording({ ...deps, mode: 'local' }), /encoder unavailable/);
    assert.ok(compositor.stopped);
    assert.deepEqual(calls.at(-1), ['stop', 'rec1']);
});

test('after a piece fails to be written, the copy keeps only what came before it', async () => {
    const { deps, stores, server } = fakes({ upload });
    const createStore = deps.createStore;
    deps.createStore = async (info, options) => {
        const store = await createStore(info, options);
        if (!store) return store;
        const append = store.append;
        let n = 0;
        store.append = (blob, index) => (n++ ? Promise.reject(new Error('disk full')) : append(blob, index));
        return store;
    };
    const rec = await startBrowserRecording({ ...deps, mode: 'after' });
    recorder().emit('aa');
    recorder().emit('bb');
    recorder().emit('cc');
    await settle();
    assert.equal(rec.error, 'disk full');
    assert.equal(rec.state, 'stopped');
    assert.equal(rec.size, 2);
    assert.equal(await (await stores[0].file()).text(), 'aa');
    assert.deepEqual(server.received, ['aa']);
});

test('one recording from an earlier visit that cannot be restored does not stop the others', async (t) => {
    t.mock.method(console, 'warn', () => {});
    const removed: string[] = [];
    const stored = ['a', 'broken', 'uploaded', 'b'].map((name) => ({
        name,
        info: { uploaded: name === 'uploaded' },
        remove: async () => removed.push(name),
    }));
    const restore = async (store: (typeof stored)[number]): Promise<{ name: string; recovered?: boolean }> => {
        if (store.name === 'broken') throw new Error('unreadable');
        return { name: store.name };
    };
    const { restored, failed } = await restoreLeftovers({ stored, restore, onChange: () => {} });
    assert.deepEqual(
        restored.map((item) => [item.name, item.recovered]),
        [
            ['a', true],
            ['b', true],
        ],
    );
    assert.equal(failed, 1);
    assert.deepEqual(removed, ['uploaded']);
});

test('the Record dialog starts with your last choice, as far as the server and browser allow', () => {
    const all = { clientSupported: true, serverAvailable: true, uploadsAvailable: true };
    assert.deepEqual(initialRecordingChoice({ method: 'client', mode: 'stream' }, all), {
        method: 'client',
        mode: 'stream',
    });
    assert.deepEqual(initialRecordingChoice({ method: 'client', mode: 'stream' }, { ...all, clientSupported: false }), {
        method: 'server',
        mode: 'stream',
    });
    assert.deepEqual(initialRecordingChoice({}, { ...all, serverAvailable: false }), {
        method: 'client',
        mode: 'local',
    });
    assert.deepEqual(initialRecordingChoice({ method: 'client', mode: 'after' }, { ...all, uploadsAvailable: false }), {
        method: 'client',
        mode: 'local',
    });
    assert.deepEqual(initialRecordingChoice({ mode: 'bogus' }, all), { method: 'server', mode: 'local' });
});
