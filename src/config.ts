// SPDX-License-Identifier: AGPL-3.0-only
// The app's settings, read from the environment (and .env) once, when this module is first imported. The parts
// live in config/: env.ts (where settings come from), load.ts (reading them), validate.ts (checking them).
import { loadEnv, readVersion, rootDir } from './config/env.ts';
import { loadConfig } from './config/load.ts';
import { configWarnings as warningsFor, validateConfig as errorsIn } from './config/validate.ts';
import type { Config } from './config/load.ts';

export type { Config } from './config/load.ts';
export type { HostUser } from './config/parse.ts';

export {
    HOST_USERNAME_RE,
    LOG_LEVELS,
    OIDC_CALLBACK_PATH,
    RECORDING_LAYOUTS,
    RECORDING_QUALITIES,
    SCALING_MODES,
    STREAMING_QUALITIES,
    UPLOAD_STAGINGS,
    WEBHOOK_EVENTS,
} from './config/constants.ts';
export { parseHostUsers, parseTrustProxy, toHttpUrl, toOrigin } from './config/parse.ts';
export { uploadStaging } from './config/upload-staging.ts';
export { oidcErrors } from './config/validate.ts';

const config = loadConfig(loadEnv(rootDir), { rootDir, version: readVersion(rootDir) });

export const validateConfig = (cfg: Config = config): string[] => errorsIn(cfg);

export const configWarnings = (cfg: Config = config): string[] => warningsFor(cfg);

export default config;
