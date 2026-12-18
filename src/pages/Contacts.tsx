import { useState, type FormEvent } from 'react';
import { useMe } from '../lib/me';
import { Link } from '../lib/router';
import { useToast } from '../lib/toast';
import { errMsg, formatPhone, formatPhoneInput, normalizePhone } from '../lib/format';
import { PencilIcon, PlusIcon, XIcon } from '../components/Icons';
import { Modal } from '../components/Modal';
import type { ContactDetail } from '../module_bindings/types';

/** Lowercase and strip accents, so "jose" finds "José". */
const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * A contact matches when every word of the query is in its name, or when the query's
 * digits appear in its phone number (typed in any format: 2345, 555-234, (555) 234-5678).
 */
export function matchesContact(c: { name: string; phone: string }, query: string): boolean {
  const q = fold(query.trim());
  if (!q) return true;
  const name = fold(c.name);
  if (q.split(/\s+/).every(word => name.includes(word))) return true;
  const digits = q.replace(/\D/g, '');
  if (digits.length === 0 || /[a-z]/.test(q)) return false;
  // Stored as +1XXXXXXXXXX; match against both the 10-digit number and with the leading 1.
  return c.phone.slice(2).includes(digits) || c.phone.slice(1).includes(digits);
}

export function Contacts() {
  const me = useMe();
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<ContactDetail | 'new' | null>(null);

  if (!me.isLoggedIn) {
    return (
      <div className="page center-text">
        <h1>Log in to see your contacts</h1>
        <button type="button" className="btn" onClick={me.signIn}>Log in</button>
      </div>
    );
  }

  const shown = me.contacts
    .filter(c => matchesContact(c, query))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  const remove = async (c: ContactDetail) => {
    if (!confirm(`Remove ${c.name} from your contacts? They stay on any guest lists.`)) return;
    try {
      await me.conn!.reducers.removeContact({ personId: c.personId });
    } catch (e) {
      toast(errMsg(e));
    }
  };

  return (
    <div className="page">
      <Link href="/" className="back-link">‹ Your events</Link>
      <div className="page-head">
        <h1>Contacts <span className="muted">({me.contacts.length})</span></h1>
        <button type="button" className="btn" onClick={() => setEditing('new')}>
          <PlusIcon width={18} height={18} /> Add
        </button>
      </div>
      {me.contacts.length > 0 && (
        <div className="search-bar">
          <input
            className="search-input"
            type="search"
            placeholder="Search by name or number"
            value={query}
            onChange={e => setQuery(e.target.value)}
            aria-label="Search contacts by name or number"
            autoComplete="off"
          />
        </div>
      )}
      <section className="card">
        {!me.ready ? (
          <div className="spinner" />
        ) : me.contacts.length === 0 ? (
          <p className="muted small">People you invite are saved here, so you can add them to future events in a tap.</p>
        ) : shown.length === 0 ? (
          <p className="muted small empty">No contacts match “{query.trim()}”.</p>
        ) : (
          <ul className="contact-list">
            {shown.map(c => (
              <li key={String(c.personId)}>
                <span className="pick-main">
                  <span className="pick-name">{c.name}</span>
                  <span className="muted small">{formatPhone(c.phone)}</span>
                </span>
                <button type="button" className="icon-btn" aria-label={`Rename ${c.name}`} onClick={() => setEditing(c)}>
                  <PencilIcon width={16} height={16} />
                </button>
                <button type="button" className="icon-btn" aria-label={`Remove ${c.name}`} onClick={() => remove(c)}>
                  <XIcon width={16} height={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      {editing && <ContactModal contact={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} />}
    </div>
  );
}

function ContactModal({ contact, onClose }: { contact?: ContactDetail; onClose: () => void }) {
  const me = useMe();
  const [name, setName] = useState(contact?.name ?? '');
  const [phone, setPhone] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return setErr('Enter a name');
    const p = contact ? null : normalizePhone(phone);
    if (!contact && !p) return setErr('Enter a valid 10-digit US phone number');
    setBusy(true);
    setErr('');
    try {
      if (contact) await me.conn!.reducers.renameContact({ personId: contact.personId, name });
      else await me.conn!.reducers.addContact({ name, phone: p! });
      onClose();
    } catch (ex) {
      setErr(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={contact ? 'Rename contact' : 'Add contact'} onClose={onClose}>
      <form onSubmit={submit}>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={100} autoFocus />
        </label>
        {contact ? (
          <p className="muted small">{formatPhone(contact.phone)} · The new name shows everywhere this person is invited.</p>
        ) : (
          <label className="field">
            <span>Phone number</span>
            <input inputMode="tel" placeholder="(555) 234-5678" value={phone} onChange={e => setPhone(formatPhoneInput(e.target.value))} />
          </label>
        )}
        {err && <p className="notice notice-error">{err}</p>}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy}>Save</button>
        </div>
      </form>
    </Modal>
  );
}

