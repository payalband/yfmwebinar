# Roadmap

For a production meeting app this already covers the essentials, and it's more complete than most. You have HD audio/video with simulcast, screen share with audio and annotations, chat with private messages and files, private notes, a shared whiteboard, emoji reactions, picture-in-picture, an installable app (PWA) for desktop and phones, a lobby with a network check, device settings, invite links with QR codes and calendar invitations, host controls with co-hosts and a spotlight for everyone, a waiting room, webinar mode (view-only attendees brought on stage by the host), moderation, raise hand, push-to-talk, room passwords, optional end-to-end encryption (the key only in the invite link), host sign-in (shared passwords or single sign-on via OIDC), a meeting timer with an optional time limit, recording (on the server or in the host's browser), live streaming to YouTube, Twitch, Facebook or any RTMP server, live captions (self-hosted Whisper or cloud) with a transcript download, call statistics (bitrate, codec, packet loss and resolution per participant), webhooks, embedding in other apps (iframes with a `postMessage` Embed API, and a support widget), meeting feedback (a star rating after each meeting, as a webhook and in metrics), an attendance report (who joined and left, as a CSV file for the host, and as webhooks), virtual backgrounds and noise suppression, a data saver for slow or metered connections, 19 languages (including right-to-left Arabic), dark and light themes, accessibility (screen readers, keyboard focus, WCAG AA contrast, high contrast), reconnect handling, security headers and rate limiting, health checks and Prometheus metrics, Sentry-compatible error tracking, optional privacy-friendly analytics, Docker/TURN setups, optional horizontal scaling (several app instances sharing Redis, LiveKit clusters, dedicated Egress / captions workers), and tests.

**Next up** (most value for the least work first):

- [ ] **AI meeting summary** (optional): when captions are turned off or the meeting ends, the agent sends the transcript to an OpenAI-compatible LLM (cloud or self-hosted, e.g. Ollama) and posts a summary with action items in chat, plus a `transcript.ready` webhook
- [ ] **Translated captions**: everyone reads captions in their own UI language, the agent translates each finished line once per language in use

**Later** (bigger, but expected by larger teams):

- [ ] **Join by phone (SIP)**: dial-in numbers through LiveKit SIP
- [ ] **Scheduled & persistent rooms**: create a meeting ahead of time with a fixed link, host and settings
- [ ] **Admin dashboard**: live rooms, participants and recordings, with the option to end a meeting
- [ ] **Webinar Q&A**: attendees ask questions, everyone can upvote them, and the host answers them live or dismisses them, part of webinar mode
- [ ] **Polls**: the host asks a question with several answers, everyone votes (optionally anonymous) and sees the live results, with export afterwards. Needs the results kept somewhere so they survive the host reconnecting (shares that store with Webinar Q&A)
- [ ] **Breakout rooms**: the host splits people into smaller rooms (by hand or at random), can visit them, broadcast a message and bring everyone back after a timer. Needs moving participants between LiveKit rooms and keeping host roles, waiting room and recording in sync

**Skip unless you're asked:**

- [ ] **WHIP live streaming**: stream into a meeting from OBS, a hardware encoder or another app via LiveKit Ingress (WHIP/RTMP), shown as a participant. Needs the Ingress service, stream keys and its own access control

It adds a lot of code, state and testing for a feature most meetings never need, so it doesn't fit a "simple" product unless there's real demand.
