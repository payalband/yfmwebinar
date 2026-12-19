// SPDX-License-Identifier: AGPL-3.0-only
// The host controls on people: on their tiles, on their row in the People panel and in its "More options" menu, and
// the panel's "More actions" menu (moderation settings, the attendance report, remove everyone). Shown to hosts and co-hosts only.
import { PERMS_ATTRIBUTE, ROLES, isModerator } from '../../../../shared/constants.ts';
import { parseMediaPerms } from '../../../../shared/room-meta.ts';
import type { Participant } from '../../infrastructure/livekit/index.ts';
import { child, currentElement, els, targetElement } from '../../common/dom.ts';
import { downloadAttendance } from '../attendance/index.ts';
import { openModerationDialog } from '../moderation/index.ts';
import { state } from '../../core/state.ts';
import { activeRoomSpotlight, extendTiles } from '../tiles/index.ts';
import type { TileHooks } from '../tiles/index.ts';
import { addPersonMenuItem, extendPeople, onPeopleToggled, setPersonAction } from '../people/index.ts';
import type { PersonRowHooks } from '../people/index.ts';
import type { FeatureHooks } from '../../core/lifecycle.ts';
import { MENU_GAP, closeOnClickOutside, onMenuKeydown } from '../../common/ui/menu.ts';
import { setI18n } from '../../common/i18n.ts';
import { displayName, isAttendee, roleOf } from '../../common/utils.ts';
import {
    canRemove,
    kickAll,
    kickParticipant,
    lowerParticipantHand,
    muteParticipant,
    setCohost,
    setParticipantPermissions,
    setStage,
    spotlightForEveryone,
    startParticipantVideo,
    stopParticipantVideo,
    transferHost,
    unmuteParticipant,
} from './participant-actions.ts';

// ---------- "More actions" menu next to Mute all / Stop all video ----------

// data-action of a menu item -> what it does. Add an item to #people-more-menu and an entry here.
const moreActions: Record<string, () => unknown> = {
    moderation: openModerationDialog,
    attendance: downloadAttendance,
    'kick-all': kickAll,
};

export function closePeopleMoreMenu({ focus = false }: { focus?: boolean } = {}): void {
    if (els.peopleMoreMenu.hidden) return;
    els.peopleMoreMenu.hidden = true;
    els.btnPeopleMore.setAttribute('aria-expanded', 'false');
    if (focus) els.btnPeopleMore.focus();
}

// Opens below the button, kept inside the People panel.
function togglePeopleMoreMenu(): void {
    const menu = els.peopleMoreMenu;
    if (!menu.hidden) return closePeopleMoreMenu();
    menu.hidden = false;
    els.btnPeopleMore.setAttribute('aria-expanded', 'true');
    const panel = els.peoplePanel.getBoundingClientRect();
    const anchor = els.btnPeopleMore.getBoundingClientRect();
    menu.style.top = `${anchor.bottom + MENU_GAP - panel.top}px`;
    const left = Math.min(anchor.left - panel.left, panel.width - menu.offsetWidth - MENU_GAP);
    menu.style.left = `${Math.max(left, MENU_GAP)}px`;
    menu.querySelector<HTMLElement>('button:not([hidden])')?.focus();
}

function onPeopleMoreAction(e: MouseEvent): void {
    const name = targetElement(e)?.closest<HTMLElement>('button[data-action]')?.dataset.action;
    const action = name === undefined ? undefined : moreActions[name];
    if (!action) return;
    closePeopleMoreMenu({ focus: true });
    action();
}

// The host controls on the tiles (shown to hosts and co-hosts only, see .room.is-host): the spotlight for everyone,
// and on other people's camera tiles mute, camera off and remove.
const tileControls: FeatureHooks<TileHooks> = {
    onTileCreated: ({ el, identity, type, local }) => {
        child(el, '.spotlight-btn').addEventListener('click', (e) => {
            const spot = activeRoomSpotlight();
            const on = spot?.identity === identity && spot.type === type;
            void spotlightForEveryone(on ? null : identity, type, currentElement<HTMLButtonElement>(e));
        });
        if (type !== 'camera' || local) {
            child(el, '.host-actions').remove();
            return;
        }
        child(el, '.host-mute').addEventListener('click', (e) => {
            const btn = currentElement<HTMLButtonElement>(e);
            const p = state.room?.getParticipantByIdentity(identity);
            if (!p) return;
            void (p.isMicrophoneEnabled ? muteParticipant(identity, btn) : unmuteParticipant(identity, btn));
        });
        child(el, '.host-camera-off').addEventListener('click', (e) => {
            const btn = currentElement<HTMLButtonElement>(e);
            const p = state.room?.getParticipantByIdentity(identity);
            if (!p) return;
            void (p.isCameraEnabled ? stopParticipantVideo(identity, btn) : startParticipantVideo(identity, btn));
        });
        child(el, '.host-kick').addEventListener(
            'click',
            (e) => void kickParticipant(identity, currentElement<HTMLButtonElement>(e)),
        );
    },
    onTileRendered: ({ el }, p) => {
        const kick = el.querySelector<HTMLElement>('.host-kick');
        if (kick) kick.hidden = !canRemove(p);
    },
    // Shows mute / camera off while on, and unmute / turn on camera while off.
    onTileMediaChanged: ({ el }, { microphone, camera }) => {
        const mute = el.querySelector<HTMLElement>('.host-mute');
        if (mute) {
            mute.hidden = false;
            mute.classList.toggle('is-off', !microphone);
            const key = microphone ? 'room:tile.mute' : 'room:tile.unmute';
            setI18n(mute, `[title]${key};[aria-label]${key}`);
        }
        const cameraOff = el.querySelector<HTMLElement>('.host-camera-off');
        if (cameraOff) {
            cameraOff.hidden = false;
            cameraOff.classList.toggle('is-off', !camera);
            const key = camera ? 'room:tile.cameraOff' : 'room:tile.cameraOn';
            setI18n(cameraOff, `[title]${key};[aria-label]${key}`);
        }
    },
};

// ---------- A person's row in the People panel ----------

// Mute / unmute and camera off / on cover the person's microphone / camera status; the "Hand raised" tag lowers
// someone else's hand (your own is the hand feature's).
const personControls: FeatureHooks<PersonRowHooks> = {
    onRowCreated: (row, identity) => {
        child(row, '.person-mute').addEventListener('click', (e) => {
            const btn = currentElement<HTMLButtonElement>(e);
            const p = state.room?.getParticipantByIdentity(identity);
            if (!p) return;
            void (p.isMicrophoneEnabled ? muteParticipant(identity, btn) : unmuteParticipant(identity, btn));
        });
        child(row, '.person-camera-off').addEventListener('click', (e) => {
            const btn = currentElement<HTMLButtonElement>(e);
            const p = state.room?.getParticipantByIdentity(identity);
            if (!p) return;
            void (p.isCameraEnabled ? stopParticipantVideo(identity, btn) : startParticipantVideo(identity, btn));
        });
        child(row, '.hand-tag').addEventListener('click', (e) => {
            if (identity !== state.room?.localParticipant.identity) {
                void lowerParticipantHand(identity, currentElement<HTMLButtonElement>(e));
            }
        });
    },
    onRowUpdated: (row, p) => {
        const name = displayName(p);
        const canModerate = state.isModerator && !p.isLocal && !isAttendee(p);
        const muteBtn = child(row, '.person-mute');
        const camBtn = child(row, '.person-camera-off');
        muteBtn.classList.toggle('is-off', !p.isMicrophoneEnabled);
        camBtn.classList.toggle('is-off', !p.isCameraEnabled);
        setPersonAction(muteBtn, canModerate, p.isMicrophoneEnabled ? 'people:row.mute' : 'people:row.unmute', {
            name,
        });
        setPersonAction(camBtn, canModerate, p.isCameraEnabled ? 'people:row.cameraOff' : 'people:row.cameraOn', {
            name,
        });
    },
};

// ---------- A person's "More options" menu: spotlight, stage, co-host, make host, remove ----------

// Whether `p`'s camera is in the spotlight for everyone.
const isSpotlit = (p: Participant): boolean => activeRoomSpotlight()?.identity === p.identity;
const canChangeRole = (p: Participant): boolean => state.isHost && roleOf(p) !== ROLES.HOST;
const permsOf = (p: Participant) => parseMediaPerms(p.attributes?.[PERMS_ATTRIBUTE]);
const canGrantMedia = (p: Participant) => state.isModerator && !isModerator(roleOf(p));

function addPersonMenuItems(): void {
    addPersonMenuItem({
        action: 'spotlight',
        // Attendees have no tile to put in the spotlight.
        isVisible: (p) => state.isModerator && !isAttendee(p),
        label: (p) => `people:menu.${isSpotlit(p) ? 'removeSpotlight' : 'spotlight'}`,
        run: (p, btn) => spotlightForEveryone(isSpotlit(p) ? null : p.identity, 'camera', btn),
    });
    addPersonMenuItem({
        action: 'stage',
        // Webinar mode: attendees can be brought on stage; anyone else on stage but hosts can go back to the audience.
        isVisible: (p) => state.isModerator && (isAttendee(p) || (state.webinar && !isModerator(roleOf(p)))),
        label: (p) => `people:menu.${isAttendee(p) ? 'inviteToStage' : 'moveToAudience'}`,
        run: (p, btn) => setStage(p.identity, isAttendee(p), btn),
    });
    addPersonMenuItem({
        action: 'allow-mic',
        isVisible: (p) => canGrantMedia(p) && state.moderation.micHostsOnly,
        label: (p) => `people:menu.${permsOf(p).mic ? 'revokeMic' : 'allowMic'}`,
        run: (p, btn) => setParticipantPermissions(p.identity, { mic: !permsOf(p).mic }, btn),
    });
    addPersonMenuItem({
        action: 'allow-camera',
        isVisible: (p) => canGrantMedia(p) && state.moderation.cameraHostsOnly,
        label: (p) => `people:menu.${permsOf(p).camera ? 'revokeCamera' : 'allowCamera'}`,
        run: (p, btn) => setParticipantPermissions(p.identity, { camera: !permsOf(p).camera }, btn),
    });
    addPersonMenuItem({
        action: 'allow-screen',
        isVisible: (p) => canGrantMedia(p) && state.moderation.screenShareHostsOnly,
        label: (p) => `people:menu.${permsOf(p).screen ? 'revokeScreen' : 'allowScreen'}`,
        run: (p, btn) => setParticipantPermissions(p.identity, { screen: !permsOf(p).screen }, btn),
    });
    addPersonMenuItem({
        action: 'cohost',
        isVisible: canChangeRole,
        label: (p) => `people:menu.${roleOf(p) === ROLES.COHOST ? 'removeCohost' : 'makeCohost'}`,
        run: (p, btn) => setCohost(p.identity, roleOf(p) !== ROLES.COHOST, btn),
    });
    addPersonMenuItem({ action: 'host', isVisible: canChangeRole, run: (p, btn) => transferHost(p.identity, btn) });
    addPersonMenuItem({
        action: 'remove',
        isVisible: (p) => state.isModerator && canRemove(p),
        run: (p, btn) => kickParticipant(p.identity, btn),
    });
}

export function initHostControls(): void {
    extendTiles('host controls', tileControls);
    extendPeople('host controls', personControls);
    addPersonMenuItems();
    onPeopleToggled((open) => {
        if (!open) closePeopleMoreMenu();
    });
    els.btnPeopleMore.addEventListener('click', togglePeopleMoreMenu);
    els.peopleMoreMenu.addEventListener('click', onPeopleMoreAction);
    els.peopleMoreMenu.addEventListener('keydown', (e) => onMenuKeydown(e, els.peopleMoreMenu, closePeopleMoreMenu));
    closeOnClickOutside(
        () => [els.peopleMoreMenu, els.btnPeopleMore],
        () => !els.peopleMoreMenu.hidden,
        () => closePeopleMoreMenu(),
    );
}
