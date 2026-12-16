<div align="center">
    <a href="https://lk.miro.talk" target="_blank">
        <img src="public/images/brand/icon-192.png" alt="MiroTalk LK" width="96" />
    </a>
</div>

<h1 align="center">MiroTalk LK - Open Source Self-Hosted WebRTC Video Meetings Powered by LiveKit</h1>

<p align="center">
<strong>Simple, production-ready video meetings you can self-host with Docker, or run on LiveKit Cloud.</strong>
</p>

<p align="center">
<em>A modern alternative to Zoom, Google Meet, Jitsi Meet, and Microsoft Teams, built on the open-source LiveKit media server.</em>
</p>

<br />

<div align="center">

[![GitHub Stars](https://img.shields.io/github/stars/miroslavpejic85/mirotalk-lk?style=social)](https://github.com/miroslavpejic85/mirotalk-lk/stargazers)
[![GitHub Forks](https://img.shields.io/github/forks/miroslavpejic85/mirotalk-lk?style=social)](https://github.com/miroslavpejic85/mirotalk-lk/network/members)

<a href="https://choosealicense.com/licenses/agpl-3.0/">![License: AGPLv3](https://img.shields.io/badge/License-AGPLv3_Open_Source-blue.svg)</a>
<a href="https://github.com/miroslavpejic85/mirotalk-lk/actions/workflows/ci.yml">![CI](https://github.com/miroslavpejic85/mirotalk-lk/actions/workflows/ci.yml/badge.svg)</a>
<a href="https://livekit.io">![Powered by LiveKit](https://img.shields.io/badge/Powered_by-LiveKit-1f1f1f.svg)</a>
<a href="https://github.com/miroslavpejic85/mirotalk-lk/commits/main">![Last Commit](https://img.shields.io/github/last-commit/miroslavpejic85/mirotalk-lk)</a>
<a href="https://discord.gg/rgGYfeYW3N">![Discord](https://img.shields.io/badge/Discord-Community-5865F2?logo=discord&logoColor=white)</a>
<a href="https://www.linkedin.com/in/miroslav-pejic-976a07101/">![Author](https://img.shields.io/badge/Author-Miroslav_Pejic-brightgreen.svg)</a>

</div>

<br />

<p align="center"><strong>MiroTalk LK</strong> is a <strong>self-hosted, open-source video meeting</strong> app built on <a href="https://livekit.io" target="_blank">LiveKit</a>, the open-source WebRTC media server. It brings host controls, a waiting room, webinar mode, recording, live streaming and live captions to your own server, so you keep full control over your data, privacy, and infrastructure, with no per-minute fees and no vendor lock-in.</p>

<p align="center">
    <a href="https://lk.miro.talk">Try Live Demo</a> · <a href="https://docs.mirotalk.com/mirotalk-lk/">Documentation</a> · <a href="https://docs.mirotalk.com/sites/lk/">Product page</a> · <a href="https://discord.gg/rgGYfeYW3N">Discord</a> · <a href="https://github.com/sponsors/miroslavpejic85">Sponsor</a>
</p>

<br />

<p align="center">
    <a href="https://lk.miro.talk">
        <img src="docs/assets/hero.png" alt="MiroTalk LK on a laptop and a phone: a six-person meeting in grid view with host controls" width="900" />
    </a>
</p>

## Why MiroTalk LK?

- 🔒 **Your server, your data.** Self-host it with Docker, with no third party in the middle. Guests join with a link, no account needed.
- 💸 **No per-minute fees.** Meet as long as you want, with as many people as your server holds.
- 🚀 **Scales with LiveKit.** Grows from one small VPS to LiveKit clusters across regions, or runs on LiveKit Cloud.
- 🧩 **Open source, simple to change.** AGPL-3.0, strict TypeScript, no build step.

## Features

|                                                                                                        |                                                                              |
| ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------- |
| 🎥 **HD video & screen sharing**<br />Grid or speaker view, picture-in-picture                         | 🖍️ **Shared whiteboard**<br />Draw and sketch together, live                 |
| 💬 **Chat & file sharing**<br />Private chats, emoji picker, reactions, raised hands                   | 👑 **Host controls**<br />Co-hosts, moderation, room passwords, waiting room |
| 🎙️ **Webinar mode**<br />Attendees watch and chat, then raise a hand to come on stage                  | 🔐 **Host sign-in**<br />Password or single sign-on (SSO)                    |
| ⏺️ **Recording & live streaming**<br />On the server or in the browser, to YouTube, Twitch or any RTMP | 📝 **Live captions**<br />Self-hosted Whisper, OpenAI or Deepgram            |
| 🌄 **Virtual backgrounds**<br />Plus AI noise suppression, right in the browser                        | 📱 **Works everywhere**<br />Desktop and mobile, installable as an app (PWA) |
| 🛟 **Support widget**<br />Visitors call your team from your website in one click                      | 🔔 **Webhooks & HTTP API**<br />Embed meetings and connect them to your apps |

See [all features](https://docs.mirotalk.com/mirotalk-lk/features/).

## Quick start

Requirements: Node.js ≥ 22.18 and Docker (for a local LiveKit server).

```bash
npm install
cp .env.example .env

# terminal 1 – LiveKit dev server (devkey / secret)
npm run livekit:dev

# terminal 2 – app
npm run dev
```

Open http://localhost:3030, then open the invite link in another tab or browser.

<details>
<summary><strong>🐳 Run with Docker</strong></summary>

<br />

Prebuilt images for `amd64` and `arm64` are on Docker Hub: [`mirotalk/lk`](https://hub.docker.com/r/mirotalk/lk) and, for live captions, [`mirotalk/lk-agent`](https://hub.docker.com/r/mirotalk/lk-agent).

**With Docker Compose** (the app plus its own LiveKit server):

```bash
git clone https://github.com/miroslavpejic85/mirotalk-lk.git
cd mirotalk-lk
cp .env.example .env

# put the generated key and secret in .env (LIVEKIT_API_KEY, LIVEKIT_API_SECRET)
docker run --rm livekit/livekit-server:v1.13.11 generate-keys

docker compose pull
docker compose up -d
```

**With `docker run`** (only the app, with [LiveKit Cloud](https://cloud.livekit.io)):

```bash
docker run -d --name mirotalk-lk -p 3030:3030 \
    -e LIVEKIT_URL=wss://<your-project>.livekit.cloud \
    -e LIVEKIT_API_KEY=<your key> \
    -e LIVEKIT_API_SECRET=<your secret> \
    mirotalk/lk:latest
```

Either way, open http://localhost:3030. On a public server, put HTTPS in front: see [Production deployment](https://docs.mirotalk.com/mirotalk-lk/deployment/).

</details>

<details>
<summary><strong>☁️ Run on a server or LiveKit Cloud</strong></summary>

<br />

Using [LiveKit Cloud](https://cloud.livekit.io)? Skip the LiveKit server and set `LIVEKIT_URL`, `LIVEKIT_API_KEY` and `LIVEKIT_API_SECRET` from your project settings.

For a server, see [Self-hosting](https://docs.mirotalk.com/mirotalk-lk/self-hosting/) (one-script install on Ubuntu with Nginx and HTTPS) or [Production deployment](https://docs.mirotalk.com/mirotalk-lk/deployment/).

</details>

> [!TIP]
> **Recommended for production: [Netcup Root Server](https://www.netcup.com/en/?ref=309627)**. Dedicated CPU cores, plenty of RAM, and fast storage at the best price-to-performance. It's our top pick for running MiroTalk in production.

## Documentation

The user guides live at **[docs.mirotalk.com/mirotalk-lk](https://docs.mirotalk.com/mirotalk-lk/)**.

<details>
<summary><strong>📚 All guides</strong></summary>

<br />

| Guide                                                                               | What's inside                                                                            |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Features](https://docs.mirotalk.com/mirotalk-lk/features/)                         | Full feature list, layouts, chat, picture-in-picture, backgrounds                        |
| [Host controls & room access](https://docs.mirotalk.com/mirotalk-lk/host-controls/) | Host and co-host roles, moderation, passwords, waiting room, webinar mode, sign-in & SSO |
| [Configuration](https://docs.mirotalk.com/mirotalk-lk/configuration/)               | All environment variables                                                                |
| [Self-hosting](https://docs.mirotalk.com/mirotalk-lk/self-hosting/)                 | Install, update and uninstall scripts for Ubuntu, Nginx + Let's Encrypt                  |
| [Production deployment](https://docs.mirotalk.com/mirotalk-lk/deployment/)          | Docker Compose, HTTPS, firewall, checklist, monitoring, TURN (coturn or LiveKit's own)   |
| [Scaling](https://docs.mirotalk.com/mirotalk-lk/scaling/)                           | Several app instances with Redis, LiveKit clusters & regions, Egress / captions workers  |
| [Recording](https://docs.mirotalk.com/mirotalk-lk/recording/)                       | Recording with LiveKit Egress or in the host's browser, locally or to S3                 |
| [Live streaming](https://docs.mirotalk.com/mirotalk-lk/streaming/)                  | Stream meetings to YouTube, Twitch, Facebook or any RTMP server                          |
| [Live captions](https://docs.mirotalk.com/mirotalk-lk/captions/)                    | Captions agent with self-hosted Whisper, OpenAI or Deepgram                              |
| [Integration](https://docs.mirotalk.com/mirotalk-lk/integration/)                   | Embed meetings in your site, lobby links, support widget                                 |
| [Webhooks](https://docs.mirotalk.com/mirotalk-lk/webhooks/)                         | Room, participant, recording, live stream and feedback events                            |
| [HTTP API](https://docs.mirotalk.com/mirotalk-lk/api/)                              | Token, host, waiting room, attendance and webhook endpoints                              |
| [FAQ](https://docs.mirotalk.com/mirotalk-lk/faq/)                                   | Short answers to common questions and troubleshooting                                    |

</details>

<details>
<summary><strong>🛠️ For contributors</strong></summary>

<br />

| Guide                              | What's inside                                                 |
| ---------------------------------- | ------------------------------------------------------------- |
| [Development](docs/development.md) | Architecture, scripts, tests, releasing and project structure |
| [Roadmap](docs/roadmap.md)         | What could come next                                          |

</details>

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md); what changed in each release is in [CHANGELOG.md](CHANGELOG.md). Please report security problems privately as described in [SECURITY.md](SECURITY.md).

## Acknowledgements

MiroTalk LK stands on the shoulders of great open-source projects:

- [LiveKit](https://livekit.io): the WebRTC media server, SDKs, Egress and Agents behind every meeting, recording and caption.
- [Longpipe](https://www.npmjs.com/package/longpipe): virtual backgrounds and noise suppression, right in the browser.
- [Excalidraw](https://excalidraw.com): the shared whiteboard.
- [Emoji Mart](https://github.com/missive/emoji-mart): the emoji picker.

## License

Copyright © 2026 Miroslav Pejic

Licensed under the [GNU Affero General Public License v3.0](LICENSE) ([AGPL-3.0](https://www.gnu.org/licenses/agpl-3.0.html)). If you run a modified version as a network service, you must offer its source code to its users.

---

<p align="center">🌐 Explore the full MiroTalk suite (SFU, P2P, RND, BRO, C2C, WEB, CME, LK, ADM) → <a href="https://docs.mirotalk.com/sites/overview/"><strong>Overview</strong></a> · <a href="https://docs.mirotalk.com/sites/projects/"><strong>Which one should I choose?</strong></a></p>
