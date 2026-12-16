// SPDX-License-Identifier: AGPL-3.0-only
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { TrackSource } from 'livekit-server-sdk';
import { canChat, moderationOf } from '../shared/room-meta.ts';
import { config, fakeRoomService, roomMeta, startServer } from './helpers.ts';
import type { FakeRoomService, TestServer } from './helpers.ts';

let svc: FakeRoomService;
let server: TestServer;

before(async () => {
    svc = fakeRoomService();
    server = await startServer(config, { roomService: svc });
});

after(() => server.close());

const postToken = (body: Record<string, unknown>) => server.post('/api/token', body);
const hostPost = (action: string, token: string, body: unknown = {}) => server.post(`/api/host/${action}`, body, token);

// The sources a token lets its holder publish (none listed: every source).
const tokenSources = ({ token }: { token: string }): unknown =>
    JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).video.canPublishSources;

test('moderation settings are stored in the room and only moderators change them', async () => {
    const room = 'moderation-room';
    const host = await (await postToken({ name: 'Host', room, moderation: { chatOff: true, bogus: true } })).json();
    const guest = await (await postToken({ name: 'Guest', room })).json();
    svc.connect(host);
    svc.connect(guest);
    const stored = () => roomMeta(svc, room).mod;
    assert.deepEqual(stored(), { chatOff: true });

    assert.equal((await hostPost('moderation', guest.token, { chatOff: false })).status, 403);
    assert.equal((await hostPost('moderation', host.token, {})).status, 400);
    assert.equal((await hostPost('moderation', host.token, { joinMuted: 'yes' })).status, 400);

    const res = await hostPost('moderation', host.token, { joinMuted: true, chatOff: false });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).moderation, {
        joinMuted: true,
        joinCameraOff: false,
        screenShareHostsOnly: false,
        chatOff: false,
        privateChatOff: false,
        annotateHostsOnly: false,
        whiteboardHostsOnly: false,
    });
    assert.deepEqual(stored(), { joinMuted: true });
    await hostPost('moderation', host.token, { joinMuted: false });
    assert.equal(stored(), undefined);
});

test('while only hosts may share their screen, LiveKit stops everyone else', async () => {
    const room = 'share-room';
    const host = await (await postToken({ name: 'Host', room })).json();
    const guest = await (await postToken({ name: 'Guest', room })).json();
    const cohost = await (await postToken({ name: 'Co', room })).json();
    svc.connect(host);
    svc.connect(guest);
    svc.connect(cohost);
    await hostPost('cohost', host.token, { identity: cohost.identity, enabled: true });
    const permissions = () => svc.calls.filter(([type]) => type === 'permission').map(([, , id, s]) => [id, s]);
    const SCREEN_OFF = [TrackSource.CAMERA, TrackSource.MICROPHONE];

    svc.calls.length = 0;
    assert.equal((await hostPost('moderation', host.token, { screenShareHostsOnly: true })).status, 200);
    assert.deepEqual(permissions(), [[guest.identity, SCREEN_OFF]]);
    // Setting it again changes nothing.
    svc.calls.length = 0;
    await hostPost('moderation', host.token, { screenShareHostsOnly: true });
    assert.deepEqual(permissions(), []);

    // New guests get a token without screen sharing; hosts keep it.
    const late = await (await postToken({ name: 'Late', room })).json();
    assert.deepEqual(tokenSources(late), ['camera', 'microphone']);
    assert.equal(
        tokenSources(await (await postToken({ name: 'Host2', room, hostKey: host.hostKey })).json()),
        undefined,
    );

    // Becoming co-host or host grants it, losing the role takes it away.
    svc.calls.length = 0;
    await hostPost('cohost', host.token, { identity: guest.identity, enabled: true });
    await hostPost('cohost', host.token, { identity: cohost.identity, enabled: false });
    await hostPost('transfer', host.token, { identity: guest.identity });
    assert.deepEqual(permissions(), [
        [guest.identity, []],
        [cohost.identity, SCREEN_OFF],
        [guest.identity, []],
        [host.identity, SCREEN_OFF],
    ]);

    svc.calls.length = 0;
    await hostPost('moderation', guest.token, { screenShareHostsOnly: false });
    assert.deepEqual(permissions().sort(), [
        [cohost.identity, []],
        [host.identity, []],
    ]);
    assert.equal(tokenSources(await (await postToken({ name: 'Later', room })).json()), undefined);
});

test('chat rules: hosts and co-hosts always write, others as the settings allow', () => {
    const settings = (on = {}) => ({ ...moderationOf(null), ...on });
    const everyone = undefined;
    assert.ok(canChat(settings(), '', everyone));
    assert.ok(canChat(settings(), '', ''));

    const noPrivate = settings({ privateChatOff: true });
    assert.ok(canChat(noPrivate, '', everyone));
    assert.ok(!canChat(noPrivate, '', ''));
    assert.ok(canChat(noPrivate, '', 'cohost'));
    assert.ok(canChat(noPrivate, 'host', ''));

    const noChat = settings({ chatOff: true });
    assert.ok(!canChat(noChat, '', everyone));
    assert.ok(!canChat(noChat, '', 'host'));
    assert.ok(canChat(noChat, 'cohost', everyone));
    assert.ok(canChat(noChat, 'host', ''));
});
