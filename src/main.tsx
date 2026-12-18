import { StrictMode, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth, type AuthProviderProps } from 'react-oidc-context';
import { WebStorageStateStore, type User } from 'oidc-client-ts';
import { SpacetimeDBProvider } from 'spacetimedb/react';
import { DbConnection } from './module_bindings';
import { ANON_TOKEN_KEY, DB_NAME, OIDC_AUTHORITY, OIDC_CLIENT_ID, SPACETIMEDB_URI } from './config';
import { applyStoredTheme } from './lib/theme';
import App from './App';
import './styles.css';

applyStoredTheme();

const oidcConfig: AuthProviderProps = {
  authority: OIDC_AUTHORITY,
  client_id: OIDC_CLIENT_ID,
  redirect_uri: `${window.location.origin}/callback`,
  post_logout_redirect_uri: `${window.location.origin}/`,
  response_type: 'code',
  scope: 'openid profile email offline_access',
  automaticSilentRenew: true,
  userStore: new WebStorageStateStore({ store: window.localStorage }),
  onSigninCallback: (user: User | undefined) => {
    const state = user?.state as { returnTo?: string } | undefined;
    const returnTo = state?.returnTo && state.returnTo.startsWith('/') ? state.returnTo : '/';
    window.history.replaceState(null, '', returnTo);
    window.dispatchEvent(new PopStateEvent('popstate'));
  },
};

/**
 * Connects to SpacetimeDB once the sign-in state is known: with the SpacetimeAuth
 * ID token when signed in, otherwise with this browser's anonymous token.
 * Signing in or out navigates away and back, so the token is fixed per page load.
 */
function Connection() {
  const auth = useAuth();
  const [renewTried, setRenewTried] = useState(false);
  const expired = !!auth.user && auth.user.expired;

  // An expired ID token at page load: try the refresh token before connecting.
  useEffect(() => {
    if (auth.isLoading || renewTried) return;
    if (!expired) {
      setRenewTried(true);
      return;
    }
    auth
      .signinSilent()
      .catch(() => auth.removeUser())
      .finally(() => setRenewTried(true));
  }, [auth, expired, renewTried]);

  const idToken = auth.user && !auth.user.expired ? auth.user.id_token : undefined;
  const tokenRef = useRef(idToken);
  tokenRef.current = idToken;

  const ready = !auth.isLoading && renewTried;
  const builder = useMemo(() => {
    if (!ready) return null;
    let b = DbConnection.builder()
      .withUri(SPACETIMEDB_URI)
      .withDatabaseName(DB_NAME)
      .withToken(idToken ?? localStorage.getItem(ANON_TOKEN_KEY) ?? undefined)
      .withAutomaticReconnect()
      .onConnect((_conn, _identity, token) => {
        if (!idToken) localStorage.setItem(ANON_TOKEN_KEY, token);
      })
      .onAutomaticReconnect((_conn, _identity, token) => {
        if (!idToken) localStorage.setItem(ANON_TOKEN_KEY, token);
      });
    if (idToken) {
      b = b.withTokenProvider(async () => {
        const user = await auth.signinSilent().catch(() => null);
        return user?.id_token ?? tokenRef.current ?? '';
      });
    }
    return b;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  if (!builder) return <div className="splash"><div className="spinner" /></div>;
  return (
    <SpacetimeDBProvider connectionBuilder={builder}>
      <App />
    </SpacetimeDBProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider {...oidcConfig}>
      <Connection />
    </AuthProvider>
  </StrictMode>
);
