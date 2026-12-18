import { useState, type FormEvent } from 'react';
import type { MenuItem, PublicClaim } from '../../module_bindings/types';
import { Modal } from '../../components/Modal';
import { Stepper } from '../../components/Stepper';
import { PencilIcon } from '../../components/Icons';
import { useToast } from '../../lib/toast';
import { CATEGORIES, categoryMeta, errMsg, type CategoryTag } from '../../lib/format';
import { sameClaimant, type EventCtx } from './context';

export function MenuTab({ ctx }: { ctx: EventCtx }) {
  const [filter, setFilter] = useState<CategoryTag | null>(null);
  const [editing, setEditing] = useState<MenuItem | null>(null);
  const sorted = [...ctx.items].sort((a, b) => Number(a.createdAt.microsSinceUnixEpoch - b.createdAt.microsSinceUnixEpoch));
  const groups = CATEGORIES.filter(c => !filter || c.tag === filter).map(c => ({ ...c, items: sorted.filter(i => i.category.tag === c.tag) }));
  const visible = groups.some(g => g.items.length > 0);

  return (
    <>
      <div className="category-bar" role="toolbar" aria-label="Filter by category">
        {CATEGORIES.map(c => (
          <button
            key={c.tag}
            type="button"
            aria-pressed={filter === c.tag}
            className={`category-btn cat-${c.cls}${filter === c.tag ? ' active' : ''}`}
            onClick={() => setFilter(filter === c.tag ? null : c.tag)}
          >
            <span className="category-emoji" aria-hidden>{c.emoji}</span>
            <span>{c.label}</span>
          </button>
        ))}
      </div>

      {!visible && (
        <p className="muted center-text empty">{filter ? `No ${categoryMeta(filter).label.toLowerCase()} yet.` : 'Nothing on the menu yet.'}</p>
      )}
      {groups.filter(g => g.items.length > 0).map(g => (
        <section key={g.tag} className="menu-group">
          {!filter && <h2 className="menu-group-title"><span aria-hidden>{g.emoji}</span> {g.label}</h2>}
          <ul className="menu-list">
            {g.items.map(item => (
              <MenuItemCard key={String(item.id)} ctx={ctx} item={item} claims={ctx.claims.filter(c => c.itemId === item.id)} onEdit={() => setEditing(item)} />
            ))}
          </ul>
        </section>
      ))}

      <AddItemForm ctx={ctx} defaultCategory={filter ?? 'Meal'} />
      {editing && <ItemModal ctx={ctx} item={editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function canEditItem(ctx: EventCtx, item: MenuItem): boolean {
  if (ctx.archived) return false;
  if (ctx.manager) return true;
  return !!ctx.myGuest && item.addedBy.tag === 'Guest' && item.addedBy.value === ctx.myGuest.id;
}

function MenuItemCard({ ctx, item, claims, onEdit }: { ctx: EventCtx; item: MenuItem; claims: PublicClaim[]; onEdit: () => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const meta = categoryMeta(item.category.tag);
  const mine = ctx.claimant ? claims.find(c => sameClaimant(c.claimant, ctx.claimant!)) : undefined;
  const myQty = mine?.quantity ?? 0;
  const claimed = claims.reduce((n, c) => n + c.quantity, 0);
  const remaining = Math.max(item.quantity - claimed, 0);
  const multi = item.quantity > 1;
  const declined = !ctx.manager && ctx.myGuest?.status.tag === 'Declined';
  const canClaim = !ctx.archived && !!ctx.claimant && !declined;

  const setClaim = async (quantity: number) => {
    setPending(true);
    try {
      await ctx.conn.reducers.setClaim({ itemId: item.id, quantity, asGuest: ctx.asGuest });
    } catch (e) {
      toast(errMsg(e));
    } finally {
      setPending(false);
    }
  };

  const tap = () => {
    if (ctx.archived) return;
    if (declined) return toast('Change your RSVP from "Not going" to claim items', 'info');
    if (!canClaim || pending) return;
    if (multi) return setOpen(o => !o);
    if (myQty > 0) void setClaim(0);
    else if (remaining > 0) void setClaim(1);
    else toast('Someone already has this one', 'info');
  };

  return (
    <li className={`menu-item cat-${meta.cls}${canClaim ? ' clickable' : ''}${myQty > 0 ? ' mine' : ''}${pending ? ' pending' : ''}`}>
      <div className="menu-item-main" role={canClaim ? 'button' : undefined} tabIndex={canClaim ? 0 : undefined} onClick={tap} onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), tap())}>
        <div className="menu-item-head">
          <span className="menu-item-name">
            {item.name}
            {multi && <span className="menu-item-qty">×{item.quantity}</span>}
          </span>
          <span className="menu-item-side">
            {multi && claims.length > 0 && <span className="claim-count">{claimed}/{item.quantity}</span>}
            {canEditItem(ctx, item) && (
              <button type="button" className="icon-btn" aria-label={`Edit ${item.name}`} onClick={e => { e.stopPropagation(); onEdit(); }}>
                <PencilIcon width={16} height={16} />
              </button>
            )}
          </span>
        </div>
        <div className="claimants">
          {claims.length === 0 ? (
            <span className="unclaimed">Unclaimed</span>
          ) : (
            claims.map(c => (
              <span key={String(c.id)} className={`claimant${ctx.claimant && sameClaimant(c.claimant, ctx.claimant) ? ' claimant-me' : ''}`}>
                {c.claimantName || 'Guest'}
                {multi && <span className="claimant-qty">{c.quantity}</span>}
              </span>
            ))
          )}
        </div>
      </div>
      {multi && open && canClaim && (
        <div className="menu-item-claim">
          <Stepper label="You're bringing" value={myQty} min={0} max={myQty + remaining} onChange={setClaim} disabled={pending} />
          <span className="muted small">{remaining} left</span>
        </div>
      )}
    </li>
  );
}

function ItemFields({ name, setName, quantity, setQuantity, category, setCategory, minQuantity = 1 }: {
  name: string;
  setName: (s: string) => void;
  quantity: number;
  setQuantity: (n: number) => void;
  category: CategoryTag;
  setCategory: (c: CategoryTag) => void;
  minQuantity?: number;
}) {
  return (
    <div className="item-fields">
      <Stepper label="Qty" value={quantity} min={Math.max(minQuantity, 1)} max={1000} onChange={setQuantity} />
      <input className="item-name-input" value={name} onChange={e => setName(e.target.value)} placeholder="Item name" maxLength={100} aria-label="Item name" />
      <select value={category} onChange={e => setCategory(e.target.value as CategoryTag)} aria-label="Category">
        {CATEGORIES.map(c => <option key={c.tag} value={c.tag}>{c.emoji} {c.label}</option>)}
      </select>
    </div>
  );
}

function AddItemForm({ ctx, defaultCategory }: { ctx: EventCtx; defaultCategory: CategoryTag }) {
  const toast = useToast();
  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState(1);
  const [category, setCategory] = useState<CategoryTag | null>(null);
  const [busy, setBusy] = useState(false);
  const guestCanAdd = !!ctx.myGuest && ctx.event.allowCustomItems && ctx.myGuest.status.tag !== 'Declined';
  if (ctx.archived || !(ctx.manager || guestCanAdd)) return null;
  const cat = category ?? defaultCategory;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return toast('Enter an item name');
    setBusy(true);
    try {
      if (ctx.manager) {
        await ctx.conn.reducers.addMenuItem({ eventId: ctx.event.id, name, category: { tag: cat }, quantity });
      } else {
        await ctx.conn.reducers.addCustomItem({ guestId: ctx.myGuest!.id, name, category: { tag: cat }, quantity });
      }
      setName('');
      setQuantity(1);
    } catch (ex) {
      toast(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card add-item" onSubmit={submit}>
      <h2 className="card-title">Add item</h2>
      <p className="muted small">{ctx.manager ? 'Add something to the menu for guests to claim.' : "Bringing something that isn't listed? Add it and it's yours."}</p>
      <ItemFields name={name} setName={setName} quantity={quantity} setQuantity={setQuantity} category={cat} setCategory={setCategory} />
      <button className="btn btn-block" disabled={busy}>{busy ? 'Adding…' : 'Add item'}</button>
    </form>
  );
}

function ItemModal({ ctx, item, onClose }: { ctx: EventCtx; item: MenuItem; onClose: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(item.quantity);
  const [category, setCategory] = useState<CategoryTag>(item.category.tag);
  const [busy, setBusy] = useState(false);
  const claimed = ctx.claims.filter(c => c.itemId === item.id).reduce((n, c) => n + c.quantity, 0);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await ctx.conn.reducers.updateMenuItem({ itemId: item.id, name, category: { tag: category }, quantity, asGuest: ctx.asGuest });
      onClose();
    } catch (ex) {
      toast(errMsg(ex));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm(`Remove "${item.name}" from the menu?`)) return;
    try {
      await ctx.conn.reducers.deleteMenuItem({ itemId: item.id, asGuest: ctx.asGuest });
      onClose();
    } catch (ex) {
      toast(errMsg(ex));
    }
  };

  return (
    <Modal title="Edit item" onClose={onClose}>
      <form onSubmit={submit}>
        <ItemFields name={name} setName={setName} quantity={quantity} setQuantity={setQuantity} category={category} setCategory={setCategory} minQuantity={claimed} />
        {claimed > 0 && <p className="muted small">{claimed} already claimed, so the quantity can't go lower.</p>}
        <div className="btn-row">
          <button type="button" className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn" disabled={busy || !name.trim()}>Save</button>
        </div>
        <button type="button" className="btn btn-danger btn-block delete-btn" onClick={remove}>Delete item</button>
      </form>
    </Modal>
  );
}
