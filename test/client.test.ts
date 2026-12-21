// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    ANNOTATION_MAX_POINTS,
    announcesTimeLimit,
    CAPTION_MAX,
    colorFor,
    compareParticipants,
    createRateLimiter,
    dueWarnings,
    e2eeFragment,
    e2eeKeyOf,
    endedAtTimeLimit,
    gridColumns,
    meetingClock,
    newE2eeKey,
    parseHostMessage,
    formatBytes,
    formatChatTranscript,
    formatDuration,
    guarded,
    initials,
    isEmojiOnly,
    isSnowSeason,
    isPreviewableImage,
    joinErrorMessage,
    lobbyUrlFor,
    mediaErrorMessage,
    meterLevel,
    notesToText,
    parseAnnotation,
    parseCaption,
    pickSpotlight,
    pictureOf,
    randomRoom,
    remotePeople,
    rmsLevel,
    safeFileName,
    sortConversations,
    splitLinks,
    summarizeNames,
    truncate,
    videoContentRect,
} from '../public/js/common/utils.ts';
import { HOST_TOPIC, isValidPassword, isValidRoomName, PASSWORD_MAX, PASSWORD_MIN } from '../shared/constants.ts';
import { isRoomLocked, parseRoomMeta } from '../shared/room-meta.ts';
import { coverCrop } from '../public/js/features/media/background-store.ts';
import { clientT } from './helpers.ts';
import type { NodeLike, ParticipantLike, TileSlot } from '../public/js/common/utils.ts';

const t = clientT('en');

test('randomRoom produces valid room names', () => {
    for (let i = 0; i < 20; i++) assert.ok(isValidRoomName(randomRoom()));
});

test('isSnowSeason: from December 1 to January 6, in local time', () => {
    const on = ['2026-12-01', '2026-12-31', '2027-01-01', '2027-01-06'];
    const off = ['2026-11-30', '2027-01-07', '2027-07-15'];
    for (const day of on) assert.ok(isSnowSeason(new Date(`${day}T12:00`)), day);
    for (const day of off) assert.ok(!isSnowSeason(new Date(`${day}T12:00`)), day);
});

test('lobbyUrlFor opens a meeting name or an invite link to this site, keeping its encryption key', () => {
    const origin = 'https://meet.example.com';
    assert.equal(lobbyUrlFor('  team-sync_2 ', origin), '/?room=team-sync_2');
    assert.equal(lobbyUrlFor(`${origin}/?room=team-sync`, origin), '/?room=team-sync');
    assert.equal(lobbyUrlFor(`${origin}/?lang=de&room=team-sync#key=abc`, origin), '/?room=team-sync#key=abc');
    for (const input of [
        '',
        'team sync',
        'https://evil.example.com/?room=team-sync',
        `${origin}/?room=bad room`,
        `${origin}/`,
        'javascript:alert(1)',
    ]) {
        assert.equal(lobbyUrlFor(input, origin), null, input);
    }
});

test('end-to-end encryption keys go in and out of the link fragment, and only well-formed ones', () => {
    const key = newE2eeKey();
    assert.match(key, /^[A-Za-z0-9_-]{43}$/);
    assert.notEqual(newE2eeKey(), key);
    assert.equal(e2eeKeyOf(e2eeFragment(key)), key);
    assert.equal(e2eeKeyOf(`key=${key}`), key);
    assert.equal(e2eeFragment(null), '');
    for (const hash of ['', '#', '#key=', '#key=short', `#key=${key}+`, `#other=${key}`]) {
        assert.equal(e2eeKeyOf(hash), null, hash);
    }
});

test('initials and colorFor', () => {
    assert.equal(initials('Ada Lovelace King'), 'AL');
    assert.equal(initials('   '), '?');
    assert.equal(initials('Émile'), 'É');
    assert.equal(colorFor('alex'), colorFor('alex'));
    assert.match(colorFor('alex'), /^hsl\(\d+ 55% 45%\)$/);
});

test('pictureOf only shows https:// pictures the server set', () => {
    const p = (avatar?: string): ParticipantLike => ({
        identity: 'a',
        attributes: avatar === undefined ? {} : { avatar },
    });
    assert.equal(pictureOf(p('https://idp.example/me.png')), 'https://idp.example/me.png');
    for (const avatar of [undefined, '', 'http://idp.example/me.png', 'javascript:alert(1)']) {
        assert.equal(pictureOf(p(avatar)), '');
    }
    assert.equal(pictureOf(null), '');
});

test('formatDuration', () => {
    assert.equal(formatDuration(0), '00:00');
    assert.equal(formatDuration(65_000), '01:05');
    assert.equal(formatDuration(3_725_000), '1:02:05');
    assert.equal(formatDuration(65_000, 'ar-EG'), '٠١:٠٥');
});

test('truncate', () => {
    assert.equal(truncate('short', 10), 'short');
    assert.equal(truncate('a'.repeat(12), 10), `${'a'.repeat(10)}…`);
});

test('summarizeNames collapses long lists', () => {
    assert.equal(summarizeNames(['Ann'], t), 'Ann');
    assert.equal(summarizeNames(['Ann', 'Bob'], t), 'Ann and Bob');
    assert.equal(summarizeNames(['Ann', 'Bob', 'Cy'], t), 'Ann, Bob and 1 other');
    assert.equal(summarizeNames(['Ann', 'Bob', 'Cy', 'Di'], t), 'Ann, Bob and 2 others');
});

test('splitLinks separates http(s) links from text', () => {
    assert.deepEqual(splitLinks('see https://x.io/a?b=1 and http://y.dev'), [
        { value: 'see ', isLink: false },
        { value: 'https://x.io/a?b=1', isLink: true },
        { value: ' and ', isLink: false },
        { value: 'http://y.dev', isLink: true },
    ]);
    assert.deepEqual(splitLinks('javascript:alert(1)'), [{ value: 'javascript:alert(1)', isLink: false }]);
});

test('isEmojiOnly: up to three emojis and nothing else', () => {
    for (const text of ['😃', ' 👍🏽 ', '❤️🔥🎉', '👨‍👩‍👧']) assert.equal(isEmojiOnly(text), true, text);
    for (const text of ['', 'hi 😃', '😃😃😃😃', '123', '# 1', ':)']) assert.equal(isEmojiOnly(text), false, text);
});

test('sortConversations: latest private chat first, then everyone else by name', () => {
    const sorted = sortConversations([
        { name: 'Zoe', lastTs: 0 },
        { name: 'Bob', lastTs: 10 },
        { name: 'Ann', lastTs: 0 },
        { name: 'Cleo', lastTs: 20 },
    ]);
    assert.deepEqual(
        sorted.map((c) => c.name),
        ['Cleo', 'Bob', 'Ann', 'Zoe'],
    );
});

test('formatBytes', () => {
    assert.equal(formatBytes(512), '512 byte');
    assert.equal(formatBytes(1536), '1.5 kB');
    assert.equal(formatBytes(25 * 1024 * 1024), '25 MB');
    assert.equal(formatBytes(3 * 1024 ** 3), '3 GB');
    assert.equal(formatBytes(1536, 'de'), '1,5 kB');
});

test('microphone levels: RMS of the samples, shown on a decibel meter from -60 dBFS (empty) to -10 dBFS (full)', () => {
    assert.equal(rmsLevel(new Float32Array(0)), 0);
    assert.equal(rmsLevel(new Float32Array(8)), 0);
    assert.equal(rmsLevel(Float32Array.from([0.5, -0.5, 0.5, -0.5])), 0.5);

    assert.equal(meterLevel(0), 0);
    assert.equal(meterLevel(0.0001), 0); // -80 dBFS: background noise
    assert.equal(meterLevel(0.001), 0); // -60 dBFS
    assert.ok(Math.abs(meterLevel(0.01) - 0.4) < 1e-9); // -40 dBFS
    assert.ok(Math.abs(meterLevel(0.1) - 0.8) < 1e-9); // -20 dBFS
    assert.equal(meterLevel(1), 1);
});

test('received file names are made safe to show and save', () => {
    assert.equal(safeFileName('report.pdf'), 'report.pdf');
    assert.equal(safeFileName('../../etc/passwd'), '_.._etc_passwd');
    assert.equal(safeFileName('a\u0000b<c>.txt'), 'a_b_c_.txt');
    assert.equal(safeFileName('.hidden'), 'hidden');
    assert.equal(safeFileName('  '), 'file');
    assert.equal(safeFileName(`${'x'.repeat(200)}.png`).length, 120);
    assert.ok(safeFileName(`${'x'.repeat(200)}.png`).endsWith('.png'));
});

test('only raster images are previewed inline', () => {
    assert.ok(isPreviewableImage('image/png'));
    assert.ok(isPreviewableImage('IMAGE/JPEG'));
    assert.ok(!isPreviewableImage('image/svg+xml'));
    assert.ok(!isPreviewableImage('text/html'));
    assert.ok(!isPreviewableImage(undefined));
});

test('formatChatTranscript lists messages, files, private messages and presence', () => {
    const at = (h: number, m: number): number => new Date(2026, 0, 2, h, m).getTime();
    const text = formatChatTranscript(
        [
            { ts: at(9, 5), name: 'Ann', event: 'joined' },
            { ts: at(9, 6), from: 'Ann', text: 'hello\nall' },
            { ts: at(9, 7), from: 'You', to: 'Ann', text: 'psst' },
            { ts: at(9, 8), from: 'Ann', to: 'You', file: { name: 'a.pdf', size: 2048 } },
        ],
        { room: 'demo', exportedAt: at(10, 0), t, locale: 'en-GB' },
    );
    assert.equal(
        text,
        [
            'Chat · demo · 2 Jan 2026, 10:00',
            '',
            '[09:05] Ann joined',
            '[09:06] Ann: hello\nall',
            '[09:07] You → Ann (private): psst',
            '[09:08] Ann → You (private): 📎 a.pdf (2 kB)',
            '',
        ].join('\n'),
    );
});

// Minimal DOM-like nodes: strings are text, arrays are [tag, ...children].
type Tree = string | Tree[];
const node = (n: Tree): NodeLike =>
    typeof n === 'string'
        ? { nodeType: 3, nodeName: '#text', nodeValue: n, childNodes: [] }
        : {
              nodeType: 1,
              nodeName: typeof n[0] === 'string' ? n[0] : '',
              nodeValue: null,
              childNodes: n.slice(1).map(node),
          };

test('notesToText keeps lines, empty lines and (nested) lists', () => {
    const root = node([
        'DIV',
        'Agenda',
        ['DIV', ['B', 'Bold'], '\u00a0and ', ['I', 'italic']],
        ['DIV', ['BR']],
        ['UL', ['LI', 'one'], ['LI', 'two', ['OL', ['LI', 'a'], ['LI', ['DIV', 'b']]]]],
        ['OL', ['LI', 'first'], ['LI', ['BR']]],
        ['DIV', 'line', ['BR'], 'break'],
        ['DIV', ['BR']],
    ]);
    assert.equal(
        notesToText(root),
        [
            'Agenda',
            'Bold and italic',
            '',
            '- one',
            '- two',
            '  1. a',
            '  2. b',
            '1. first',
            '2. ',
            'line',
            'break',
        ].join('\n'),
    );
    assert.equal(notesToText(node(['DIV', ['DIV', ['BR']]])), '');
});

test('error messages', () => {
    assert.match(mediaErrorMessage({ name: 'NotAllowedError' }, 'camera', t), /^Camera permission denied/);
    assert.equal(mediaErrorMessage({ name: 'NotFoundError' }, 'microphone', t), 'No microphone found.');
    assert.equal(mediaErrorMessage({ name: 'NotFoundError' }, 'device', t), 'No device found.');
    assert.equal(mediaErrorMessage(new Error('boom'), 'speaker', t), 'Speaker error: boom');
    assert.match(joinErrorMessage(new Error('could not establish signal connection'), t), /LiveKit/);
    assert.match(joinErrorMessage(new TypeError('Failed to fetch'), t), /Network error/);
    assert.equal(joinErrorMessage(new Error('pc connection failed'), t), 'Unable to connect. Please try again.');
    // Server errors arrive already translated.
    const apiError = Object.assign(new Error('Contraseña incorrecta.'), { name: 'ApiError' });
    assert.equal(joinErrorMessage(apiError, t), 'Contraseña incorrecta.');
});

test('guarded ignores re-entrant calls with the same key', async () => {
    let runs = 0;
    let release = () => {};
    const first = guarded('k', () => new Promise<void>((r) => (release = () => r())).then(() => runs++));
    await guarded('k', () => runs++);
    release();
    await first;
    await guarded('k', () => runs++);
    assert.equal(runs, 2);
});

test('pickSpotlight: pinned tile, then screen shares, then the last remote speaker in speaker view', () => {
    const me: TileSlot = { key: 'me:camera', type: 'camera', identity: 'me', local: true };
    const ann: TileSlot = { key: 'ann:camera', type: 'camera', identity: 'ann', local: false };
    const bob: TileSlot = { key: 'bob:camera', type: 'camera', identity: 'bob', local: false };
    const screen: TileSlot = { key: 'bob:screen', type: 'screen', identity: 'bob', local: false };

    assert.deepEqual(pickSpotlight([me, ann, bob]), []);
    assert.deepEqual(pickSpotlight([me, ann, bob, screen]), ['bob:screen']);
    assert.deepEqual(pickSpotlight([me, ann, bob, screen], { pinned: 'me:camera' }), ['me:camera']);
    // A pin on a tile that's gone is ignored.
    assert.deepEqual(pickSpotlight([me, ann], { pinned: 'bob:screen' }), []);

    // The host's spotlight for everyone comes after your own pin, before screen shares and speaker view.
    assert.deepEqual(pickSpotlight([me, ann, bob, screen], { spotlight: 'ann:camera' }), ['ann:camera']);
    assert.deepEqual(pickSpotlight([me, ann, screen], { spotlight: 'ann:camera', pinned: 'me:camera' }), ['me:camera']);
    assert.deepEqual(pickSpotlight([me, ann, bob], { spotlight: 'ann:camera', layout: 'speaker', speaker: 'bob' }), [
        'ann:camera',
    ]);
    assert.deepEqual(pickSpotlight([me, ann, bob], { spotlight: 'gone:camera', layout: 'speaker' }), ['ann:camera']);

    assert.deepEqual(pickSpotlight([me, ann, bob], { layout: 'speaker' }), ['ann:camera']);
    assert.deepEqual(pickSpotlight([me, ann, bob], { layout: 'speaker', speaker: 'bob' }), ['bob:camera']);
    assert.deepEqual(pickSpotlight([me, ann, bob], { layout: 'speaker', speaker: 'gone' }), ['ann:camera']);
    // Alone, speaker view keeps you in the grid.
    assert.deepEqual(pickSpotlight([me], { layout: 'speaker' }), []);

    // When screen sharing is off, whoever has both mic and camera on takes the big screen (even in grid layout).
    const meAv: TileSlot = { ...me, micOn: true, camOn: true };
    const annAv: TileSlot = { ...ann, micOn: true, camOn: true };
    const bobAv: TileSlot = { ...bob, micOn: true, camOn: true };
    const bobCamOnly: TileSlot = { ...bob, micOn: false, camOn: true };
    const bobMicOnly: TileSlot = { ...bob, micOn: true, camOn: false };

    assert.deepEqual(pickSpotlight([me, bobCamOnly, bobMicOnly]), []);
    assert.deepEqual(pickSpotlight([me, bobAv]), ['bob:camera']);
    assert.deepEqual(pickSpotlight([meAv, bob]), ['me:camera']);
    assert.deepEqual(pickSpotlight([meAv, annAv, bobAv]), ['ann:camera']);
    assert.deepEqual(pickSpotlight([meAv, annAv, bobAv], { speaker: 'bob' }), ['bob:camera']);
    assert.deepEqual(pickSpotlight([meAv, bobAv, screen]), ['bob:screen']);
    assert.deepEqual(pickSpotlight([meAv]), []);
});

test('shared validation', () => {
    assert.ok(isValidRoomName('my-room_1'));
    assert.ok(!isValidRoomName('bad room'));
    assert.ok(!isValidRoomName(null));
    assert.ok(isValidPassword('a'.repeat(PASSWORD_MIN)));
    assert.ok(!isValidPassword('a'.repeat(PASSWORD_MIN - 1)));
    assert.ok(!isValidPassword('a'.repeat(PASSWORD_MAX + 1)));
});

test('room metadata helpers', () => {
    assert.deepEqual(parseRoomMeta('not json'), {});
    assert.deepEqual(parseRoomMeta('null'), {});
    assert.ok(isRoomLocked(parseRoomMeta('{"pw":"salt:hash"}')));
    assert.ok(!isRoomLocked(parseRoomMeta('{"host":"x"}')));
});

test('remotePeople leaves out agents', () => {
    const ann = { identity: 'ann' };
    const room = {
        remoteParticipants: new Map<string, { identity: string; isAgent?: boolean }>([
            ['ann', ann],
            ['agent-1', { identity: 'agent-1', isAgent: true }],
        ]),
    };
    assert.deepEqual(remotePeople(room), [ann]);
    assert.deepEqual(remotePeople(null), []);
});

test('parseCaption accepts only well-formed captions and keeps the end of long ones', () => {
    const msg = (o: Record<string, unknown>): string => JSON.stringify({ identity: 'ann', id: 's1', ...o });
    assert.deepEqual(parseCaption(msg({ text: '  hello \n world ', final: true })), {
        identity: 'ann',
        id: 's1',
        text: 'hello world',
        final: true,
    });
    assert.equal(parseCaption(msg({ text: 'partial' }))?.final, false);
    for (const bad of ['not json', 'null', msg({ text: '   ' }), msg({ text: 42 }), msg({ id: '', text: 'x' })]) {
        assert.equal(parseCaption(bad), null, bad);
    }
    const workerLine = '🎙'.repeat(1000);
    assert.equal(parseCaption(msg({ text: workerLine, final: true }))?.text, workerLine);
    const long = parseCaption(msg({ text: `${'a'.repeat(CAPTION_MAX)}END` }))?.text ?? '';
    assert.equal(long.length, CAPTION_MAX + 1);
    assert.ok(long.startsWith('…') && long.endsWith('END'));
});

test('parseAnnotation accepts only well-formed pointers and strokes, kept on the video', () => {
    const msg = (o: Record<string, unknown>): string => JSON.stringify({ s: 'ann', ...o });
    assert.deepEqual(parseAnnotation(msg({ k: 'p', p: [0.25, 0.5] })), {
        screen: 'ann',
        kind: 'p',
        id: 0,
        points: [0.25, 0.5],
    });
    assert.deepEqual(parseAnnotation(msg({ k: 'd', id: 3, p: [-1, 0.5, 0.75, 2] }))?.points, [0, 0.5, 0.75, 1]);
    assert.deepEqual(parseAnnotation(msg({ k: 'x' })), { screen: 'ann', kind: 'x', id: 0, points: [] });
    const tooMany = Array(ANNOTATION_MAX_POINTS * 2 + 2).fill(0.5);
    for (const bad of [
        'not json',
        'null',
        msg({ s: '', k: 'p', p: [0, 0] }),
        msg({ k: 'erase', p: [0, 0] }),
        msg({ k: 'p', p: [0, 0, 1, 1] }),
        msg({ k: 'd', p: [0, 0] }),
        msg({ k: 'd', id: -1, p: [0, 0] }),
        msg({ k: 'd', id: 1, p: [0, 0, 1] }),
        msg({ k: 'd', id: 1, p: [0, '1'] }),
        msg({ k: 'd', id: 1, p: tooMany }),
    ]) {
        assert.equal(parseAnnotation(bad), null, bad);
    }
});

test('videoContentRect finds a contained video inside its tile', () => {
    // 16:9 video in a 4:3 box: bars above and below.
    assert.deepEqual(videoContentRect(800, 600, 1920, 1080), { x: 0, y: 75, w: 800, h: 450 });
    // 4:3 video in a 16:9 box: bars left and right.
    assert.deepEqual(videoContentRect(1600, 900, 1024, 768), { x: 200, y: 0, w: 1200, h: 900 });
    // Size not known yet: the whole box.
    assert.deepEqual(videoContentRect(800, 600, 0, 0), { x: 0, y: 0, w: 800, h: 600 });
});

test('createRateLimiter: at most `max` per key within the window, and quiet keys are forgotten', () => {
    const rate = createRateLimiter(2, 1000);
    assert.ok(rate.allow('a', 0));
    assert.ok(rate.allow('a', 100));
    assert.ok(!rate.allow('a', 200));
    assert.ok(rate.allow('b', 200));
    // A slot frees up once the oldest message is out of the window.
    assert.ok(rate.allow('a', 1000));
    // Everyone who has been quiet for a whole window is dropped.
    assert.equal(rate.size, 2);
    assert.ok(rate.allow('c', 5000));
    assert.equal(rate.size, 1);
});

test('People list order: raised hands first (earliest first), then you, the host, co-hosts, everyone else by name', () => {
    const person = (
        name: string,
        { role = '', hand = 0, local = false }: { role?: string; hand?: number; local?: boolean } = {},
    ) => ({
        identity: name.toLowerCase(),
        name,
        isLocal: local,
        attributes: { ...(role ? { role } : {}), ...(hand ? { hand: String(hand) } : {}) },
    });
    const people = [
        person('Zoe'),
        person('Cara', { role: 'cohost' }),
        person('Ann'),
        person('Hal', { role: 'host' }),
        person('Me', { local: true }),
        person('Late hand', { hand: 2000 }),
        person('Early hand', { role: 'cohost', hand: 1000 }),
    ];
    assert.deepEqual(
        people.sort(compareParticipants).map((p) => p.name),
        ['Early hand', 'Late hand', 'Me', 'Hal', 'Cara', 'Ann', 'Zoe'],
    );
});

test('host messages are only accepted from the server, on the host topic', () => {
    const encode = (value: unknown): Uint8Array<ArrayBuffer> =>
        new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value));
    const muted = encode({ type: 'muted' });
    assert.deepEqual(parseHostMessage(muted, undefined, HOST_TOPIC), { type: 'muted' });
    // A participant sending on the host topic (a modified client) is ignored.
    assert.equal(parseHostMessage(muted, { identity: 'guest' }, HOST_TOPIC), null);
    assert.equal(parseHostMessage(muted, undefined, 'lk.chat'), null);
    assert.equal(parseHostMessage(encode('not json'), undefined, HOST_TOPIC), null);
    assert.equal(parseHostMessage(encode({ type: 5 }), undefined, HOST_TOPIC), null);
    assert.equal(parseHostMessage(encode('null'), undefined, HOST_TOPIC), null);
});

test('gridColumns: more columns as the grid grows, at most two on narrow screens', () => {
    assert.deepEqual(
        [1, 2, 4, 5, 9, 10, 30].map((n) => gridColumns(n, false)),
        [1, 2, 2, 3, 3, 4, 4],
    );
    assert.deepEqual(
        [1, 2, 3, 12].map((n) => gridColumns(n, true)),
        [1, 1, 2, 2],
    );
});

test('meeting time limit: the timer counts up, then down in the last 5 minutes, with warnings at 5 and 1', () => {
    const min = 60_000;
    const times = { startedAt: 0, endsAt: 30 * min };
    assert.deepEqual(meetingClock(times, 10 * min), { ending: false, ms: 10 * min });
    assert.deepEqual(meetingClock(times, 25 * min), { ending: true, ms: 5 * min });
    assert.deepEqual(meetingClock(times, 31 * min), { ending: true, ms: 0 });
    // Without a limit it only counts up (and never below zero with a clock that's a bit behind).
    assert.deepEqual(meetingClock({ startedAt: 5000, endsAt: 0 }, 2000), { ending: false, ms: 0 });

    const warned = new Set<number>();
    assert.deepEqual(dueWarnings(6 * min, warned), []);
    assert.deepEqual(dueWarnings(5 * min, warned), [5]);
    warned.add(5);
    assert.deepEqual(dueWarnings(2 * min, warned), []);
    // Joining (or a sleeping tab waking up) in the last minute: only the warnings not given yet.
    assert.deepEqual(dueWarnings(30_000, warned), [1]);
    assert.deepEqual(dueWarnings(30_000, new Set<number>()), [5, 1]);

    // Joining early is told when it ends; joining in the countdown gets the warnings instead.
    assert.ok(announcesTimeLimit(30 * min, 10 * min));
    assert.ok(!announcesTimeLimit(30 * min, 26 * min));
    assert.ok(!announcesTimeLimit(0, 10 * min));

    // A meeting ending within 30 s of its end time ended because of the limit.
    assert.ok(endedAtTimeLimit(30 * min, 30 * min - 20_000));
    assert.ok(!endedAtTimeLimit(30 * min, 20 * min));
    assert.ok(!endedAtTimeLimit(0, 20 * min));
});

test('an uploaded background is cropped from its center to cover the frame', () => {
    assert.deepEqual(coverCrop(1920, 1080, { w: 1280, h: 720 }), { x: 0, y: 0, width: 1920, height: 1080 });
    assert.deepEqual(coverCrop(1000, 1000, { w: 320, h: 180 }), { x: 0, y: 218.75, width: 1000, height: 562.5 });
    assert.deepEqual(coverCrop(400, 100, { w: 200, h: 100 }), { x: 100, y: 0, width: 200, height: 100 });
});
