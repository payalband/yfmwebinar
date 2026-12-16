# AGENTS.md

Guidance for anyone changing this code, people and AI coding agents alike. [CONTRIBUTING.md](CONTRIBUTING.md) covers the contribution process and [docs/development.md](docs/development.md) the details; this file is the short version, plus the pitfalls.

MiroTalk LK is a video meeting app on [LiveKit](https://livekit.io): a Node/Express server (`src/`) that issues LiveKit tokens and runs host actions, and a browser client (`public/`) written as ES modules, all in strict **TypeScript, with no build step and no bundler**: Node runs the server's `.ts` files as they are (type stripping), and the server serves each browser module as JavaScript, its types stripped (`src/ts-modules.ts`). `shared/` holds code both use (served to the browser at `/shared/`). `agent/` is the optional Python live captions worker.

## Commands

| Command                                               | What it does                                                                                     |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `npm ci`                                              | Install (Node ≥ 22.18)                                                                           |
| `npm run livekit:dev`                                 | Local LiveKit server in Docker (needed by the app and the e2e tests)                             |
| `npm run dev` / `npm start`                           | The app at http://localhost:3030, with / without reload on server changes                        |
| `npm test`                                            | Unit, API and architecture tests (`node --test`); one file: `node --test test/<name>.test.ts`    |
| `npm run test:coverage`                               | The same with coverage thresholds (CI runs this)                                                 |
| `npm run test:e2e`                                    | Playwright browser tests; needs `livekit:dev` running and `npx playwright install chromium` once |
| `npx playwright test e2e/<name>.spec.ts -g "<title>"` | One e2e spec or test                                                                             |
| `npm run lint` / `npm run lint:fix`                   | ESLint, oxlint (type-aware rules) + Prettier (check / fix)                                       |
| `npm run typecheck`                                   | `tsc` (strict) on the server and `shared/`, the browser app, the service worker and the tests    |

Before you're done: `npm run lint`, `npm run typecheck` and `npm test` must pass, and `npm run test:e2e` for anything that changes the browser app.

## Architecture

**Server (`src/`).**

- `container.ts` builds every service from the config and gives each one only what it needs.
- `routes/` are thin and get their services injected.
- `services/livekit/` is the only code that imports `livekit-server-sdk`.

**Client (`public/js/`).** The code is in layers. Each layer may import only from the layers before it:

1. `common/`: DOM lookups (`dom.ts`), translations (`i18n.ts`), UI pieces (`ui/`) and pure helpers (`utils/`).
2. `infrastructure/`: the HTTP API, browser storage, and `livekit/`, the LiveKit adapter. The rest of the app uses LiveKit only through `infrastructure/livekit/index.ts`.
3. `core/`: shared state (`state.ts`), the meeting hooks (`meeting-hooks.ts`) and message routing (`messages.ts`).
4. `features/<name>/`: one folder per feature. Its `index.ts` is its public API; other code never imports the feature's other files.
5. `app/meeting-features.ts`: what each feature does at each meeting hook (`onConnected`, `onParticipantJoined`, `onLeft`…), in order.

`main.ts` loads the translations, then calls each feature's `init…()` once.

Features don't call each other's internals. They work together through:

- **meeting hooks:** registered in `app/meeting-features.ts`;
- **messages:** `onDataMessage(topic, fn)` and `onHostMessage(type, fn)` in `core/messages.ts`;
- **shared state:** `setState` / `onStateChange` in `core/state.ts`;
- **extension points:** e.g. `extendTiles(name, hooks)`, `extendPeople(name, hooks)` and `addPersonMenuItem(item)`;
- **small emitters:** `onLanguageChanged`, `onThemeChanged`, `onModerationChanged`.

[`test/architecture.test.ts`](test/architecture.test.ts) enforces all of this, and runs with `npm test`.

### Adding a feature

1. Create `public/js/features/<name>/`: its code, plus an `index.ts` that exports what others may use (at least `init<Name>()`).
2. Call `init<Name>()` from `main.ts`. Register its meeting hooks in `app/meeting-features.ts`, at the place in the order where they belong.
3. Add its markup to `public/index.html` and its element ids to `common/dom.ts`, typed by tag (`$<HTMLDialogElement>('my-dialog')`; `test/dom.test.ts` checks both). Add its styles to `public/css/`.
4. Add its texts to `public/locales/en/*.json`, and to the other languages if you can. `test/i18n.test.ts` checks every key used exists.
5. Add tests:
    - unit tests in `test/` for logic without the DOM (keep that logic in its own file, so Node can import it);
    - an e2e test in `e2e/` for what users do.

## Conventions

- Clean code, SOLID and clean architecture, the way this code already applies them:
    - one job per module and function (single responsibility);
    - dependencies point down the layers above and are injected (`container.ts`, `routes/`), never reached for across them;
    - features grow through the extension points and hooks, not by editing other features (open/closed);
    - outside libraries stay behind their adapters, like LiveKit (dependency inversion);
    - clear names, small functions, no dead code.

    But don't add an interface, class or layer for a single use: here, simple beats abstract.

- Strict TypeScript (`tsconfig.base.json`). Only syntax that can be erased: no `enum`, `namespace` or constructor parameter properties; type-only imports use `import type`; imports name the `.ts` file. Avoid `any`, `@ts-ignore` and type assertions (a necessary one gets a comment saying why).
- Types shared by the server and the browser live in `shared/` (`api.ts`: the HTTP API, including each host action's body and response; `protocol.ts`: what participants and the server send over LiveKit, like the `HostMessage` union; `room-meta.ts`). LiveKit's types reach the rest of the app through the adapters: `public/js/infrastructure/livekit/index.ts` and `src/services/livekit/sdk.ts`.
- Every file starts with `// SPDX-License-Identifier: AGPL-3.0-only`.
- Prettier: 4 spaces, single quotes, 120 columns.
- Comments say why, in plain words, like the existing ones. Don't comment what the code already says.
- Every text a user sees is translated. Markup uses `data-i18n`; code uses `t()` / `setI18n()`. Server errors are message keys in `src/locales/`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org) with a scope: a feature folder (`feat(chat): …`, `fix(tiles): …`) or an area (`server`, `livekit`, `docs`, `ci`, `e2e`, `deps`).
- Keep changes small and focused. The product aims to stay simple, so check [docs/roadmap.md](docs/roadmap.md) before adding a big feature.

## Pitfalls

- **Hook order is behaviour.** Some examples: the role must be known before the controls render; picture-in-picture must close before the tiles are cleared; chat stream handlers must be registered before connecting. `test/architecture.test.ts` pins the order (`MEETING_HOOK_ORDER`). If you change it on purpose, update that list too.
- **A failing hook or listener is only logged in the page**, so the others keep running. The e2e helpers turn those logs, and any uncaught error in the page, into test failures.
- **No bundler.**
    - A wrong import path or name means a blank page. `npm test` catches it.
    - Never add `?v=…` to module URLs: the browser would load a second copy of the module, with its own state.
    - `/js/` and `/shared/` are served with `Cache-Control: no-cache` (ETag revalidation), so a deploy never mixes releases.
    - Browser modules are loaded by their `.ts` URL (`/js/main.ts`), served as JavaScript. Only erasable TypeScript runs there, as on the server; `npm run typecheck` is what checks the types.
    - The service worker's URL stays `/sw.js` (served from `public/sw.ts`): browsers keep the worker they installed from there.
- **Import-time side effects.** `dom.ts` looks up every element id when it loads, and a few modules subscribe to state as they load. Keep new code's setup in its `init…()`.
- **Picture-in-picture moves the stage into another window.**
    - Use `el.ownerDocument` and that window's `matchMedia`.
    - Don't use `instanceof Element` on its nodes: they belong to the other window. For an event's target, use `targetElement(e)` from `common/dom.ts`.
- **Node tests can't import browser-only modules.** Keep logic you want to unit test free of the DOM at import time. The LiveKit adapter loads in Node, but without the SDK.
- **Moving or renaming client files.** Update:
    - the whiteboard bundle's entry in `src/container.ts`;
    - `OFFLINE_ASSETS` in `public/sw.ts` (and bump its `VERSION`);
    - the `test:coverage` globs in `package.json`;
    - paths in `docs/development.md` and in the user docs (`docs/mirotalk-lk/` in the [mirotalk-docs](https://github.com/miroslavpejic85/mirotalk-docs) repository, published at docs.mirotalk.com).

## LiveKit versions

Versions move together. When you upgrade one, check the others:

- the client SDK: `livekit-client` in `package.json`, served to the browser from `node_modules`;
- the server SDK: `livekit-server-sdk` in `package.json`;
- the LiveKit server and Egress images:
    - `docker-compose.yml` and `docker-compose.dev.yml`;
    - the `livekit:dev` script in `package.json`;
    - the versions quoted in `deployment.md`, `scaling.md` and `self-hosting.md` of the user docs (`docs/mirotalk-lk/` in the [mirotalk-docs](https://github.com/miroslavpejic85/mirotalk-docs) repository, published at docs.mirotalk.com);
- the captions agent: `livekit-agents` in `agent/requirements.txt`.

An SDK upgrade should only need changes in `public/js/infrastructure/livekit/` (client) and `src/services/livekit/` (server). Run the unit and e2e tests against the new server image.
