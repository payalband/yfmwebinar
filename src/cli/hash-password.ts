// SPDX-License-Identifier: AGPL-3.0-only
// Prints a hash of a host password for HOST_USERS ("alice:<hash>"), so .env doesn't hold it in plain text:
//   npm run hash-password                          (asks for it, without showing it)
//   docker compose run --rm app node src/cli/hash-password.ts
//   printf %s "$PASSWORD" | npm run --silent hash-password
import { hashHostPassword } from '../services/host-auth.ts';

function readPiped(): Promise<string> {
    return new Promise((resolve, reject) => {
        let data = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (chunk) => (data += String(chunk)));
        process.stdin.on('end', () => resolve(data.replace(/\r?\n$/, '')));
        process.stdin.on('error', reject);
    });
}

// Reads a line from the terminal without echoing it.
function prompt(question: string): Promise<string> {
    return new Promise((resolve) => {
        process.stderr.write(question);
        process.stdin.setRawMode(true);
        process.stdin.setEncoding('utf8');
        let value = '';
        const onData = (key: string) => {
            for (const ch of key) {
                if (ch === '\u0003') process.exit(130);
                if (ch === '\r' || ch === '\n' || ch === '\u0004') {
                    process.stdin.setRawMode(false);
                    process.stdin.pause();
                    process.stdin.off('data', onData);
                    process.stderr.write('\n');
                    return resolve(value);
                }
                value = ch === '\u007f' || ch === '\b' ? value.slice(0, -1) : value + ch;
            }
        };
        process.stdin.on('data', onData);
    });
}

const password = process.stdin.isTTY ? await prompt('Host password: ') : await readPiped();
if (password.length < 8) {
    process.stderr.write('The password must be at least 8 characters.\n');
    process.exit(1);
}
process.stdout.write(`${await hashHostPassword(password)}\n`);
