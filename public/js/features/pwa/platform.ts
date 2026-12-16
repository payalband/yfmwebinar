// SPDX-License-Identifier: AGPL-3.0-only
// iPhone and iPad browsers have no install dialog: apps are added to the home screen from the Share menu.
// iPadOS asks for desktop sites, so its Safari says it's a Mac; only the touch screen tells them apart.
export function isAppleMobile({ userAgent, maxTouchPoints }: { userAgent: string; maxTouchPoints: number }): boolean {
    return /iPhone|iPad|iPod/.test(userAgent) || (userAgent.includes('Macintosh') && maxTouchPoints > 1);
}
