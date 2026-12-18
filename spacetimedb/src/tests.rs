use super::*;
use spacetimedb::test_utils::{TestAuth, TestContext};
use spacetimedb::ConnectionId;

fn host(sub: &str, email: &str) -> TestAuth {
    let payload = serde_json::json!({
        "iss": SPACETIMEAUTH_ISSUER, "sub": sub, "aud": ["client"], "email": email, "name": sub,
    });
    TestAuth::from_jwt_payload(payload.to_string(), ConnectionId::from_u128(1)).unwrap()
}

/// An anonymous (not SpacetimeAuth) connection, like a guest's browser.
fn anon(sub: &str) -> TestAuth {
    let payload = serde_json::json!({ "iss": "localhost", "sub": sub });
    TestAuth::from_jwt_payload(payload.to_string(), ConnectionId::from_u128(2)).unwrap()
}

fn call(tc: &TestContext, auth: TestAuth, f: impl FnOnce(&ReducerContext) -> Result<(), String>) -> Result<(), String> {
    tc.with_reducer_tx(auth, f)
}

/// Creates an event owned by "owner" and returns it.
fn setup(tc: &TestContext, join_mode: JoinMode) -> Event {
    call(tc, host("owner", "owner@example.com"), |ctx| {
        create_event(ctx, "Party".into(), "".into(), "".into(), ctx.timestamp, None, "America/Chicago".into(), join_mode, true)
    })
    .unwrap();
    managed_events(&tc.view_context(host("owner", "owner@example.com"))).pop().unwrap()
}

fn invite(tc: &TestContext, event: &Event, name: &str, phone: &str) -> u64 {
    call(tc, host("owner", "owner@example.com"), |ctx| invite_guest(ctx, event.id, name.into(), phone.into())).unwrap();
    let want = normalize_phone(phone).unwrap();
    managed_guests(&tc.view_context(host("owner", "owner@example.com")))
        .into_iter()
        .find(|g| g.phone == want)
        .unwrap()
        .id
}

#[test]
fn phone_normalization() {
    assert_eq!(normalize_phone("(555) 234-5678").unwrap(), "+15552345678");
    assert_eq!(normalize_phone("1-555-234-5678").unwrap(), "+15552345678");
    assert!(normalize_phone("555-1234").is_err());
    assert!(normalize_phone("055-234-5678").is_err());
    assert!(normalize_phone("+44 20 7946 0958").is_err());
}

#[test]
fn anonymous_users_cannot_create_events() {
    let tc = TestContext::new().unwrap();
    let r = call(&tc, anon("guest"), |ctx| {
        create_event(ctx, "x".into(), "".into(), "".into(), ctx.timestamp, None, "".into(), JoinMode::Open, true)
    });
    assert!(r.is_err());
}

#[test]
fn guest_enters_phone_and_rsvps_with_headcount() {
    let tc = TestContext::new().unwrap();
    let event = setup(&tc, JoinMode::InviteOnly);
    let gid = invite(&tc, &event, "Ann", "555-234-5678");

    // Not linked yet.
    assert!(call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 1, 0)).is_err());
    // Unknown phone on invite-only event.
    assert!(call(&tc, anon("a"), |ctx| enter_event(ctx, event.code.clone(), "555-999-0000".into())).is_err());

    call(&tc, anon("a"), |ctx| enter_event(ctx, event.code.to_uppercase(), "5552345678".into())).unwrap();
    assert_eq!(my_guest_entries(&tc.view_context(anon("a"))).len(), 1);

    assert!(call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 0, 0)).is_err());
    assert!(call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Invited, 1, 0)).is_err());
    call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Maybe, 0, 2)).unwrap();
    call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Declined, 0, 0)).unwrap();

    let guests = event_guests(&tc.anonymous_view_context(), event.code.clone());
    assert_eq!(guests.len(), 1);
    assert_eq!(guests[0].status, RsvpStatus::Declined);
}

#[test]
fn self_join_rules() {
    let tc = TestContext::new().unwrap();
    let closed = setup(&tc, JoinMode::InviteOnly);
    assert!(call(&tc, anon("b"), |ctx| {
        join_event(ctx, closed.code.clone(), "Bo".into(), "555-234-0001".into(), RsvpStatus::Going, 1, 0)
    })
    .is_err());

    let open = setup(&tc, JoinMode::Open);
    assert!(call(&tc, anon("b"), |ctx| {
        join_event(ctx, open.code.clone(), "Bo".into(), "555-234-0001".into(), RsvpStatus::Declined, 1, 0)
    })
    .is_err());
    call(&tc, anon("b"), |ctx| {
        join_event(ctx, open.code.clone(), "Bo".into(), "555-234-0001".into(), RsvpStatus::Going, 2, 1)
    })
    .unwrap();
    // Same phone again is rejected.
    assert!(call(&tc, anon("c"), |ctx| {
        join_event(ctx, open.code.clone(), "Bo2".into(), "(555) 234-0001".into(), RsvpStatus::Maybe, 1, 0)
    })
    .is_err());
    let me = my_guest_entries(&tc.view_context(anon("b")));
    assert_eq!(me[0].source, GuestSource::SelfJoined);
    // Host can remove a self-joined guest.
    call(&tc, host("owner", "owner@example.com"), |ctx| remove_guest(ctx, me[0].id)).unwrap();
    assert!(my_guest_entries(&tc.view_context(anon("b"))).is_empty());
}

#[test]
fn claims_respect_quantity_and_declining_releases_them() {
    let tc = TestContext::new().unwrap();
    let event = setup(&tc, JoinMode::InviteOnly);
    let ann = invite(&tc, &event, "Ann", "555-234-5678");
    let bob = invite(&tc, &event, "Bob", "555-234-5679");
    call(&tc, anon("a"), |ctx| enter_event(ctx, event.code.clone(), "5552345678".into())).unwrap();
    call(&tc, anon("b"), |ctx| enter_event(ctx, event.code.clone(), "5552345679".into())).unwrap();

    call(&tc, host("owner", "owner@example.com"), |ctx| {
        add_menu_item(ctx, event.id, "Ice".into(), MenuCategory::Drinks, 2)
    })
    .unwrap();
    let ice = event_menu(&tc.anonymous_view_context(), event.code.clone())[0].id;

    call(&tc, anon("a"), |ctx| set_claim(ctx, ice, 1, Some(ann))).unwrap();
    call(&tc, anon("b"), |ctx| set_claim(ctx, ice, 1, Some(bob))).unwrap();
    assert!(call(&tc, anon("b"), |ctx| set_claim(ctx, ice, 2, Some(bob))).is_err());
    // Ann can't act as Bob.
    assert!(call(&tc, anon("a"), |ctx| set_claim(ctx, ice, 0, Some(bob))).is_err());
    // Host can't drop quantity below claims, and can claim too once there's room.
    assert!(call(&tc, host("owner", "owner@example.com"), |ctx| {
        update_menu_item(ctx, ice, "Ice".into(), MenuCategory::Drinks, 1, None)
    })
    .is_err());

    call(&tc, anon("a"), |ctx| rsvp(ctx, ann, RsvpStatus::Declined, 1, 0)).unwrap();
    call(&tc, host("owner", "owner@example.com"), |ctx| set_claim(ctx, ice, 1, None)).unwrap();
    assert!(call(&tc, anon("a"), |ctx| set_claim(ctx, ice, 1, Some(ann))).is_err());

    let claims = event_claims(&tc.anonymous_view_context(), event.code.clone());
    let mut names: Vec<_> = claims.iter().map(|c| c.claimant_name.clone()).collect();
    names.sort();
    assert_eq!(names, vec!["Bob", "owner"]);
}

#[test]
fn custom_items_editable_by_creator_and_hosts_only() {
    let tc = TestContext::new().unwrap();
    let event = setup(&tc, JoinMode::InviteOnly);
    let ann = invite(&tc, &event, "Ann", "555-234-5678");
    let bob = invite(&tc, &event, "Bob", "555-234-5679");
    call(&tc, anon("a"), |ctx| enter_event(ctx, event.code.clone(), "5552345678".into())).unwrap();
    call(&tc, anon("b"), |ctx| enter_event(ctx, event.code.clone(), "5552345679".into())).unwrap();

    call(&tc, anon("a"), |ctx| add_custom_item(ctx, ann, "Chips".into(), MenuCategory::Sides, 2)).unwrap();
    let chips = event_menu(&tc.anonymous_view_context(), event.code.clone())[0].id;
    assert_eq!(event_claims(&tc.anonymous_view_context(), event.code.clone())[0].quantity, 2);

    assert!(call(&tc, anon("b"), |ctx| delete_menu_item(ctx, chips, Some(bob))).is_err());
    call(&tc, anon("a"), |ctx| set_claim(ctx, chips, 1, Some(ann))).unwrap();
    call(&tc, anon("b"), |ctx| set_claim(ctx, chips, 1, Some(bob))).unwrap();
    call(&tc, anon("a"), |ctx| update_menu_item(ctx, chips, "Salsa".into(), MenuCategory::Sides, 3, Some(ann)))
        .unwrap();
    call(&tc, host("owner", "owner@example.com"), |ctx| delete_menu_item(ctx, chips, None)).unwrap();
    assert!(event_menu(&tc.anonymous_view_context(), event.code.clone()).is_empty());
    assert!(event_claims(&tc.anonymous_view_context(), event.code.clone()).is_empty());
}

#[test]
fn cohosts_by_email_and_claimed_phone() {
    let tc = TestContext::new().unwrap();
    let event = setup(&tc, JoinMode::InviteOnly);
    let co_email = host("co1", "Co@Example.com");
    let co_phone = host("co2", "other@example.com");
    let edit = |ctx: &ReducerContext| {
        update_event(ctx, event.id, "New".into(), "".into(), "".into(), ctx.timestamp, None, "".into(), JoinMode::Open, true)
    };

    assert!(call(&tc, host("co1", "co@example.com"), edit).is_err());
    call(&tc, host("owner", "owner@example.com"), |ctx| add_cohost(ctx, event.id, "co@example.com".into())).unwrap();
    call(&tc, host("owner", "owner@example.com"), |ctx| add_cohost(ctx, event.id, "555-234-7777".into())).unwrap();
    // Co-hosts can't add co-hosts.
    assert!(call(&tc, host("co1", "co@example.com"), |ctx| add_cohost(ctx, event.id, "x@example.com".into())).is_err());

    call(&tc, co_email, edit).unwrap();

    assert!(call(&tc, host("co2", "other@example.com"), edit).is_err());
    call(&tc, co_phone, |ctx| claim_phone(ctx, "5552347777".into())).unwrap();
    call(&tc, host("co2", "other@example.com"), edit).unwrap();
    assert_eq!(managed_events(&tc.view_context(host("co2", "other@example.com"))).len(), 1);

    // Co-hosts can't delete; the owner can.
    assert!(call(&tc, host("co2", "other@example.com"), |ctx| delete_event(ctx, event.id)).is_err());
    call(&tc, host("owner", "owner@example.com"), |ctx| delete_event(ctx, event.id)).unwrap();
    assert!(managed_events(&tc.view_context(host("owner", "owner@example.com"))).is_empty());
}

#[test]
fn audience_is_enforced_when_configured() {
    let tc = TestContext::new().unwrap();
    tc.set_env("SPACETIMEAUTH_CLIENT_ID", "other-client").unwrap();
    let r = call(&tc, host("owner", "owner@example.com"), |ctx| {
        create_event(ctx, "x".into(), "".into(), "".into(), ctx.timestamp, None, "".into(), JoinMode::Open, true)
    });
    assert!(r.is_err());
}

#[test]
fn archived_events_are_read_only_except_owner_delete() {
    let tc = TestContext::new().unwrap();
    let eight_days = 8 * 24 * 60 * 60 * 1_000_000i64;
    call(&tc, host("owner", "owner@example.com"), |ctx| {
        let start = Timestamp::from_micros_since_unix_epoch(ctx.timestamp.to_micros_since_unix_epoch() - eight_days);
        create_event(ctx, "Old".into(), "".into(), "".into(), start, None, "".into(), JoinMode::Open, true)
    })
    .unwrap();
    let event = managed_events(&tc.view_context(host("owner", "owner@example.com"))).pop().unwrap();
    assert!(call(&tc, host("owner", "owner@example.com"), |ctx| invite_guest(ctx, event.id, "A".into(), "5552345678".into())).is_err());
    assert!(call(&tc, anon("b"), |ctx| {
        join_event(ctx, event.code.clone(), "Bo".into(), "555-234-0001".into(), RsvpStatus::Going, 1, 0)
    })
    .is_err());
    assert!(call(&tc, host("owner", "owner@example.com"), |ctx| add_cohost(ctx, event.id, "x@example.com".into())).is_err());
    call(&tc, host("owner", "owner@example.com"), |ctx| delete_event(ctx, event.id)).unwrap();
}

#[test]
fn custom_items_can_be_disabled() {
    let tc = TestContext::new().unwrap();
    let event = setup(&tc, JoinMode::InviteOnly);
    let ann = invite(&tc, &event, "Ann", "555-234-5678");
    call(&tc, anon("a"), |ctx| enter_event(ctx, event.code.clone(), "5552345678".into())).unwrap();
    call(&tc, host("owner", "owner@example.com"), |ctx| {
        update_event(ctx, event.id, "Party".into(), "".into(), "".into(), event.starts_at, None, "".into(), JoinMode::InviteOnly, false)
    })
    .unwrap();
    assert!(!event_details(&tc.anonymous_view_context(), event.code.clone()).unwrap().allow_custom_items);
    assert!(call(&tc, anon("a"), |ctx| add_custom_item(ctx, ann, "Chips".into(), MenuCategory::Sides, 1)).is_err());
}

#[test]
fn hosts_are_public_and_phone_links_all_events() {
    let tc = TestContext::new().unwrap();
    let e1 = setup(&tc, JoinMode::InviteOnly);
    let e2 = setup(&tc, JoinMode::InviteOnly);
    invite(&tc, &e1, "Ann", "555-234-5678");
    invite(&tc, &e2, "Ann", "555-234-5678");

    call(&tc, anon("a"), |ctx| enter_phone(ctx, "(555) 234-5678".into())).unwrap();
    assert_eq!(my_guest_events(&tc.view_context(anon("a"))).len(), 2);
    call(&tc, anon("a"), forget_phone).unwrap();
    assert!(my_guest_events(&tc.view_context(anon("a"))).is_empty());

    call(&tc, host("owner", "owner@example.com"), |ctx| add_cohost(ctx, e1.id, "co@example.com".into())).unwrap();
    assert_eq!(event_hosts(&tc.anonymous_view_context(), e1.code.clone()).len(), 1); // co-host hasn't signed in
    call(&tc, host("co", "co@example.com"), |ctx| set_display_name(ctx, "Cory".into())).unwrap();
    let hosts = event_hosts(&tc.anonymous_view_context(), e1.code.clone());
    assert_eq!(hosts.iter().map(|h| (h.name.as_str(), h.is_owner)).collect::<Vec<_>>(), vec![("owner", true), ("Cory", false)]);
}

fn person_count(tc: &TestContext) -> u64 {
    tc.with_reducer_tx(TestAuth::internal(), |ctx| Ok::<_, String>(ctx.db.person().count())).unwrap()
}

#[test]
fn a_person_is_stored_once_across_events_and_renames_everywhere() {
    let tc = TestContext::new().unwrap();
    let e1 = setup(&tc, JoinMode::InviteOnly);
    let e2 = setup(&tc, JoinMode::Open);
    let g1 = invite(&tc, &e1, "Ann", "555-234-5678");
    invite(&tc, &e2, "Annie", "(555) 234-5678"); // known number keeps its name
    assert_eq!(person_count(&tc), 1);
    assert_eq!(event_guests(&tc.anonymous_view_context(), e2.code.clone())[0].name, "Ann");

    // Ann renames herself from one event; both events show it.
    call(&tc, anon("a"), |ctx| enter_event(ctx, e1.code.clone(), "5552345678".into())).unwrap();
    call(&tc, anon("a"), |ctx| set_guest_name(ctx, g1, "Ann Lee".into())).unwrap();
    assert_eq!(event_guests(&tc.anonymous_view_context(), e2.code.clone())[0].name, "Ann Lee");

    // Self-joining with a known number reuses the person.
    let e3 = setup(&tc, JoinMode::Open);
    call(&tc, anon("z"), |ctx| {
        join_event(ctx, e3.code.clone(), "Someone".into(), "5552345678".into(), RsvpStatus::Going, 1, 0)
    })
    .unwrap();
    assert_eq!(person_count(&tc), 1);
}

#[test]
fn changing_a_guest_phone_repoints_instead_of_editing_the_shared_number() {
    let tc = TestContext::new().unwrap();
    let e1 = setup(&tc, JoinMode::InviteOnly);
    let e2 = setup(&tc, JoinMode::InviteOnly);
    let g1 = invite(&tc, &e1, "Ann", "555-234-5678");
    invite(&tc, &e2, "Ann", "555-234-5678");
    call(&tc, host("owner", "owner@example.com"), |ctx| update_guest(ctx, g1, "Ann".into(), "555-234-9999".into())).unwrap();
    assert_eq!(person_count(&tc), 2);
    let phones = |code: String| {
        managed_guests(&tc.view_context(host("owner", "owner@example.com")))
            .into_iter()
            .filter(|g| event_details(&tc.anonymous_view_context(), code.clone()).is_some_and(|e| e.id == g.event_id))
            .map(|g| g.phone)
            .collect::<Vec<_>>()
    };
    assert_eq!(phones(e1.code.clone()), vec!["+15552349999"]);
    assert_eq!(phones(e2.code.clone()), vec!["+15552345678"]);
}

#[test]
fn contacts_fill_from_invites_and_can_be_invited_in_bulk() {
    let tc = TestContext::new().unwrap();
    let owner = || host("owner", "owner@example.com");
    let e1 = setup(&tc, JoinMode::InviteOnly);
    invite(&tc, &e1, "Ann", "555-234-5678");
    call(&tc, owner(), |ctx| add_contact(ctx, "Bob".into(), "555-234-5679".into())).unwrap();
    assert!(call(&tc, owner(), |ctx| add_contact(ctx, "Bob again".into(), "5552345679".into())).is_err());
    let contacts = my_contacts(&tc.view_context(owner()));
    let mut names: Vec<_> = contacts.iter().map(|c| c.name.as_str()).collect();
    names.sort();
    assert_eq!(names, vec!["Ann", "Bob"]);

    let e2 = setup(&tc, JoinMode::InviteOnly);
    let ids: Vec<u64> = contacts.iter().map(|c| c.person_id).collect();
    call(&tc, owner(), |ctx| invite_contacts(ctx, e2.id, ids.clone())).unwrap();
    call(&tc, owner(), |ctx| invite_contacts(ctx, e2.id, ids.clone())).unwrap(); // already invited: skipped
    assert_eq!(event_guests(&tc.anonymous_view_context(), e2.code.clone()).len(), 2);

    // Other hosts can't invite people they don't have as contacts.
    call(&tc, host("other", "other@example.com"), |ctx| {
        create_event(ctx, "Theirs".into(), "".into(), "".into(), ctx.timestamp, None, "".into(), JoinMode::Open, true)
    })
    .unwrap();
    let theirs = managed_events(&tc.view_context(host("other", "other@example.com"))).pop().unwrap();
    assert!(call(&tc, host("other", "other@example.com"), |ctx| invite_contacts(ctx, theirs.id, ids.clone())).is_err());

    // Renaming a contact renames the person; removing a contact leaves guest lists alone.
    let bob = contacts.iter().find(|c| c.name == "Bob").unwrap().person_id;
    call(&tc, owner(), |ctx| rename_contact(ctx, bob, "Robert".into())).unwrap();
    assert!(event_guests(&tc.anonymous_view_context(), e2.code.clone()).iter().any(|g| g.name == "Robert"));
    call(&tc, owner(), |ctx| remove_contact(ctx, bob)).unwrap();
    assert_eq!(my_contacts(&tc.view_context(owner())).len(), 1);
    assert_eq!(event_guests(&tc.anonymous_view_context(), e2.code.clone()).len(), 2);
}

#[test]
fn a_claimed_phone_lets_an_account_act_as_that_guest() {
    let tc = TestContext::new().unwrap();
    let e1 = setup(&tc, JoinMode::InviteOnly);
    let gid = invite(&tc, &e1, "Ann", "555-234-5678");
    let ann = || host("ann", "ann@example.com");
    assert!(call(&tc, ann(), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 1, 0)).is_err());
    call(&tc, ann(), |ctx| claim_phone(ctx, "5552345678".into())).unwrap();
    assert_eq!(person_count(&tc), 1);
    call(&tc, ann(), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 1, 0)).unwrap();
    assert_eq!(my_guest_entries(&tc.view_context(ann())).len(), 1);
    assert_eq!(my_account(&tc.view_context(ann())).unwrap().phone, "+15552345678");
}

#[test]
fn a_number_claimed_by_an_account_requires_that_login() {
    let tc = TestContext::new().unwrap();
    let e1 = setup(&tc, JoinMode::Open);
    let gid = invite(&tc, &e1, "Ann", "555-234-5678");

    // Linked anonymously before the number was claimed...
    call(&tc, anon("a"), |ctx| enter_event(ctx, e1.code.clone(), "5552345678".into())).unwrap();
    call(&tc, host("ann", "ann@example.com"), |ctx| claim_phone(ctx, "5552345678".into())).unwrap();
    // ...that link stops working once an account owns the number.
    assert!(my_guest_entries(&tc.view_context(anon("a"))).is_empty());
    assert!(call(&tc, anon("a"), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 1, 0)).is_err());

    let needs_login = |r: Result<(), String>| assert_eq!(r.unwrap_err(), ACCOUNT_REQUIRED);
    needs_login(call(&tc, anon("b"), |ctx| enter_event(ctx, e1.code.clone(), "5552345678".into())));
    needs_login(call(&tc, anon("b"), |ctx| enter_phone(ctx, "5552345678".into())));
    let e2 = setup(&tc, JoinMode::Open);
    needs_login(call(&tc, anon("b"), |ctx| {
        join_event(ctx, e2.code.clone(), "Ann".into(), "5552345678".into(), RsvpStatus::Going, 1, 0)
    }));
    // A different signed-in account is turned away too.
    needs_login(call(&tc, host("eve", "eve@example.com"), |ctx| enter_event(ctx, e1.code.clone(), "5552345678".into())));

    // The owning account still works, and unclaimed numbers are unaffected.
    call(&tc, host("ann", "ann@example.com"), |ctx| rsvp(ctx, gid, RsvpStatus::Going, 1, 0)).unwrap();
    call(&tc, host("ann", "ann@example.com"), |ctx| enter_event(ctx, e1.code.clone(), "5552345678".into())).unwrap();
    call(&tc, anon("b"), |ctx| {
        join_event(ctx, e2.code.clone(), "Bo".into(), "5552340001".into(), RsvpStatus::Going, 1, 0)
    })
    .unwrap();
}

#[test]
fn cohosts_show_whether_an_account_is_linked() {
    let tc = TestContext::new().unwrap();
    let e = setup(&tc, JoinMode::InviteOnly);
    let owner = || host("owner", "owner@example.com");
    for contact in ["pat@example.com", "sam@example.com", "555-234-5678", "555-234-5679"] {
        call(&tc, owner(), |ctx| add_cohost(ctx, e.id, contact.into())).unwrap();
    }
    // Pat has an account under that email; the owner of +15552345678 claimed it.
    call(&tc, host("pat", "pat@example.com"), |ctx| set_display_name(ctx, "Pat".into())).unwrap();
    call(&tc, host("lee", "lee@example.com"), |ctx| claim_phone(ctx, "5552345678".into())).unwrap();

    let linked = |contact: &str| {
        managed_cohosts(&tc.view_context(owner())).into_iter().find(|c| c.contact == contact).unwrap().linked
    };
    assert!(linked("pat@example.com"));
    assert!(!linked("sam@example.com"));
    assert!(linked("+15552345678"));
    assert!(!linked("+15552345679"));
}
