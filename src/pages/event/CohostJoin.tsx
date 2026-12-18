import { useEffect, useState, type FormEvent } from 'react';
import type { PublicEvent } from '../../module_bindings/types';
import { Modal } from '../../components/Modal';
import { errMsg, formatPhone, formatPhoneInput, normalizePhone } from '../../lib/format';
import { useMe } from '../../lib/me';

/** How long to wait for co-host access to show up after claiming a phone number. */
const ACCESS_WAIT_MS = 4000;

/**
 * Shown to a signed-in user who opened a co-host invite link but has no access yet:
 * they were added by phone number, so the number has to be saved to their account.
 * The page closes this once access arrives.
 */
export function CohostJoin({ event, onSkip }: { event: PublicEvent; onSkip: () => void }) {
  const me = useMe();
  const current = me.account?.phone;
  const [phone, setPhone] = useState(current ? formatPhone(current) : '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  // Still here after the claim went through: the number isn't a co-host of this event.
  useEffect(() => {
    if (!busy) return;
    const t = setTimeout(() => {
      setBusy(false);
      setErr(`That number isn't a co-host of ${event.title}. Check with the host which number or email they added.`);
    }, ACCESS_WAIT_MS);
    return () => clearTimeout(t);
  }, [busy, event.title]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const p = normalizePhone(phone);
    if (!p) return setErr('Enter a valid 10-digit US phone number');
    if (!me.conn) return setErr('Not connected yet, try again in a moment');
    setErr('');
    setBusy(true);
    try {
      await me.conn.reducers.claimPhone({ phone: p });
    } catch (ex) {
      setBusy(false);
      setErr(errMsg(ex));
    }
  };

  const email = me.account?.email;
  return (
    <Modal title={`Co-host ${event.title}`}>
      <p className="muted">
        {email ? `${email} isn't on this event's co-host list. ` : ''}
        If the host added you by phone, enter that number. It'll be saved to your account.
      </p>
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
        {current && normalizePhone(phone) !== current && (
          <p className="muted small">This replaces {formatPhone(current)} on your account.</p>
        )}
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onSkip} disabled={busy}>Not now</button>
          <button className="btn" disabled={busy}>{busy ? 'Checking…' : 'Continue'}</button>
        </div>
      </form>
    </Modal>
  );
}
