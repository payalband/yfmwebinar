// SPDX-License-Identifier: AGPL-3.0-only
import { getAuthStatus, signIn, signOut, ssoSignInUrl } from '../../infrastructure/api.ts';
import { els, showError } from '../../common/dom.ts';
import { setI18n, t } from '../../common/i18n.ts';
import { openModal } from '../../common/ui/focus.ts';
import { toast } from '../../common/ui/toast.ts';
import { createEmitter, errorMessage, fireAndForget } from '../../common/utils.ts';
import type { AuthStatus } from '../../../../shared/api.ts';

// Host sign-in state; `enabled` is false unless the server has HOST_USERS or single sign-on configured.
// `password` says whether HOST_USERS sign-in is available, `sso` is the single sign-on provider's name (or null).
export const auth: AuthStatus = { enabled: false, user: null, password: false, sso: null };

// Why single sign-on sent the host back without signing them in (see withSsoError in src/services/oidc.ts).
const SSO_ERRORS: Record<string, string> = { failed: 'lobby:auth.ssoFailed', notAllowed: 'lobby:auth.ssoNotAllowed' };

function render() {
    els.hostAuth.hidden = !auth.enabled;
    if (auth.user) setI18n(els.hostAuthStatus, 'lobby:auth.signedInAs', { user: auth.user });
    else setI18n(els.hostAuthStatus, 'lobby:auth.hostsOnly');
    setI18n(els.hostAuthBtn, auth.user ? 'lobby:auth.signOut' : 'lobby:auth.signIn');
}

// Right before leaving for the provider's sign-in page, for what must wait in the tab until the host is back.
const leavingForSso = createEmitter('sso');
export const onLeavingForSso = leavingForSso.on;

// Leaves for the provider's sign-in page; the server brings the host back to this page (room included).
function startSso() {
    leavingForSso.emit();
    location.assign(ssoSignInUrl(`${location.pathname}${location.search}`));
}

function openLogin() {
    // With only single sign-on there's nothing to fill in.
    if (!auth.password) {
        startSso();
        return;
    }
    showError(els.loginError, '');
    els.loginPassword.value = '';
    els.loginSso.hidden = els.loginOr.hidden = !auth.sso;
    if (auth.sso) setI18n(els.loginSso, 'lobby:login.sso', { provider: auth.sso });
    openModal(els.loginDialog, { focus: els.loginUsername.value ? els.loginPassword : els.loginUsername });
}

async function onLogin(e: SubmitEvent) {
    e.preventDefault();
    const username = els.loginUsername.value.trim();
    const password = els.loginPassword.value;
    if (!username || !password) {
        showError(els.loginError, t('lobby:login.missing'));
        return;
    }
    showError(els.loginError, '');
    els.loginSubmit.disabled = true;
    try {
        ({ user: auth.user } = await signIn(username, password));
        els.loginPassword.value = '';
        els.loginDialog.close();
        render();
        toast(t('lobby:auth.signedIn', { user: auth.user }));
    } catch (err) {
        showError(els.loginError, errorMessage(err));
        els.loginPassword.select();
    } finally {
        els.loginSubmit.disabled = false;
    }
}

async function onSignOut() {
    try {
        await signOut();
        auth.user = null;
        render();
        toast(t('lobby:auth.signedOut'));
    } catch (err) {
        toast(errorMessage(err), 'error');
    }
}

// Shows (once) why single sign-on didn't work, and takes the reason out of the address bar.
function showSsoError() {
    const url = new URL(location.href);
    const code = url.searchParams.get('sso_error');
    if (code === null) return;
    url.searchParams.delete('sso_error');
    history.replaceState(history.state, '', url);
    toast(t(SSO_ERRORS[code] || 'lobby:auth.ssoFailed'), 'error', 6000);
}

export async function initAuth(): Promise<void> {
    els.hostAuthBtn.addEventListener('click', () => void (auth.user ? onSignOut() : openLogin()));
    els.loginClose.addEventListener('click', () => els.loginDialog.close());
    els.loginForm.addEventListener('submit', fireAndForget(onLogin));
    els.loginSso.addEventListener('click', startSso);
    showSsoError();
    try {
        Object.assign(auth, await getAuthStatus());
    } catch (err) {
        console.warn('Unable to load sign-in status', err);
    }
    render();
}
