// SPDX-License-Identifier: AGPL-3.0-only
// Seasonal touches on the home page, by the visitor's own calendar (their time zone).

// Snow falls from December 1 to January 6 (Epiphany), the end of the winter holidays in most places.
export function isSnowSeason(date: Date): boolean {
    const month = date.getMonth();
    return month === 11 || (month === 0 && date.getDate() <= 6);
}
