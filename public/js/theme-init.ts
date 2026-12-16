// SPDX-License-Identifier: AGPL-3.0-only
// A classic (blocking) script in <head>: sets the theme before the page renders, so it never flashes in the
// other one. Picks the saved choice (see getTheme in storage.ts), else the system setting. js/features/theme/theme.ts does the rest.
(() => {
    let theme = null;
    try {
        theme = localStorage.getItem('mirotalk-lk:theme');
    } catch {
        /* storage unavailable */
    }
    if (theme !== 'light' && theme !== 'dark') {
        theme = window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    document.documentElement.dataset.theme = theme;
})();
