// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ParticipantInfo } from 'livekit-server-sdk';
import type { RoomMeta } from '../shared/room-meta.ts';
import { createKeyedLock, hashHostKey, hashPassword, isHostKey, verifyPassword } from '../src/services/rooms.ts';
import {
    guestEntry,
    isNameTaken,
    isRoomFull,
    isStaleHost,
    isTokenForThisMeeting,
    startedMeetingMeta,
} from '../src/services/admission.ts';

test('room helpers: password hashing, host key, keyed lock', async () => {
    const stored = await hashPassword('s3cret');
    assert.ok(await verifyPassword('s3cret', stored));
    assert.ok(!(await verifyPassword('wrong', stored)));
    assert.ok(!(await verifyPassword('', stored)));
    assert.ok(!(await verifyPassword('s3cret', 'garbage')));
    assert.ok(isHostKey('abc', hashHostKey('abc')));
    assert.ok(!isHostKey('abd', hashHostKey('abc')));
    assert.ok(!isHostKey('', hashHostKey('')));

    const lock = createKeyedLock();
    const order: number[] = [];
    await Promise.all([
        lock('r', async () => {
            await new Promise((r) => setTimeout(r, 20));
            order.push(1);
        }),
        lock('r', async () => order.push(2)),
    ]);
    assert.deepEqual(order, [1, 2]);
});

test('admission rules: stale hosts, names, seats, guests and token age', () => {
    const host = new ParticipantInfo({ identity: 'h1', attributes: { role: 'host' } });
    assert.equal(isStaleHost({}, host), false);
    assert.equal(isStaleHost({ hosts: ['h2'] }, host), true);
    assert.equal(isStaleHost({ hosts: ['h1'] }, host), false);

    assert.equal(isNameTaken([new ParticipantInfo({ name: 'Ana' })], ' ana '), true);
    assert.equal(isNameTaken([new ParticipantInfo({ name: 'Ana' }), new ParticipantInfo()], 'Bob'), false);

    const people = [new ParticipantInfo({ identity: 'a' }), new ParticipantInfo({ identity: 'rec', kind: 2 })];
    assert.equal(isRoomFull({ maxParticipants: 0 }, people), false);
    assert.equal(isRoomFull({ maxParticipants: 2 }, people), false);
    assert.equal(isRoomFull({ maxParticipants: 1 }, people), true);

    assert.deepEqual(guestEntry({ wr: true, web: true }, { trusted: false }), {
        media: { mic: true, camera: true, screen: true },
        waiting: true,
        attendee: true,
    });
    assert.deepEqual(guestEntry({ wr: true, web: true }, { trusted: true }), {
        media: { mic: true, camera: true, screen: true },
    });

    assert.equal(isTokenForThisMeeting({ claimedAt: 10_000 }, 9), true);
    assert.equal(isTokenForThisMeeting({ claimedAt: 10_000 }, 8), false);
    assert.equal(isTokenForThisMeeting({ claimedAt: 10_000 }, undefined), false);
});

test('a host taking over a running meeting keeps its settings; a new meeting starts from the request', () => {
    const running: RoomMeta = { pw: 'hash', wr: true, e2ee: true, startedAt: 500, endsAt: 9_000, host: 'old' };
    const takenOver = startedMeetingMeta(running, {
        active: true,
        hostKey: 'k',
        waitingRoom: false,
        webinar: false,
        moderation: undefined,
        e2ee: false,
        now: 1_000,
        endsAt: 5_000,
    });
    assert.equal(takenOver.host, hashHostKey('k'));
    const { pw, wr, e2ee, startedAt, endsAt } = takenOver;
    assert.deepEqual(
        { pw, wr, e2ee, startedAt, endsAt },
        { pw: 'hash', wr: true, e2ee: true, startedAt: 500, endsAt: 9_000 },
    );

    const fresh = startedMeetingMeta(running, {
        active: false,
        hostKey: 'k',
        waitingRoom: false,
        webinar: false,
        moderation: undefined,
        e2ee: true,
        now: 1_000,
        endsAt: 5_000,
    });
    assert.deepEqual(fresh, { host: hashHostKey('k'), claimedAt: 1_000, startedAt: 1_000, endsAt: 5_000, e2ee: true });
});
