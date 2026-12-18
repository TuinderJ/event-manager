import { useState, type FormEvent } from 'react';
import type { PublicEvent } from '../../module_bindings/types';
import type { DbConnection } from '../../module_bindings';
import { Modal } from '../../components/Modal';
import { StatusPicker } from '../../components/StatusPicker';
import { Stepper } from '../../components/Stepper';
import { errMsg, formatPhone, formatPhoneInput, isAccountRequired, normalizePhone, type StatusTag } from '../../lib/format';
import { useMe } from '../../lib/me';

export type GateState =
  | { step: 'phone'; error?: string }
  | { step: 'join'; phone: string }
  | { step: 'not-invited'; phone: string };

interface Props {
  conn: DbConnection;
  event: PublicEvent;
  state: GateState;
  setState: (s: GateState) => void;
  /** Called with the number once this browser is linked to a guest entry. */
  onLinked: (phone: string) => void;
}

export function PhoneGate({ conn, event, state, setState, onLinked }: Props) {
  if (state.step === 'join') return <JoinForm conn={conn} event={event} phone={state.phone} onBack={() => setState({ step: 'phone' })} onJoined={onLinked} />;
  if (state.step === 'not-invited') {
    return (
      <Modal title="You're not on the list">
        <p>{formatPhone(state.phone)} isn't on the guest list for <strong>{event.title}</strong>. Ask the host to invite you.</p>
        <div className="btn-row">
          <button type="button" className="btn" onClick={() => setState({ step: 'phone' })}>Try a different number</button>
        </div>
      </Modal>
    );
  }
  return <PhoneForm conn={conn} event={event} error={state.error} onLinked={onLinked} onNeedsJoin={p => setState({ step: 'join', phone: p })} onNotInvited={p => setState({ step: 'not-invited', phone: p })} />;
}

function PhoneForm({ conn, event, error, onLinked, onNeedsJoin, onNotInvited }: {
  conn: DbConnection;
  event: PublicEvent;
  error?: string;
  onLinked: (p: string) => void;
  onNeedsJoin: (p: string) => void;
  onNotInvited: (p: string) => void;
}) {
  const me = useMe();
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState(error ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!p) return setErr('Enter a valid 10-digit US phone number');
    setBusy(true);
    setErr('');
    try {
      await conn.reducers.enterEvent({ code: event.code, phone: p });
      onLinked(p);
    } catch (ex) {
      const msg = errMsg(ex);
      if (isAccountRequired(ex) && !me.isLoggedIn) {
        me.signIn();
        return;
      }
      if (/isn't on the guest list/.test(msg)) {
        if (event.joinMode.tag === 'Open') onNeedsJoin(p);
        else onNotInvited(p);
      } else {
        setErr(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={event.title}>
      <p className="muted">Enter your phone number to RSVP and see who's bringing what.</p>
      <form onSubmit={submit}>
        <label className="field">
          <span>Phone number</span>
          <input
            inputMode="tel"
            autoComplete="tel-national"
            placeholder="(555) 234-5678"
            value={phone}
            onChange={e => setPhone(formatPhoneInput(e.target.value))}
            autoFocus
          />
        </label>
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button className="btn btn-block" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </div>
      </form>
    </Modal>
  );
}

function JoinForm({ conn, event, phone, onBack, onJoined }: {
  conn: DbConnection;
  event: PublicEvent;
  phone: string;
  onBack: () => void;
  onJoined: (p: string) => void;
}) {
  const me = useMe();
  const [name, setName] = useState('');
  const [status, setStatus] = useState<StatusTag>('Going');
  const [adults, setAdults] = useState(1);
  const [kids, setKids] = useState(0);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setErr('Enter your name');
    if (adults + kids < 1) return setErr('Headcount must be at least 1 (including you)');
    setBusy(true);
    setErr('');
    try {
      await conn.reducers.joinEvent({ code: event.code, name, phone, status: { tag: status as 'Going' | 'Maybe' }, adults, kids });
      onJoined(phone);
    } catch (ex) {
      if (isAccountRequired(ex) && !me.isLoggedIn) return me.signIn();
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={`Join ${event.title}`}>
      <p className="muted small">
        {formatPhone(phone)} isn't on the guest list yet, but anyone can join this event.{' '}
        <button type="button" className="link-btn" onClick={onBack}>Use a different number</button>
      </p>
      <form onSubmit={submit}>
        <label className="field">
          <span>Your name</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={100} autoFocus autoComplete="name" />
        </label>
        <div className="field">
          <span>Are you coming?</span>
          <StatusPicker options={['Going', 'Maybe']} value={status} onChange={setStatus} />
        </div>
        <div className="headcount">
          <Stepper label="Adults" value={adults} min={kids > 0 ? 0 : 1} onChange={setAdults} />
          <Stepper label="Kids" value={kids} min={adults > 0 ? 0 : 1} onChange={setKids} />
        </div>
        <p className="muted small">Including you.</p>
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button className="btn btn-block" disabled={busy}>{busy ? 'Joining…' : 'Join'}</button>
        </div>
      </form>
    </Modal>
  );
}
