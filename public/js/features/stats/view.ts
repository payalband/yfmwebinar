// SPDX-License-Identifier: AGPL-3.0-only
import { els } from '../../common/dom.ts';
import { locale, t } from '../../common/i18n.ts';
import type { TrackReading } from '../../infrastructure/livekit/index.ts';

export interface PersonStats {
    identity: string;
    name: string;
    sending: boolean;
    microphone: TrackReading;
    camera: TrackReading;
}

function append<K extends keyof HTMLElementTagNameMap>(parent: HTMLElement, tag: K) {
    const child = parent.ownerDocument.createElement(tag);
    parent.append(child);
    return child;
}

function label(el: HTMLElement, value: string) {
    if (el.textContent !== value) el.textContent = value;
}

function trackView(person: HTMLElement, video: boolean) {
    const heading = append(person, 'h4');
    const status = append(person, 'p');
    const list = append(person, 'dl');
    const fields = (video ? ['bitrate', 'codec', 'loss', 'dimensions'] : ['bitrate', 'codec', 'loss']).map((key) => ({
        key,
        term: append(list, 'dt'),
        value: append(list, 'dd'),
    }));
    return (reading: TrackReading, number: Intl.NumberFormat, percent: Intl.NumberFormat) => {
        label(heading, t(video ? 'settings:camera.label' : 'settings:microphone.label'));
        const missing = t('room:stats.unavailable');
        list.hidden = typeof reading === 'string';
        status.hidden = !list.hidden;
        if (typeof reading === 'string') {
            const off = t(video ? 'people:row.camOff' : 'people:row.micOff');
            label(status, { off, paused: t('room:stats.paused'), unavailable: missing }[reading]);
            // Old measurements must also disappear from the DOM when the track goes away.
            fields.forEach(({ value }) => label(value, ''));
            return;
        }
        const values = [
            reading.kbps === undefined ? missing : number.format(reading.kbps),
            reading.codec,
            reading.lossPercent === undefined ? missing : percent.format(reading.lossPercent / 100),
            reading.dimensions,
        ];
        fields.forEach(({ key, term, value }, i) => {
            label(term, t(`room:stats.${key}`));
            label(value, values[i] ?? missing);
        });
    };
}

function personView() {
    const section = append(els.statsContent, 'section');
    const heading = append(section, 'h3');
    const direction = append(section, 'p');
    const microphone = trackView(section, false);
    const camera = trackView(section, true);
    return { section, heading, direction, microphone, camera };
}
const people = new Map<string, ReturnType<typeof personView>>();

// Keep headings and definition lists in place as their values change, including the screen reader's reading position.
export function renderStats(readings: PersonStats[]) {
    const present = new Set(readings.map((person) => person.identity));
    for (const [id, view] of people) {
        if (!present.has(id)) {
            view.section.remove();
            people.delete(id);
        }
    }
    const number = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
    const percent = new Intl.NumberFormat(locale(), { style: 'percent', maximumFractionDigits: 1 });
    for (const person of readings) {
        const view = people.get(person.identity) ?? personView();
        people.set(person.identity, view);
        label(view.heading, person.name);
        label(view.direction, t(person.sending ? 'room:stats.sending' : 'room:stats.receiving'));
        view.microphone(person.microphone, number, percent);
        view.camera(person.camera, number, percent);
    }
}
