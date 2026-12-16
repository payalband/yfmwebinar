// SPDX-License-Identifier: AGPL-3.0-only
// What the browser app gets from outside its modules, for the type checker (nothing here exists at run time).

// The LiveKit client SDK: its UMD bundle (/vendor/livekit-client.umd.js) is loaded as a classic <script> before
// the app's modules. Only public/js/infrastructure/livekit/sdk.ts reads it.
declare var LivekitClient: typeof import('livekit-client') | undefined;

// The Document Picture-in-Picture API (Chrome), not in TypeScript's DOM library yet.
interface DocumentPictureInPicture extends EventTarget {
    // The open picture-in-picture window, if there is one.
    readonly window: Window | null;
    requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
}

interface Window {
    // Where Excalidraw loads its fonts from (set by public/js/features/whiteboard/whiteboard.ts).
    EXCALIDRAW_ASSET_PATH?: string;
    // Only in browsers with Document Picture-in-Picture.
    documentPictureInPicture?: DocumentPictureInPicture;
    // Older Safari's AudioContext.
    webkitAudioContext?: typeof AudioContext;
}
