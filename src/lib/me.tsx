import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { useAuth } from 'react-oidc-context';
import { useSpacetimeDB } from 'spacetimedb/react';
import type { Identity } from 'spacetimedb';
import type { DbConnection } from '../module_bindings';
import type { CohostDetail, ContactDetail, Event, GuestDetail, MyAccount, PublicEvent } from '../module_bindings/types';
import { PHONE_KEY } from '../config';
import { useConnection, useSubscription, useTableRows } from './live';
import { isAccountRequired } from './format';

interface Me {
  conn: DbConnection | null;
  isActive: boolean;
  identity?: Identity;
  /** Signed in with SpacetimeAuth. */
  isLoggedIn: boolean;
  account?: MyAccount;
  /** Guest entries for the phone number(s) this browser entered or the account claimed. */
  guestEntries: readonly GuestDetail[];
  guestEvents: readonly PublicEvent[];
  managedEvents: readonly Event[];
  managedGuests: readonly GuestDetail[];
  contacts: readonly ContactDetail[];
  managedCohosts: readonly CohostDetail[];
  ready: boolean;
  /** The guest phone number remembered on this device (+1XXXXXXXXXX). */
  phone: string | null;
  setPhone: (phone: string | null) => void;
  signIn: () => void;
  signOut: () => void;
}

const Ctx = createContext<Me | null>(null);

const QUERIES = [
  'SELECT * FROM my_account',
  'SELECT * FROM my_guest_entries',
  'SELECT * FROM my_guest_events',
  'SELECT * FROM managed_events',
  'SELECT * FROM managed_guests',
  'SELECT * FROM managed_cohosts',
  'SELECT * FROM my_contacts',
];

export function MeProvider({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const { isActive, identity } = useSpacetimeDB();
  const conn = useConnection();
  const ready = useSubscription(QUERIES);
  const accounts = useTableRows('myAccount');
  const guestEntries = useTableRows('myGuestEntries');
  const guestEvents = useTableRows('myGuestEvents');
  const managedEvents = useTableRows('managedEvents');
  const managedGuests = useTableRows('managedGuests');
  const managedCohosts = useTableRows('managedCohosts');
  const contacts = useTableRows('myContacts');
  const [phone, setPhoneState] = useState<string | null>(() => localStorage.getItem(PHONE_KEY));

  const setPhone = useCallback((p: string | null) => {
    if (p) localStorage.setItem(PHONE_KEY, p);
    else localStorage.removeItem(PHONE_KEY);
    setPhoneState(p);
  }, []);

  const signIn = useCallback(() => {
    void auth.signinRedirect({ state: { returnTo: window.location.pathname + window.location.search } });
  }, [auth]);

  // Link this browser to the remembered number (new invites included). If an account owns
  // the number, only that account may use it: log in, or forget the number if signed in as
  // someone else.
  useEffect(() => {
    if (!conn || !isActive || !phone) return;
    conn.reducers.enterPhone({ phone }).catch(e => {
      if (!isAccountRequired(e)) return;
      setPhone(null);
      if (!auth.isAuthenticated) signIn();
    });
  }, [conn, isActive, phone, setPhone, signIn, auth.isAuthenticated]);
  const signOut = useCallback(() => {
    auth.signoutRedirect().catch(() => auth.removeUser().then(() => window.location.assign('/')));
  }, [auth]);

  const value: Me = {
    conn,
    isActive,
    identity,
    isLoggedIn: auth.isAuthenticated,
    account: accounts[0],
    guestEntries,
    guestEvents,
    managedEvents,
    managedGuests,
    managedCohosts,
    contacts,
    ready,
    phone,
    setPhone,
    signIn,
    signOut,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMe(): Me {
  const me = useContext(Ctx);
  if (!me) throw new Error('useMe outside MeProvider');
  return me;
}
