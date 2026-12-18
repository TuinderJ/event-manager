import { useState, type FormEvent } from 'react';
import type { Timestamp } from 'spacetimedb';
import { useMe } from '../lib/me';
import { Link, navigate } from '../lib/router';
import { useToast } from '../lib/toast';
import { errMsg, isAccountRequired, formatPhone, formatPhoneInput, formatShortDate, isArchived, isPast, normalizePhone } from '../lib/format';
import { PlusIcon } from '../components/Icons';

interface ListedEvent {
  id: bigint;
  code: string;
  title: string;
  startsAt: Timestamp;
  endsAt: Timestamp | undefined;
  timeZone: string;
  badge?: string;
}

function EventList({ events, empty }: { events: ListedEvent[]; empty: string }) {
  const upcoming = events.filter(e => !isPast(e.startsAt, e.endsAt)).sort((a, b) => Number(a.startsAt.microsSinceUnixEpoch - b.startsAt.microsSinceUnixEpoch));
  const past = events.filter(e => isPast(e.startsAt, e.endsAt)).sort((a, b) => Number(b.startsAt.microsSinceUnixEpoch - a.startsAt.microsSinceUnixEpoch));
  const row = (e: ListedEvent) => (
    <li key={String(e.id)}>
      <Link href={`/event/${e.code}`} className="event-row">
        <span className="event-row-main">
          <span className="event-row-title">{e.title}</span>
          <span className="event-row-date">{formatShortDate(e.startsAt, e.timeZone)}</span>
        </span>
        {e.badge && <span className="badge">{e.badge}</span>}
        {isArchived(e.startsAt) && <span className="badge badge-muted">Archived</span>}
      </Link>
    </li>
  );
  if (events.length === 0) return <p className="muted">{empty}</p>;
  return (
    <>
      <h3 className="list-heading">Upcoming</h3>
      {upcoming.length ? <ul className="event-list">{upcoming.map(row)}</ul> : <p className="muted">Nothing upcoming.</p>}
      {past.length > 0 && (
        <>
          <h3 className="list-heading">Past</h3>
          <ul className="event-list">{past.map(row)}</ul>
        </>
      )}
    </>
  );
}

function AccountCard() {
  const me = useMe();
  const toast = useToast();
  const [name, setName] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!me.account || !me.conn) return null;
  const conn = me.conn;
  const acct = me.account;

  const run = async (fn: () => Promise<void>, done: () => void) => {
    setBusy(true);
    try {
      await fn();
      done();
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setBusy(false);
    }
  };

  const saveName = (e: FormEvent) => {
    e.preventDefault();
    if (name === null) return;
    void run(() => conn.reducers.setDisplayName({ name }), () => setName(null));
  };
  const savePhone = (e: FormEvent) => {
    e.preventDefault();
    if (phone === null) return;
    const p = normalizePhone(phone);
    if (!p) return toast('Enter a valid 10-digit US phone number');
    void run(() => conn.reducers.claimPhone({ phone: p }), () => setPhone(null));
  };

  return (
    <section className="card">
      <h2 className="card-title">Account</h2>
      <form className="field-row" onSubmit={saveName}>
        <label className="field grow">
          <span>Display name</span>
          <input value={name ?? acct.displayName} onChange={e => setName(e.target.value)} maxLength={100} />
        </label>
        {name !== null && name !== acct.displayName && <button className="btn btn-small" disabled={busy}>Save</button>}
      </form>
      {acct.email && <p className="muted small">Signed in as {acct.email}</p>}
      <form className="field-row" onSubmit={savePhone}>
        <label className="field grow">
          <span>Your phone number</span>
          <input
            inputMode="tel"
            autoComplete="tel-national"
            placeholder="(555) 234-5678"
            value={phone ?? (acct.phone ? formatPhone(acct.phone) : '')}
            onChange={e => setPhone(formatPhoneInput(e.target.value))}
          />
        </label>
        {phone !== null && <button className="btn btn-small" disabled={busy}>Save</button>}
        {phone === null && acct.phone && (
          <button type="button" className="btn btn-small btn-ghost" disabled={busy} onClick={() => run(() => conn.reducers.releasePhone({}), () => {})}>
            Remove
          </button>
        )}
      </form>
      <p className="muted small">Hosts can add you as a co-host by this number or your email.</p>
      <button type="button" className="btn btn-ghost" onClick={me.signOut}>Sign out</button>
    </section>
  );
}

function HostDashboard() {
  const me = useMe();
  const hosting: ListedEvent[] = me.managedEvents.map(e => ({
    ...e,
    badge: me.identity && e.owner.isEqual(me.identity) ? undefined : 'Co-host',
  }));
  const hostingIds = new Set(hosting.map(e => e.id));
  const invited = me.guestEvents.filter(e => !hostingIds.has(e.id));

  return (
    <div className="page">
      <div className="page-head">
        <h1>Your events</h1>
        <button type="button" className="btn" onClick={() => navigate('/new')}>
          <PlusIcon width={18} height={18} /> New event
        </button>
      </div>
      {me.ready && !me.account && (
        <p className="notice notice-error">Your sign-in wasn't accepted by the server. Try signing out and in again.</p>
      )}
      <section className="card">
        {me.ready ? <EventList events={hosting} empty="You haven't created any events yet." /> : <div className="spinner" />}
      </section>
      {invited.length > 0 && (
        <section className="card">
          <h2 className="card-title">Invited to</h2>
          <EventList events={invited} empty="" />
        </section>
      )}
      <Link href="/contacts" className="card nav-card">
        <span className="card-title">Contacts</span>
        <span className="muted">{me.contacts.length}</span>
        <span className="chevron" aria-hidden="true">›</span>
      </Link>
      <AccountCard />
    </div>
  );
}

function GuestDashboard() {
  const me = useMe();
  const forget = () => {
    me.conn?.reducers.forgetPhone({}).catch(() => {});
    me.setPhone(null);
  };
  return (
    <div className="page">
      <div className="page-head">
        <h1>Your invitations</h1>
      </div>
      <p className="muted small">
        For {formatPhone(me.phone!)} ·{' '}
        <button type="button" className="link-btn" onClick={forget}>Not you?</button>
      </p>
      <section className="card">
        {me.ready ? <EventList events={[...me.guestEvents]} empty="No events found for this number yet." /> : <div className="spinner" />}
      </section>
      <p className="muted small center-text">Hosting an event? Log in at the top right.</p>
    </div>
  );
}

function Landing() {
  const me = useMe();
  const toast = useToast();
  const [phone, setPhone] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!p) return toast('Enter a valid 10-digit US phone number');
    if (!me.conn) return toast('Not connected yet, try again in a moment');
    try {
      await me.conn.reducers.enterPhone({ phone: p });
      me.setPhone(p);
    } catch (ex) {
      if (isAccountRequired(ex)) me.signIn();
      else toast(errMsg(ex));
    }
  };
  return (
    <div className="page landing">
      <h1>Plan the party.<br />Share the menu.</h1>
      <p className="muted">Invitations, RSVPs and who's bringing what, in one link.</p>
      <section className="card">
        <h2 className="card-title">Got an invite?</h2>
        <p className="muted small">Open the link you were sent, or enter your phone number to see your events.</p>
        <form className="field-row" onSubmit={submit}>
          <label className="field grow">
            <span>Phone number</span>
            <input inputMode="tel" autoComplete="tel-national" placeholder="(555) 234-5678" value={phone} onChange={e => setPhone(formatPhoneInput(e.target.value))} />
          </label>
          <button className="btn">Find</button>
        </form>
      </section>
      <section className="card">
        <h2 className="card-title">Hosting?</h2>
        <p className="muted small">Log in to create events, invite guests and plan the menu.</p>
        <button type="button" className="btn" onClick={me.signIn}>Log in</button>
      </section>
    </div>
  );
}

export function Home() {
  const me = useMe();
  if (me.isLoggedIn) return <HostDashboard />;
  if (me.phone) return <GuestDashboard />;
  return <Landing />;
}
