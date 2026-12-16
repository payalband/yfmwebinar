// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    buildIcs,
    formatTimeZone,
    gmtOffset,
    googleCalendarUrl,
    icsFileName,
    invitationText,
    mailtoUrl,
    outlookCalendarUrl,
    parseEmails,
    roundUpTo,
    utcToZonedParts,
    zonedTimeToUtc,
} from '../public/js/features/invite/calendar.ts';
import { clientT } from './helpers.ts';

const utc = (iso: string) => Date.parse(iso);

const meeting = {
    title: 'Plan; review, ship',
    start: utc('2026-11-23T17:45:00Z'),
    end: utc('2026-11-23T18:45:00Z'),
    timeZone: 'Europe/Rome',
    url: 'https://meet.example.com/?room=calm-otter-1234',
    uid: '20261123T174500Z-calm-otter-1234@meet.example.com',
};

test('zonedTimeToUtc reads a wall-clock time in any time zone, across daylight saving changes', () => {
    assert.equal(zonedTimeToUtc('2026-11-23', '18:45', 'Europe/Rome'), utc('2026-11-23T17:45:00Z'));
    assert.equal(zonedTimeToUtc('2026-07-01', '18:45', 'Europe/Rome'), utc('2026-07-01T16:45:00Z'));
    assert.equal(zonedTimeToUtc('2026-11-23', '09:00', 'Asia/Kolkata'), utc('2026-11-23T03:30:00Z'));
    // New York springs forward at 02:00 on 8 March 2026: the hour after the change, and a skipped time.
    assert.equal(zonedTimeToUtc('2026-03-08', '03:30', 'America/New_York'), utc('2026-03-08T07:30:00Z'));
    assert.equal(zonedTimeToUtc('2026-03-08', '02:30', 'America/New_York'), utc('2026-03-08T07:30:00Z'));
    assert.equal(zonedTimeToUtc('2026-03-08', '01:30', 'America/New_York'), utc('2026-03-08T06:30:00Z'));
    for (const [date, time, zone] of [
        ['', '10:00', 'UTC'],
        ['2026-02-30', '10:00', 'UTC'],
        ['2026-01-01', '24:00', 'UTC'],
        ['2026-01-01', '10:00', 'Mars/Olympus'],
    ]) {
        assert.ok(Number.isNaN(zonedTimeToUtc(date, time, zone)), `${date} ${time} ${zone}`);
    }
    assert.deepEqual(utcToZonedParts(utc('2026-11-23T23:30:00Z'), 'Asia/Tokyo'), { date: '2026-11-24', time: '08:30' });
    assert.equal(roundUpTo(utc('2026-11-23T17:31:10Z'), 15), utc('2026-11-23T17:45:00Z'));
    assert.equal(gmtOffset(meeting.start, 'Asia/Kolkata'), 'GMT+05:30');
    assert.equal(gmtOffset(meeting.start, 'America/New_York'), 'GMT-05:00');
    assert.equal(formatTimeZone('America/New_York', meeting.start), 'America/New York (GMT-05:00)');
    assert.equal(gmtOffset(meeting.start, 'UTC'), 'GMT');
});

test('buildIcs makes a valid iCalendar event in UTC, escaped and folded', () => {
    const description = `Join: ${meeting.url}\n${'Ünïcødé '.repeat(20)}`;
    const ics = buildIcs(meeting, { description, now: utc('2026-11-23T17:00:00Z') });
    assert.ok(ics.endsWith('\r\n'));
    const lines = ics.split('\r\n').slice(0, -1);
    assert.equal(lines[0], 'BEGIN:VCALENDAR');
    assert.equal(lines.at(-1), 'END:VCALENDAR');
    for (const line of lines) assert.ok(Buffer.byteLength(line) <= 75, line);
    const unfolded = ics.replace(/\r\n /g, '');
    assert.match(unfolded, /\r\nDTSTART:20261123T174500Z\r\n/);
    assert.match(unfolded, /\r\nDTEND:20261123T184500Z\r\n/);
    assert.match(unfolded, /\r\nDTSTAMP:20261123T170000Z\r\n/);
    assert.match(unfolded, /\r\nUID:20261123T174500Z-calm-otter-1234@meet\.example\.com\r\n/);
    assert.match(unfolded, /\r\nSUMMARY:Plan\\; review\\, ship\r\n/);
    assert.match(unfolded, /\r\nLOCATION:https:\/\/meet\.example\.com\/\?room=calm-otter-1234\r\n/);
    assert.ok(unfolded.includes(`DESCRIPTION:Join: ${meeting.url}\\n${'Ünïcødé '.repeat(20)}`));
    assert.match(unfolded, /BEGIN:VALARM\r\nACTION:DISPLAY\r\n.*\r\nTRIGGER:-PT10M\r\nEND:VALARM/);
});

test('Google and Outlook links carry the title, UTC times, time zone, details and room link', () => {
    const google = new URL(googleCalendarUrl(meeting, { description: 'Hello world' }));
    assert.equal(google.origin + google.pathname, 'https://calendar.google.com/calendar/render');
    assert.equal(google.searchParams.get('action'), 'TEMPLATE');
    assert.equal(google.searchParams.get('text'), meeting.title);
    assert.equal(google.searchParams.get('dates'), '20261123T174500Z/20261123T184500Z');
    assert.equal(google.searchParams.get('ctz'), 'Europe/Rome');
    assert.equal(google.searchParams.get('details'), 'Hello world');
    assert.equal(google.searchParams.get('location'), meeting.url);
    assert.ok(!google.search.includes('+'));

    const outlook = new URL(outlookCalendarUrl(meeting, { description: 'Hello world' }));
    assert.equal(outlook.origin + outlook.pathname, 'https://outlook.live.com/calendar/0/deeplink/compose');
    assert.equal(outlook.searchParams.get('rru'), 'addevent');
    assert.equal(outlook.searchParams.get('subject'), meeting.title);
    assert.equal(outlook.searchParams.get('startdt'), '2026-11-23T17:45:00Z');
    assert.equal(outlook.searchParams.get('enddt'), '2026-11-23T18:45:00Z');
    assert.equal(outlook.searchParams.get('body'), 'Hello world');
    assert.equal(outlook.searchParams.get('location'), meeting.url);
});

test('invitationText names the time in the meeting time zone, the link and a locked room', () => {
    const t = clientT('en');
    const text = invitationText({ ...meeting, locked: true }, t, 'en');
    assert.ok(text.includes(meeting.title));
    assert.ok(text.includes('Monday, November 23, 2026'));
    assert.match(text, /6:45\s*–\s*7:45\s*PM/);
    assert.ok(text.includes('Time zone: Europe/Rome (GMT+01:00)'));
    assert.ok(text.includes(meeting.url));
    assert.ok(text.includes(t('room:calendar.invitation.locked')));
    assert.ok(!invitationText(meeting, t, 'en').includes(t('room:calendar.invitation.locked')));
});

test('parseEmails and mailtoUrl', () => {
    assert.deepEqual(
        parseEmails('ann@example.com; Bob Lee <bob@example.org>,\nANN@example.com  mailto:cy@ex.io, nope, x@y'),
        { valid: ['ann@example.com', 'bob@example.org', 'cy@ex.io'], invalid: ['nope', 'x@y'] },
    );
    assert.deepEqual(parseEmails('  '), { valid: [], invalid: [] });

    const url = mailtoUrl({ to: ['ann@example.com', 'b+c@example.org'], subject: 'Hi & bye', body: 'a b\nc' });
    assert.equal(url, 'mailto:ann@example.com,b%2Bc@example.org?subject=Hi%20%26%20bye&body=a%20b%0Ac');
});

test('icsFileName', () => {
    assert.equal(icsFileName('Meeting: Café / Q4 review'), 'meeting-cafe-q4-review.ics');
    assert.equal(icsFileName('  '), 'meeting.ics');
});
