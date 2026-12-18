import type { Identity } from 'spacetimedb';
import type { DbConnection } from '../../module_bindings';
import type { Claimant, CohostDetail, ContactDetail, GuestDetail, MenuItem, PublicClaim, PublicEvent, PublicGuest, PublicHost } from '../../module_bindings/types';

/** Everything the event page's tabs need, resolved once in EventPage. */
export interface EventCtx {
  conn: DbConnection;
  identity?: Identity;
  event: PublicEvent;
  hosts: PublicHost[];
  guests: PublicGuest[];
  items: MenuItem[];
  claims: PublicClaim[];
  /** This browser's guest entry for the event, if any. */
  myGuest?: GuestDetail;
  /** Owner or co-host. */
  manager: boolean;
  owner: boolean;
  archived: boolean;
  /** Guests with phone numbers (managers only). */
  fullGuests: GuestDetail[];
  /** The signed-in user's contact list. */
  contacts: readonly ContactDetail[];
  /** Co-host grants (managers only). */
  cohosts: CohostDetail[];
  /** Who the caller claims items as, if anyone. */
  claimant?: Claimant;
  /** Pass as `asGuest` to reducers: undefined for hosts. */
  asGuest?: bigint;
  forgetMe: () => void;
}

export function sameClaimant(a: Claimant, b: Claimant): boolean {
  if (a.tag === 'Host' && b.tag === 'Host') return a.value.isEqual(b.value);
  if (a.tag === 'Guest' && b.tag === 'Guest') return a.value === b.value;
  return false;
}
