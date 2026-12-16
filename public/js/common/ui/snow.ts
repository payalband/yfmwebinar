// SPDX-License-Identifier: AGPL-3.0-only
// Falling snow behind the home page's content (landing.ts starts it in winter): one canvas, no library. It only
// moves while the tab is visible and motion isn't reduced, and has fewer flakes on small screens.

type Flake = { x: number; y: number; radius: number; speed: number; sway: number; phase: number };

const PIXELS_PER_FLAKE = 12_000;
const MAX_FLAKES = 120;
// The longest step between two frames, in seconds, so flakes don't jump after the page stalls.
const MAX_STEP = 0.05;

// x is a fraction of the width, so flakes stay spread out when the window is resized.
const newFlake = (y: number): Flake => ({
    x: Math.random(),
    y,
    radius: 1 + Math.random() * 2.5,
    speed: 20 + Math.random() * 40,
    sway: 10 + Math.random() * 20,
    phase: Math.random() * Math.PI * 2,
});

export function startSnow(): void {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.className = 'snow';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let flakes: Flake[] = [];
    let width = 0;
    let height = 0;
    let color = '';
    let frame = 0;
    let lastTime = 0;

    const resize = () => {
        const ratio = window.devicePixelRatio || 1;
        width = window.innerWidth;
        height = window.innerHeight;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        const count = Math.min(MAX_FLAKES, Math.round((width * height) / PIXELS_PER_FLAKE));
        while (flakes.length < count) flakes.push(newFlake(Math.random() * height));
        flakes = flakes.slice(0, count);
    };

    // The flakes' colour is the canvas's CSS colour, which follows the theme.
    const readColor = () => {
        color = getComputedStyle(canvas).color;
    };

    const draw = (time: number) => {
        const step = lastTime ? Math.min(MAX_STEP, (time - lastTime) / 1000) : 0;
        lastTime = time;
        ctx.clearRect(0, 0, width, height);
        ctx.fillStyle = color;
        ctx.beginPath();
        for (const flake of flakes) {
            flake.y += flake.speed * step;
            flake.phase += step;
            if (flake.y - flake.radius > height) Object.assign(flake, newFlake(-flake.radius));
            const x = flake.x * width + Math.sin(flake.phase) * flake.sway;
            ctx.moveTo(x + flake.radius, flake.y);
            ctx.arc(x, flake.y, flake.radius, 0, Math.PI * 2);
        }
        ctx.fill();
        frame = requestAnimationFrame(draw);
    };

    const update = () => {
        cancelAnimationFrame(frame);
        lastTime = 0;
        if (document.hidden || reducedMotion.matches) {
            ctx.clearRect(0, 0, width, height);
            return;
        }
        frame = requestAnimationFrame(draw);
    };

    resize();
    readColor();
    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', update);
    reducedMotion.addEventListener('change', update);
    new MutationObserver(readColor).observe(document.documentElement, { attributeFilter: ['data-theme'] });
    update();
}
