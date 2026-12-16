// SPDX-License-Identifier: AGPL-3.0-only
// What a link, or a site showing the app in an iframe (like the support widget, js/widget.ts), may set in the lobby:
// `?name=Alex&mic=0&cam=1&join=1`. The microphone and camera choices only apply to this visit; they don't change the
// ones saved for next time.
// `join` skips the Join button, and only inside an iframe: only sites in EMBED_ALLOWED_ORIGINS may show the app in
// one, while anyone can send a link, and joining someone's meeting with your camera on mustn't take just a click.
import { NAME_MAX } from '../../../../shared/constants.ts';

export interface LaunchOptions {
    name?: string;
    micOn?: boolean;
    camOn?: boolean;
    join: boolean;
}

const FLAGS = new Map([
    ['1', true],
    ['0', false],
]);

export function launchOptions(search: string, { framed }: { framed: boolean }): LaunchOptions {
    const params = new URLSearchParams(search);
    const name = params.get('name')?.trim().slice(0, NAME_MAX).trim();
    const micOn = FLAGS.get(params.get('mic') ?? '');
    const camOn = FLAGS.get(params.get('cam') ?? '');
    return {
        ...(name && { name }),
        ...(micOn !== undefined && { micOn }),
        ...(camOn !== undefined && { camOn }),
        join: framed && params.get('join') === '1',
    };
}
