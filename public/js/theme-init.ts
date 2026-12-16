// SPDX-License-Identifier: AGPL-3.0-only
// A classic (blocking) script in <head>: applies the saved theme or light default before the page renders.
(() => {
    let theme = null;
    try {
        theme = localStorage.getItem('mirotalk-lk:theme');
    } catch {
        /* storage unavailable */
    }
    if (theme !== 'light' && theme !== 'dark') theme = 'light';
    document.documentElement.dataset.theme = theme;
})();
