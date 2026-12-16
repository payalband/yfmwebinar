// SPDX-License-Identifier: AGPL-3.0-only
import path from 'node:path';

// The whiteboard is Excalidraw, a React component published for bundlers. The app has no build step, so it's
// bundled with esbuild (into ES modules, split so its rarely used parts load only when needed) the first time
// the browser asks for it, and kept in memory. `entry` is public/js/features/whiteboard/excalidraw.ts.
const OUT_DIR = '/whiteboard';

export function createWhiteboardBundle({ entry }: { entry: string }) {
    let files: Promise<Map<string, Buffer>> | null = null;

    async function build() {
        const { build: bundle } = await import('esbuild');
        const outdir = path.resolve(OUT_DIR);
        const result = await bundle({
            entryPoints: { whiteboard: entry },
            bundle: true,
            format: 'esm',
            splitting: true,
            minify: true,
            write: false,
            outdir,
            chunkNames: 'chunks/[name]-[hash]',
            conditions: ['production'],
            define: { 'process.env.NODE_ENV': '"production"' },
            logLevel: 'silent',
        });
        return new Map(
            result.outputFiles.map((file) => [
                path.relative(outdir, file.path).split(path.sep).join('/'),
                Buffer.from(file.contents),
            ]),
        );
    }

    // The contents of the bundled file `name` ("whiteboard.js" or "chunks/…"), or null. A failed build is retried
    // on the next request.
    async function file(name: string): Promise<Buffer | null> {
        files ??= build().catch((err: unknown) => {
            files = null;
            throw err;
        });
        return (await files).get(name) || null;
    }

    return { file };
}

export type WhiteboardBundle = ReturnType<typeof createWhiteboardBundle>;
