# Development

## Architecture

```
Browser (public/)  ──POST /api/token, /api/host/*──▶  Node/Express (src/)  ── signs JWTs, LiveKit server API
       │                                                       │
       └────────── WebRTC (wss + UDP/TCP) ──────────▶  LiveKit server (self-hosted or LiveKit Cloud)
```

The Node server issues short-lived LiveKit access tokens, enforces room passwords, performs host actions through the LiveKit server API and serves the static UI. All media flows through LiveKit.

### Client architecture

The browser app (`public/js/`) is ES modules in strict TypeScript, with no build step: the server serves each module as JavaScript, its types stripped by esbuild one file at a time ([`src/ts-modules.ts`](../src/ts-modules.ts)); the server itself runs its `.ts` files directly on Node (type stripping). It is organized in layers, and each layer uses only the ones listed before it:

| Layer             | What's in it                                                                                                       | Uses                                         |
| ----------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------- |
| `common/`         | Helpers without app state: DOM lookups, translations, UI pieces (toasts, dialogs, menus), pure utils               | —                                            |
| `infrastructure/` | The outside world: LiveKit (the only place that touches its SDK), the HTTP API, browser storage                    | common                                       |
| `core/`           | The app's machinery: shared state, the meeting's hooks, message routing                                            | common, infrastructure                       |
| `features/<x>/`   | One folder per feature (chat, tiles, host, recording, whiteboard…). Other code uses a feature only via `index.ts`. | all of the above, other features' `index.ts` |
| `app/`            | What ties the features together for a meeting: `meeting-features.ts`                                               | everything                                   |

`main.ts` starts the app: it loads the translations, then calls each feature's `init…()` once, in order (DOM listeners, and what the feature registers below).

**How features work together without importing each other's internals:**

- **Meeting hooks** ([`core/meeting-hooks.ts`](../public/js/core/meeting-hooks.ts)). LiveKit's room events become named hooks (`onConnected`, `onParticipantJoined`, `onTrackChanged`, `onLeft`…) in [`infrastructure/livekit/room-events.ts`](../public/js/infrastructure/livekit/room-events.ts). [`app/meeting-features.ts`](../public/js/app/meeting-features.ts) says what each feature does at each hook. The order is explicit there, and it matters: the role is known before the controls render, and picture-in-picture closes before the tiles are cleared. A failing hook is logged and doesn't stop the others.
- **Messages** ([`core/messages.ts`](../public/js/core/messages.ts)). A feature registers in its `init` for the LiveKit data topic it uses (`onDataMessage(REACTION_TOPIC, …)`) or for a server host message type (`onHostMessage(HOST_MESSAGES.WAITING, …)`). Host messages a participant sends are ignored.
- **Shared state** ([`core/state.ts`](../public/js/core/state.ts)). Session state (room, role, moderation settings…) changes with `setState`; features follow the keys they care about with `onStateChange`.
- **Extension points.** A feature can offer some, like `extendTiles(name, hooks)` in [`features/tiles`](../public/js/features/tiles/index.ts): host buttons, annotations and the raised hand add to tiles that way. The People panel works the same way ([`features/people`](../public/js/features/people/index.ts)): `extendPeople(name, hooks)` for a person's row, `addPersonMenuItem(item)` for their ⋮ menu and `onPeopleToggled` for the panel opening and closing, so it imports no other feature. A hook may be async: its failure is logged like any other. Small notifications (`onLanguageChanged`, `onThemeChanged`, `onModerationChanged`) use `createEmitter` from `common/utils.ts`.

- **A feature's state.** What a feature keeps for one meeting is one object made by a `newSession()` function, and its reset on leaving replaces it (`session = newSession()`), so nothing of one meeting is left for the next (e.g. `features/chat/conversations.ts`, `features/recording/session.ts`). What outlives a meeting (preferences, your recordings) stays apart.

**Adding a feature:**

1. Create `public/js/features/<name>/` with its code and an `index.ts` that exports what others may use (at least its `init…`).
2. Call its `init…()` from `main.ts`, and register its meeting hooks in `app/meeting-features.ts` at the right place in the order.
3. Add its markup to `index.html`, its styles to `css/`, and its texts to every `public/locales/<lang>/*.json`.

These rules are checked by [`test/architecture.test.ts`](../test/architecture.test.ts), which runs with `npm test`:

- every import resolves;
- no import cycles;
- layers are respected;
- other features are used only through their `index.ts`;
- LiveKit is used only through `infrastructure/livekit/index.ts`: no other code calls the SDK's room or participant methods (publishing, sending data, toggling media…);
- the meeting hooks run in the order the test pins (changing it must be on purpose), and every registered hook is one the meeting runs;
- only `src/services/livekit/` uses the LiveKit server SDK.

The browser tests (`e2e/`) also fail on any uncaught error in the page, and when a feature's hook or listener throws, which the app itself only logs.

Browsers revalidate the app's modules (`/js/`, `/shared/`) on every load (`Cache-Control: no-cache` with an ETag, so unchanged files are a cheap 304), so an update never mixes files from two releases.

## Scripts

| Command                                 | Description                                                                                                                                                                                                            |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm start`                             | Start the server                                                                                                                                                                                                       |
| `npm run dev`                           | Start with auto-reload (`node --watch`)                                                                                                                                                                                |
| `npm test`                              | Run server & client unit tests (`node --test`); with `TEST_REDIS_URL` set, the scaling tests also run against Redis                                                                                                    |
| `npm run test:coverage`                 | Unit tests with coverage of `src/`, `shared/` and the browser modules tested in Node; fails below the thresholds (runs in CI)                                                                                          |
| `python3 -m unittest discover -s agent` | Captions agent unit tests (LiveKit SDK stubbed, no packages needed)                                                                                                                                                    |
| `npm run test:e2e`                      | Browser end-to-end tests (Playwright, needs `npm run livekit:dev` running)                                                                                                                                             |
| `npm run lint`                          | ESLint, oxlint's type-aware rules (`.oxlintrc.json`) and Prettier check (runs in CI)                                                                                                                                   |
| `npm run typecheck`                     | Type-check (strict `tsc`, runs in CI): the server and `shared/` (`tsconfig.json`), the browser app (`tsconfig.client.json`), the service worker (`tsconfig.sw.json`) and the unit and e2e tests (`tsconfig.test.json`) |
| `npm run lint:fix`                      | Auto-fix ESLint issues, format with Prettier, then run oxlint                                                                                                                                                          |
| `npm run format`                        | Format all files with Prettier                                                                                                                                                                                         |
| `npm run livekit:dev`                   | Run a local LiveKit dev server                                                                                                                                                                                         |
| `npm run recording:dev`                 | Run LiveKit + Redis + Egress locally (recording, live streaming)                                                                                                                                                       |
| `npm run captions:dev`                  | Run LiveKit + the captions agent + self-hosted Whisper locally (captions)                                                                                                                                              |

CI (`.github/workflows/ci.yml`) runs lint, the type check and unit tests on Node 22/24, lints the captions agent with Ruff, the Playwright end-to-end tests against a LiveKit dev server, and builds the Docker image.

## Testing on other devices (ngrok)

Browsers only allow the camera and microphone on `https://` pages (or `localhost`), and an `https://` page can only connect to LiveKit over `wss://`. To join from a phone or another computer, expose both the app and LiveKit through an HTTPS tunnel such as [ngrok](https://ngrok.com/) (Cloudflare Tunnel works the same way):

```yaml
# ngrok.yml  →  ngrok start --all --config ngrok.yml
version: 3
tunnels:
    app: { proto: http, addr: 3030 }
    livekit: { proto: http, addr: 7880 }
```

```env
LIVEKIT_URL=wss://<livekit-tunnel>.ngrok-free.app   # browser → LiveKit signaling
LIVEKIT_API_URL=http://localhost:7880                # Node → LiveKit server API (no tunnel)
TRUST_PROXY=true
LIVEKIT_NODE_IP=192.168.1.20                         # see below
```

The tunnel only carries signaling. Audio and video go directly to LiveKit on `7881/tcp` and `7882/udp`, at the IP LiveKit announces (`LIVEKIT_NODE_IP`):

- **Devices on the same network:** your LAN IP (`ipconfig getifaddr en0` on macOS).
- **Devices elsewhere:** your public IP, with `7881/tcp` and `7882/udp` forwarded to this machine (or a TURN server, see [Deployment](https://docs.mirotalk.com/mirotalk-lk/deployment/)).

`npm run livekit:dev` always announces `127.0.0.1`, so start LiveKit with the dev compose file, which reads `LIVEKIT_NODE_IP` from `.env`:

```bash
docker compose -f docker-compose.dev.yml up livekit redis
npm run dev
```

Then open `https://<app-tunnel>.ngrok-free.app`. If the meeting connects but nobody's video or audio arrives, the media ports aren't reachable: check `LIVEKIT_NODE_IP` and the firewall.

## Support widget

How sites use it (attributes, options, `WIDGET_ONLINE_ROOMS`) is in the user docs: [Integration](https://docs.mirotalk.com/mirotalk-lk/integration/#support-widget). Here is how it's built:

- [`public/js/widget.ts`](../public/js/widget.ts) is served at `/widget.js` as a classic script (`format: 'iife'`, see `ts-modules.ts`), with `Cross-Origin-Resource-Policy: cross-origin` so other sites may load it. It can't import anything at run time (type imports only), so it's self-contained; its option parsing and links are exported for [`test/widget.test.ts`](../test/widget.test.ts). Its UI lives in a shadow root with a constructed stylesheet, out of reach of the page's CSS and CSP.
- `GET /api/widget` ([`routes/widget.ts`](../src/routes/widget.ts)) tells it whether the asking site may embed the app (its `Origin` in `EMBED_ALLOWED_ORIGINS`) and, for rooms in `WIDGET_ONLINE_ROOMS` only, whether a host or co-host is in the room (`roomAccess.isHostPresent`). The call opens in an iframe when it may, in a new tab otherwise.
- The lobby reads the link's `name`, `mic`, `cam` and `join` ([`launch.ts`](../public/js/features/lobby/launch.ts)). `join=1` only counts inside an iframe: only allowed sites can embed the app, while anyone can send a link.
- End call posts `mirotalk:leave` to the iframe and waits for `mirotalk:left` before removing it (the [Embed API](#embed-api)): an iframe removed at once can't finish `room.disconnect()`, and the others would still see the visitor for a while.
- To try it locally, open [`examples/widget.html`](../examples/widget.html) from another port (the steps are at its top): `python3 -m http.server 8080 -d examples`, with `EMBED_ALLOWED_ORIGINS=http://localhost:8080` and `WIDGET_ONLINE_ROOMS=support` in `.env`.
- [`e2e/widget.spec.ts`](../e2e/widget.spec.ts) shows it on another site's page with `openLobby(..., { site: true })` (no service worker, local network access allowed).

## Embed API

How sites use it (commands, events, an example) is in the user docs: [Integration](https://docs.mirotalk.com/mirotalk-lk/integration/#embed-api). Here is how it's built:

- The messages are `EmbedCommand` (site → meeting) and `EmbedEvent` (meeting → site) in [`shared/api.ts`](../shared/api.ts); the widget uses the same types.
- [`features/embed/`](../public/js/features/embed/): `messages.ts` reads commands (only known, complete ones; unit tested in [`test/embed.test.ts`](../test/embed.test.ts)), `bridge.ts` runs them and posts the events. It only listens when the app is in an iframe, and only to its parent window.
- Commands do what the UI would: `join` is the lobby's `requestJoin()` (also behind a link's `join=1`), `set-microphone` / `set-camera` are the controls' `setMicrophoneOn()` / `setCameraOn()`, `leave` disconnects without the host's "End for everyone?" question.
- Events come from meeting hooks registered under `embed` in `app/meeting-features.ts` (`joined` last in `onConnected`, `left` in `onLeft`), and `ready` from `initEmbed()`, called last in `main.ts`.
- Events go to the parent with the target origin `'*'`: only this site and `EMBED_ALLOWED_ORIGINS` may frame the app (CSP `frame-ancestors`), and the iframe can't read its parent's origin.
- To try it locally, open [`examples/embed.html`](../examples/embed.html) from another port, like the widget's example. [`e2e/embed.spec.ts`](../e2e/embed.spec.ts) drives it from a site's page.

## Translations (i18n)

The browser and the server each initialize their own [i18next](https://www.i18next.com/) instance:

- **Browser** ([`public/js/common/i18n.ts`](../public/js/common/i18n.ts)): i18next with [`i18next-http-backend`](https://github.com/i18next/i18next-http-backend) (loads `public/locales/<lang>/<namespace>.json`) and [`i18next-browser-languagedetector`](https://github.com/i18next/i18next-browser-languagedetector) (`?lang=`, then the remembered choice in `localStorage`, then `navigator.languages`). The ES module builds are served from `/vendor/` like the other client libraries (no bundler). `main.ts` waits for the translations before the UI starts.
- **Server** ([`src/i18n.ts`](../src/i18n.ts)): i18next with [`i18next-http-middleware`](https://github.com/i18next/i18next-http-middleware) on `/api`, which picks the `Accept-Language` language. `HttpError`s carry a message key (`new HttpError(404, 'meetingNotFound')`); the error handler translates it for the request.

In the browser:

- **Static markup** in `index.html` uses `data-i18n`: `data-i18n="lobby:join"` sets the text, `data-i18n="[title]chat:download;[aria-label]chat:download"` attributes, and `data-i18n-options` holds interpolation values as JSON. Wrap text that sits next to an icon in its own `<span>`.
- **Text set from code** uses `setI18n(el, spec, values)` (same syntax), so the element keeps its key and follows language changes; `t(key, values)` is for one-off text (toasts, confirmations). Elements cloned from a `<template>` are translated with `localize(clone)`. Text that's assembled in code (lists of names, numbers) re-renders in an `onLanguageChanged` callback.
- Use i18next features rather than string concatenation: plurals (`key_one` / `key_other`, Arabic has six forms), [context](https://www.i18next.com/translation-function/context) (`errors:media.notFound` with `context: 'camera'`), `{{names, list}}` and `{{count, number}}`. Dates, numbers, sizes and currencies go through `Intl` (`formatTime`, `formatNumber`, `formatBytes`, `formatCurrency` in `utils.ts`).
- Only text people read is translated. Data-message types, error `code`s, LiveKit signaling and webhook payloads stay language-independent.
- Layout must work right-to-left: use logical CSS properties (`inset-inline-start`, `margin-inline-end`, `padding-inline`, `text-align: start`) instead of left / right.

**Adding a language** (e.g. Swedish):

1. Add `{ code: 'sv', name: 'Svenska' }` to [`shared/languages.ts`](../shared/languages.ts), and the language's code to the whiteboard's Excalidraw map (`LANGUAGES` in [`features/whiteboard/sync.ts`](../public/js/features/whiteboard/sync.ts)) and, if emoji-mart has a translation for it, `MART_TRANSLATIONS` in [`emoji-picker.ts`](../public/js/features/chat/emoji-picker.ts). Both fall back to English otherwise.
2. Copy `public/locales/en/` to `public/locales/sv/` and `src/locales/en/` to `src/locales/sv/`, and translate the values. Keep the `{{placeholders}}`, and give plural keys the language's [plural forms](https://www.unicode.org/cldr/charts/latest/supplemental/language_plural_rules.html) (`_one`, `_other` for Swedish; `_one`, `_few`, `_many`, `_other` for Russian).
3. Run `npm test`: it fails on missing or extra keys, plural forms and placeholders for every language, and on keys used in `index.html` / `public/js` that don't exist. Right-to-left languages need nothing else; the direction comes from `i18next.dir()`.

## Releasing

Versions follow [Semantic Versioning](https://semver.org/): a fix is a patch (`1.2.1`), a new feature or setting a minor (`1.3.0`), and a change that breaks existing setups (a removed or renamed setting, endpoint or webhook) a major (`2.0.0`). Self-hosters update by pulling `main` (`scripts/lk-update.sh`), so tags and GitHub releases are what tell them what changed.

1. **Check `main`.** CI is green on the last commit, and `npm run lint`, `npm run typecheck`, `npm test` and `npm run test:e2e` pass locally.
2. **Set the version** in `package.json` and `package-lock.json`, unless it's already there:

    ```bash
    npm version 1.3.0 --no-git-tag-version
    ```

    The app reports this version (e.g. the Sentry release `mirotalk-lk@1.3.0`), so it must match the tag.

3. **Update [CHANGELOG.md](../CHANGELOG.md).** Rename the `## [Unreleased]` entries to `## [1.3.0] - YYYY-MM-DD`, leave an empty `## [Unreleased]` above it, and update the links at the bottom: `[Unreleased]` compares from the new tag, and the new version compares from the previous one.
4. **Release:**

    ```bash
    scripts/release.sh 1.3.0
    ```

    It first checks you're on an up-to-date `main` with no changes besides the release files, that the tag is new, that `package.json`, `package-lock.json` and the changelog (section and links) match the version, and that CI is green on `origin/main`. Then it shows the release notes and asks before it commits, tags, pushes and publishes the GitHub release, with the version's changelog section as its notes. By hand, that's:

    ```bash
    git commit -am "docs(changelog): release 1.3.0"
    git tag v1.3.0
    git push origin main v1.3.0
    awk '/^## \[1.3.0\]/{f=1;next} /^## \[/{f=0} f' CHANGELOG.md | gh release create v1.3.0 --title v1.3.0 --notes-file -
    ```

5. **Update the user docs** ([mirotalk-docs](https://github.com/miroslavpejic85/mirotalk-docs/tree/main/docs/mirotalk-lk)) for new settings, endpoints or webhooks, if that wasn't done with the change itself. Call out anything self-hosters must act on (a new setting that's on by default, a changed LiveKit version) at the top of the release notes.

## Project structure

```
shared/                 code used by both server and browser (served at /shared)
  constants.ts          room/name/password limits, data topics, roles, error codes, captions protocol
  protocol.ts           what participants send each other: chat stream options, reaction payloads
  room-meta.ts          room metadata parsing (host, password lock)
  webm.ts               makes MediaRecorder's WebM seekable (duration + Cues), without re-encoding
  languages.ts          supported UI languages and the default (English)
src/                    Node/Express server
  server.ts             entry point, graceful shutdown, crash handlers
  config.ts             the settings, read once (same exports as before the split); its parts are in config/:
  config/               env.ts (.env + environment), load.ts (parsing), validate.ts (one validator per
                        feature), constants.ts (allowed values), parse.ts, upload-staging.ts,
                        host-passwords.ts (the hashed HOST_USERS password format, also used by host sign-in)
  logger.ts             structured logging (JSON in production) & API request log
  app.ts                the Express app: middleware, then the API (routes/index.ts) and the web app (static.ts)
  container.ts          builds every service from the config, each given only what it needs
  static.ts             public/, shared/, /vendor builds of npm packages, index.html and the home page at / when
                        LANDING_ENABLED is on (analytics, link previews)
  ts-modules.ts         serves the browser's .ts modules as JavaScript (types stripped by esbuild, cached, ETag)
  cli/hash-password.ts  npm run hash-password: hashed passwords for HOST_USERS
  errors.ts             HttpError (message keys), LiveKit error mapping, error handler
  i18n.ts               server i18next instance: API error messages per Accept-Language
  locales/<lang>/       server translations (errors.json)
  validation.ts         request parsing & input validation (every route's body checks go through here)
  util.ts               small helpers for routes and services (reading untrusted JSON, bearer token, no-store)
  middleware/
    security.ts         Helmet CSP & Permissions-Policy
    require-host.ts     host / co-host authorization (caller's LiveKit token + current role)
    require-participant.ts  verifies a participant's own LiveKit token (raise hand)
    request-id.ts       X-Request-Id on every API request and answer (in the request log and 500 answers)
    require-feature.ts  answers 503 for a feature that's turned off (recording, captions, whiteboard...)
    require-unencrypted.ts  answers 409 in an end-to-end encrypted meeting (server recording, streaming, captions)
  routes/
    index.ts            mounts every router below with its services and rate limits
    token.ts            POST /api/token, GET /api/rooms/:room
    widget.ts           GET /api/widget (for the support widget: may this site embed the app, is someone online)
    connection-check.ts POST /api/connection-check (a throwaway LiveKit token for the lobby's network check)
    auth.ts             host sign-in: GET /api/auth, POST /api/auth/{login,logout}, GET /api/auth/oidc/{login,callback}
    host/               /api/host/*, one router per area:
      participants.ts   mute, mute-all, camera-off, camera-off-all, lower-hand, kick, kick-all
      roles.ts          cohost, transfer, host-key (host only)
      meeting.ts        end (host only), lock, moderation, spotlight, whiteboard, captions, webinar, stage
      recording.ts      server and in-browser recording, live streaming
      waiting-room.ts   waiting list, waiting-room switch, admit, admit-all, deny
    hand.ts             POST /api/hand (raise / lower your own hand)
    feedback.ts         POST /api/feedback (rate the meeting you just left, with its token)
    attendance.ts       GET /api/attendance (the attendance report of the meeting you're in or left, as its host)
    recordings.ts       /api/recordings/:id/... (uploads of in-browser recordings, with the upload's own token)
    webhooks.ts         POST /api/webhooks/livekit (events from LiveKit)
    knock.ts            POST /api/knock{,/cancel} (guests in the waiting room)
    health.ts           GET /healthz, /readyz, /metrics (liveness, readiness, Prometheus)
  services/
    livekit/            the only code that uses the LiveKit server SDK: gateway.ts (room API, errors mapped to
                        HttpErrors), clients.ts (API clients, token verifier, webhook receiver), tokens.ts (access
                        tokens), egress.ts (what recording and live streaming share: statuses, errors, stream vs.
                        file jobs), connection-check.ts (the lobby's network check), sdk.ts (SDK types others use)
    host/               what hosts and co-hosts do, one service per area (routes/host/ checks who may):
                        participants, roles, meeting (settings, end), webinar, recording (server and in-browser),
                        streaming (+ LiveKit's egress_ended), waiting-room (letting guests in); helpers.ts
    rooms.ts            room password hashing, host keys, per-room lock
    room-settings.ts    settings hosts change during a meeting, kept in the room metadata
    room-meta-store.ts  read-modify-write of the room metadata, serialized per room
    shared-state.ts     what app instances share: in memory, or in Redis with SCALING_MODE=distributed (locks,
                        rate limits, periodic checks on one instance); redis-kv.ts is the Redis store
    meeting-limit.ts    MAX_MEETING_MINUTES: end times and ending meetings that are over
    room-access.ts      who may join and as what: host key & current role, room passwords, meeting limit
    admission.ts        the admission rules as pure functions (stale hosts, names, seats, guests, new meetings)
    waiting-room.ts     people asking to join (in the shared state): admit / deny, host notifications
    host-auth.ts        optional host sign-in (HOST_USERS, signed session cookie)
    oidc.ts             single sign-on for hosts (OpenID Connect via openid-client, OIDC_ALLOWED_USERS)
    recording.ts        meeting recording via LiveKit Egress (local or S3)
    streaming.ts        live streams via LiveKit Egress (RTMP / RTMPS), allowed stream hosts
    recording-uploads.ts uploads of in-browser recordings: ordered pieces, upload tokens, abandoned uploads; its
                        parts are in recording-uploads/: sessions.ts (uploads in progress, in the shared state),
                        limits.ts (disk space, upload count, size), saver.ts (the finished file, S3, onSaved),
                        disk-staging.ts (pieces on disk)
    s3-storage.ts       moves uploaded recordings to S3, collects upload pieces there (AWS SDK, loaded on first use)
    webm.ts             makes a saved WebM file seekable on disk (shared/webm.ts)
    captions.ts         live captions: dispatches the captions agent to a meeting and removes it
    whiteboard-bundle.ts bundles the whiteboard (Excalidraw + React) with esbuild on first use, kept in memory
    webhooks.ts         outgoing webhooks: room / participant / recording / live stream / feedback events, HMAC
                        signing, retries
    attendance.ts       the attendance report: who joined and left, from LiveKit's participant webhooks, kept a day
                        in the shared state for the meeting's hosts and co-hosts
    metrics.ts          cached LiveKit reachability probe & Prometheus metrics (prom-client)
    feedback.ts         meeting ratings: once per token, counted in /metrics, sent as the meeting.feedback webhook
    open-graph.ts       link preview tags (Open Graph / Twitter Card, OG_*) injected into the pages
    branding.ts         custom name, tagline and logo (BRAND_*) filled into the pages' data-brand elements and the manifest
    stats.ts            optional analytics (Umami or compatible) injected into the pages
    error-reporting.ts  optional error tracking with the Sentry SDK (any Sentry-compatible backend)
public/                 browser client (TypeScript ES modules, served type-stripped; no build step)
  index.html            lobby + room UI
  landing.html          the home page at / when LANDING_ENABLED is on (its buttons open the lobby)
  offline.html          the page shown when offline (installed app)
  sw.ts                 the service worker (served at /sw.js), manifest.webmanifest: the installable app
  css/                  styles split by area, loaded in order: base (dark / light theme colours), lobby, room, panels,
                        controls, dialogs, toasts, responsive, accessibility (more contrast, forced colors);
                        landing.css is the home page's
  images/backgrounds/   virtual background images (+ thumbs/)
  images/screenshots/   the installable app's screenshots, shown in the browser's install dialog
  locales/<lang>/       browser translations, one JSON file per namespace (common, lobby, room, chat,
                        people, settings, errors; landing for the home page)
  js/                   see Client architecture below; every folder has the same rules
    main.ts             entry point: loads translations, then sets up every feature, once, in order
    theme-init.ts       classic script in <head>: sets the dark / light theme before the page renders
    landing.ts          the home page (landing.html): translations, theme, Start / Join buttons, winter snow and hat
    offline.ts          the offline page (offline.html)
    widget.ts           the support widget other sites add (served at /widget.js as a classic script)
    common/             helpers without app state: dom.ts (element references), i18n.ts (i18next: detection,
                        language selector, data-i18n, RTL), ui/ (toast, confirm, focus, menu, panels, stage-layout, snow,
                        avatar), utils.ts (pure helpers, unit tested, re-exported from utils/ by area;
                        createEmitter)
    infrastructure/     the outside world: api.ts (HTTP client for /api), storage.ts (preferences in localStorage),
                        and livekit/, the LiveKit adapter, used only through its index.ts: room.ts (create, connect,
                        disconnect), local-media.ts (your camera, microphone and screen), tracks.ts (what
                        participants publish), data.ts (data messages, text / file streams), room-events.ts
                        (LiveKit's room events turned into meeting hooks), connection-check.ts (the lobby's network
                        check); sdk.ts is the only use of the SDK's UMD global
    core/               the app's machinery: state.ts (shared session state; setState / onStateChange),
                        lifecycle.ts (named hooks run in order, one failing doesn't stop the rest), meeting-hooks.ts
                        (the meeting's hooks and what each means), messages.ts (data messages by topic, server host
                        messages by type, to the features that registered for them)
    app/
      meeting-features.ts  what each feature does at each meeting hook, in order (the role before the controls...)
    features/           one folder per feature: index.ts is its public API, the other files are its own
      meeting/          the connection: join, publish your camera / microphone, leave (room.ts); the meeting page
                        (room-view.ts); everyone else's sound (audio.ts)
      embed/            the Embed API: commands from the site around the iframe and events back to it
                        (bridge.ts), reading them (messages.ts)
      lobby/            join form (waiting for the host, or to be let in), Schedule for later, what a link may
                        set (launch.ts: ?name=, mic, cam, join)
      auth/             host sign-in / sign-out in the lobby
      media/            devices (selection, persistence), lobby camera preview, screen picked in the lobby, screen
                        share options, virtual backgrounds & noise suppression (Longpipe), uploaded backgrounds
                        (IndexedDB)
      tiles/            video tiles, pin, spotlight for everyone, grid / speaker layout, a narrow tile's ⋯ menu;
                        other features add to tiles with extendTiles (host buttons, annotations, raised hand)
      controls/         mic (with push-to-talk) / camera / screen share / More menu (small screens), "You're muted"
                        reminder
      data-saver/       data saver: video from others in low quality or off, your own video hidden from you, the hint
                        on a poor connection
      chat/             messages, files, join / leave rows, Download chat (chat.ts), the meeting's conversations
                        (conversations.ts), tabs / private chats / message box (view.ts), its rules without the DOM
                        (model.ts), LiveKit side (transport.ts), DOM pieces (render.ts), transcript (export.ts),
                        emoji picker (emoji-mart, from /vendor)
      people/           participants panel (status, raised hands); other features add to a person's row and ⋮ menu
                        (extensions.ts: extendPeople, addPersonMenuItem): host controls, private message, your hand
      host/             your role (host.ts), host actions on people (participant-actions.ts), their buttons on
                        tiles and in the People panel (controls.ts), Room access dialog (lock.ts); policy.ts (who
                        may do what, unit tested), actions.ts (a host action from a button)
      moderation/       the host's moderation settings and what they allow everyone else to do
      waiting-room/     host side of the waiting room: switch, "wants to join" card, People list
      webinar/          webinar mode: attendees, bringing them on stage
      e2ee/             end-to-end encryption: the key in the link's fragment, the lobby switch, the header tag
      hand/             raise hand button, shortcut and notifications, the hand on tiles
      reactions/        emoji reactions picker & floating reactions
      annotations/      drawing on screen shares
      whiteboard/       shared whiteboard (whiteboard.ts), pure helpers (sync.ts, unit tested), everyone's
                        pointer (pointers.ts), messages over LiveKit (transport.ts), the Excalidraw + React side
                        bundled by the server (excalidraw.ts, not served as is)
      recording/        host Record button (recording.ts) & dialog (dialog.ts), server or in-browser, REC
                        indicator, what's recorded (session.ts), recordings kept in this browser (library.ts);
                        in-browser recording:
                        compositor (canvas + Web Audio), MediaRecorder lifecycle (browser-recording), on-disk store
                        (OPFS), chunk uploader, pure helpers (media), saved recordings (saved-list), bitrates and
                        timing (policy), recordings an earlier visit left (recovery), the dialog's preselection
      live/             host Go live button & dialog (YouTube, Twitch, Facebook, RTMP), LIVE indicator
      captions/         live captions: CC button, captions over the stage, screen-reader announcements
      notes/            private notes panel (rich text, saved per room in localStorage only)
      pip/              picture-in-picture window (Document PiP), automatic on tab switch
      settings/         device settings (lobby dialog / room side panel) with camera preview
      invite/           Invite people dialog: link (link.ts), QR code, Add to calendar & send invitation;
                        calendar helpers (calendar.ts, unit tested); "Your meeting's ready" card (share-card.ts)
      meeting-timer/    the meeting's duration and time limit
      feedback/         "How was your meeting?" after leaving (stars, comment); survey-link.ts (FEEDBACK_URL, unit
                        tested)
      attendance/       Download attendance (People's "More actions" menu, and the lobby after leaving); the CSV
                        file (report.ts, unit tested)
      network-check/    the lobby's network check (report.ts: pure, unit tested)
      sounds/           speaker test sound & notification chimes
      theme/            theme buttons: switch and remember the theme, follow the system setting until then
      pwa/              registers the service worker and the lobby's Install app button (installable app)
test/                   unit & API tests (node --test), one file per feature
  helpers.ts            in-memory LiveKit fakes and a throwaway test server
  dom.test.ts           every element common/dom.ts looks up is in index.html, with the type of its tag
  architecture.test.ts  the architecture holds: every browser import resolves (paths and names), no import cycles,
                        layers and features' index.ts respected, LiveKit SDKs only in their adapters, the meeting
                        hooks' order, pages' files exist
e2e/                    browser end-to-end tests (Playwright, fake camera/mic); helpers.ts fails a test on any
                        uncaught error in the page, or a feature's hook or listener that threw
agent/                  live captions worker (LiveKit Agents, Python): main.py, test_main.py, requirements.txt,
                        Dockerfile, ruff.toml (lint and format rules)
tsconfig.base.json      strict TypeScript settings every part shares (erasable syntax only, `.ts` imports)
tsconfig.json           type checking of src/ and shared/ (`npm run typecheck`)
tsconfig.client.json    type checking of the browser code in public/js (`npm run typecheck`)
tsconfig.sw.json        type checking of the service worker (public/sw.ts)
tsconfig.test.json      type checking of the unit tests (test/) and the e2e tests (e2e/)
public/js/, public/, test/, e2e/ tsconfig.json: point editors (which use the nearest tsconfig.json) at the configs above
types/browser.d.ts      the browser's globals the type checker must know (the LiveKit SDK's UMD global)
AGENTS.md               the short guide for contributors and AI coding agents: commands, architecture, pitfalls
                        (CLAUDE.md points to it)
docs/                   development guide and roadmap (the user guides are at docs.mirotalk.com/mirotalk-lk);
                        assets/ has the README hero, screenshots and marketing images
docker-compose.yml      app + LiveKit + Redis (+ Egress with --profile recording, captions agent with
                        --profile captions, self-hosted Whisper with --profile whisper, coturn TURN relay
                        with --profile turn)
docker-compose.scale.yml optional add-on: several app replicas sharing Redis, behind an Nginx load balancer
docker-compose.livekit-turn.yml optional add-on: LiveKit's own TURN server (alone or beside coturn)
nginx.conf.example      example Nginx site (HTTPS for the app and LiveKit), as scripts/lk-install.sh writes it
LICENSE                 GNU AGPL-3.0 license text
CONTRIBUTING.md         how to contribute: setup, checks, pull requests
CODE_OF_CONDUCT.md      the Contributor Covenant, and who to contact
CHANGELOG.md            what changed in each release (Keep a Changelog)
SECURITY.md             how to report vulnerabilities privately
```
