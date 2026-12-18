import { useEffect, useMemo, useRef, useState } from 'react';
import type { Claimant } from '../module_bindings/types';
import { useMe } from '../lib/me';
import { useSubscription, useTableRows } from '../lib/live';
import { isArchived, errMsg, isAccountRequired } from '../lib/format';
import { Link } from '../lib/router';
import { InfoTab } from './event/InfoTab';
import { MenuTab } from './event/MenuTab';
import { PhoneGate, type GateState } from './event/PhoneGate';
import { CohostJoin } from './event/CohostJoin';
import type { EventCtx } from './event/context';

type Tab = 'info' | 'menu';

export function EventPage({ code }: { code: string }) {
  const me = useMe();
  const valid = /^[a-z0-9]{4,32}$/.test(code);
  const queries = useMemo(
    () =>
      valid
        ? ['event_details', 'event_hosts', 'event_guests', 'event_menu', 'event_claims'].map(v => `SELECT * FROM ${v}('${code}')`)
        : null,
    [code, valid]
  );
  const ready = useSubscription(queries);
  const details = useTableRows('eventDetails');
  const hostRows = useTableRows('eventHosts');
  const guestRows = useTableRows('eventGuests');
  const itemRows = useTableRows('eventMenu');
  const claimRows = useTableRows('eventClaims');

  const event = details.find(e => e.code === code);
  const managed = event ? me.managedEvents.find(e => e.id === event.id) : undefined;
  const manager = !!managed;
  const owner = !!(managed && me.identity && managed.owner.isEqual(me.identity));
  const myGuest = event ? me.guestEntries.find(g => g.eventId === event.id) : undefined;

  // ─── Co-host invite link (?cohost) ──────────────────────────────────────
  // Signed out: go log in and come back here. Signed in with access: drop the flag.
  // Signed in without access: ask for the phone number the owner added them by.
  const [cohostInvite, setCohostInvite] = useState(() => new URLSearchParams(window.location.search).has('cohost'));
  const endCohostInvite = () => {
    window.history.replaceState(null, '', window.location.pathname);
    setCohostInvite(false);
  };
  const sentToLogin = useRef(false);
  useEffect(() => {
    if (!cohostInvite) return;
    if (!me.isLoggedIn) {
      // Once only: a second redirect would cancel the first one's navigation.
      if (!sentToLogin.current) me.signIn();
      sentToLogin.current = true;
    } else if (manager) endCohostInvite();
  }, [cohostInvite, me.isLoggedIn, manager]);
  const showCohostJoin = cohostInvite && me.isLoggedIn && me.ready && !!event && !manager;

  // ─── Phone gate ─────────────────────────────────────────────────────────
  const [gate, setGate] = useState<GateState | null>(null);
  const tried = useRef<string | null>(null);
  const needsGate = !!event && me.ready && !manager && !myGuest && !cohostInvite;

  useEffect(() => {
    if (!needsGate || !event || !me.conn || !me.isActive) {
      if (!needsGate) setGate(null);
      return;
    }
    if (!me.phone) {
      setGate(g => g ?? { step: 'phone' });
      return;
    }
    const attempt = `${event.code}|${me.phone}`;
    if (tried.current === attempt) return;
    tried.current = attempt;
    const phone = me.phone;
    me.conn.reducers.enterEvent({ code: event.code, phone }).catch(ex => {
      const msg = errMsg(ex);
      if (isAccountRequired(ex)) {
        me.setPhone(null);
        if (!me.isLoggedIn) me.signIn();
        else setGate({ step: 'phone', error: msg });
        return;
      }
      if (/isn't on the guest list/.test(msg)) {
        setGate(event.joinMode.tag === 'Open' ? { step: 'join', phone } : { step: 'not-invited', phone });
      } else {
        setGate({ step: 'phone', error: msg });
      }
    });
  }, [needsGate, event, me.conn, me.isActive, me.phone]);

  // Keep the header (Log in, theme) usable above the phone prompt: someone with an
  // account can sign in instead of entering a number.
  useEffect(() => {
    document.body.classList.toggle('header-over-modal', !!(needsGate && gate));
    return () => document.body.classList.remove('header-over-modal');
  }, [needsGate, gate]);

  const [tab, setTab] = useState<Tab>('info');
  const [settledTab, setSettledTab] = useState<Tab>('info');

  if (!valid || (ready && !event)) {
    return (
      <div className="page center-text">
        <h1>Event not found</h1>
        <p className="muted">Check the link you were sent.</p>
        <Link href="/" className="btn">Go home</Link>
      </div>
    );
  }
  if (!ready || !event || !me.conn) return <div className="splash"><div className="spinner" /></div>;

  const claimant: Claimant | undefined = manager && me.identity
    ? { tag: 'Host', value: me.identity }
    : myGuest ? { tag: 'Guest', value: myGuest.id } : undefined;

  const ctx: EventCtx = {
    conn: me.conn,
    identity: me.identity,
    event,
    hosts: hostRows.filter(h => h.eventId === event.id),
    guests: guestRows.filter(g => g.eventId === event.id),
    items: itemRows.filter(i => i.eventId === event.id),
    claims: claimRows.filter(c => c.eventId === event.id),
    myGuest,
    manager,
    owner,
    archived: isArchived(event.startsAt),
    fullGuests: me.managedGuests.filter(g => g.eventId === event.id),
    cohosts: me.managedCohosts.filter(c => c.eventId === event.id),
    contacts: me.contacts,
    claimant,
    asGuest: manager ? undefined : myGuest?.id,
    forgetMe: () => {
      me.conn?.reducers.forgetPhone({}).catch(() => {});
      tried.current = null;
      me.setPhone(null);
      setGate({ step: 'phone' });
    },
  };

  const showGate = needsGate && gate;
  const switchTab = (t: Tab) => {
    if (t === tab) return;
    setSettledTab(tab); // keep both panels laid out while sliding
    setTab(t);
  };

  return (
    <div className={`page event-page${showGate ? ' gated' : ''}`}>
      <div className="tabs" style={{ '--i': tab === 'info' ? 0 : 1 } as React.CSSProperties} role="tablist">
        <div className="tabs-indicator" />
        <button type="button" role="tab" aria-selected={tab === 'info'} className={tab === 'info' ? 'active' : ''} onClick={() => switchTab('info')}>Event</button>
        <button type="button" role="tab" aria-selected={tab === 'menu'} className={tab === 'menu' ? 'active' : ''} onClick={() => switchTab('menu')}>Menu</button>
      </div>
      <div className="panels">
        <div
          className="track"
          style={{ transform: tab === 'info' ? 'translateX(0)' : 'translateX(-50%)' }}
          onTransitionEnd={e => e.target === e.currentTarget && setSettledTab(tab)}
        >
          <div className={`panel${tab !== 'info' && settledTab !== 'info' ? ' collapsed' : ''}`} aria-hidden={tab !== 'info'}>
            <InfoTab ctx={ctx} />
          </div>
          <div className={`panel${tab !== 'menu' && settledTab !== 'menu' ? ' collapsed' : ''}`} aria-hidden={tab !== 'menu'}>
            <MenuTab ctx={ctx} />
          </div>
        </div>
      </div>
      {showCohostJoin && <CohostJoin event={event} onSkip={endCohostInvite} />}
      {showGate && (
        <PhoneGate
          conn={me.conn}
          event={event}
          state={gate}
          setState={setGate}
          onLinked={phone => {
            tried.current = `${event.code}|${phone}`;
            me.setPhone(phone);
          }}
        />
      )}
    </div>
  );
}
