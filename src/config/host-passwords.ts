// SPDX-License-Identifier: AGPL-3.0-only
// The format of hashed HOST_USERS passwords ("scrypt:<salt>:<hash>", from `npm run hash-password`), so .env
// doesn't hold them in plain text. Checked by the configuration and used by host sign-in (services/host-auth.ts).

export const HASHED_PREFIX = 'scrypt:';
export const HASHED_PASSWORD_RE = /^scrypt:[A-Za-z0-9+/]+={0,2}:[A-Za-z0-9+/]+={0,2}$/;
export const isHashedPassword = (password: string): boolean => password.startsWith(HASHED_PREFIX);
