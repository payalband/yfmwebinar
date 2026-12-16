// SPDX-License-Identifier: AGPL-3.0-only
// Uploaded virtual background images, resized in the browser and kept in IndexedDB (never sent to the server).
const DB_NAME = 'mirotalk-lk';
const STORE = 'backgrounds';
const IMAGE_SIZE = { w: 1280, h: 720 };
const THUMB_SIZE = { w: 320, h: 180 };

interface Size {
    w: number;
    h: number;
}

// An uploaded background as it's kept.
export interface StoredBackground {
    id: string;
    label: string;
    image: Blob;
    thumb: Blob;
    createdAt: number;
}

export const storeSupported = typeof indexedDB !== 'undefined';

// ---------- Storage (IndexedDB) ----------

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
    dbPromise ??= new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
    }).catch((err: unknown) => {
        dbPromise = null;
        throw err;
    });
    return dbPromise;
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await openDb();
    return new Promise<T>((resolve, reject) => {
        const tx = db.transaction(STORE, mode);
        const req = action(tx.objectStore(STORE));
        tx.oncomplete = () => resolve(req.result);
        tx.onerror = tx.onabort = () => reject(tx.error ?? req.error ?? new Error('IndexedDB transaction aborted'));
    });
}

export async function listStoredBackgrounds(): Promise<StoredBackground[]> {
    const records = await run<StoredBackground[]>(
        'readonly',
        (store) =>
            // The store holds only what saveBackground() puts in it.
            store.getAll() as IDBRequest<StoredBackground[]>,
    );
    return records.sort((a, b) => a.createdAt - b.createdAt);
}

export const saveStoredBackground = (record: StoredBackground): Promise<IDBValidKey> =>
    run('readwrite', (store) => store.put(record));
export const deleteStoredBackground = (id: string): Promise<undefined> => run('readwrite', (store) => store.delete(id));

// ---------- Resizing (no storage) ----------

// The part of a `width` x `height` image that covers `w` x `h` when scaled, centered, like `object-fit: cover`:
// { x, y, width, height } in the image's pixels.
export function coverCrop(
    width: number,
    height: number,
    { w, h }: Size,
): { x: number; y: number; width: number; height: number } {
    const scale = Math.max(w / width, h / height);
    const cropW = w / scale;
    const cropH = h / scale;
    return { x: (width - cropW) / 2, y: (height - cropH) / 2, width: cropW, height: cropH };
}

function renderJpeg(bitmap: ImageBitmap, { w, h }: Size, quality: number): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return Promise.reject(new Error('encode failed'));
    ctx.imageSmoothingQuality = 'high';
    const crop = coverCrop(bitmap.width, bitmap.height, { w, h });
    ctx.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, w, h);
    return new Promise((resolve, reject) =>
        canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('encode failed'))), 'image/jpeg', quality),
    );
}

export async function prepareBackground(file: Blob): Promise<{ image: Blob; thumb: Blob }> {
    const bitmap = await createImageBitmap(file);
    try {
        const [image, thumb] = await Promise.all([
            renderJpeg(bitmap, IMAGE_SIZE, 0.85),
            renderJpeg(bitmap, THUMB_SIZE, 0.75),
        ]);
        return { image, thumb };
    } finally {
        bitmap.close();
    }
}
