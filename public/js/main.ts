// SPDX-License-Identifier: AGPL-3.0-only
// The app starts here. The code is in layers, each using only the ones before it:
//   common/          helpers without app state: DOM lookups, translations, UI pieces (toasts, dialogs), pure utils
//   infrastructure/  the outside world: LiveKit (the only place that touches its SDK), the HTTP API, storage
//   core/            the app's own machinery: shared state, the meeting's hooks, message routing
//   features/<x>/    one folder per feature; other code uses only its index.ts
//   app/             what ties the features together for a meeting (app/meeting-features.ts)
// Each feature sets itself up below (DOM listeners, what it registers), once, in this order.
import { initI18n } from './common/i18n.ts';
import { initConfirm } from './common/ui/confirm.ts';
import { initPanels } from './common/ui/panels.ts';
import { initAnnotations } from './features/annotations/index.ts';
import { initAuth } from './features/auth/index.ts';
import { initCaptions } from './features/captions/index.ts';
import { initChat } from './features/chat/index.ts';
import { initControls } from './features/controls/index.ts';
import { initDataSaver } from './features/data-saver/index.ts';
import { initE2ee } from './features/e2ee/index.ts';
import { initEmbed } from './features/embed/index.ts';
import { initFeedback } from './features/feedback/index.ts';
import { initAttendance } from './features/attendance/index.ts';
import { initHand } from './features/hand/index.ts';
import { initHostUi } from './features/host/index.ts';
import { initInvite, initShareCard } from './features/invite/index.ts';
import { initLive } from './features/live/index.ts';
import { enterLobby, initLobby, leaveLobby } from './features/lobby/index.ts';
import { preloadEffects } from './features/media/index.ts';
import { hasActiveMeetingToResume, initRoom, resumeMeetingAfterRefresh } from './features/meeting/index.ts';
import { initModeration } from './features/moderation/index.ts';
import { initNetworkCheck } from './features/network-check/index.ts';
import { initNotes } from './features/notes/index.ts';
import { initPeople } from './features/people/index.ts';
import { initPip } from './features/pip/index.ts';
import { initPwa } from './features/pwa/index.ts';
import { initReactions } from './features/reactions/index.ts';
import { initRecording } from './features/recording/index.ts';
import { initSettings } from './features/settings/index.ts';
import { initStats } from './features/stats/index.ts';
import { initTheme } from './features/theme/index.ts';
import { initTiles } from './features/tiles/index.ts';
import { initWaitingRoom } from './features/waiting-room/index.ts';
import { initWebinar } from './features/webinar/index.ts';
import { initWhiteboard } from './features/whiteboard/index.ts';
import './app/meeting-features.ts';

// Register early so Chrome's mobile beforeinstallprompt banner is suppressed before translations finish loading.
initPwa();
// Translations load first, so every module renders in the user's language.
await initI18n();
initTheme();
initConfirm();
preloadEffects();
initTiles();
initAnnotations();
initControls();
initHand();
initReactions();
initPanels();
initChat();
initPeople();
initStats();
initNotes();
initPip();
initHostUi();
initWaitingRoom();
initWebinar();
initModeration();
initRecording();
initLive();
initCaptions();
initWhiteboard();
initRoom();
initFeedback();
initAttendance();
initSettings();
initDataSaver();
initInvite();
initShareCard();
initE2ee();
initLobby();
initNetworkCheck();
// Once everything listens: it tells a site embedding the app that it may send commands.
initEmbed();
await initAuth({
    onAllowed: () => {
        if (!hasActiveMeetingToResume()) {
            enterLobby();
            return;
        }
        void resumeMeetingAfterRefresh().then((resumed) => {
            if (!resumed) enterLobby();
        });
    },
    onBlocked: leaveLobby,
});
