// SPDX-License-Identifier: AGPL-3.0-only
import { isValidRoomName } from '../../../../shared/constants.ts';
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

export interface AuthGateHooks {
    onAllowed?: () => void;
    onBlocked?: () => void;
}

interface LoginFields {
    username: HTMLInputElement;
    password: HTMLInputElement;
    error: HTMLElement;
    submit: HTMLButtonElement;
}

// Why single sign-on sent the host back without signing them in (see withSsoError in src/services/oidc.ts).
const SSO_ERRORS: Record<string, string> = { failed: 'lobby:auth.ssoFailed', notAllowed: 'lobby:auth.ssoNotAllowed' };

// Invite links (?room=<validRoom>) go straight to the lobby so guests can join running meetings without signing in.
const isRoomInvite = (): boolean => isValidRoomName(new URLSearchParams(location.search).get('room'));

const needsAuthGate = (): boolean => auth.enabled && !auth.user && !isRoomInvite();

function render() {
    els.hostAuth.hidden = !auth.enabled;
    if (auth.user) setI18n(els.hostAuthStatus, 'lobby:auth.signedInAs', { user: auth.user });
    else setI18n(els.hostAuthStatus, 'lobby:auth.hostsOnly');
    setI18n(els.hostAuthBtn, auth.user ? 'lobby:auth.signOut' : 'lobby:auth.signIn');
}

// Right before leaving for the provider's sign-in page, for what must wait in the tab until the host is back.
const leavingForSso = createEmitter('sso');
export const onLeavingForSso = leavingForSso.on;

const authChanged = createEmitter('auth');
export const onAuthChanged = authChanged.on;

// Leaves for the provider's sign-in page; the server brings the host back to this page (room included).
function startSso() {
    leavingForSso.emit();
    location.assign(ssoSignInUrl(`${location.pathname}${location.search}`));
}

function showAuthGate(onBlocked?: () => void) {
    onBlocked?.();
    showError(els.authGateError, '');
    els.authGatePassword.value = '';
    els.authGateFields.hidden = !auth.password;
    els.authGateSso.hidden = !auth.sso;
    els.authGateOr.hidden = !auth.sso || !auth.password;
    if (auth.sso) setI18n(els.authGateSso, 'lobby:login.sso', { provider: auth.sso });
    els.authGate.hidden = false;
    if (auth.password) (els.authGateUsername.value ? els.authGatePassword : els.authGateUsername).focus();
    else els.authGateSso.focus();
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

async function submitLogin(fields: LoginFields, onSuccess: () => void) {
    const username = fields.username.value.trim();
    const password = fields.password.value;
    if (!username || !password) {
        showError(fields.error, t('lobby:login.missing'));
        (username ? fields.password : fields.username).focus();
        return;
    }
    showError(fields.error, '');
    fields.submit.disabled = true;
    try {
        ({ user: auth.user } = await signIn(username, password));
        fields.password.value = '';
        render();
        authChanged.emit();
        onSuccess();
        toast(t('lobby:auth.signedIn', { user: auth.user }));
    } catch (err) {
        showError(fields.error, errorMessage(err));
        fields.password.select();
    } finally {
        fields.submit.disabled = false;
    }
}

async function onSignOut(hooks: AuthGateHooks) {
    try {
        await signOut();
        auth.user = null;
        render();
        authChanged.emit();
        toast(t('lobby:auth.signedOut'));
        if (needsAuthGate()) showAuthGate(hooks.onBlocked);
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

export async function initAuth(hooks: AuthGateHooks = {}): Promise<void> {
    const firstYear = Number(els.authGateYears.textContent);
    const thisYear = new Date().getFullYear();
    if (thisYear > firstYear) els.authGateYears.textContent = `${firstYear}–${thisYear}`;

    const gateFields: LoginFields = {
        username: els.authGateUsername,
        password: els.authGatePassword,
        error: els.authGateError,
        submit: els.authGateSubmit,
    };
    const dialogFields: LoginFields = {
        username: els.loginUsername,
        password: els.loginPassword,
        error: els.loginError,
        submit: els.loginSubmit,
    };

    els.hostAuthBtn.addEventListener('click', () => void (auth.user ? onSignOut(hooks) : openLogin()));
    els.loginClose.addEventListener('click', () => els.loginDialog.close());
    els.loginForm.addEventListener(
        'submit',
        fireAndForget(async (e: SubmitEvent) => {
            e.preventDefault();
            await submitLogin(dialogFields, () => els.loginDialog.close());
        }),
    );
    els.authGateForm.addEventListener(
        'submit',
        fireAndForget(async (e: SubmitEvent) => {
            e.preventDefault();
            await submitLogin(gateFields, () => {
                els.authGate.hidden = true;
                hooks.onAllowed?.();
            });
        }),
    );
    els.loginSso.addEventListener('click', startSso);
    els.authGateSso.addEventListener('click', startSso);
    showSsoError();
    try {
        Object.assign(auth, await getAuthStatus());
    } catch (err) {
        console.warn('Unable to load sign-in status', err);
    }
    render();
    authChanged.emit();
    if (needsAuthGate()) {
        showAuthGate(hooks.onBlocked);
    } else {
        els.authGate.hidden = true;
        hooks.onAllowed?.();
    }
}
