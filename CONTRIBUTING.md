# Contributing

Thanks for helping improve MiroTalk LK! Bug reports, fixes, translations and documentation are all welcome. Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Questions and help**: ask on [Discord](https://discord.gg/rgGYfeYW3N). Please don't use issues for this.
- **Bugs**: open a [bug report](https://github.com/miroslavpejic85/mirotalk-lk/issues/new/choose) with steps to reproduce it.
- **Security problems**: never report these in public. See [SECURITY.md](SECURITY.md).
- **New features**: open a [feature request](https://github.com/miroslavpejic85/mirotalk-lk/issues/new/choose) before writing code, so we can agree it fits. The project aims to stay simple, and [the roadmap](docs/roadmap.md) shows what's planned.

## Development setup

You'll need Node.js ≥ 22.18 and Docker. Follow the [quick start](README.md#quick-start). [Development](docs/development.md) explains the architecture, the project structure and the dev setups for recording and captions. [AGENTS.md](AGENTS.md) is the short version, with the commands and the pitfalls (AI coding agents read it too).

## Making changes

- Keep each pull request focused on one fix or feature.
- Follow the [client architecture](docs/development.md#client-architecture): each feature lives in `public/js/features/<name>/`, other code uses it only through its `index.ts`, and only `infrastructure/livekit/` touches the LiveKit SDK. `npm test` checks this.
- Follow the existing style. ESLint, oxlint (its type-aware rules, e.g. unhandled promises) and Prettier enforce it, and `npm run lint:fix` fixes most problems.
- Add or update tests for what you change: unit tests in [`test/`](test) and browser tests in [`e2e/`](e2e).
- Every piece of text users see must be translatable. Add new keys to the English files in [`public/locales/en/`](public/locales/en) or [`src/locales/en/`](src/locales/en), and to the other languages if you can. To add a whole language, see [Translations](docs/development.md#translations-i18n).
- If you change behavior, settings or endpoints, update the matching page of the [user docs](https://github.com/miroslavpejic85/mirotalk-docs/tree/main/docs/mirotalk-lk) (published at [docs.mirotalk.com](https://docs.mirotalk.com/mirotalk-lk/)) as well, and add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) for changes users will notice.
- Write commit messages as [Conventional Commits](https://www.conventionalcommits.org) with a scope: the feature folder you changed (`feat(chat): …`, `fix(tiles): …`) or the area (`server`, `livekit`, `docs`, `ci`, `e2e`, `deps`). Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.

## Checks

CI runs these, so please run them before you open a pull request:

```bash
npm run lint
npm run typecheck
npm test
npm run test:e2e      # needs `npm run livekit:dev` running, plus `npx playwright install chromium` the first time
```

If you change the captions agent, also run `ruff check agent`, `ruff format --check agent` and
`python -m unittest discover -s agent -v`.

### Manual check

The browser tests use fake cameras on one machine. For changes to media, the meeting or the layout, also try it for real:

- Join with 2 people, then with 3 or more (different browsers or devices): everyone sees and hears everyone.
- Turn your camera, microphone and screen share on and off; switch devices in Settings.
- Leave and join again: nothing shows twice, and your camera light goes off in the lobby when the camera is off.
- On a phone, or in a narrow window: the controls fit and the tiles' ⋯ menu works.
- Turn the network off for a few seconds: "Reconnecting…" shows, and the meeting carries on.
- If you changed host features: mute, remove, the waiting room and webinar mode, as host and as co-host.

## Pull requests

- Explain what the change does and why, and link the issue it belongs to. The pull request template has a checklist.
- For changes to the UI, add screenshots.
- Make sure CI passes. Expect feedback, and possibly a few rounds of changes, before it's merged.

## License

MiroTalk LK is licensed under [AGPL-3.0](LICENSE). By contributing, you agree that your contributions are licensed under the same license.
