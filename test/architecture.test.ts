// SPDX-License-Identifier: AGPL-3.0-only
// The code's architecture (see docs/development.md), checked so it stays that way.
// The browser loads public/js as plain ES modules, so one wrong import path or name is a page that never starts,
// and only a browser would tell. These tests check the module graph in Node instead: esbuild resolves every
// import the way the browser would and reports paths and names that don't exist.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import type { BuildFailure, BuildOptions, Message, Metafile, Plugin } from 'esbuild';
import { isSourceFile, rootDir, sourcePath } from './helpers.ts';

const CLIENT_DIR = path.join(rootDir, 'public/js');
// Excalidraw is bundled on its own by the server (services/whiteboard-bundle.ts), with React.
const BUNDLED_SEPARATELY = new Set(['features/whiteboard/excalidraw']);

const clientModules = () =>
    fs
        .readdirSync(CLIENT_DIR, { recursive: true, encoding: 'utf8' })
        .map((file) => file.split(path.sep).join('/'))
        .filter((file) => isSourceFile(file) && !BUNDLED_SEPARATELY.has(file.replace(/\.[jt]s$/, '')))
        .map((file) => `public/js/${file}`);

// The client's module graph, or what esbuild reported if it couldn't be built.
interface Graph {
    errors: Pick<Message, 'text' | 'location'>[];
    warnings: Pick<Message, 'text' | 'location'>[];
    metafile?: Metafile;
}

const isBuildFailure = (err: unknown): err is BuildFailure =>
    err instanceof Error && 'errors' in err && Array.isArray(err.errors);

let graph: Promise<Graph> | undefined;
// Every client module as an entry point, so modules main.ts doesn't reach (offline.ts...) are checked too.
// /vendor/ is served from npm packages (see static.ts).
function loadGraph(): Promise<Graph> {
    graph ??= build({
        absWorkingDir: rootDir,
        entryPoints: clientModules(),
        bundle: true,
        write: false,
        outdir: 'out',
        format: 'esm',
        platform: 'browser',
        metafile: true,
        logLevel: 'silent',
        external: ['/vendor/*'],
    }).catch((err: unknown): Graph =>
        isBuildFailure(err)
            ? { errors: err.errors, warnings: err.warnings ?? [] }
            : { errors: [{ text: String(err), location: null }], warnings: [] },
    );
    return graph;
}

const describe = (messages: Graph['errors']): string =>
    messages.map((m) => `${m.location ? `${m.location.file}:${m.location.line}: ` : ''}${m.text}`).join('\n');

test('every client import resolves to a module that exports the imported names', async () => {
    const { errors, warnings } = await loadGraph();
    assert.equal(errors.length, 0, describe(errors));
    // e.g. `import * as storage` and then storage.missing(): always undefined.
    assert.equal(warnings.length, 0, describe(warnings));
});

// A cycle makes the result depend on which module loads first, and a module using an import before the other
// side has run fails with "Cannot access ... before initialization". Dynamic imports don't count: they run later.
test('client modules have no import cycles', async () => {
    const { metafile } = await loadGraph();
    assert.ok(metafile, 'the module graph could not be built');
    const imports = new Map(
        Object.entries(metafile.inputs).map(([file, input]) => [
            file,
            input.imports.filter((i) => i.kind === 'import-statement' && !i.external).map((i) => i.path),
        ]),
    );
    const cycles: string[] = [];
    const done = new Set<string>();
    const visit = (file: string, trail: string[]): void => {
        const at = trail.indexOf(file);
        if (at !== -1) {
            cycles.push([...trail.slice(at), file].join(' -> '));
            return;
        }
        if (done.has(file)) return;
        trail.push(file);
        for (const next of imports.get(file) ?? []) visit(next, trail);
        trail.pop();
        done.add(file);
    };
    for (const file of imports.keys()) visit(file, []);
    assert.deepEqual(cycles, []);
});

// The layers of public/js (see main.ts), each using only the ones before it. Files at the top (main.ts, the
// offline page's and the theme's scripts) start the app and may use any.
const LAYERS = ['common', 'infrastructure', 'core', 'features', 'app'];
const layerOf = (file: string): number | null => {
    const [, top] = file.match(/^public\/js\/([^/]+)\//) ?? [];
    return top ? LAYERS.indexOf(top) : null;
};
const featureOf = (file: string): string | null => file.match(/^public\/js\/features\/([^/]+)\//)?.[1] ?? null;

test('client modules respect the layers, and use other features only through their index.js', async () => {
    const { metafile } = await loadGraph();
    assert.ok(metafile, 'the module graph could not be built');
    const violations: string[] = [];
    for (const [file, input] of Object.entries(metafile.inputs)) {
        if (!file.startsWith('public/js/')) continue;
        for (const { path: target, external } of input.imports) {
            if (external || !target.startsWith('public/js/')) continue;
            const [from, to] = [layerOf(file), layerOf(target)];
            if (from === -1 || to === -1) violations.push(`${file}: unknown layer`);
            else if (from !== null && to !== null && to > from) violations.push(`${file} -> ${target}: a later layer`);
            const feature = featureOf(target);
            if (
                feature &&
                featureOf(file) !== feature &&
                target !== sourcePath(`public/js/features/${feature}/index.js`)
            ) {
                violations.push(`${file} -> ${target}: not through features/${feature}/index`);
            }
        }
    }
    assert.deepEqual(violations, []);
});

// Its types too (`import type { Room } from 'livekit-client'`): the rest of the app gets them from the adapter.
test('only infrastructure/livekit/ uses the LiveKit SDK directly', () => {
    const users = clientModules()
        .filter((file) => !file.startsWith('public/js/infrastructure/livekit/'))
        .filter((file) =>
            /\bLivekitClient\b|['"]livekit-client['"]/.test(fs.readFileSync(path.join(rootDir, file), 'utf8')),
        );
    assert.deepEqual(users, []);
});

// The rest of the app uses LiveKit through the adapter's index.ts (rooms, your media, tracks, data): it doesn't call
// the SDK's room and participant methods itself, so they can change in one place.
const SDK_METHODS =
    /\.(?:setMicrophoneEnabled|setCameraEnabled|setScreenShareEnabled|publishTrack|unpublishTrack|publishData|sendText|sendFile|streamText|streamBytes|register(?:Text|Byte)StreamHandler|unregister(?:Text|Byte)StreamHandler|switchActiveDevice|startAudio|getTrackPublication|setAttributes|setMetadata)\(/;

test('outside infrastructure/livekit/, LiveKit is used only through its index.js', async () => {
    const { metafile } = await loadGraph();
    assert.ok(metafile, 'the module graph could not be built');
    const adapter = 'public/js/infrastructure/livekit/';
    const deepImports = Object.entries(metafile.inputs)
        .filter(([file]) => file.startsWith('public/js/') && !file.startsWith(adapter))
        .flatMap(([file, input]) =>
            input.imports
                .filter((i) => i.path.startsWith(adapter) && i.path !== sourcePath(`${adapter}index.js`))
                .map((i) => `${file} -> ${i.path}`),
        );
    assert.deepEqual(deepImports, []);
    const sdkCalls = clientModules()
        .filter((file) => !file.startsWith(adapter))
        .filter((file) => SDK_METHODS.test(fs.readFileSync(path.join(rootDir, file), 'utf8')));
    assert.deepEqual(sdkCalls, []);
});

// Pages and the service worker name files by URL; a moved or renamed file must be renamed there too.
test('the files the pages and the service worker load exist', () => {
    const publicDir = path.join(rootDir, 'public');
    const urls: string[] = [];
    for (const page of ['index.html', 'landing.html', 'offline.html']) {
        const html = fs.readFileSync(path.join(publicDir, page), 'utf8');
        for (const [, url] of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="(\/[^"]+)"/g)) urls.push(url);
    }
    const sw = fs.readFileSync(path.join(rootDir, sourcePath('public/sw.js')), 'utf8');
    const offlineAssets = sw.match(/const OFFLINE_ASSETS = \[([\s\S]*?)\];/)?.[1];
    assert.ok(offlineAssets, 'OFFLINE_ASSETS not found in sw.js');
    for (const [, url] of offlineAssets.matchAll(/'(\/[^']+)'/g)) urls.push(url);
    assert.ok(urls.some((url) => url === '/js/main.ts'));

    const missing = urls
        .filter((url) => !url.startsWith('/vendor/'))
        .filter((url) => !fs.existsSync(path.join(publicDir, url)));
    assert.deepEqual(missing, []);
});

// The server talks to LiveKit through services/livekit/ only, so an SDK upgrade touches that folder alone.
test('only src/services/livekit/ uses the LiveKit server SDK', () => {
    const srcDir = path.join(rootDir, 'src');
    const users = fs
        .readdirSync(srcDir, { recursive: true, encoding: 'utf8' })
        .map((file) => `src/${file.split(path.sep).join('/')}`)
        .filter((file) => isSourceFile(file) && !file.startsWith('src/services/livekit/'))
        .filter((file) => /from\s*['"]livekit-server-sdk['"]/.test(fs.readFileSync(path.join(rootDir, file), 'utf8')));
    assert.deepEqual(users, []);
});

// What each feature does as the meeting goes on runs in the order of app/meeting-features.ts, and that order is
// behaviour: the role is known before the controls render, picture-in-picture closes before the tiles are cleared...
// So it's pinned here; a change to it must be on purpose (update the list). app/meeting-features.ts only runs in a
// browser, so it's bundled with every module it imports replaced by a stub, and the real hooks registry asked.
const MEETING_TABLE = sourcePath('public/js/app/meeting-features.js');
const MEETING_HOOK_ORDER = {
    onRoomCreated: ['chat', 'whiteboard'],
    onConnected: [
        'role',
        'attendee',
        'moderation',
        'lock',
        'waiting room',
        'webinar',
        'e2ee',
        'waiting list',
        'recording',
        'live',
        'captions',
        'room view',
        'meeting timer',
        'whiteboard sync',
        'share card',
        'data saver',
        'tiles',
        'participant count',
        'people',
        'chat recipients',
        'pip',
        'feedback',
        'attendance',
        'embed',
    ],
    onMediaPublished: ['controls', 'hand', 'embed'],
    onParticipantJoined: [
        'share card',
        'person',
        'participant count',
        'chat recipients',
        'recording',
        'presence',
        'embed',
    ],
    onParticipantLeft: [
        'tiles',
        'whiteboard',
        'people',
        'participant count',
        'chat recipients',
        'recording',
        'presence',
        'embed',
    ],
    onAgentChanged: ['captions agent'],
    onParticipantAttributesChanged: ['person', 'hand', 'role', 'attendee', 'role views'],
    onParticipantRenamed: ['person', 'chat recipients'],
    onSpeakersChanged: ['tiles', 'people'],
    onTrackSubscribed: ['audio', 'person'],
    onTrackUnsubscribed: ['audio', 'person'],
    onTrackChanged: ['data saver', 'person', 'controls', 'settings', 'embed'],
    onLocalTrackPublished: ['effects'],
    onAudioPlaybackChanged: ['audio'],
    onDeviceError: ['devices'],
    onActiveDeviceChanged: ['settings', 'muted hint', 'tiles'],
    onConnectionQualityChanged: ['tiles', 'connection', 'data saver'],
    onReconnecting: ['connection', 'stats'],
    onReconnected: ['connection', 'stats'],
    onRoomMetadataChanged: [
        'lock',
        'waiting room',
        'webinar',
        'moderation',
        'recording',
        'live',
        'meeting timer',
        'tiles',
        'whiteboard',
        'people',
    ],
    onRecordingStatusChanged: ['recording'],
    onEncryptionError: ['e2ee'],
    onLeaving: ['pip', 'pip'],
    onRoomClosed: ['chat', 'whiteboard'],
    onLeft: [
        'attendance',
        'meeting timer',
        'host',
        'webinar',
        'moderation',
        'recording',
        'live',
        'captions',
        'e2ee',
        'confirm',
        'tiles',
        'whiteboard',
        'audio',
        'file share',
        'chat',
        'people',
        'stats',
        'notes',
        'reactions',
        'muted hint',
        'data saver',
        'hand',
        'settings',
        'more menu',
        'share card',
        'invite',
        'room view',
        'embed',
        'feedback',
    ],
};

// What the test uses of the bundled hooks registry (loaded from a data: URL, so not typed by its import).
interface LoadedHooks {
    names(hook: string): string[];
}

async function loadMeetingHooks(): Promise<LoadedHooks> {
    const options: BuildOptions = {
        absWorkingDir: rootDir,
        bundle: true,
        write: false,
        format: 'esm',
        logLevel: 'silent',
    };
    const keep = new Set([sourcePath('public/js/core/meeting-hooks.js'), sourcePath('public/js/core/lifecycle.js')]);
    const { metafile } = await loadGraph();
    const table = metafile?.inputs[MEETING_TABLE];
    if (!table) throw new Error(`${MEETING_TABLE} is not in the module graph`);
    const stubbed = table.imports.map((i) => i.path).filter((file) => file.startsWith('public/js/') && !keep.has(file));
    // Each stub exports the same names as the real module, as functions that do nothing.
    const real = await build({
        ...options,
        entryPoints: stubbed,
        outdir: 'out',
        metafile: true,
        external: ['/vendor/*'],
    });
    if (!real.metafile) throw new Error('esbuild gave no metafile');
    const exportsOf = new Map(
        Object.values(real.metafile.outputs).flatMap((output): [string, string[]][] =>
            output.entryPoint ? [[output.entryPoint, output.exports]] : [],
        ),
    );
    const stubs: Plugin = {
        name: 'stubs',
        setup(b) {
            b.onResolve({ filter: /^\./ }, (args) => {
                const file = path.relative(rootDir, path.resolve(args.resolveDir, args.path)).split(path.sep).join('/');
                return exportsOf.has(file) ? { path: file, namespace: 'stub' } : undefined;
            });
            b.onLoad({ filter: /.*/, namespace: 'stub' }, (args) => ({
                contents: (exportsOf.get(args.path) ?? []).map((name) => `export const ${name} = () => {};`).join('\n'),
                loader: 'js',
            }));
        },
    };
    const entry = `export { meetingHooks } from './${sourcePath('public/js/core/meeting-hooks.js')}';\nimport './${MEETING_TABLE}';`;
    const bundle = await build({ ...options, stdin: { contents: entry, resolveDir: rootDir }, plugins: [stubs] });
    const [output] = bundle.outputFiles ?? [];
    if (!output) throw new Error('esbuild gave no bundle');
    const source = Buffer.from(output.text).toString('base64');
    const loaded: { meetingHooks: LoadedHooks } = await import(`data:text/javascript;base64,${source}`);
    return loaded.meetingHooks;
}

test('the meeting hooks run in the order app/meeting-features.js sets', async () => {
    const meetingHooks = await loadMeetingHooks();
    const order = Object.fromEntries(Object.keys(MEETING_HOOK_ORDER).map((hook) => [hook, meetingHooks.names(hook)]));
    assert.deepEqual(order, MEETING_HOOK_ORDER);
});

// A hook registered under a misspelled name would never run, and one that's run but never registered does nothing.
test('the hooks features register are the hooks the meeting runs', () => {
    const read = (file: string): string => fs.readFileSync(path.join(rootDir, file), 'utf8');
    const registered = new Set([...read(MEETING_TABLE).matchAll(/\b(on[A-Z]\w*):/g)].map((m) => m[1]));
    const run = new Set(
        [
            sourcePath('public/js/features/meeting/room.js'),
            sourcePath('public/js/infrastructure/livekit/room-events.js'),
        ].flatMap((file) =>
            [...read(file).matchAll(/\brun\(\s*'(on[A-Z]\w*)'|\?\s*'(on[A-Z]\w*)'\s*:\s*'(on[A-Z]\w*)'/g)].flatMap(
                (m) => m.slice(1).filter(Boolean),
            ),
        ),
    );
    const known = Object.keys(MEETING_HOOK_ORDER);
    assert.deepEqual(
        [...registered].filter((hook) => !known.includes(hook)),
        [],
    );
    assert.deepEqual(
        known.filter((hook) => !run.has(hook)),
        [],
    );
});
