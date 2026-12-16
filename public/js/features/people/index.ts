// SPDX-License-Identifier: AGPL-3.0-only
// The People panel: who is in the meeting, raised hands, and actions on each person. This is its public API: other
// modules import from here, never from its other files. Features add their actions with extendPeople (a person's
// row) and addPersonMenuItem (their "More options" menu).
export { initPeople, refreshPeople, resetPeople, setPeopleSpeaking } from './people.ts';
export { addPersonMenuItem, extendPeople, onPeopleToggled, setPersonAction } from './extensions.ts';
export type { PersonMenuItem, PersonRowHooks } from './extensions.ts';
