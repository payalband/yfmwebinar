# Security Policy

## Supported versions

Security fixes go into the latest release on the `main` branch. Please update to it before reporting, and keep your install up to date with [`scripts/lk-update.sh`](scripts/lk-update.sh) or by pulling the latest image.

## Reporting a vulnerability

**Please don't open a public issue, pull request or Discord post for security problems.**

Report it privately through [GitHub's private vulnerability reporting](https://github.com/miroslavpejic85/mirotalk-lk/security/advisories/new) (_Security_ tab → _Report a vulnerability_). If that isn't possible for you, email **miroslav.pejic.85@gmail.com** instead.

Please include:

- what the problem is and what an attacker could do with it
- the steps to reproduce it (a proof of concept helps a lot)
- the version or commit, and the relevant settings (with secrets removed)

## What happens next

- You'll get a reply within **3 working days**.
- Once the problem is confirmed, it's fixed as quickly as possible, and a GitHub security advisory is published with the release that contains the fix.
- You'll be credited in the advisory, unless you'd rather stay anonymous.

Please give us a reasonable amount of time to release a fix before you share details publicly.

## Scope

In scope: the code in this repository, including the server ([`src/`](src)), the browser app ([`public/`](public)), the captions agent ([`agent/`](agent)), the Docker images and Compose files, and the install scripts ([`scripts/`](scripts)). For example: bypassing host sign-in, room passwords or the waiting room, gaining host powers you shouldn't have, getting or reusing LiveKit tokens, accessing other people's recordings or files, cross-site scripting, server-side request forgery, or forged webhooks.

Out of scope:

- bugs in LiveKit, Redis, Whisper or other third-party software. Please report those to their own projects
- problems that only happen because of an insecure setup, such as default or leaked secrets, missing HTTPS, or an exposed Redis. [Production deployment](https://docs.mirotalk.com/mirotalk-lk/deployment/) has a checklist
- reports from automated scanners without a working exploit, missing best-practice headers without real impact, and denial of service by flooding with traffic
