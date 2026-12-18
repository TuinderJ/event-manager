//! Event manager module.
//!
//! Data model:
//! - **`person`**: anyone who can be invited, identified by a unique US phone number.
//!   Stored once, however many events or contact lists they appear in.
//! - **`user_account`**: a SpacetimeAuth login (hosts). It links to a person only when the
//!   user claims a phone number (`phone_claim`).
//! - **`guest`**: a person's RSVP to one event; points at `person` for name and phone.
//! - **`contact`**: a host's contact list, one row per (host, person).
//!
//! Two kinds of callers:
//! - **Hosts** sign in with SpacetimeAuth. They create events (owner) or are granted
//!   co-host access by the owner via an email address or phone number.
//! - **Guests** are unauthenticated. They open an event by its share code and enter their
//!   phone number, which links their connection identity to that person (`person_link`).
//!   Phone numbers are not verified by design.
//!
//! All tables are private. Clients read through views:
//! - `event_details(code)`, `event_hosts(code)`, `event_guests(code)`, `event_menu(code)`,
//!   `event_claims(code)`: anyone holding the share code; phone numbers are never included.
//! - `my_account`, `my_guest_entries`, `my_guest_events`, `my_contacts`, `managed_events`,
//!   `managed_guests`, `managed_cohosts`: per caller.
//!
//! An event is archived (fully read-only, except deletion by the owner) one week after it starts.

#![allow(non_snake_case)] // env accessor names are upper-case

use spacetimedb::rand::Rng;
use spacetimedb::{
    AnonymousViewContext, Identity, LocalReadOnly, ReducerContext, SpacetimeType, Table, Timestamp, ViewContext,
};

// ─── Configuration ──────────────────────────────────────────────────────────

/// Issuer of SpacetimeAuth tokens. Only tokens from this issuer count as a host login.
const SPACETIMEAUTH_ISSUER: &str = "https://auth.spacetimedb.com/oidc";

#[spacetimedb::env]
pub struct Env {
    /// SpacetimeAuth client id. When set, host logins must carry it in the `aud` claim,
    /// so tokens issued for other SpacetimeAuth projects are rejected.
    pub SPACETIMEAUTH_CLIENT_ID: Option<String>,
}

const MAX_TITLE: usize = 200;
const MAX_NAME: usize = 100;
const MAX_TEXT: usize = 5000;
const MAX_QUANTITY: u32 = 1000;
const MAX_HEADCOUNT: u32 = 100;
const MAX_BATCH: usize = 200;
const CODE_LEN: usize = 8;
/// Events become read-only this long after they start.
const ARCHIVE_AFTER_MICROS: i64 = 7 * 24 * 60 * 60 * 1_000_000;
const CODE_ALPHABET: &[u8] = b"abcdefghjkmnpqrstuvwxyz23456789";

// ─── Types ──────────────────────────────────────────────────────────────────

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum JoinMode {
    InviteOnly,
    Open,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum RsvpStatus {
    Invited,
    Maybe,
    Going,
    Declined,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum GuestSource {
    Invited,
    SelfJoined,
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum MenuCategory {
    Meal,
    Sides,
    Desserts,
    Drinks,
}

/// Who added a menu item. Guest-added items are "custom" items.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddedBy {
    Host(Identity),
    Guest(u64),
}

/// Who claimed (part of) a menu item.
#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claimant {
    Host(Identity),
    Guest(u64),
}

#[derive(SpacetimeType, Clone, Copy, Debug, PartialEq, Eq)]
pub enum ContactKind {
    Email,
    Phone,
}

// ─── Tables ─────────────────────────────────────────────────────────────────

/// Anyone who can be invited. One row per phone number.
#[spacetimedb::table(accessor = person)]
#[derive(Clone)]
pub struct Person {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// Normalized US phone number, +1XXXXXXXXXX.
    #[unique]
    pub phone: String,
    /// Shared name: renaming here renames the person in every event and contact list.
    pub name: String,
    pub created_at: Timestamp,
}

/// A host who signed in with SpacetimeAuth.
#[spacetimedb::table(accessor = user_account)]
#[derive(Clone)]
pub struct UserAccount {
    #[primary_key]
    pub identity: Identity,
    pub display_name: String,
    /// Lower-cased email from the login token, or "".
    #[index(btree)]
    pub email: String,
    pub created_at: Timestamp,
    pub last_login_at: Timestamp,
}

/// The person (phone number) a signed-in user claimed as theirs. Not verified by design,
/// so several accounts may claim the same person.
#[spacetimedb::table(accessor = phone_claim)]
pub struct PhoneClaim {
    #[primary_key]
    pub identity: Identity,
    #[index(btree)]
    pub person_id: u64,
}

/// A host's contact list: one row per (owner, person).
#[spacetimedb::table(accessor = contact)]
pub struct Contact {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub owner: Identity,
    #[index(btree)]
    pub person_id: u64,
    pub created_at: Timestamp,
}

#[spacetimedb::table(accessor = event)]
#[derive(Clone)]
pub struct Event {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    /// Random share code used in guest links.
    #[unique]
    pub code: String,
    #[index(btree)]
    pub owner: Identity,
    pub title: String,
    pub description: String,
    pub location: String,
    pub starts_at: Timestamp,
    pub ends_at: Option<Timestamp>,
    /// IANA time zone used for display, e.g. "America/Chicago".
    pub time_zone: String,
    pub join_mode: JoinMode,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
    /// Whether guests may add their own (custom) menu items.
    pub allow_custom_items: bool,
}

/// A logged-in user the owner allowed to manage an event, matched by email or phone.
#[spacetimedb::table(accessor = cohost)]
#[derive(Clone)]
pub struct Cohost {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub event_id: u64,
    pub kind: ContactKind,
    /// Normalized email (lower-case) or phone (+1XXXXXXXXXX).
    #[index(btree)]
    pub contact: String,
    pub created_at: Timestamp,
}

/// A person's RSVP to one event. Name and phone live on `person`.
#[spacetimedb::table(accessor = guest)]
#[derive(Clone)]
pub struct Guest {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub event_id: u64,
    #[index(btree)]
    pub person_id: u64,
    pub status: RsvpStatus,
    /// Adults including the guest themself.
    pub adults: u32,
    pub kids: u32,
    pub source: GuestSource,
    pub created_at: Timestamp,
    pub responded_at: Option<Timestamp>,
}

/// Links a connection identity to the person whose phone number it entered.
#[spacetimedb::table(accessor = person_link)]
pub struct PersonLink {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub identity: Identity,
    #[index(btree)]
    pub person_id: u64,
}

#[spacetimedb::table(accessor = menu_item)]
#[derive(Clone)]
pub struct MenuItem {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub event_id: u64,
    pub name: String,
    pub category: MenuCategory,
    /// How many are needed, e.g. 2 bags of ice.
    pub quantity: u32,
    pub added_by: AddedBy,
    pub created_at: Timestamp,
}

/// One claimant's share of a menu item. At most one row per (item, claimant).
#[spacetimedb::table(accessor = claim)]
#[derive(Clone)]
pub struct Claim {
    #[primary_key]
    #[auto_inc]
    pub id: u64,
    #[index(btree)]
    pub item_id: u64,
    #[index(btree)]
    pub event_id: u64,
    pub claimant: Claimant,
    pub quantity: u32,
    pub created_at: Timestamp,
}

// ─── View output types ──────────────────────────────────────────────────────

#[derive(SpacetimeType)]
pub struct PublicEvent {
    pub id: u64,
    pub code: String,
    pub title: String,
    pub description: String,
    pub location: String,
    pub starts_at: Timestamp,
    pub ends_at: Option<Timestamp>,
    pub time_zone: String,
    pub join_mode: JoinMode,
    pub allow_custom_items: bool,
    pub host_name: String,
}

/// The owner and the co-hosts who have signed in, visible to everyone with the link.
#[derive(SpacetimeType)]
pub struct PublicHost {
    pub event_id: u64,
    pub identity: Identity,
    pub name: String,
    pub is_owner: bool,
}

/// A co-host grant as the event's managers see it.
#[derive(SpacetimeType)]
pub struct CohostDetail {
    pub id: u64,
    pub event_id: u64,
    pub kind: ContactKind,
    pub contact: String,
    /// An account already matches this grant (its email, or it claimed the phone), so the
    /// co-host gets access as soon as they sign in. False means they still need an invite.
    pub linked: bool,
}

/// A guest as other guests see them: no phone number.
#[derive(SpacetimeType)]
pub struct PublicGuest {
    pub id: u64,
    pub event_id: u64,
    pub person_id: u64,
    pub name: String,
    pub status: RsvpStatus,
    pub adults: u32,
    pub kids: u32,
    pub source: GuestSource,
}

/// A guest with the person's name and phone, for the guest themself and for hosts.
#[derive(SpacetimeType)]
pub struct GuestDetail {
    pub id: u64,
    pub event_id: u64,
    pub person_id: u64,
    pub name: String,
    pub phone: String,
    pub status: RsvpStatus,
    pub adults: u32,
    pub kids: u32,
    pub source: GuestSource,
    pub responded_at: Option<Timestamp>,
}

#[derive(SpacetimeType)]
pub struct PublicClaim {
    pub id: u64,
    pub item_id: u64,
    pub event_id: u64,
    pub claimant: Claimant,
    pub claimant_name: String,
    pub quantity: u32,
}

#[derive(SpacetimeType)]
pub struct MyAccount {
    pub identity: Identity,
    pub display_name: String,
    pub email: String,
    /// The claimed phone number, or "".
    pub phone: String,
}

#[derive(SpacetimeType)]
pub struct ContactDetail {
    pub id: u64,
    pub person_id: u64,
    pub name: String,
    pub phone: String,
}

// ─── Validation helpers ─────────────────────────────────────────────────────

/// Normalizes a US phone number to +1XXXXXXXXXX.
fn normalize_phone(raw: &str) -> Result<String, String> {
    let digits: String = raw.chars().filter(|c| c.is_ascii_digit()).collect();
    let d = if digits.len() == 11 && digits.starts_with('1') {
        &digits[1..]
    } else {
        &digits[..]
    };
    let b = d.as_bytes();
    if d.len() != 10 || b[0] < b'2' || b[3] < b'2' {
        return Err("Enter a valid 10-digit US phone number".into());
    }
    Ok(format!("+1{d}"))
}

fn normalize_email(raw: &str) -> Result<String, String> {
    let e = raw.trim().to_lowercase();
    match e.split_once('@') {
        Some((local, domain))
            if !local.is_empty() && domain.contains('.') && !e.contains(char::is_whitespace) && e.len() <= 254 =>
        {
            Ok(e)
        }
        _ => Err("Enter a valid email address".into()),
    }
}

fn clean_text(raw: &str, field: &str, max: usize, required: bool) -> Result<String, String> {
    let s = raw.trim().to_string();
    if required && s.is_empty() {
        return Err(format!("{field} is required"));
    }
    if s.chars().count() > max {
        return Err(format!("{field} must be at most {max} characters"));
    }
    Ok(s)
}

fn check_quantity(q: u32) -> Result<(), String> {
    if q == 0 || q > MAX_QUANTITY {
        return Err(format!("Quantity must be between 1 and {MAX_QUANTITY}"));
    }
    Ok(())
}

fn check_headcount(status: RsvpStatus, adults: u32, kids: u32) -> Result<(), String> {
    if adults > MAX_HEADCOUNT || kids > MAX_HEADCOUNT {
        return Err(format!("Headcount must be at most {MAX_HEADCOUNT} adults and {MAX_HEADCOUNT} kids"));
    }
    if matches!(status, RsvpStatus::Going | RsvpStatus::Maybe) && adults + kids < 1 {
        return Err("Headcount must be at least 1 (including you)".into());
    }
    Ok(())
}

// ─── Auth helpers ───────────────────────────────────────────────────────────

struct LoginClaims {
    name: String,
    email: String,
}

/// Returns the caller's claims if they hold a valid SpacetimeAuth token for this app.
fn spacetimeauth_claims(ctx: &ReducerContext) -> Option<LoginClaims> {
    let jwt = ctx.sender_auth().jwt()?;
    if jwt.issuer() != SPACETIMEAUTH_ISSUER {
        return None;
    }
    if let Some(client_id) = ctx.env.SPACETIMEAUTH_CLIENT_ID() {
        if !jwt.audience().iter().any(|a| *a == client_id) {
            return None;
        }
    }
    let payload: serde_json::Value = serde_json::from_str(jwt.raw_payload()).ok()?;
    let str_claim = |k: &str| payload.get(k).and_then(|v| v.as_str()).unwrap_or("").trim().to_string();
    let email_verified = payload.get("email_verified").and_then(|v| v.as_bool()).unwrap_or(true);
    let email = if email_verified { normalize_email(&str_claim("email")).unwrap_or_default() } else { String::new() };
    let name = [str_claim("name"), str_claim("preferred_username"), email.split('@').next().unwrap_or("").to_string()]
        .into_iter()
        .find(|s| !s.is_empty())
        .unwrap_or_else(|| "Host".into());
    Some(LoginClaims { name, email })
}

/// Requires a SpacetimeAuth login; creates or refreshes the caller's account row.
fn require_login(ctx: &ReducerContext) -> Result<UserAccount, String> {
    let claims = spacetimeauth_claims(ctx).ok_or("Sign in to manage events")?;
    let accounts = ctx.db.user_account();
    Ok(match accounts.identity().find(ctx.sender()) {
        Some(acct) if acct.email == claims.email => acct,
        Some(acct) => accounts.identity().update(UserAccount { email: claims.email, ..acct }),
        None => accounts.insert(UserAccount {
            identity: ctx.sender(),
            display_name: clean_text(&claims.name, "Name", MAX_NAME, false)?,
            email: claims.email,
            created_at: ctx.timestamp,
            last_login_at: ctx.timestamp,
        }),
    })
}

/// The phone number an account claimed, or "".
fn claimed_phone(db: &LocalReadOnly, identity: Identity) -> String {
    db.phone_claim()
        .identity()
        .find(identity)
        .and_then(|c| db.person().id().find(c.person_id))
        .map(|p| p.phone)
        .unwrap_or_default()
}

fn claimed_phone_rw(ctx: &ReducerContext, identity: Identity) -> String {
    ctx.db
        .phone_claim()
        .identity()
        .find(identity)
        .and_then(|c| ctx.db.person().id().find(c.person_id))
        .map(|p| p.phone)
        .unwrap_or_default()
}

/// True if the account (with its email and claimed phone) may manage `event`.
fn account_manages(acct: &UserAccount, phone: &str, event: &Event, by_contact: impl Fn(&str) -> Vec<Cohost>) -> bool {
    if event.owner == acct.identity {
        return true;
    }
    let granted = |c: &str| !c.is_empty() && by_contact(c).iter().any(|g| g.event_id == event.id);
    granted(&acct.email) || granted(phone)
}

fn is_archived(event: &Event, now: Timestamp) -> bool {
    now.to_micros_since_unix_epoch() >= event.starts_at.to_micros_since_unix_epoch().saturating_add(ARCHIVE_AFTER_MICROS)
}

fn ensure_not_archived(ctx: &ReducerContext, event: &Event) -> Result<(), String> {
    if is_archived(event, ctx.timestamp) {
        return Err("This event is archived and can no longer be changed".into());
    }
    Ok(())
}

fn find_event(ctx: &ReducerContext, event_id: u64) -> Result<Event, String> {
    ctx.db.event().id().find(event_id).ok_or_else(|| "Event not found".into())
}

fn find_event_by_code(ctx: &ReducerContext, code: &str) -> Result<Event, String> {
    ctx.db.event().code().find(code.trim().to_lowercase()).ok_or_else(|| "Event not found".into())
}

/// Caller can manage the event if signed in and owner or co-host. Does not error.
fn can_manage(ctx: &ReducerContext, event: &Event) -> bool {
    let Ok(acct) = require_login(ctx) else { return false };
    let phone = claimed_phone_rw(ctx, acct.identity);
    account_manages(&acct, &phone, event, |c| ctx.db.cohost().contact().filter(c).collect())
}

fn require_manager(ctx: &ReducerContext, event_id: u64) -> Result<Event, String> {
    let acct = require_login(ctx)?;
    let event = find_event(ctx, event_id)?;
    let phone = claimed_phone_rw(ctx, acct.identity);
    if !account_manages(&acct, &phone, &event, |c| ctx.db.cohost().contact().filter(c).collect()) {
        return Err("You don't have access to manage this event".into());
    }
    ensure_not_archived(ctx, &event)?;
    Ok(event)
}

fn require_owner(ctx: &ReducerContext, event_id: u64) -> Result<Event, String> {
    require_login(ctx)?;
    let event = find_event(ctx, event_id)?;
    if event.owner != ctx.sender() {
        return Err("Only the event owner can do this".into());
    }
    Ok(event)
}

// ─── People, links and contacts ─────────────────────────────────────────────

/// Error text the client recognizes to send the user to log in.
const ACCOUNT_REQUIRED: &str = "This number belongs to an account. Log in to continue.";

fn claimed_by_caller(ctx: &ReducerContext, person_id: u64) -> bool {
    ctx.db.phone_claim().identity().find(ctx.sender()).is_some_and(|c| c.person_id == person_id)
}

fn is_claimed(ctx: &ReducerContext, person_id: u64) -> bool {
    ctx.db.phone_claim().person_id().filter(person_id).next().is_some()
}

/// A number claimed by an account can only be used by that account (signed in).
fn ensure_may_act_as(ctx: &ReducerContext, person_id: u64) -> Result<(), String> {
    if is_claimed(ctx, person_id) && !claimed_by_caller(ctx, person_id) {
        return Err(ACCOUNT_REQUIRED.into());
    }
    Ok(())
}

/// The caller acts as this person: they claimed it on their account, or entered its phone
/// number (only while no account has claimed it).
fn is_linked_to_person(ctx: &ReducerContext, person_id: u64) -> bool {
    claimed_by_caller(ctx, person_id)
        || (!is_claimed(ctx, person_id)
            && ctx.db.person_link().identity().filter(ctx.sender()).any(|l| l.person_id == person_id))
}

fn link_identity(ctx: &ReducerContext, person_id: u64) {
    if !ctx.db.person_link().identity().filter(ctx.sender()).any(|l| l.person_id == person_id) {
        ctx.db.person_link().insert(PersonLink { id: 0, identity: ctx.sender(), person_id });
    }
}

/// Finds the person with this (normalized) phone, or creates them with `name`.
/// An existing person keeps their name.
fn find_or_create_person(ctx: &ReducerContext, phone: &str, name: &str) -> Result<Person, String> {
    if let Some(p) = ctx.db.person().phone().find(phone.to_string()) {
        return Ok(p);
    }
    let name = clean_text(name, "Name", MAX_NAME, true)?;
    Ok(ctx.db.person().insert(Person { id: 0, phone: phone.to_string(), name, created_at: ctx.timestamp }))
}

fn rename_person(ctx: &ReducerContext, person: Person, name: &str) -> Result<Person, String> {
    let name = clean_text(name, "Name", MAX_NAME, true)?;
    if name == person.name {
        return Ok(person);
    }
    Ok(ctx.db.person().id().update(Person { name, ..person }))
}

fn has_contact(ctx: &ReducerContext, owner: Identity, person_id: u64) -> bool {
    ctx.db.contact().owner().filter(owner).any(|c| c.person_id == person_id)
}

fn ensure_contact(ctx: &ReducerContext, person_id: u64) {
    if !has_contact(ctx, ctx.sender(), person_id) {
        ctx.db.contact().insert(Contact { id: 0, owner: ctx.sender(), person_id, created_at: ctx.timestamp });
    }
}

fn find_guest(ctx: &ReducerContext, event_id: u64, person_id: u64) -> Option<Guest> {
    ctx.db.guest().person_id().filter(person_id).find(|g| g.event_id == event_id)
}

/// The caller may act as this guest: they are linked to the guest's person, or manage the event.
fn require_guest(ctx: &ReducerContext, guest_id: u64) -> Result<(Guest, Event), String> {
    let guest = ctx.db.guest().id().find(guest_id).ok_or("Guest not found")?;
    let event = find_event(ctx, guest.event_id)?;
    if !is_linked_to_person(ctx, guest.person_id) && !can_manage(ctx, &event) {
        return Err("Enter your phone number for this event first".into());
    }
    ensure_not_archived(ctx, &event)?;
    Ok((guest, event))
}

fn insert_invited_guest(ctx: &ReducerContext, event_id: u64, person_id: u64) -> Result<Guest, String> {
    if find_guest(ctx, event_id, person_id).is_some() {
        return Err("That phone number is already on the guest list".into());
    }
    ensure_contact(ctx, person_id);
    Ok(ctx.db.guest().insert(Guest {
        id: 0,
        event_id,
        person_id,
        status: RsvpStatus::Invited,
        adults: 1,
        kids: 0,
        source: GuestSource::Invited,
        created_at: ctx.timestamp,
        responded_at: None,
    }))
}

fn delete_claims_where(ctx: &ReducerContext, event_id: u64, pred: impl Fn(&Claim) -> bool) {
    let ids: Vec<u64> = ctx.db.claim().event_id().filter(event_id).filter(|c| pred(c)).map(|c| c.id).collect();
    for id in ids {
        ctx.db.claim().id().delete(id);
    }
}

fn delete_item(ctx: &ReducerContext, item_id: u64) {
    let ids: Vec<u64> = ctx.db.claim().item_id().filter(item_id).map(|c| c.id).collect();
    for id in ids {
        ctx.db.claim().id().delete(id);
    }
    ctx.db.menu_item().id().delete(item_id);
}

/// Removes a guest from an event. The person, their links and contacts stay.
fn delete_guest(ctx: &ReducerContext, guest: &Guest, reassign_items_to: Identity) {
    delete_claims_where(ctx, guest.event_id, |c| c.claimant == Claimant::Guest(guest.id));
    // Keep custom items the guest added (the food may still be wanted), owned by the host now.
    let items: Vec<MenuItem> = ctx
        .db
        .menu_item()
        .event_id()
        .filter(guest.event_id)
        .filter(|i| i.added_by == AddedBy::Guest(guest.id))
        .collect();
    for item in items {
        ctx.db.menu_item().id().update(MenuItem { added_by: AddedBy::Host(reassign_items_to), ..item });
    }
    ctx.db.guest().id().delete(guest.id);
}

fn new_event_code(ctx: &ReducerContext) -> String {
    loop {
        let code: String = (0..CODE_LEN)
            .map(|_| CODE_ALPHABET[ctx.rng().gen_range(0..CODE_ALPHABET.len())] as char)
            .collect();
        if ctx.db.event().code().find(&code).is_none() {
            return code;
        }
    }
}

struct EventFields {
    title: String,
    description: String,
    location: String,
    time_zone: String,
}

fn validate_event(
    title: &str,
    description: &str,
    location: &str,
    starts_at: Timestamp,
    ends_at: Option<Timestamp>,
    time_zone: &str,
) -> Result<EventFields, String> {
    if let Some(end) = ends_at {
        if end < starts_at {
            return Err("End time must be after the start time".into());
        }
    }
    Ok(EventFields {
        title: clean_text(title, "Title", MAX_TITLE, true)?,
        description: clean_text(description, "Description", MAX_TEXT, false)?,
        location: clean_text(location, "Location", MAX_TEXT, false)?,
        time_zone: clean_text(time_zone, "Time zone", 64, false)?,
    })
}

// ─── Lifecycle ──────────────────────────────────────────────────────────────

#[spacetimedb::reducer(client_connected)]
pub fn client_connected(ctx: &ReducerContext) {
    // Refresh the account of signed-in hosts; anonymous guests are ignored.
    if spacetimeauth_claims(ctx).is_some() {
        if let Ok(acct) = require_login(ctx) {
            ctx.db.user_account().identity().update(UserAccount { last_login_at: ctx.timestamp, ..acct });
        }
    }
}

// ─── Host account ───────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn set_display_name(ctx: &ReducerContext, name: String) -> Result<(), String> {
    let acct = require_login(ctx)?;
    let display_name = clean_text(&name, "Name", MAX_NAME, true)?;
    ctx.db.user_account().identity().update(UserAccount { display_name, ..acct });
    Ok(())
}

/// Links a phone number (person) to the signed-in account. Gives co-host access to events
/// where the owner added that number, and lets the user act as that guest. Not verified by design.
#[spacetimedb::reducer]
pub fn claim_phone(ctx: &ReducerContext, phone: String) -> Result<(), String> {
    let acct = require_login(ctx)?;
    let phone = normalize_phone(&phone)?;
    let person = find_or_create_person(ctx, &phone, &acct.display_name)?;
    let claims = ctx.db.phone_claim();
    if claims.identity().find(acct.identity).is_some() {
        claims.identity().update(PhoneClaim { identity: acct.identity, person_id: person.id });
    } else {
        claims.insert(PhoneClaim { identity: acct.identity, person_id: person.id });
    }
    Ok(())
}

#[spacetimedb::reducer]
pub fn release_phone(ctx: &ReducerContext) -> Result<(), String> {
    let acct = require_login(ctx)?;
    ctx.db.phone_claim().identity().delete(acct.identity);
    Ok(())
}

// ─── Contacts (hosts) ───────────────────────────────────────────────────────

/// Adds a person to the caller's contacts, creating the person if the number is new.
#[spacetimedb::reducer]
pub fn add_contact(ctx: &ReducerContext, name: String, phone: String) -> Result<(), String> {
    require_login(ctx)?;
    let phone = normalize_phone(&phone)?;
    let person = find_or_create_person(ctx, &phone, &name)?;
    if has_contact(ctx, ctx.sender(), person.id) {
        return Err(format!("{} is already in your contacts", person.name));
    }
    ensure_contact(ctx, person.id);
    Ok(())
}

/// Renames a person in the caller's contacts. Names are shared, so this renames them everywhere.
#[spacetimedb::reducer]
pub fn rename_contact(ctx: &ReducerContext, person_id: u64, name: String) -> Result<(), String> {
    require_login(ctx)?;
    if !has_contact(ctx, ctx.sender(), person_id) {
        return Err("That person isn't in your contacts".into());
    }
    let person = ctx.db.person().id().find(person_id).ok_or("Person not found")?;
    rename_person(ctx, person, &name)?;
    Ok(())
}

/// Removes a person from the caller's contacts. Guest lists are unaffected.
#[spacetimedb::reducer]
pub fn remove_contact(ctx: &ReducerContext, person_id: u64) -> Result<(), String> {
    require_login(ctx)?;
    let ids: Vec<u64> = ctx
        .db
        .contact()
        .owner()
        .filter(ctx.sender())
        .filter(|c| c.person_id == person_id)
        .map(|c| c.id)
        .collect();
    for id in ids {
        ctx.db.contact().id().delete(id);
    }
    Ok(())
}

// ─── Events (hosts) ─────────────────────────────────────────────────────────

#[spacetimedb::reducer]
pub fn create_event(
    ctx: &ReducerContext,
    title: String,
    description: String,
    location: String,
    starts_at: Timestamp,
    ends_at: Option<Timestamp>,
    time_zone: String,
    join_mode: JoinMode,
    allow_custom_items: bool,
) -> Result<(), String> {
    require_login(ctx)?;
    let f = validate_event(&title, &description, &location, starts_at, ends_at, &time_zone)?;
    let code = new_event_code(ctx);
    ctx.db.event().insert(Event {
        id: 0,
        code,
        owner: ctx.sender(),
        title: f.title,
        description: f.description,
        location: f.location,
        starts_at,
        ends_at,
        time_zone: f.time_zone,
        join_mode,
        created_at: ctx.timestamp,
        updated_at: ctx.timestamp,
        allow_custom_items,
    });
    Ok(())
}

/// Owner or co-host.
#[spacetimedb::reducer]
pub fn update_event(
    ctx: &ReducerContext,
    event_id: u64,
    title: String,
    description: String,
    location: String,
    starts_at: Timestamp,
    ends_at: Option<Timestamp>,
    time_zone: String,
    join_mode: JoinMode,
    allow_custom_items: bool,
) -> Result<(), String> {
    let event = require_manager(ctx, event_id)?;
    let f = validate_event(&title, &description, &location, starts_at, ends_at, &time_zone)?;
    ctx.db.event().id().update(Event {
        title: f.title,
        description: f.description,
        location: f.location,
        starts_at,
        ends_at,
        time_zone: f.time_zone,
        join_mode,
        allow_custom_items,
        updated_at: ctx.timestamp,
        ..event
    });
    Ok(())
}

/// Owner only. Deletes the event and everything in it (people and contacts stay).
#[spacetimedb::reducer]
pub fn delete_event(ctx: &ReducerContext, event_id: u64) -> Result<(), String> {
    let event = require_owner(ctx, event_id)?;
    let guests: Vec<Guest> = ctx.db.guest().event_id().filter(event.id).collect();
    for g in &guests {
        delete_guest(ctx, g, event.owner);
    }
    let items: Vec<u64> = ctx.db.menu_item().event_id().filter(event.id).map(|i| i.id).collect();
    for id in items {
        delete_item(ctx, id);
    }
    let cohosts: Vec<u64> = ctx.db.cohost().event_id().filter(event.id).map(|c| c.id).collect();
    for id in cohosts {
        ctx.db.cohost().id().delete(id);
    }
    ctx.db.event().id().delete(event.id);
    Ok(())
}

/// Owner only. `contact` is an email address or a US phone number.
#[spacetimedb::reducer]
pub fn add_cohost(ctx: &ReducerContext, event_id: u64, contact: String) -> Result<(), String> {
    let event = require_owner(ctx, event_id)?;
    ensure_not_archived(ctx, &event)?;
    let (kind, contact) = if contact.contains('@') {
        (ContactKind::Email, normalize_email(&contact)?)
    } else {
        (ContactKind::Phone, normalize_phone(&contact)?)
    };
    if ctx.db.cohost().contact().filter(&contact).any(|c| c.event_id == event.id) {
        return Err("That co-host was already added".into());
    }
    ctx.db.cohost().insert(Cohost { id: 0, event_id: event.id, kind, contact, created_at: ctx.timestamp });
    Ok(())
}

/// Owner only.
#[spacetimedb::reducer]
pub fn remove_cohost(ctx: &ReducerContext, cohost_id: u64) -> Result<(), String> {
    let cohost = ctx.db.cohost().id().find(cohost_id).ok_or("Co-host not found")?;
    let event = require_owner(ctx, cohost.event_id)?;
    ensure_not_archived(ctx, &event)?;
    ctx.db.cohost().id().delete(cohost_id);
    Ok(())
}

// ─── Guest list (hosts) ─────────────────────────────────────────────────────

/// Invite by name and phone. Reuses the person if the number is known (keeping their
/// name) and adds them to the caller's contacts.
#[spacetimedb::reducer]
pub fn invite_guest(ctx: &ReducerContext, event_id: u64, name: String, phone: String) -> Result<(), String> {
    let event = require_manager(ctx, event_id)?;
    let phone = normalize_phone(&phone)?;
    let person = find_or_create_person(ctx, &phone, &name)?;
    insert_invited_guest(ctx, event.id, person.id)?;
    Ok(())
}

/// Invite several people from the caller's contacts. People already on the list are skipped.
#[spacetimedb::reducer]
pub fn invite_contacts(ctx: &ReducerContext, event_id: u64, person_ids: Vec<u64>) -> Result<(), String> {
    let event = require_manager(ctx, event_id)?;
    if person_ids.len() > MAX_BATCH {
        return Err(format!("Invite at most {MAX_BATCH} people at a time"));
    }
    for pid in person_ids {
        if !has_contact(ctx, ctx.sender(), pid) {
            return Err("You can only invite people from your contacts".into());
        }
        if find_guest(ctx, event.id, pid).is_none() {
            insert_invited_guest(ctx, event.id, pid)?;
        }
    }
    Ok(())
}

/// Hosts edit a guest's name and phone. The name is shared, so it changes everywhere.
/// A new phone number points the guest at that number's person instead of changing the
/// shared number, which other events and contact lists may use.
#[spacetimedb::reducer]
pub fn update_guest(ctx: &ReducerContext, guest_id: u64, name: String, phone: String) -> Result<(), String> {
    let guest = ctx.db.guest().id().find(guest_id).ok_or("Guest not found")?;
    require_manager(ctx, guest.event_id)?;
    let phone = normalize_phone(&phone)?;
    let current = ctx.db.person().id().find(guest.person_id).ok_or("Person not found")?;
    let person = if phone == current.phone {
        current
    } else {
        let target = find_or_create_person(ctx, &phone, &name)?;
        if find_guest(ctx, guest.event_id, target.id).is_some() {
            return Err("That phone number is already on the guest list".into());
        }
        ctx.db.guest().id().update(Guest { person_id: target.id, ..guest });
        ensure_contact(ctx, target.id);
        target
    };
    rename_person(ctx, person, &name)?;
    Ok(())
}

/// Hosts remove any guest, invited or self-joined. Their claims are released.
#[spacetimedb::reducer]
pub fn remove_guest(ctx: &ReducerContext, guest_id: u64) -> Result<(), String> {
    let guest = ctx.db.guest().id().find(guest_id).ok_or("Guest not found")?;
    require_manager(ctx, guest.event_id)?;
    delete_guest(ctx, &guest, ctx.sender());
    Ok(())
}

// ─── Guests (no login) ──────────────────────────────────────────────────────

/// A guest opens the event link and enters their phone number. Links this connection to
/// that person; fails if the number is not on this event's guest list.
#[spacetimedb::reducer]
pub fn enter_event(ctx: &ReducerContext, code: String, phone: String) -> Result<(), String> {
    let event = find_event_by_code(ctx, &code)?;
    let phone = normalize_phone(&phone)?;
    let not_listed = match event.join_mode {
        JoinMode::Open => "That number isn't on the guest list yet. Join the event to add yourself.",
        JoinMode::InviteOnly => "That number isn't on the guest list. Ask the host for an invite.",
    };
    let person = ctx.db.person().phone().find(phone).ok_or(not_listed)?;
    find_guest(ctx, event.id, person.id).ok_or(not_listed)?;
    ensure_may_act_as(ctx, person.id)?;
    link_identity(ctx, person.id);
    Ok(())
}

/// Link this connection to the person with this phone number, if any. Powers the guest
/// dashboard (every event they're in). Succeeds even if the number is unknown.
#[spacetimedb::reducer]
pub fn enter_phone(ctx: &ReducerContext, phone: String) -> Result<(), String> {
    let phone = normalize_phone(&phone)?;
    if let Some(person) = ctx.db.person().phone().find(phone) {
        ensure_may_act_as(ctx, person.id)?;
        link_identity(ctx, person.id);
    }
    Ok(())
}

/// Forget every person linked to this connection ("not you?").
#[spacetimedb::reducer]
pub fn forget_phone(ctx: &ReducerContext) -> Result<(), String> {
    let ids: Vec<u64> = ctx.db.person_link().identity().filter(ctx.sender()).map(|l| l.id).collect();
    for id in ids {
        ctx.db.person_link().id().delete(id);
    }
    Ok(())
}

/// Self-join an open event. Initial status must be Going or Maybe. A known number keeps
/// its existing name.
#[spacetimedb::reducer]
pub fn join_event(
    ctx: &ReducerContext,
    code: String,
    name: String,
    phone: String,
    status: RsvpStatus,
    adults: u32,
    kids: u32,
) -> Result<(), String> {
    let event = find_event_by_code(ctx, &code)?;
    ensure_not_archived(ctx, &event)?;
    if event.join_mode != JoinMode::Open {
        return Err("This event is invite only".into());
    }
    if !matches!(status, RsvpStatus::Going | RsvpStatus::Maybe) {
        return Err("Choose Going or Maybe to join".into());
    }
    check_headcount(status, adults, kids)?;
    let phone = normalize_phone(&phone)?;
    let person = find_or_create_person(ctx, &phone, &name)?;
    ensure_may_act_as(ctx, person.id)?;
    if find_guest(ctx, event.id, person.id).is_some() {
        return Err("That phone number is already on the guest list. Enter it to continue.".into());
    }
    ctx.db.guest().insert(Guest {
        id: 0,
        event_id: event.id,
        person_id: person.id,
        status,
        adults,
        kids,
        source: GuestSource::SelfJoined,
        created_at: ctx.timestamp,
        responded_at: Some(ctx.timestamp),
    });
    link_identity(ctx, person.id);
    Ok(())
}

/// A guest (or host) changes the guest's shared name.
#[spacetimedb::reducer]
pub fn set_guest_name(ctx: &ReducerContext, guest_id: u64, name: String) -> Result<(), String> {
    let (guest, _) = require_guest(ctx, guest_id)?;
    let person = ctx.db.person().id().find(guest.person_id).ok_or("Person not found")?;
    rename_person(ctx, person, &name)?;
    Ok(())
}

/// Set status and headcount (adults include the guest). Declining releases the guest's claims.
/// Only hosts may set a guest back to Invited.
#[spacetimedb::reducer]
pub fn rsvp(ctx: &ReducerContext, guest_id: u64, status: RsvpStatus, adults: u32, kids: u32) -> Result<(), String> {
    let (guest, event) = require_guest(ctx, guest_id)?;
    if status == RsvpStatus::Invited && !can_manage(ctx, &event) {
        return Err("Choose Going, Maybe or Declined".into());
    }
    check_headcount(status, adults, kids)?;
    if status == RsvpStatus::Declined {
        delete_claims_where(ctx, event.id, |c| c.claimant == Claimant::Guest(guest.id));
    }
    ctx.db.guest().id().update(Guest { status, adults, kids, responded_at: Some(ctx.timestamp), ..guest });
    Ok(())
}

// ─── Menu ───────────────────────────────────────────────────────────────────

/// Resolve who is acting: a guest (`as_guest` = Some) or a host (None).
fn resolve_claimant(ctx: &ReducerContext, event: &Event, as_guest: Option<u64>) -> Result<Claimant, String> {
    match as_guest {
        Some(gid) => {
            let (guest, _) = require_guest(ctx, gid)?;
            if guest.event_id != event.id {
                return Err("Guest is not part of this event".into());
            }
            if guest.status == RsvpStatus::Declined {
                return Err("Change your RSVP from Declined to claim items".into());
            }
            Ok(Claimant::Guest(gid))
        }
        None => {
            require_manager(ctx, event.id)?;
            Ok(Claimant::Host(ctx.sender()))
        }
    }
}

/// Hosts may edit/delete any item; a guest may edit/delete custom items they added.
fn require_item_editor(ctx: &ReducerContext, item: &MenuItem, as_guest: Option<u64>) -> Result<(), String> {
    match as_guest {
        Some(gid) => {
            require_guest(ctx, gid)?;
            if item.added_by != AddedBy::Guest(gid) {
                return Err("You can only change items you added".into());
            }
            Ok(())
        }
        None => require_manager(ctx, item.event_id).map(|_| ()),
    }
}

fn claimed_total(ctx: &ReducerContext, item_id: u64) -> u32 {
    ctx.db.claim().item_id().filter(item_id).map(|c| c.quantity).sum()
}

#[spacetimedb::reducer]
pub fn add_menu_item(
    ctx: &ReducerContext,
    event_id: u64,
    name: String,
    category: MenuCategory,
    quantity: u32,
) -> Result<(), String> {
    require_manager(ctx, event_id)?;
    let name = clean_text(&name, "Item name", MAX_NAME, true)?;
    check_quantity(quantity)?;
    ctx.db.menu_item().insert(MenuItem {
        id: 0,
        event_id,
        name,
        category,
        quantity,
        added_by: AddedBy::Host(ctx.sender()),
        created_at: ctx.timestamp,
    });
    Ok(())
}

/// A guest adds an item that isn't on the menu; it starts fully claimed by them.
#[spacetimedb::reducer]
pub fn add_custom_item(
    ctx: &ReducerContext,
    guest_id: u64,
    name: String,
    category: MenuCategory,
    quantity: u32,
) -> Result<(), String> {
    let (guest, event) = require_guest(ctx, guest_id)?;
    if !event.allow_custom_items && !can_manage(ctx, &event) {
        return Err("The host isn't accepting new items for this event".into());
    }
    let claimant = resolve_claimant(ctx, &event, Some(guest.id))?;
    let name = clean_text(&name, "Item name", MAX_NAME, true)?;
    check_quantity(quantity)?;
    let item = ctx.db.menu_item().insert(MenuItem {
        id: 0,
        event_id: event.id,
        name,
        category,
        quantity,
        added_by: AddedBy::Guest(guest.id),
        created_at: ctx.timestamp,
    });
    ctx.db.claim().insert(Claim {
        id: 0,
        item_id: item.id,
        event_id: event.id,
        claimant,
        quantity,
        created_at: ctx.timestamp,
    });
    Ok(())
}

/// Quantity cannot drop below what is already claimed.
#[spacetimedb::reducer]
pub fn update_menu_item(
    ctx: &ReducerContext,
    item_id: u64,
    name: String,
    category: MenuCategory,
    quantity: u32,
    as_guest: Option<u64>,
) -> Result<(), String> {
    let item = ctx.db.menu_item().id().find(item_id).ok_or("Item not found")?;
    require_item_editor(ctx, &item, as_guest)?;
    let name = clean_text(&name, "Item name", MAX_NAME, true)?;
    check_quantity(quantity)?;
    let claimed = claimed_total(ctx, item.id);
    if quantity < claimed {
        return Err(format!("{claimed} already claimed; unclaim some before lowering the quantity"));
    }
    ctx.db.menu_item().id().update(MenuItem { name, category, quantity, ..item });
    Ok(())
}

#[spacetimedb::reducer]
pub fn delete_menu_item(ctx: &ReducerContext, item_id: u64, as_guest: Option<u64>) -> Result<(), String> {
    let item = ctx.db.menu_item().id().find(item_id).ok_or("Item not found")?;
    require_item_editor(ctx, &item, as_guest)?;
    delete_item(ctx, item.id);
    Ok(())
}

/// Set how many of an item the caller is bringing. 0 unclaims.
/// `as_guest` = Some(guest_id) for guests, None for a host claiming as themself.
#[spacetimedb::reducer]
pub fn set_claim(ctx: &ReducerContext, item_id: u64, quantity: u32, as_guest: Option<u64>) -> Result<(), String> {
    let item = ctx.db.menu_item().id().find(item_id).ok_or("Item not found")?;
    let event = find_event(ctx, item.event_id)?;
    let claimant = resolve_claimant(ctx, &event, as_guest)?;
    let claims: Vec<Claim> = ctx.db.claim().item_id().filter(item.id).collect();
    let existing = claims.iter().find(|c| c.claimant == claimant).cloned();
    let others: u32 = claims.iter().filter(|c| c.claimant != claimant).map(|c| c.quantity).sum();
    if others + quantity > item.quantity {
        return Err(format!("Only {} left to claim", item.quantity.saturating_sub(others)));
    }
    match (existing, quantity) {
        (Some(c), 0) => {
            ctx.db.claim().id().delete(c.id);
        }
        (Some(c), q) => {
            ctx.db.claim().id().update(Claim { quantity: q, ..c });
        }
        (None, 0) => {}
        (None, q) => {
            ctx.db.claim().insert(Claim {
                id: 0,
                item_id: item.id,
                event_id: event.id,
                claimant,
                quantity: q,
                created_at: ctx.timestamp,
            });
        }
    }
    Ok(())
}

/// Hosts can remove anyone's claim (guests unclaim their own with `set_claim(.., 0, ..)`).
#[spacetimedb::reducer]
pub fn remove_claim(ctx: &ReducerContext, claim_id: u64) -> Result<(), String> {
    let claim = ctx.db.claim().id().find(claim_id).ok_or("Claim not found")?;
    require_manager(ctx, claim.event_id)?;
    ctx.db.claim().id().delete(claim_id);
    Ok(())
}

// ─── View helpers ───────────────────────────────────────────────────────────

fn event_for_code(ctx: &AnonymousViewContext, code: &str) -> Option<Event> {
    ctx.db.event().code().find(code.trim().to_lowercase())
}

fn host_name(db: &LocalReadOnly, identity: Identity) -> String {
    db.user_account().identity().find(identity).map(|a| a.display_name).unwrap_or_else(|| "Host".into())
}

fn person_name(db: &LocalReadOnly, person_id: u64) -> String {
    db.person().id().find(person_id).map(|p| p.name).unwrap_or_default()
}

fn public_event(db: &LocalReadOnly, e: Event) -> PublicEvent {
    PublicEvent {
        host_name: host_name(db, e.owner),
        id: e.id,
        code: e.code,
        title: e.title,
        description: e.description,
        location: e.location,
        starts_at: e.starts_at,
        ends_at: e.ends_at,
        time_zone: e.time_zone,
        join_mode: e.join_mode,
        allow_custom_items: e.allow_custom_items,
    }
}

fn guest_detail(db: &LocalReadOnly, g: Guest) -> GuestDetail {
    let (name, phone) = db.person().id().find(g.person_id).map(|p| (p.name, p.phone)).unwrap_or_default();
    GuestDetail {
        id: g.id,
        event_id: g.event_id,
        person_id: g.person_id,
        name,
        phone,
        status: g.status,
        adults: g.adults,
        kids: g.kids,
        source: g.source,
        responded_at: g.responded_at,
    }
}

/// People this caller acts as: their claimed phone, plus entered phone numbers that no
/// account has claimed (same rule as `is_linked_to_person`).
fn my_person_ids(ctx: &ViewContext) -> Vec<u64> {
    let mut ids: Vec<u64> = ctx
        .db
        .person_link()
        .identity()
        .filter(ctx.sender())
        .map(|l| l.person_id)
        .filter(|pid| ctx.db.phone_claim().person_id().filter(*pid).next().is_none())
        .collect();
    if let Some(c) = ctx.db.phone_claim().identity().find(ctx.sender()) {
        ids.push(c.person_id);
    }
    ids.sort_unstable();
    ids.dedup();
    ids
}

// ─── Views: anyone with the share code ──────────────────────────────────────

#[spacetimedb::view(accessor = event_details, public)]
fn event_details(ctx: &AnonymousViewContext, code: String) -> Option<PublicEvent> {
    event_for_code(ctx, &code).map(|e| public_event(&ctx.db, e))
}

#[spacetimedb::view(accessor = event_hosts, public)]
fn event_hosts(ctx: &AnonymousViewContext, code: String) -> Vec<PublicHost> {
    let Some(e) = event_for_code(ctx, &code) else { return vec![] };
    let mut hosts = vec![PublicHost { event_id: e.id, identity: e.owner, name: host_name(&ctx.db, e.owner), is_owner: true }];
    for c in ctx.db.cohost().event_id().filter(e.id) {
        let identities: Vec<Identity> = match c.kind {
            ContactKind::Email => ctx.db.user_account().email().filter(&c.contact).map(|a| a.identity).collect(),
            ContactKind::Phone => match ctx.db.person().phone().find(c.contact.clone()) {
                Some(p) => ctx.db.phone_claim().person_id().filter(p.id).map(|pc| pc.identity).collect(),
                None => vec![],
            },
        };
        for identity in identities {
            if hosts.iter().any(|h| h.identity == identity) {
                continue;
            }
            if let Some(a) = ctx.db.user_account().identity().find(identity) {
                hosts.push(PublicHost { event_id: e.id, identity, name: a.display_name, is_owner: false });
            }
        }
    }
    hosts
}

#[spacetimedb::view(accessor = event_guests, public)]
fn event_guests(ctx: &AnonymousViewContext, code: String) -> Vec<PublicGuest> {
    let Some(e) = event_for_code(ctx, &code) else { return vec![] };
    ctx.db
        .guest()
        .event_id()
        .filter(e.id)
        .map(|g| PublicGuest {
            name: person_name(&ctx.db, g.person_id),
            id: g.id,
            event_id: g.event_id,
            person_id: g.person_id,
            status: g.status,
            adults: g.adults,
            kids: g.kids,
            source: g.source,
        })
        .collect()
}

#[spacetimedb::view(accessor = event_menu, public)]
fn event_menu(ctx: &AnonymousViewContext, code: String) -> Vec<MenuItem> {
    let Some(e) = event_for_code(ctx, &code) else { return vec![] };
    ctx.db.menu_item().event_id().filter(e.id).collect()
}

#[spacetimedb::view(accessor = event_claims, public)]
fn event_claims(ctx: &AnonymousViewContext, code: String) -> Vec<PublicClaim> {
    let Some(e) = event_for_code(ctx, &code) else { return vec![] };
    ctx.db
        .claim()
        .event_id()
        .filter(e.id)
        .map(|c| PublicClaim {
            claimant_name: match c.claimant {
                Claimant::Host(id) => host_name(&ctx.db, id),
                Claimant::Guest(gid) => {
                    ctx.db.guest().id().find(gid).map(|g| person_name(&ctx.db, g.person_id)).unwrap_or_default()
                }
            },
            id: c.id,
            item_id: c.item_id,
            event_id: c.event_id,
            claimant: c.claimant,
            quantity: c.quantity,
        })
        .collect()
}

// ─── Views: per caller ──────────────────────────────────────────────────────

#[spacetimedb::view(accessor = my_account, public)]
fn my_account(ctx: &ViewContext) -> Option<MyAccount> {
    let a = ctx.db.user_account().identity().find(ctx.sender())?;
    Some(MyAccount { phone: claimed_phone(&ctx.db, a.identity), identity: a.identity, display_name: a.display_name, email: a.email })
}

/// Guest entries for the people this caller acts as (includes their own phone).
#[spacetimedb::view(accessor = my_guest_entries, public)]
fn my_guest_entries(ctx: &ViewContext) -> Vec<GuestDetail> {
    my_person_ids(ctx)
        .into_iter()
        .flat_map(|pid| ctx.db.guest().person_id().filter(pid).collect::<Vec<_>>())
        .map(|g| guest_detail(&ctx.db, g))
        .collect()
}

/// Events this caller is a guest in. Guest dashboard.
#[spacetimedb::view(accessor = my_guest_events, public)]
fn my_guest_events(ctx: &ViewContext) -> Vec<PublicEvent> {
    let mut events: Vec<PublicEvent> = Vec::new();
    for pid in my_person_ids(ctx) {
        for g in ctx.db.guest().person_id().filter(pid) {
            if events.iter().any(|e| e.id == g.event_id) {
                continue;
            }
            if let Some(e) = ctx.db.event().id().find(g.event_id) {
                events.push(public_event(&ctx.db, e));
            }
        }
    }
    events
}

/// The caller's contact list.
#[spacetimedb::view(accessor = my_contacts, public)]
fn my_contacts(ctx: &ViewContext) -> Vec<ContactDetail> {
    ctx.db
        .contact()
        .owner()
        .filter(ctx.sender())
        .filter_map(|c| {
            ctx.db.person().id().find(c.person_id).map(|p| ContactDetail { id: c.id, person_id: p.id, name: p.name, phone: p.phone })
        })
        .collect()
}

fn managed_event_list(ctx: &ViewContext) -> Vec<Event> {
    let Some(acct) = ctx.db.user_account().identity().find(ctx.sender()) else { return vec![] };
    let phone = claimed_phone(&ctx.db, acct.identity);
    let mut events: Vec<Event> = ctx.db.event().owner().filter(acct.identity).collect();
    for contact in [&acct.email, &phone] {
        if contact.is_empty() {
            continue;
        }
        for c in ctx.db.cohost().contact().filter(contact) {
            if !events.iter().any(|e| e.id == c.event_id) {
                if let Some(e) = ctx.db.event().id().find(c.event_id) {
                    events.push(e);
                }
            }
        }
    }
    events
}

/// Events the caller owns or co-hosts. Compare `owner` with your identity to tell them apart.
#[spacetimedb::view(accessor = managed_events, public)]
fn managed_events(ctx: &ViewContext) -> Vec<Event> {
    managed_event_list(ctx)
}

/// Guests with names and phone numbers for events the caller manages.
#[spacetimedb::view(accessor = managed_guests, public)]
fn managed_guests(ctx: &ViewContext) -> Vec<GuestDetail> {
    managed_event_list(ctx)
        .into_iter()
        .flat_map(|e| ctx.db.guest().event_id().filter(e.id).collect::<Vec<_>>())
        .map(|g| guest_detail(&ctx.db, g))
        .collect()
}

#[spacetimedb::view(accessor = managed_cohosts, public)]
fn managed_cohosts(ctx: &ViewContext) -> Vec<CohostDetail> {
    managed_event_list(ctx)
        .into_iter()
        .flat_map(|e| ctx.db.cohost().event_id().filter(e.id))
        .map(|c| {
            let linked = match c.kind {
                ContactKind::Email => ctx.db.user_account().email().filter(&c.contact).next().is_some(),
                ContactKind::Phone => ctx
                    .db
                    .person()
                    .phone()
                    .find(&c.contact)
                    .is_some_and(|p| ctx.db.phone_claim().person_id().filter(p.id).next().is_some()),
            };
            CohostDetail { id: c.id, event_id: c.event_id, kind: c.kind, contact: c.contact, linked }
        })
        .collect()
}

#[cfg(test)]
mod tests;
