// SPDX-License-Identifier: AGPL-3.0-only
// The shared whiteboard: the host's endpoint, the bundled Excalidraw, and how the browser checks what arrives
// (public/js/features/whiteboard/sync.ts).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    MAX_FILE_CHARS,
    createFailureStreak,
    createSceneRequests,
    createVersionTracker,
    newestById,
    parseWhiteboardMessage,
    sceneSources,
} from '../public/js/features/whiteboard/sync.ts';
import { createPointers } from '../public/js/features/whiteboard/pointers.ts';
import type { CollaboratorScene } from '../public/js/features/whiteboard/pointers.ts';
import { config, fakeRoomService, startServer, withApp } from './helpers.ts';

const whiteboardConfig = { ...config, whiteboard: { enabled: true } };

test('the whiteboard is off unless configured', async () => {
    const svc = fakeRoomService();
    await withApp(config, { roomService: svc }, async (post, server) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'no-wb' })).json();
        svc.connect(host);
        assert.equal(host.whiteboard, false);
        const res = await post('/api/host/whiteboard', { enabled: true }, host.token);
        assert.equal(res.status, 503);
        assert.match((await res.json()).error, /not enabled/);
        assert.equal((await fetch(`${server.base}/vendor/whiteboard/whiteboard.js`)).status, 404);
    });
});

test('hosts and co-hosts open the whiteboard for everyone, in the room metadata', async () => {
    const svc = fakeRoomService();
    await withApp(whiteboardConfig, { roomService: svc }, async (post) => {
        const host = await (await post('/api/token', { name: 'Host', room: 'wb-room' })).json();
        svc.connect(host);
        const guest = await (await post('/api/token', { name: 'Guest', room: 'wb-room' })).json();
        svc.connect(guest);
        assert.equal(host.whiteboard, true);
        const meta = () => {
            const room = svc.rooms.get('wb-room');
            assert(room?.metadata !== undefined);
            return JSON.parse(room.metadata);
        };

        assert.equal((await post('/api/host/whiteboard', { enabled: true }, guest.token)).status, 403);
        assert.equal((await post('/api/host/whiteboard', { enabled: 'yes' }, host.token)).status, 400);

        const open = await post('/api/host/whiteboard', { enabled: true }, host.token);
        assert.deepEqual(await open.json(), { ok: true, open: true });
        assert.equal(meta().wb, true);
        const close = await post('/api/host/whiteboard', { enabled: false }, host.token);
        assert.deepEqual(await close.json(), { ok: true, open: false });
        assert.equal('wb' in meta(), false);
    });
});

// esbuild fails on any import it can't bundle, so the output only imports its own chunks: they're all served.
test('serves Excalidraw bundled with all its chunks, its stylesheet and fonts', async () => {
    const server = await startServer(whiteboardConfig, { roomService: fakeRoomService() });
    try {
        const seen = new Set<string>();
        const visit = async (url: string) => {
            if (seen.has(url)) return;
            seen.add(url);
            const res = await fetch(`${server.base}${url}`);
            assert.equal(res.status, 200, url);
            assert.match(res.headers.get('content-type') ?? '', /javascript/, url);
            const code = await res.text();
            for (const [, spec] of code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*["'](\.\.?\/[^"'\s]+\.js)["']/g)) {
                await visit(new URL(spec, `http://x${url}`).pathname);
            }
        };
        await visit('/vendor/whiteboard/whiteboard.js');
        assert.ok([...seen].some((url) => url.startsWith('/vendor/whiteboard/chunks/')));
        assert.equal((await fetch(`${server.base}/vendor/whiteboard/chunks/nope.js`)).status, 404);

        const css = await fetch(`${server.base}/vendor/excalidraw/index.css`);
        assert.equal(css.status, 200);
        assert.match(await css.text(), /\.excalidraw/);
        const fonts = path.join(path.dirname(fileURLToPath(import.meta.resolve('@excalidraw/excalidraw'))), 'fonts');
        const [font] = fs.readdirSync(path.join(fonts, 'Excalifont'));
        assert.equal((await fetch(`${server.base}/vendor/excalidraw/fonts/Excalifont/${font}`)).status, 200);
    } finally {
        await server.close();
    }
});

// ---------- What the browser accepts ----------

const element = (overrides = {}) => ({
    id: 'el-1',
    type: 'rectangle',
    version: 2,
    versionNonce: 123,
    isDeleted: false,
    x: 10,
    y: 20,
    width: 100,
    height: 50,
    ...overrides,
});

const parse = (message: unknown) => parseWhiteboardMessage(JSON.stringify(message));

test('elements that are malformed, too big or embed other sites are dropped', () => {
    const ok = element();
    const line = element({
        id: 'line',
        type: 'freedraw',
        points: [
            [0, 0],
            [5, 5],
        ],
    });
    const parsed = parse({
        type: 'elements',
        elements: [
            ok,
            line,
            element({ id: 'web', type: 'embeddable', link: 'https://example.com' }),
            element({ id: 'frame', type: 'iframe' }),
            element({ id: 'nan', x: 'NaN' }),
            element({ id: 'v0', version: 0 }),
            element({ id: 'pts', type: 'line', points: [[0, 'x']] }),
            element({ id: 'txt', type: 'text', text: 'x'.repeat(20_001) }),
            element({ id: 'x'.repeat(200) }),
            null,
            'rectangle',
        ],
    });
    assert(parsed?.type === 'elements');
    assert.deepEqual(parsed.elements, [ok, line]);

    assert.equal(parse({ type: 'elements', elements: 'nope' }), null);
    assert.equal(parse({ type: 'elements', elements: Array.from({ length: 20_001 }, () => ok) }), null);
    assert.equal(parseWhiteboardMessage('not json'), null);
    assert.equal(parse({ type: 'something-else' }), null);
});

test('images must be data: URLs of their own image type, within the size limit', () => {
    const file = { id: 'f1', mimeType: 'image/png', dataURL: 'data:image/png;base64,iVBORw0KGgo=', created: 5 };
    assert.deepEqual(parse({ type: 'file', file: { ...file, extra: 'dropped' } }), { type: 'file', file });
    assert.equal(parse({ type: 'file', file: { ...file, mimeType: 'text/html' } }), null);
    assert.equal(parse({ type: 'file', file: { ...file, dataURL: 'data:text/html;base64,PHNjcmlwdD4=' } }), null);
    assert.equal(parse({ type: 'file', file: { ...file, dataURL: 'https://example.com/a.png' } }), null);
    const huge = `data:image/png;base64,${'A'.repeat(MAX_FILE_CHARS)}`;
    assert.equal(parse({ type: 'file', file: { ...file, dataURL: huge } }), null);

    // A whole board keeps its valid elements and images.
    const scene = parse({ type: 'scene', elements: [element()], files: [file, { ...file, mimeType: 'x' }] });
    assert.deepEqual(scene, { type: 'scene', elements: [element()], files: [file] });
});

test('pointers are numbers, with only known tools and buttons', () => {
    assert.deepEqual(parse({ type: 'pointer', x: 1.5, y: -2, tool: 'laser', button: 'down' }), {
        type: 'pointer',
        x: 1.5,
        y: -2,
        tool: 'laser',
        button: 'down',
    });
    assert.deepEqual(parse({ type: 'pointer', x: 0, y: 0, tool: '<b>', button: 'middle' }), {
        type: 'pointer',
        x: 0,
        y: 0,
        tool: 'pointer',
        button: 'up',
    });
    assert.equal(parse({ type: 'pointer', x: '1', y: 0 }), null);
});

test('only changed elements are sent, and what was received is not sent back', () => {
    const tracker = createVersionTracker();
    tracker.note([element({ id: 'theirs', version: 3 })]);
    const mine = element({ id: 'mine', version: 1 });
    const theirs = element({ id: 'theirs', version: 3 });
    const embed = element({ id: 'embed', type: 'embeddable' });
    assert.deepEqual(tracker.changed([mine, theirs, embed]), [mine]);
    assert.deepEqual(tracker.changed([mine, theirs]), []);
    const edited = element({ id: 'theirs', version: 4, isDeleted: true });
    assert.deepEqual(tracker.changed([mine, edited]), [edited]);
});

test('the same element received twice keeps its newest version', () => {
    const older = element({ version: 2 });
    const newer = element({ version: 5, x: 99 });
    const other = element({ id: 'el-2' });
    assert.deepEqual(newestById([older, newer, other, older]), [newer, other]);
});

test('the board is asked for from the people who may draw on it and have been in the meeting longest', () => {
    const at = (s: number) => new Date(s * 1000);
    const people = [
        { identity: 'c', joinedAt: at(30) },
        { identity: 'agent', joinedAt: at(1), isAgent: true },
        { identity: 'unknown' },
        { identity: 'a', joinedAt: at(10) },
    ];
    assert.deepEqual(sceneSources(people), ['a', 'c', 'unknown']);
    // While only some may draw, they're asked first.
    assert.deepEqual(
        sceneSources(people, (p) => p.identity === 'c'),
        ['c', 'a', 'unknown'],
    );
});

test('the whole board is asked for one person at a time until someone has a drawing', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const asked: string[] = [];
    let here = ['ann', 'bob', 'cid'];
    const requests = createSceneRequests({
        sources: () => ['ann', 'bob', 'cid'],
        present: () => here,
        ask: (identity) => asked.push(identity),
        timeoutMs: 5000,
    });
    requests.start();
    requests.start();
    assert.deepEqual(asked, ['ann']);

    const applied: string[] = [];
    requests.received('bob', true, () => applied.push('bob'));
    // A copy: deepEqual(applied, []) would narrow `applied` to never[] for the rest of the test.
    assert.deepEqual([...applied], [], 'only the person asked counts');
    requests.received('ann', false, () => applied.push('ann'));
    assert.deepEqual(asked, ['ann', 'bob'], 'an empty board: the next one is asked');

    here = ['cid'];
    t.mock.timers.tick(5000);
    assert.deepEqual(asked, ['ann', 'bob', 'cid'], 'no answer in time: the next one still here is asked');
    requests.left('cid');
    requests.received('cid', true, () => applied.push('cid'));
    assert.deepEqual(applied, ['ann']);
    requests.start();
    assert.equal(asked.length, 3, 'nobody left to ask: done');

    requests.reset();
    here = ['ann'];
    requests.start();
    requests.received('ann', true, () => applied.push('ann again'));
    requests.start();
    assert.deepEqual(asked, ['ann', 'bob', 'cid', 'ann']);
    assert.deepEqual(applied, ['ann', 'ann again']);
});

test('pointers waiting to be drawn are dropped when the board is reset', () => {
    const frames = new Map<number, () => void>();
    let next = 0;
    const updates: Parameters<CollaboratorScene['updateScene']>[0][] = [];
    const scene: CollaboratorScene = { updateScene: (update) => void updates.push(update) };
    const pointers = createPointers(() => scene, {
        requestFrame: (cb) => frames.set(++next, cb) && next,
        cancelFrame: (id) => frames.delete(id),
    });
    pointers.move({ identity: 'a', name: 'Ana' }, { x: 1, y: 2, tool: 'pointer', button: 'up' });
    pointers.move({ identity: 'a', name: 'Ana' }, { x: 3, y: 4, tool: 'pointer', button: 'up' });
    assert.equal(frames.size, 1);
    pointers.clear();
    assert.equal(frames.size, 0);

    pointers.move({ identity: 'b', name: 'Bo' }, { x: 0, y: 0, tool: 'pointer', button: 'down' });
    [...frames.values()].forEach((cb) => cb());
    assert.deepEqual([...updates[0].collaborators.keys()], ['b']);
    pointers.clear();
});

test('failed whiteboard sends are reported once per streak, not on every attempt', () => {
    let reported = 0;
    const streak = createFailureStreak({ threshold: 2, onStreak: () => reported++ });
    streak.failed();
    assert.equal(reported, 0);
    streak.failed();
    streak.failed();
    assert.equal(reported, 1);
    streak.succeeded();
    streak.failed();
    streak.failed();
    assert.equal(reported, 2);
    streak.reset();
    streak.failed();
    assert.equal(reported, 2);
});
