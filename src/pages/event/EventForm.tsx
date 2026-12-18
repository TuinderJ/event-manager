import { useState, type FormEvent, type ReactNode } from 'react';
import { Timestamp } from 'spacetimedb';
import type { PublicEvent } from '../../module_bindings/types';
import { browserTimeZone, toLocalInput } from '../../lib/format';

export interface EventValues {
  title: string;
  description: string;
  location: string;
  startsAt: Timestamp;
  endsAt: Timestamp | undefined;
  timeZone: string;
  joinMode: { tag: 'Open' } | { tag: 'InviteOnly' };
  allowCustomItems: boolean;
}

interface Props {
  initial?: PublicEvent;
  submitLabel: string;
  onSubmit: (v: EventValues) => Promise<void>;
  onCancel: () => void;
  footer?: ReactNode;
}

function defaultStart(): Date {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  d.setHours(18, 0, 0, 0);
  return d;
}

export function EventForm({ initial, submitLabel, onSubmit, onCancel, footer }: Props) {
  const [title, setTitle] = useState(initial?.title ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [location, setLocation] = useState(initial?.location ?? '');
  const [start, setStart] = useState(toLocalInput(initial ? initial.startsAt.toDate() : defaultStart()));
  const [end, setEnd] = useState(initial?.endsAt ? toLocalInput(initial.endsAt.toDate()) : '');
  const [open, setOpen] = useState(initial ? initial.joinMode.tag === 'Open' : false);
  const [allowCustom, setAllowCustom] = useState(initial?.allowCustomItems ?? true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    const s = new Date(start);
    const en = end ? new Date(end) : undefined;
    if (!title.trim()) return setError('Give your event a title');
    if (isNaN(s.getTime())) return setError('Pick a start time');
    if (en && en < s) return setError('End time must be after the start time');
    setBusy(true);
    try {
      await onSubmit({
        title,
        description,
        location,
        startsAt: Timestamp.fromDate(s),
        endsAt: en ? Timestamp.fromDate(en) : undefined,
        timeZone: browserTimeZone(),
        joinMode: open ? { tag: 'Open' } : { tag: 'InviteOnly' },
        allowCustomItems: allowCustom,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="event-form" onSubmit={submit}>
      <label className="field">
        <span>Title</span>
        <input value={title} onChange={e => setTitle(e.target.value)} maxLength={200} placeholder="Holiday potluck" autoFocus={!initial} />
      </label>
      <div className="field-grid">
        <label className="field">
          <span>Starts</span>
          <input type="datetime-local" value={start} onChange={e => setStart(e.target.value)} required />
        </label>
        <label className="field">
          <span>Ends (optional)</span>
          <input type="datetime-local" value={end} min={start} onChange={e => setEnd(e.target.value)} />
        </label>
      </div>
      <label className="field">
        <span>Location</span>
        <input value={location} onChange={e => setLocation(e.target.value)} placeholder="123 Main St" />
      </label>
      <label className="field">
        <span>Details</span>
        <textarea rows={4} value={description} onChange={e => setDescription(e.target.value)} placeholder="What should guests know?" />
      </label>
      <label className="switch-row">
        <span>
          <strong>Let people join without an invite</strong>
          <small>Anyone with the link can add themselves to the guest list.</small>
        </span>
        <input type="checkbox" className="switch" checked={open} onChange={e => setOpen(e.target.checked)} />
      </label>
      <label className="switch-row">
        <span>
          <strong>Guests can add menu items</strong>
          <small>Guests add things they're bringing that aren't on the menu.</small>
        </span>
        <input type="checkbox" className="switch" checked={allowCustom} onChange={e => setAllowCustom(e.target.checked)} />
      </label>
      {error && <p className="notice notice-error">{error}</p>}
      <div className="btn-row">
        <button type="button" className="btn btn-ghost" onClick={onCancel} disabled={busy}>Cancel</button>
        <button className="btn" disabled={busy}>{busy ? 'Saving…' : submitLabel}</button>
      </div>
      {footer}
    </form>
  );
}
