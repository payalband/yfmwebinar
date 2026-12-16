// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import express from 'express';
import { createTypeScriptModules } from '../src/ts-modules.ts';

let dir: string;
let server: http.Server;
let base: string;

before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ts-modules-'));
    fs.mkdirSync(path.join(dir, 'js', 'core'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'js', '.hidden'));
    fs.writeFileSync(path.join(dir, 'secret.ts'), 'export const secret: string = "outside";\n');
    fs.writeFileSync(path.join(dir, 'js', '.hidden', 'x.ts'), 'export const x = 1;\n');
    fs.writeFileSync(path.join(dir, 'js', 'types.d.ts'), 'declare const y: number;\n');
    const app = express();
    app.use('/js', createTypeScriptModules().serve(path.join(dir, 'js')));
    app.use((req, res) => res.sendStatus(404));
    app.use((err: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) =>
        res.sendStatus(500),
    );
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, source: string) => fs.writeFileSync(path.join(dir, 'js', name), source);

test('a TypeScript module is served as JavaScript, its types stripped and its imports kept as written', async () => {
    write(
        'core/state.ts',
        [
            "import type { Room } from './room.ts';",
            "import { helper } from './helper.ts';",
            'export interface State { room: Room | null }',
            'export const state: State = { room: null };',
            'export const twice = (n: number): number => helper(n) * 2;',
        ].join('\n'),
    );
    const res = await fetch(`${base}/js/core/state.ts`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /^text\/javascript/);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    const code = await res.text();
    assert.match(code, /import \{ helper \} from "\.\/helper\.ts"/);
    assert.doesNotMatch(code, /interface|: number|room\.ts/);
});

test('an unchanged module is a 304 and a changed one is compiled again', async () => {
    write('mod.ts', 'export const value: number = 1;\n');
    const first = await fetch(`${base}/js/mod.ts`);
    const etag = first.headers.get('etag') ?? '';
    assert.ok(etag);
    assert.match(await first.text(), /value = 1/);
    const status = await new Promise((resolve, reject) =>
        http
            .get(`${base}/js/mod.ts`, { headers: { 'If-None-Match': etag } }, (r) => {
                r.resume();
                resolve(r.statusCode);
            })
            .on('error', reject),
    );
    assert.equal(status, 304);

    write('mod.ts', 'export const value: number = 22;\n');
    assert.match(await (await fetch(`${base}/js/mod.ts`)).text(), /value = 22/);
});

test('a module that fails to compile is an error until it is fixed', async () => {
    write('broken.ts', 'export const = ;\n');
    assert.equal((await fetch(`${base}/js/broken.ts`)).status, 500);
    write('broken.ts', 'export const fixed: boolean = true;\n');
    assert.match(await (await fetch(`${base}/js/broken.ts`)).text(), /fixed = true/);
});

test('only .ts files inside the folder are served: no declarations, hidden files or paths out of it', async () => {
    for (const url of [
        '/js/missing.ts',
        '/js/types.d.ts',
        '/js/.hidden/x.ts',
        '/js/..%2fsecret.ts',
        '/js/%E0%A4%A.ts',
    ]) {
        assert.equal((await fetch(`${base}${url}`)).status, 404, url);
    }
});
