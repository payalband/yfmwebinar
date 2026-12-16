// SPDX-License-Identifier: AGPL-3.0-only
// oxlint's type checker doesn't resolve Excalidraw's MainMenu.DefaultItems (tsc does, see npm run typecheck).
/* oxlint-disable typescript/no-unsafe-assignment, typescript/no-unsafe-member-access */
// The whiteboard's Excalidraw side. Not loaded as it is: the server bundles it with React (see
// src/services/whiteboard-bundle.ts) and serves it at /vendor/whiteboard/whiteboard.ts, loaded by
// public/js/features/whiteboard/whiteboard.ts when the whiteboard first opens. Everything React stays in here.
import { createElement as h } from 'react';
import { createRoot } from 'react-dom/client';
import { CaptureUpdateAction, Excalidraw, MainMenu, reconcileElements, restoreElements } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI, ExcalidrawProps } from '@excalidraw/excalidraw/types';

const { DefaultItems } = MainMenu;

// What makes sense in a shared meeting board: nothing that swaps the scene for one person only (opening a file)
// or changes it just for you (theme, canvas colour), and no links to Excalidraw's own sites and services.
function Menu({ canDraw }: { canDraw: boolean }) {
    return h(
        MainMenu,
        null,
        h(DefaultItems.SaveAsImage),
        h(DefaultItems.Export),
        h(DefaultItems.SearchMenu),
        h(DefaultItems.Help),
        canDraw && h(DefaultItems.ClearCanvas),
    );
}

// What mountWhiteboard takes: Excalidraw's props, `onApi` (its excalidrawAPI) and whether you may draw.
export type WhiteboardOptions = Pick<
    ExcalidrawProps,
    'initialData' | 'onChange' | 'onPointerUpdate' | 'theme' | 'langCode' | 'name'
> & {
    onApi(api: ExcalidrawImperativeAPI): void;
    canDraw: boolean;
};

// Renders Excalidraw in `container`; update() takes the options that changed.
export function mountWhiteboard(
    container: HTMLElement,
    options: WhiteboardOptions,
): { update(changes: Partial<WhiteboardOptions>): void; unmount(): void } {
    const root = createRoot(container);
    let current = options;
    const render = () => {
        const { onApi, canDraw, ...props } = current;
        root.render(
            h(
                Excalidraw,
                {
                    ...props,
                    excalidrawAPI: onApi,
                    viewModeEnabled: !canDraw,
                    isCollaborating: true,
                    aiEnabled: false,
                    // Embedded web pages are off: they'd load other sites into the meeting.
                    validateEmbeddable: () => false,
                    UIOptions: {
                        canvasActions: {
                            loadScene: false,
                            saveToActiveFile: false,
                            toggleTheme: null,
                            changeViewBackgroundColor: false,
                        },
                    },
                },
                h(Menu, { canDraw }),
            ),
        );
    };
    render();
    return {
        update(changes) {
            current = { ...current, ...changes };
            render();
        },
        unmount() {
            root.unmount();
        },
    };
}

export { CaptureUpdateAction, reconcileElements, restoreElements };
