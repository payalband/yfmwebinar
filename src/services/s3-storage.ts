// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import { writeAll } from '../util.ts';
import type { S3Client } from '@aws-sdk/client-s3';
import type { Config } from '../config.ts';
import type { StoreInS3, UploadSession, UploadStaging } from './recording-uploads/types.ts';

// The S3_* settings.
export type S3Settings = NonNullable<Config['recording']['s3']>;

// The body of a downloaded object, as Node gets it (a stream of bytes), or null without one.
const byteStream = (body: unknown): AsyncIterable<Uint8Array> | null =>
    typeof body === 'object' && body !== null && Symbol.asyncIterator in body
        ? (body as AsyncIterable<Uint8Array>) // the SDK's Node body: a Readable of Buffers
        : null;

// Where in-browser recording uploads collect their pieces in the bucket with CLIENT_RECORDING_STAGING=s3. Pieces of
// uploads that never finish (e.g. Redis lost them) are left there: an S3 lifecycle rule on it can expire them.
export const S3_STAGING_PREFIX = 'uploads-in-progress/';

// The credentials stay on the server; the AWS SDK is only loaded once something is uploaded.
function lazyClient(s3: S3Settings) {
    let client: S3Client | null = null;
    return async () => {
        const sdk = await import('@aws-sdk/client-s3');
        client ??= new sdk.S3Client({
            region: s3.region || 'us-east-1',
            ...(s3.endpoint ? { endpoint: s3.endpoint } : {}),
            forcePathStyle: Boolean(s3.forcePathStyle),
            // Without keys the SDK's default credential chain is used (e.g. an IAM role), as with egress.
            ...(s3.accessKey ? { credentials: { accessKeyId: s3.accessKey, secretAccessKey: s3.secret } } : {}),
        });
        return { client, sdk };
    };
}

// Moves finished in-browser recordings to the S3-compatible bucket that egress recordings use (S3_*).
export function createS3Storage(s3: S3Settings): StoreInS3 {
    const connect = lazyClient(s3);
    return async function storeInS3(filePath, key, contentType) {
        const [{ client }, { Upload }] = await Promise.all([connect(), import('@aws-sdk/lib-storage')]);
        // Multipart upload streamed from disk, so large recordings aren't held in memory.
        await new Upload({
            client,
            params: { Bucket: s3.bucket, Key: key, Body: fs.createReadStream(filePath), ContentType: contentType },
        }).done();
        return `s3://${s3.bucket}/${key}`;
    };
}

// Upload staging (see recording-uploads.ts) in the bucket: each piece is its own object, so whichever app instance
// receives it can store it, and whichever finishes the upload joins them into the recording. Sending a piece again
// just replaces it.
export function createS3Staging(s3: S3Settings, { prefix = S3_STAGING_PREFIX } = {}): UploadStaging {
    const connect = lazyClient(s3);
    const pieceKey = (session: UploadSession, index: number) =>
        `${prefix}${session.id}/${String(index).padStart(7, '0')}`;

    // A piece written just before its upload record was saved may exist past `next`, hence the +1.
    async function removePieces(session: UploadSession): Promise<void> {
        const { client, sdk } = await connect();
        const keys = Array.from({ length: session.next + 1 }, (_, i) => ({ Key: pieceKey(session, i) }));
        for (let i = 0; i < keys.length; i += 1000) {
            await client.send(
                new sdk.DeleteObjectsCommand({
                    Bucket: s3.bucket,
                    Delete: { Objects: keys.slice(i, i + 1000), Quiet: true },
                }),
            );
        }
    }

    return {
        local: false,
        async create() {},
        async append(session, index, data) {
            const { client, sdk } = await connect();
            await client.send(
                new sdk.PutObjectCommand({
                    Bucket: s3.bucket,
                    Key: pieceKey(session, index),
                    Body: data,
                    ContentType: 'application/octet-stream',
                }),
            );
        },
        // Downloads the pieces in order into `filePath`.
        async assemble(session, filePath) {
            const { client, sdk } = await connect();
            const out = await fs.promises.open(filePath, 'w', 0o640);
            try {
                let position = 0;
                for (let i = 0; i < session.next; i++) {
                    const { Body } = await client.send(
                        new sdk.GetObjectCommand({ Bucket: s3.bucket, Key: pieceKey(session, i) }),
                    );
                    const stream = byteStream(Body);
                    if (!stream) throw new Error(`S3 returned no body for ${pieceKey(session, i)}`);
                    for await (const chunk of stream) {
                        await writeAll(out, chunk, position);
                        position += chunk.length;
                    }
                }
            } finally {
                await out.close();
            }
        },
        discard: removePieces,
        cleanup: removePieces,
    };
}
