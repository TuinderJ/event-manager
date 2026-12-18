export const SPACETIMEDB_URI: string =
  import.meta.env.VITE_SPACETIMEDB_HOST ?? 'wss://maincloud.spacetimedb.com';
export const DB_NAME: string = import.meta.env.VITE_SPACETIMEDB_DB_NAME ?? 'event-manager-qk11r';

export const OIDC_AUTHORITY = 'https://auth.spacetimedb.com/oidc';
export const OIDC_CLIENT_ID: string =
  import.meta.env.VITE_SPACETIMEAUTH_CLIENT_ID ?? 'client_035GU5ucvbprN1rL9abCmo';

/** Anonymous (guest) SpacetimeDB token, so a browser keeps its identity between visits. */
export const ANON_TOKEN_KEY = `${SPACETIMEDB_URI}/${DB_NAME}/auth_token`;
export const PHONE_KEY = 'em:phone';
export const THEME_KEY = 'em:theme';
