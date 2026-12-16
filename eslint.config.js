// SPDX-License-Identifier: AGPL-3.0-only
import { stripTypeScriptTypes } from 'node:module';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import * as espree from 'espree';
import globals from 'globals';

// TypeScript files are linted as the JavaScript Node runs: their types are replaced with whitespace (Node's own type
// stripping, so lines and columns stay where they were) and espree parses the rest. The type checker (npm run
// typecheck) covers the types themselves, and oxlint (.oxlintrc.json) the lint rules that need them (e.g. unhandled
// promises): typescript-eslint doesn't support TypeScript 7 yet.
const typeStripping = {
    meta: { name: 'node-type-stripping' },
    parse: (code, options) => espree.parse(stripTypeScriptTypes(code, { mode: 'strip' }), options),
};

export default [
    { ignores: ['node_modules/', 'coverage/', 'playwright-report/', 'test-results/', 'agent/.venv/', '**/*.d.ts'] },
    js.configs.recommended,
    {
        files: ['**/*.ts'],
        languageOptions: { parser: typeStripping },
    },
    {
        languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
        rules: {
            'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
            'no-control-regex': 'off',
            eqeqeq: ['error', 'always'],
            'prefer-const': 'error',
            'no-var': 'error',
        },
    },
    {
        files: ['src/**/*.{js,ts}', 'test/**/*.{js,ts}', '*.config.{js,ts}'],
        languageOptions: { globals: globals.node },
    },
    {
        files: ['public/**/*.{js,ts}'],
        languageOptions: { globals: globals.browser },
    },
    {
        files: ['public/sw.{js,ts}'],
        languageOptions: { sourceType: 'script', globals: globals.serviceworker },
    },
    {
        // Playwright specs run in Node but pass callbacks that execute in the browser.
        files: ['e2e/**/*.{js,ts}'],
        languageOptions: { globals: { ...globals.browser, ...globals.node } },
    },
    {
        files: ['shared/**/*.{js,ts}'],
        languageOptions: { globals: { ...globals.browser, ...globals.node } },
    },
    prettier,
];
