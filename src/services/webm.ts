// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { isWebm, planSeekableWebm } from '../../shared/webm.ts';

const COPY_CHUNK = 1024 * 1024;

// Rewrites a WebM recording at `filePath` so players can show its length and seek in it (duration and index
// added, the audio and video copied as they are; see shared/webm.ts). Resolves with the new size, or null if it
// isn't a WebM file. The original is only replaced once the new file is complete.
export async function makeWebmSeekable(filePath: string): Promise<number | null> {
    const input = await fs.open(filePath, 'r');
    const tmpPath = `${filePath}.seekable`;
    let output: FileHandle | null = null;
    try {
        const { size } = await input.stat();
        const read = async (offset: number, length: number): Promise<Uint8Array> => {
            const buffer = Buffer.alloc(Math.max(0, length));
            const { bytesRead } = await input.read(buffer, 0, buffer.length, offset);
            return buffer.subarray(0, bytesRead);
        };
        if (!isWebm(await read(0, 4))) return null;
        const plan = await planSeekableWebm({ size, read });
        output = await fs.open(tmpPath, 'w', 0o640);
        for (const part of plan.parts) {
            if (part instanceof Uint8Array) {
                await output.write(part);
                continue;
            }
            for (let offset = part.start; offset < part.end; offset += COPY_CHUNK) {
                await output.write(await read(offset, Math.min(COPY_CHUNK, part.end - offset)));
            }
        }
        await output.close();
        output = null;
        await fs.rename(tmpPath, filePath);
        return plan.size;
    } catch (err) {
        await output?.close().catch(() => {});
        await fs.rm(tmpPath, { force: true });
        throw err;
    } finally {
        await input.close();
    }
}
