// SPDX-License-Identifier: AGPL-3.0-only
// "Invite people" dialog: the meeting link (copy, QR code) and "Add to calendar & send invitation" (.ics file,
// Google / Outlook links, an invitation to copy and an email through the user's own email app: nothing goes
// through the server). Opened from the room's Invite button, the "Your meeting's ready" card and, before
// joining, the lobby's "Schedule for later".
import { meetingTimesOf, parseRoomMeta } from '../../../../shared/room-meta.ts';
import { auth } from '../auth/index.ts';
import {
    buildIcs,
    EMAILS_MAX,
    formatMeetingTime,
    formatMinutes,
    formatTimeZone,
    googleCalendarUrl,
    icsFileName,
    icsTime,
    invitationText,
    localTimeZone,
    mailtoUrl,
    outlookCalendarUrl,
    parseEmails,
    roundUpTo,
    timeZones,
    utcToZonedParts,
    zonedTimeToUtc,
} from './calendar.ts';
import type { CalendarMeeting } from './calendar.ts';
import { copyInvite, inviteUrl } from './link.ts';
import { els } from '../../common/dom.ts';
import { locale, onLanguageChanged, t } from '../../common/i18n.ts';
import { state } from '../../core/state.ts';
import { openModal } from '../../common/ui/focus.ts';
import { toast } from '../../common/ui/toast.ts';
import { fireAndForget } from '../../common/utils.ts';

const DURATIONS = [15, 30, 45, 60, 90, 120, 180, 240];
const DEFAULT_DURATION = 60;
// Without host sign-in whoever joins an empty room first becomes its host: worth saying for later meetings.
const HOST_NOTE_AFTER_MS = 15 * 60_000;

// What the dialog invites to: the room's name and whether it's locked (it can change while the dialog is open).
let context = { room: '', locked: () => false };
// The fields keep what you entered while you invite to the same room; another room starts from the defaults.
let filledFor: string | null = null;
let titleEdited = false;

// Dark modules on white whatever the theme: inverted codes don't scan with every phone camera.
export async function renderQr(img: HTMLImageElement, url: string): Promise<void> {
    const { renderSVG } = await import('/vendor/uqr.js');
    const svg = renderSVG(url, { ecc: 'M', border: 2, pixelSize: 1, whiteColor: '#fff', blackColor: '#000' });
    img.src = `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

function setQrOpen(open: boolean) {
    els.inviteQr.hidden = !open;
    els.inviteQrToggle.setAttribute('aria-expanded', String(open));
    els.inviteQrToggle.classList.toggle('active', open);
}

async function toggleQr() {
    if (!els.inviteQr.hidden) {
        setQrOpen(false);
        return;
    }
    try {
        await renderQr(els.inviteQrImg, inviteUrl(context.room));
        setQrOpen(true);
    } catch (err) {
        console.warn('QR code unavailable', err);
    }
}

async function copyLink() {
    if (!(await copyInvite(inviteUrl(context.room), context.locked()))) return;
    els.inviteCopy.classList.add('copied');
    setTimeout(() => els.inviteCopy.classList.remove('copied'), 1500);
}

const defaultTitle = () => t('room:calendar.defaultTitle', { room: context.room });

// With a time limit (MAX_MEETING_MINUTES) a meeting can't last longer: its length in minutes, or 0 (also
// before joining, when it isn't known).
function meetingLimitMinutes() {
    if (state.room?.name !== context.room) return 0;
    const { startedAt, endsAt } = meetingTimesOf(parseRoomMeta(state.room.metadata));
    return startedAt && endsAt > startedAt ? Math.round((endsAt - startedAt) / 60_000) : 0;
}

function renderDurations(selected: number) {
    const limit = meetingLimitMinutes();
    const options = limit ? [...new Set([...DURATIONS.filter((m) => m < limit), limit])] : DURATIONS;
    const value = options.includes(selected)
        ? selected
        : Math.min(DEFAULT_DURATION, options.at(-1) ?? DEFAULT_DURATION);
    els.inviteCalDuration.replaceChildren(
        ...options.map((minutes) => new Option(formatMinutes(minutes, locale()), String(minutes))),
    );
    els.inviteCalDuration.value = String(value);
}

function renderTimeZones(selected: string) {
    if (!els.inviteCalTz.options.length) {
        const now = Date.now();
        els.inviteCalTz.replaceChildren(
            ...timeZones([selected]).map((zone) => new Option(formatTimeZone(zone, now), zone)),
        );
    }
    els.inviteCalTz.value = selected;
}

function fillDefaults() {
    const timeZone = localTimeZone();
    renderTimeZones(timeZone);
    renderDurations(DEFAULT_DURATION);
    const { date, time } = utcToZonedParts(roundUpTo(Date.now(), 15), timeZone);
    els.inviteCalDate.value = date;
    els.inviteCalTime.value = time;
    els.inviteCalTitle.value = defaultTitle();
    titleEdited = false;
    els.inviteEmail.value = '';
    setEmailError('');
    filledFor = context.room;
}

// The meeting described by the fields, or null while the date or time is incomplete.
function readMeeting(): CalendarMeeting | null {
    const timeZone = els.inviteCalTz.value || localTimeZone();
    const start = zonedTimeToUtc(els.inviteCalDate.value, els.inviteCalTime.value, timeZone);
    if (!Number.isFinite(start)) return null;
    const minutes = Number(els.inviteCalDuration.value) || DEFAULT_DURATION;
    return {
        title: els.inviteCalTitle.value.trim() || defaultTitle(),
        start,
        end: start + minutes * 60_000,
        timeZone,
        url: inviteUrl(context.room),
        locked: context.locked(),
        // The same meeting gets the same id, so importing the file again updates the event instead of adding one.
        uid: `${icsTime(start)}-${encodeURIComponent(context.room)}@${location.host}`,
    };
}

// The time zone is isolated so right-to-left languages don't reorder "Europe/Rome (GMT+01:00)".
const meetingSummary = (meeting: CalendarMeeting): string =>
    `${formatMeetingTime(meeting, locale())} · \u2068${formatTimeZone(meeting.timeZone, meeting.start)}\u2069`;

// The summary line, the notes and the Google / Outlook links follow the fields.
function update(): CalendarMeeting | null {
    const meeting = readMeeting();
    const valid = Boolean(meeting);
    els.inviteLocked.hidden = !context.locked();
    els.inviteCalDate.setAttribute('aria-invalid', String(!valid));
    els.inviteCalTime.setAttribute('aria-invalid', String(!valid));
    els.inviteCalWhen.classList.toggle('invalid', !valid);
    els.inviteCalWhen.textContent = meeting ? meetingSummary(meeting) : t('room:calendar.invalidDate');
    els.inviteHostNote.hidden = !meeting || auth.enabled || meeting.start - Date.now() < HOST_NOTE_AFTER_MS;
    const calendars: [HTMLAnchorElement, typeof googleCalendarUrl][] = [
        [els.inviteCalGoogle, googleCalendarUrl],
        [els.inviteCalOutlook, outlookCalendarUrl],
    ];
    for (const [link, build] of calendars) {
        if (meeting) link.href = build(meeting, { description: invitationText(meeting, t, locale()) });
        else link.removeAttribute('href');
        link.setAttribute('aria-disabled', String(!valid));
    }
    return meeting;
}

function validMeeting(): CalendarMeeting | null {
    const meeting = update();
    if (!meeting) toast(t('room:calendar.invalidDate'), 'error');
    return meeting;
}

function downloadIcs() {
    const meeting = validMeeting();
    if (!meeting) return;
    const ics = buildIcs(meeting, { description: invitationText(meeting, t, locale()) });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([ics], { type: 'text/calendar;charset=utf-8' }));
    a.download = icsFileName(meeting.title);
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0);
}

// The links are kept up to date, but the room may have been locked or unlocked since: refresh before following.
function openCalendarLink(e: MouseEvent) {
    if (!validMeeting()) e.preventDefault();
}

async function copyInvitation() {
    const meeting = validMeeting();
    if (!meeting) return;
    const text = invitationText(meeting, t, locale());
    try {
        await navigator.clipboard.writeText(text);
        toast(t('room:calendar.copied'));
        els.inviteCalCopy.classList.add('copied');
        setTimeout(() => els.inviteCalCopy.classList.remove('copied'), 1500);
    } catch {
        window.prompt(t('room:calendar.copyPrompt'), text);
    }
}

function setEmailError(message: string) {
    els.inviteEmailError.textContent = message;
    els.inviteEmailError.hidden = !message;
    els.inviteEmail.setAttribute('aria-invalid', String(Boolean(message)));
}

function sendEmail(e: SubmitEvent) {
    e.preventDefault();
    const { valid, invalid } = parseEmails(els.inviteEmail.value);
    let error = '';
    if (invalid.length) error = t('room:calendar.invalidEmails', { emails: invalid.join(', ') });
    else if (!valid.length) error = t('room:calendar.noEmails');
    else if (valid.length > EMAILS_MAX) error = t('room:calendar.tooManyEmails', { max: EMAILS_MAX });
    setEmailError(error);
    if (error) {
        els.inviteEmail.focus();
        els.inviteEmailError.scrollIntoView({ block: 'nearest' });
        return;
    }
    const meeting = validMeeting();
    if (!meeting) return;
    const subject = t('room:calendar.invitation.subject', {
        title: meeting.title,
        when: formatMeetingTime(meeting, locale()),
    });
    // A new tab: an email app registered in the browser (e.g. Gmail) must not replace the meeting.
    const a = document.createElement('a');
    a.href = mailtoUrl({ to: valid, subject, body: invitationText(meeting, t, locale()) });
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.click();
    els.inviteEmail.value = valid.join(', ');
    toast(t('room:calendar.emailOpening'));
}

// Opens the dialog for `room`; `locked()` tells whether people need a password to get in.
export function openInvite({ room, locked = () => false }: { room: string; locked?: () => boolean }): void {
    context = { room, locked };
    const url = inviteUrl(room);
    els.inviteUrl.textContent = url.replace(/^https?:\/\//, '');
    els.inviteUrl.title = url;
    setQrOpen(false);
    if (filledFor !== room) fillDefaults();
    else renderDurations(Number(els.inviteCalDuration.value));
    update();
    openModal(els.inviteDialog, { focus: els.inviteCopy });
}

// For the meeting you're in.
export const openRoomInvite = (): void =>
    openInvite({ room: els.roomName.textContent ?? '', locked: () => state.locked });

export function closeInvite(): void {
    if (els.inviteDialog.open) els.inviteDialog.close();
}

export function initInvite(): void {
    els.btnInvite.addEventListener('click', openRoomInvite);
    els.inviteClose.addEventListener('click', closeInvite);
    els.inviteCopy.addEventListener('click', fireAndForget(copyLink));
    els.inviteQrToggle.addEventListener('click', fireAndForget(toggleQr));
    els.inviteCalTitle.addEventListener('input', () => {
        titleEdited = Boolean(els.inviteCalTitle.value.trim());
        update();
    });
    for (const field of [els.inviteCalDate, els.inviteCalTime, els.inviteCalDuration, els.inviteCalTz]) {
        field.addEventListener('input', update);
        field.addEventListener('change', update);
    }
    els.inviteCalIcs.addEventListener('click', downloadIcs);
    els.inviteCalGoogle.addEventListener('click', openCalendarLink);
    els.inviteCalOutlook.addEventListener('click', openCalendarLink);
    els.inviteCalCopy.addEventListener('click', fireAndForget(copyInvitation));
    els.inviteEmailForm.addEventListener('submit', sendEmail);
    els.inviteEmail.addEventListener('input', () => {
        if (!els.inviteEmailError.hidden) setEmailError('');
    });
    onLanguageChanged(() => {
        if (filledFor === null) return;
        renderDurations(Number(els.inviteCalDuration.value));
        if (!titleEdited) els.inviteCalTitle.value = defaultTitle();
        if (els.inviteDialog.open) update();
    });
}
