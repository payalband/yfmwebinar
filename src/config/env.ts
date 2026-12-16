// SPDX-License-Identifier: AGPL-3.0-only
// Where the settings come from: the environment, plus the .env file in the repository root. Variables that are
// already set win over the file's, so the container's or the shell's environment always has the last word.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// Loads `<dir>/.env` (if there is one) into process.env and returns process.env.
export function loadEnv(dir: string = rootDir): NodeJS.ProcessEnv {
    const envFile = path.join(dir, '.env');
    if (existsSync(envFile)) process.loadEnvFile(envFile);
    return process.env;
}

export function readVersion(dir: string = rootDir): string {
    // Our own package.json, which has a version.
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { version: string };
    return pkg.version;
}
