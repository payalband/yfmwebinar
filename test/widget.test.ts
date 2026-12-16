// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { launchOptions } from '../public/js/features/lobby/launch.ts';
import { datasetOptions, meetingUrl, openMode, serverUrl, widgetOptions, widgetRoom } from '../public/js/widget.ts';
import { config, fakeRoomService, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    const widgetConfig = {
        ...config,
        embed: { allowedOrigins: ['https://shop.example.com'] },
        widget: { onlineRooms: ['support'] },
    };
    server = await startServer(widgetConfig, { roomService: svc });
});

after(() => server.close());

const widgetInfo = (query: string, origin?: string) =>
    fetch(`${server.base}/api/widget${query}`, origin ? { headers: { Origin: origin } } : {});

test('the lobby takes a name, microphone and camera from the link, and joins right away only in an iframe', () => {
    assert.deepEqual(launchOptions('?room=a&name=%20Alex%20&mic=0&cam=1&join=1', { framed: false }), {
        name: 'Alex',
        micOn: false,
        camOn: true,
        join: false,
    });
    assert.equal(launchOptions('?join=1', { framed: true }).join, true);
    assert.deepEqual(launchOptions('?name=&mic=yes&cam=', { framed: true }), { join: false });
    assert.equal(launchOptions(`?name=${'x'.repeat(40)}`, { framed: false }).name?.length, 32);
});

test('widget options: defaults, and only known values from the page', () => {
    const defaults = widgetOptions(undefined);
    assert.equal(defaults.theme, 'dark');
    assert.equal(defaults.open, 'auto');
    assert.equal(defaults.supportWidget.position, 'bottom-right');
    assert.deepEqual(defaults.supportWidget.buttons, { audio: true, video: true, join: true });
    assert.equal(defaults.supportWidget.isOnline, true);
    assert.equal(defaults.supportWidget.customMessages.heading, 'Need help?');

    const options = widgetOptions({
        theme: 'neon',
        widgetState: 'minimized',
        open: 'window',
        supportWidget: {
            position: 'top-left',
            draggable: 'yes',
            expertImages: ['https://i.example.com/a.png', 'javascript:alert(1)', 42],
            buttons: { video: false, screen: true },
            customMessages: { heading: 'Hi', subheading: 3 },
        },
    });
    assert.equal(options.theme, 'dark');
    assert.equal(options.widgetState, 'minimized');
    assert.equal(options.open, 'window');
    assert.equal(options.supportWidget.position, 'top-left');
    assert.equal(options.supportWidget.draggable, false);
    assert.deepEqual(options.supportWidget.expertImages, ['https://i.example.com/a.png']);
    assert.deepEqual(options.supportWidget.buttons, { audio: true, video: false, join: true });
    assert.equal(options.supportWidget.customMessages.heading, 'Hi');
    assert.equal(options.supportWidget.customMessages.subheading, defaults.supportWidget.customMessages.subheading);
});

test('widget options from data-* attributes', () => {
    const { domain, room, name, init } = datasetOptions({
        mirotalkAuto: '',
        domain: 'meet.example.com',
        room: 'support',
        theme: 'light',
        draggable: 'true',
        checkOnline: 'false',
        buttons: 'video, join, screen',
        expertImages: 'https://i.example.com/a.png, https://i.example.com/b.png',
        onlineText: 'Online now',
    });
    assert.deepEqual([domain, room, name], ['meet.example.com', 'support', '']);
    const options = widgetOptions(init);
    assert.equal(options.theme, 'light');
    assert.equal(options.supportWidget.draggable, true);
    assert.equal(options.supportWidget.checkOnlineStatus, false);
    assert.deepEqual(options.supportWidget.buttons, { audio: false, video: true, join: true });
    assert.equal(options.supportWidget.expertImages.length, 2);
    assert.equal(options.supportWidget.customMessages.onlineText, 'Online now');
    assert.deepEqual(widgetOptions(datasetOptions({}).init), widgetOptions({}));
});

test('widget server, room and meeting links', () => {
    const script = 'https://meet.example.com';
    assert.equal(serverUrl('', script), script);
    assert.equal(serverUrl('video.example.com', script), 'https://video.example.com');
    assert.equal(serverUrl('http://localhost:3030/', script), 'http://localhost:3030');

    assert.equal(widgetRoom(' support '), 'support');
    assert.match(widgetRoom('random'), /^support-[0-9a-f]{12}$/);
    assert.notEqual(widgetRoom(''), widgetRoom(''));

    const link = (call: 'audio' | 'video' | 'join', name = 'Guest 1') =>
        Object.fromEntries(new URL(meetingUrl(script, { room: 'support', name, call })).searchParams);
    assert.deepEqual(link('audio'), { room: 'support', name: 'Guest 1', mic: '1', cam: '0', join: '1' });
    assert.deepEqual(link('video', ' '), { room: 'support', mic: '1', cam: '1', join: '1' });
    assert.deepEqual(link('join'), { room: 'support', name: 'Guest 1' });

    assert.equal(openMode('auto', { sameOrigin: false, embed: false }), 'window');
    assert.equal(openMode('auto', { sameOrigin: false, embed: true }), 'iframe');
    assert.equal(openMode('auto', { sameOrigin: true, embed: false }), 'iframe');
    assert.equal(openMode('iframe', { sameOrigin: false, embed: false }), 'iframe');
    assert.equal(openMode('window', { sameOrigin: true, embed: true }), 'window');
});

test('GET /widget.js is a classic script any site may load', async () => {
    const res = await fetch(`${server.base}/widget.js`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /javascript/);
    assert.equal(res.headers.get('cross-origin-resource-policy'), 'cross-origin');
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const source = await res.text();
    assert.match(source, /MiroTalkWidget/);
    // Compiles as a classic script: no import or export statements left.
    assert.doesNotThrow(() => new vm.Script(source));
    // The app's other modules stay for this site only.
    const main = await fetch(`${server.base}/js/main.ts`);
    await main.arrayBuffer();
    assert.equal(main.headers.get('cross-origin-resource-policy'), 'same-origin');
});

test('GET /api/widget: may this site embed the meeting, and is someone online', async () => {
    let res = await widgetInfo('', 'https://shop.example.com');
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { embed: true });
    assert.deepEqual(await (await widgetInfo('', 'https://evil.example.com')).json(), { embed: false });
    assert.deepEqual(await (await widgetInfo('')).json(), { embed: false });

    // Only for rooms in WIDGET_ONLINE_ROOMS.
    assert.deepEqual(await (await widgetInfo('?room=sales')).json(), { embed: false });
    assert.deepEqual(await (await widgetInfo('?room=support')).json(), { embed: false, online: false });
    const host = await (await server.post('/api/token', { name: 'Agent', room: 'support' })).json();
    svc.connect(host);
    assert.deepEqual(await (await widgetInfo('?room=support')).json(), { embed: false, online: true });
    const guest = await (await server.post('/api/token', { name: 'Visitor', room: 'support' })).json();
    svc.connect(guest);
    svc.rooms.get('support')?.participants.delete(host.identity);
    assert.deepEqual(await (await widgetInfo('?room=support')).json(), { embed: false, online: false });

    res = await widgetInfo('?room=bad%20room');
    assert.equal(res.status, 400);
    assert.equal(res.headers.get('access-control-allow-origin'), '*');
});
