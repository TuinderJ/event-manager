import { useEffect, useState, type FormEvent } from 'react';
import type { Guest, PublicGuest } from '../../module_bindings/types';
import { Modal } from '../../components/Modal';
import { StatusPicker } from '../../components/StatusPicker';
import { Stepper } from '../../components/Stepper';
import { CalendarIcon, ClockIcon, PencilIcon, PinIcon, PlusIcon, ShareIcon, XIcon } from '../../components/Icons';
import { useToast } from '../../lib/toast';
import { navigate } from '../../lib/router';
import {
  STATUS, downloadIcs, errMsg, formatPhone, formatPhoneInput, formatWhen, inviteUrl, mapsUrl, normalizePhone, plural, type StatusTag,
} from '../../lib/format';
import { EventForm } from './EventForm';
import type { EventCtx } from './context';

export function InfoTab({ ctx }: { ctx: EventCtx }) {
  return (
    <>
      {ctx.archived && <ArchivedBanner ctx={ctx} />}
      <EventCard ctx={ctx} />
      <GuestList ctx={ctx} />
    </>
  );
}

function ArchivedBanner({ ctx }: { ctx: EventCtx }) {
  const toast = useToast();
  const del = async () => {
    if (!confirm(`Delete "${ctx.event.title}" permanently?`)) return;
    try {
      await ctx.conn.reducers.deleteEvent({ eventId: ctx.event.id });
      navigate('/', { replace: true });
    } catch (e) {
      toast(errMsg(e));
    }
  };
  return (
    <div className="notice notice-archived">
      <span>This event has ended and is now read-only.</span>
      {ctx.owner && <button type="button" className="btn btn-small btn-danger" onClick={del}>Delete event</button>}
    </div>
  );
}

// ─── Event details ──────────────────────────────────────────────────────────

function EventCard({ ctx }: { ctx: EventCtx }) {
  const { event, conn } = ctx;
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [cohostOpen, setCohostOpen] = useState(false);

  const share = async () => {
    const url = inviteUrl(event.code);
    if (navigator.share) {
      try {
        await navigator.share({ title: event.title, url });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return;
      }
    }
    await navigator.clipboard.writeText(url);
    toast('Invite link copied', 'info');
  };

  const going = ctx.guests.filter(g => g.status.tag === 'Going');
  const maybe = ctx.guests.filter(g => g.status.tag === 'Maybe');
  const sum = (gs: PublicGuest[]) => ({ adults: gs.reduce((n, g) => n + g.adults, 0), kids: gs.reduce((n, g) => n + g.kids, 0) });
  const g = sum(going);
  const m = sum(maybe);

  if (editing) {
    return (
      <section className="card">
        <h2 className="card-title">Edit event</h2>
        <EventForm
          initial={event}
          submitLabel="Save"
          onCancel={() => setEditing(false)}
          onSubmit={async v => {
            await conn.reducers.updateEvent({ eventId: event.id, ...v });
            setEditing(false);
          }}
          footer={ctx.owner && (
            <button
              type="button"
              className="btn btn-danger btn-block delete-btn"
              onClick={async () => {
                if (!confirm(`Delete "${event.title}" and its guest list and menu? This can't be undone.`)) return;
                try {
                  await conn.reducers.deleteEvent({ eventId: event.id });
                  navigate('/', { replace: true });
                } catch (e) {
                  toast(errMsg(e));
                }
              }}
            >
              Delete event
            </button>
          )}
        />
      </section>
    );
  }

  const hostNames = ctx.hosts.map(h => h.name);
  const pendingCohosts = ctx.cohosts;

  return (
    <section className="card event-card">
      <div className="event-head">
        <h1 className="event-title">{event.title}</h1>
        {ctx.manager && !ctx.archived && (
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setEditing(true)}>
            <PencilIcon width={16} height={16} /> Edit
          </button>
        )}
      </div>
      <p className="hosted-by">
        Hosted by {hostNames.length > 1 ? `${hostNames.slice(0, -1).join(', ')} & ${hostNames[hostNames.length - 1]}` : hostNames[0] ?? event.hostName}
      </p>

      <ul className="event-facts">
        <li>
          <ClockIcon />
          <span>{formatWhen(event.startsAt, event.endsAt, event.timeZone)}</span>
        </li>
        {event.location && (
          <li>
            <PinIcon />
            <a href={mapsUrl(event.location)} target="_blank" rel="noreferrer">{event.location}</a>
          </li>
        )}
      </ul>
      {event.description && <p className="event-description">{event.description}</p>}

      <div className="headcount-summary">
        <div className="hc status-tint-going">
          <span className="hc-label">Going</span>
          <span className="hc-total">{g.adults + g.kids}</span>
          <span className="hc-detail">{plural(g.adults, 'adult')} · {plural(g.kids, 'kid')}</span>
        </div>
        <div className="hc status-tint-maybe">
          <span className="hc-label">Maybe</span>
          <span className="hc-total">{m.adults + m.kids}</span>
          <span className="hc-detail">{plural(m.adults, 'adult')} · {plural(m.kids, 'kid')}</span>
        </div>
      </div>

      <div className="action-row">
        <button type="button" className="btn btn-small btn-ghost" onClick={() => downloadIcs(event)}>
          <CalendarIcon width={16} height={16} /> Add to calendar
        </button>
        {ctx.manager && (
          <button type="button" className="btn btn-small btn-ghost" onClick={share}>
            <ShareIcon width={16} height={16} /> Share invite
          </button>
        )}
        {ctx.owner && !ctx.archived && (
          <button type="button" className="btn btn-small btn-ghost" onClick={() => setCohostOpen(true)}>
            <PlusIcon width={16} height={16} /> Add a co-host
          </button>
        )}
      </div>

      {ctx.owner && pendingCohosts.length > 0 && (
        <div className="cohost-list">
          <h3 className="list-heading">Co-hosts</h3>
          <ul>
            {pendingCohosts.map(c => (
              <li key={String(c.id)}>
                <span>{c.kind.tag === 'Phone' ? formatPhone(c.contact) : c.contact}</span>
                {!ctx.archived && (
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Remove co-host ${c.contact}`}
                    onClick={async () => {
                      if (!confirm(`Remove ${c.contact} as a co-host?`)) return;
                      try {
                        await conn.reducers.removeCohost({ cohostId: c.id });
                      } catch (e) {
                        toast(errMsg(e));
                      }
                    }}
                  >
                    <XIcon width={16} height={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
          <p className="muted small">Co-hosts show up under "Hosted by" after they sign in.</p>
        </div>
      )}

      {cohostOpen && <CohostModal ctx={ctx} onClose={() => setCohostOpen(false)} />}
    </section>
  );
}

function CohostModal({ ctx, onClose }: { ctx: EventCtx; onClose: () => void }) {
  const [contact, setContact] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const isEmail = contact.includes('@') || /[a-z]/i.test(contact);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    let value = contact.trim();
    if (!isEmail) {
      const p = normalizePhone(value);
      if (!p) return setErr('Enter an email address or a 10-digit US phone number');
      value = p;
    }
    setBusy(true);
    setErr('');
    try {
      await ctx.conn.reducers.addCohost({ eventId: ctx.event.id, contact: value });
      onClose();
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Add a co-host" onClose={onClose}>
      <p className="muted small">Co-hosts can edit the event, guest list and menu once they log in with this email, or claim this phone number in their account.</p>
      <form onSubmit={submit}>
        <label className="field">
          <span>Email or phone number</span>
          <input
            value={contact}
            onChange={e => setContact(/^[\d\s()+-]*$/.test(e.target.value) && e.target.value.replace(/\D/g, '').length > 0 ? formatPhoneInput(e.target.value) : e.target.value)}
            autoFocus
            autoCapitalize="none"
            autoCorrect="off"
          />
        </label>
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !contact.trim()}>Submit</button>
        </div>
      </form>
    </Modal>
  );
}

// ─── Guest list ─────────────────────────────────────────────────────────────

function GuestList({ ctx }: { ctx: EventCtx }) {
  const [adding, setAdding] = useState(false);
  const [expanded, setExpanded] = useState<bigint | null>(null);
  const [editing, setEditing] = useState<Guest | null>(null);
  const me = ctx.myGuest;
  const others = ctx.guests
    .filter(g => g.id !== me?.id)
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return (
    <section className="card">
      <div className="card-head">
        <h2 className="card-title">Guests <span className="muted">({ctx.guests.length})</span></h2>
        {ctx.manager && !ctx.archived && (
          <button type="button" className="btn btn-small" onClick={() => setAdding(true)}>
            <PlusIcon width={16} height={16} /> Add guest
          </button>
        )}
      </div>
      <ul className="guest-list">
        {me && <MyGuestRow ctx={ctx} guest={me} />}
        {others.map(g => (
          <GuestRow
            key={String(g.id)}
            ctx={ctx}
            guest={g}
            expanded={expanded === g.id}
            onToggle={() => setExpanded(expanded === g.id ? null : g.id)}
            onEdit={() => {
              const full = ctx.fullGuests.find(f => f.id === g.id);
              if (full) setEditing(full);
            }}
          />
        ))}
        {!me && others.length === 0 && <li className="muted empty">No guests yet.</li>}
      </ul>
      {adding && <GuestModal ctx={ctx} onClose={() => setAdding(false)} />}
      {editing && <GuestModal ctx={ctx} guest={editing} onClose={() => setEditing(null)} />}
    </section>
  );
}

function headcountText(g: { status: { tag: StatusTag }; adults: number; kids: number }) {
  if (g.status.tag !== 'Going' && g.status.tag !== 'Maybe') return null;
  return [g.adults && plural(g.adults, 'adult'), g.kids && plural(g.kids, 'kid')].filter(Boolean).join(' · ');
}

/**
 * RSVP editor with optimistic status/headcount. The picker grays out while the
 * server call is in flight and snaps back if it fails.
 */
function useRsvp(ctx: EventCtx, guest: { id: bigint; status: { tag: StatusTag }; adults: number; kids: number }) {
  const toast = useToast();
  const [local, setLocal] = useState({ status: guest.status.tag, adults: guest.adults, kids: guest.kids });
  const [pending, setPending] = useState(false);

  useEffect(() => {
    if (!pending) setLocal({ status: guest.status.tag, adults: guest.adults, kids: guest.kids });
  }, [guest.status.tag, guest.adults, guest.kids, pending]);

  const save = async (next: { status: StatusTag; adults: number; kids: number }) => {
    const attending = next.status === 'Going' || next.status === 'Maybe';
    if (attending && next.adults + next.kids < 1) next = { ...next, adults: 1 };
    const prev = local;
    setLocal(next);
    setPending(true);
    try {
      await ctx.conn.reducers.rsvp({ guestId: guest.id, status: { tag: next.status }, adults: next.adults, kids: next.kids });
      return true;
    } catch (e) {
      setLocal(prev);
      toast(errMsg(e));
      return false;
    } finally {
      setPending(false);
    }
  };
  return { local, setLocal, pending, save };
}

function Headcount({ value, onChange, disabled }: {
  value: { adults: number; kids: number };
  onChange: (v: { adults: number; kids: number }) => void;
  disabled?: boolean;
}) {
  return (
    <div className="headcount">
      <Stepper label="Adults" value={value.adults} min={value.kids > 0 ? 0 : 1} onChange={adults => onChange({ ...value, adults })} disabled={disabled} />
      <Stepper label="Kids" value={value.kids} min={value.adults > 0 ? 0 : 1} onChange={kids => onChange({ ...value, kids })} disabled={disabled} />
    </div>
  );
}

function MyGuestRow({ ctx, guest }: { ctx: EventCtx; guest: Guest }) {
  const { local, pending, save } = useRsvp(ctx, guest);
  const attending = local.status === 'Going' || local.status === 'Maybe';
  return (
    <li className="guest-row guest-row-me">
      <div className="guest-main">
        <span className="guest-name">{guest.name} <span className="you-tag">You</span></span>
        <button type="button" className="link-btn small" onClick={ctx.forgetMe}>Not you?</button>
      </div>
      <StatusPicker
        options={['Going', 'Maybe', 'Declined']}
        value={local.status === 'Invited' ? null : local.status}
        onChange={status => save({ ...local, status })}
        pending={pending}
        disabled={ctx.archived}
      />
      {attending && (
        <>
          <Headcount value={local} onChange={hc => save({ ...local, ...hc })} disabled={pending || ctx.archived} />
          <p className="muted small">Including you.</p>
        </>
      )}
    </li>
  );
}

function GuestRow({ ctx, guest, expanded, onToggle, onEdit }: {
  ctx: EventCtx;
  guest: PublicGuest;
  expanded: boolean;
  onToggle: () => void;
  onEdit: () => void;
}) {
  const { local, setLocal, pending, save } = useRsvp(ctx, guest);
  const interactive = ctx.manager && !ctx.archived;
  const hc = headcountText(guest);
  const status = STATUS[guest.status.tag];
  const attending = local.status === 'Going' || local.status === 'Maybe';

  return (
    <li className={`guest-row${interactive ? ' clickable' : ''}${expanded ? ' expanded' : ''}`}>
      <div
        className="guest-main"
        role={interactive ? 'button' : undefined}
        tabIndex={interactive ? 0 : undefined}
        onClick={interactive ? onToggle : undefined}
        onKeyDown={interactive ? e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onToggle()) : undefined}
      >
        <span className="guest-name">
          {guest.name}
          {hc && <span className="guest-hc">{hc}</span>}
        </span>
        <span className="guest-side">
          <span className={`pill status-pill-${status.cls}`}>{status.pill}</span>
          {interactive && (
            <button type="button" className="icon-btn" aria-label={`Edit ${guest.name}`} onClick={e => { e.stopPropagation(); onEdit(); }}>
              <PencilIcon width={16} height={16} />
            </button>
          )}
        </span>
      </div>
      {interactive && expanded && (
        <div className="guest-expand">
          {attending && <Headcount value={local} onChange={v => setLocal({ ...local, ...v })} disabled={pending} />}
          <StatusPicker
            options={['Invited', 'Going', 'Maybe', 'Declined']}
            value={local.status}
            pending={pending}
            onChange={async s => {
              if (await save({ ...local, status: s })) onToggle();
            }}
          />
          {attending && (
            <button type="button" className="btn btn-small btn-ghost" disabled={pending} onClick={async () => { if (await save(local)) onToggle(); }}>
              Save headcount
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function GuestModal({ ctx, guest, onClose }: { ctx: EventCtx; guest?: Guest; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(guest?.name ?? '');
  const [phone, setPhone] = useState(guest ? formatPhone(guest.phone) : '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!name.trim()) return setErr('Enter a name');
    if (!p) return setErr('Enter a valid 10-digit US phone number');
    setBusy(true);
    setErr('');
    try {
      if (guest) await ctx.conn.reducers.updateGuest({ guestId: guest.id, name, phone: p });
      else await ctx.conn.reducers.inviteGuest({ eventId: ctx.event.id, name, phone: p });
      onClose();
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!guest || !confirm(`Remove ${guest.name} from the guest list? Their menu claims will be released.`)) return;
    try {
      await ctx.conn.reducers.removeGuest({ guestId: guest.id });
      onClose();
    } catch (ex) {
      toast(errMsg(ex));
    }
  };

  return (
    <Modal title={guest ? 'Edit guest' : 'Add guest'} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={100} autoFocus={!guest} />
        </label>
        <label className="field">
          <span>Phone number</span>
          <input inputMode="tel" placeholder="(555) 234-5678" value={phone} onChange={e => setPhone(formatPhoneInput(e.target.value))} />
        </label>
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy}>{guest ? 'Save' : 'Add guest'}</button>
        </div>
        {guest && <button type="button" className="btn btn-danger btn-block delete-btn" onClick={remove}>Remove guest</button>}
      </form>
    </Modal>
  );
}
