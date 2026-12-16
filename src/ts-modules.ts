// SPDX-License-Identifier: AGPL-3.0-only
// The browser app's modules (public/js/, shared/) are TypeScript, and there's no build step: each one is served as
// JavaScript at its own URL, its types stripped by esbuild (one file at a time, nothing bundled) when it's first
// asked for, and kept until the file changes. Imports are left as they are written (`./x.ts`), so every module has
// exactly one URL: a second one would make the browser load a second copy of it, with its own state.
import fs from 'node:fs/promises';
import path from 'node:path';
import { transform } from 'esbuild';
import type { RequestHandler, Response } from 'express';

interface Compiled {
    mtimeMs: number;
    size: number;
    code: Promise<string>;
}

export interface TypeScriptModules {
    // Serves `dir`'s .ts files (not .d.ts) as JavaScript; other requests go on to the next handler.
    serve(dir: string): RequestHandler;
    // Sends `file` as JavaScript, e.g. the service worker, whose URL can't change. `script`: as a classic script
    // (its code wrapped in a function, its exports dropped), for pages that load it with a plain <script src>.
    send(res: Response, file: string, options?: { script?: boolean }): Promise<void>;
}

// `sourceMaps` adds an inline source map to each module (for development: the browser shows the TypeScript).
export function createTypeScriptModules({ sourceMaps = false } = {}): TypeScriptModules {
    const cache = new Map<string, Compiled>();

    async function compile(file: string, script: boolean): Promise<string> {
        const { mtimeMs, size } = await fs.stat(file);
        const key = `${script ? 'script' : 'module'}:${file}`;
        const cached = cache.get(key);
        if (cached?.mtimeMs === mtimeMs && cached.size === size) return cached.code;
        const code = fs.readFile(file, 'utf8').then(async (source) => {
            const result = await transform(source, {
                loader: 'ts',
                sourcefile: path.basename(file),
                sourcemap: sourceMaps ? 'inline' : false,
                ...(script && { format: 'iife' as const }),
                // Like Node: imports are kept as written, even those of only types (which are `import type`).
                tsconfigRaw: { compilerOptions: { verbatimModuleSyntax: true } },
            });
            return result.code;
        });
        cache.set(key, { mtimeMs, size, code });
        // A file that failed to compile is compiled again next time.
        code.catch(() => cache.get(key)?.code === code && cache.delete(key));
        return code;
    }

    async function send(res: Response, file: string, { script = false } = {}): Promise<void> {
        const code = await compile(file, script);
        // Checked on every load (an ETag makes an unchanged module a "304 Not Modified"), see static.ts.
        res.set('Cache-Control', 'no-cache');
        res.type('text/javascript').send(code);
    }

    function serve(dir: string): RequestHandler {
        const root = path.resolve(dir);
        return async (req, res, next) => {
            if ((req.method !== 'GET' && req.method !== 'HEAD') || !req.path.endsWith('.ts')) return next();
            let name;
            try {
                name = decodeURIComponent(req.path);
            } catch {
                return next();
            }
            const file = path.join(root, name);
            const hidden = name.split('/').some((part) => part.startsWith('.'));
            if (!file.startsWith(root + path.sep) || hidden || name.endsWith('.d.ts') || name.includes('\0')) {
                return next();
            }
            const stat = await fs.stat(file).catch(() => null);
            if (!stat?.isFile()) return next();
            try {
                await send(res, file);
            } catch (err) {
                next(err);
            }
        };
    }

    return { serve, send };
}
