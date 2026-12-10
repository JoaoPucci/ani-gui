//! The registry: the order the sources are asked in, their labels,
//! the trust the order rests on, and the provider seam's view of the
//! same list.

use super::*;
use crate::sources::trusts::{render, CHECKED, TRUSTED};

#[test]
fn the_sources_are_asked_megaplay_then_zokoanime_then_hianime() {
    assert_eq!(
        ORDER,
        [SourceId::Megaplay, SourceId::Zokoanime, SourceId::Hianime]
    );
    assert_eq!(SourceId::Megaplay.position(), 0);
    assert_eq!(SourceId::Zokoanime.position(), 1);
    assert_eq!(SourceId::Hianime.position(), 2);
}

#[test]
fn each_source_has_its_label_and_is_found_by_it() {
    for (id, label) in [
        (SourceId::Megaplay, "megaplay"),
        (SourceId::Zokoanime, "zokoanime"),
        (SourceId::Hianime, "hianime"),
    ] {
        assert_eq!(id.label(), label);
        assert_eq!(SourceId::from_label(label), Some(id));
    }
}

#[test]
fn a_label_this_build_does_not_know_names_no_source() {
    for label in [
        "",
        "Megaplay",
        "HIANIME",
        " hianime",
        "hianime ",
        "megaplay.buzz",
        "kickassanime",
        "test-a",
        "registry",
    ] {
        assert_eq!(SourceId::from_label(label), None, "{label:?}");
    }
}

#[test]
fn the_descriptors_come_in_the_order_the_sources_are_asked_in() {
    let ids: Vec<SourceId> = descriptors().map(|d| d.id).collect();
    assert_eq!(ids, ORDER);
    for id in ORDER {
        assert_eq!(id.descriptor().id, *id, "{id:?} declares itself");
    }
}

/// The order and the trust it rests on are one statement. Moving
/// another source to the front leaves this test naming a trust nobody
/// measured.
#[test]
fn the_order_rests_on_a_trust_that_names_the_source_asked_first() {
    let [(check, trust)] = own_trusts();
    assert_eq!(check, format!("{}_first", ORDER[0].label()));
    assert_eq!(check, "megaplay_first");
    assert!(trust.is_trusted());
}

#[test]
fn the_registrys_own_trusts_are_filed_under_a_name_no_source_carries() {
    assert_eq!(NAME, "registry");
    assert_eq!(SourceId::from_label(NAME), None);
}

#[test]
fn every_trust_is_listed_each_sources_checks_in_order_then_the_registrys_own() {
    let listed: Vec<(&str, &str, &str)> = trust_lines()
        .iter()
        .map(|line| (line.source, line.check, line.standing))
        .collect();
    assert_eq!(
        listed,
        [
            ("megaplay", "dub_same_as_sub", TRUSTED),
            ("megaplay", "length", CHECKED),
            ("zokoanime", "dub_same_as_sub", CHECKED),
            ("zokoanime", "length", CHECKED),
            ("hianime", "dub_same_as_sub", CHECKED),
            ("hianime", "length", CHECKED),
            ("registry", "megaplay_first", TRUSTED),
        ]
    );
    for line in trust_lines() {
        assert!(line.well_formed(), "{line:?}");
    }
    assert_eq!(listing(), render(&trust_lines()));
}

/// hianime is the one source with a list of shows of its own, so the
/// one asked through the provider seam, and the one source the
/// resolver's walks ask.
#[test]
fn only_hianime_is_asked_through_the_provider_seam() {
    assert_eq!(
        listing_provider(SourceId::Hianime),
        Some(ProviderId::Hianime)
    );
    assert_eq!(listing_provider(SourceId::Megaplay), None);
    assert_eq!(listing_provider(SourceId::Zokoanime), None);
    assert_eq!(legacy_walk(), [ProviderId::Hianime]);
}

/// Rows a build already wrote name hianime by the provider's label:
/// show keys, availability rows, history. The source keeps that
/// label, or those rows would read as another source's.
#[test]
fn a_source_asked_as_a_provider_keeps_the_providers_label() {
    for id in ORDER {
        if let Some(provider) = listing_provider(*id) {
            assert_eq!(id.label(), provider.label(), "{id:?}");
        }
    }
}

/// Every provider a shipped build knows is some source's, and the
/// walk asks each once.
#[test]
fn the_walk_asks_every_shipped_provider_once() {
    let walk = legacy_walk();
    for provider in ProviderId::ALL {
        let asked = walk.iter().filter(|asked| *asked == provider).count();
        assert_eq!(asked, 1, "{provider:?}");
    }
    assert_eq!(
        walk.len(),
        ProviderId::ALL.len(),
        "the walk asks a provider no shipped build has: {walk:?}"
    );
}

use crate::sources::by_number::testing::StoodIn;

/// The ids of the sources asked by tracker number.
fn by_number() -> Vec<SourceId> {
    ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == crate::sources::Addressing::ByTrackerNumber)
        .collect()
}

/// A state with a site stood in for each source asked by number.
fn standing_in(
    sites: &[(SourceId, std::sync::Arc<StoodIn>)],
) -> crate::scratch::Scratch<Arc<AppState>> {
    let mut providers = crate::provider_set::ProviderSet::for_tests();
    for (id, site) in sites {
        providers = providers.with_site(*id, site.clone());
    }
    crate::offer::testing::state_providing(
        crate::offer::testing::NOWHERE,
        crate::offer::mode::decided(true),
        providers,
    )
}

#[test]
fn a_source_is_built_for_each_one_in_the_order() {
    // Changed from "built for each one that has an implementation",
    // which held megaplay and zokoanime as having none. They have
    // one now: asked by tracker number, through their own site. A
    // test build reaches no real site, so there each is built where a
    // test stands a site in for it, as a provider's client is a table
    // a test registered (`clients::client_for`).
    let sites: Vec<_> = by_number()
        .into_iter()
        .map(|id| (id, std::sync::Arc::new(StoodIn::default())))
        .collect();
    assert!(!sites.is_empty());
    let state = standing_in(&sites);
    for id in ORDER {
        let built = source(*id, &state).unwrap_or_else(|| panic!("{id:?} not built"));
        assert!(std::ptr::eq(built.descriptor(), id.descriptor()));
    }
}

#[test]
fn a_test_build_builds_no_source_asked_by_number_with_no_site_stood_in() {
    let state = standing_in(&[]);
    for id in by_number() {
        assert!(source(id, &state).is_none(), "{id:?}");
        assert!(witness(id, &state).is_none(), "{id:?}");
    }
    assert!(source(SourceId::Hianime, &state).is_some());
}

#[tokio::test]
async fn a_source_asked_by_number_asks_its_own_site_and_no_other() {
    let sites: Vec<_> = by_number()
        .into_iter()
        .map(|id| (id, std::sync::Arc::new(StoodIn::default())))
        .collect();
    let state = standing_in(&sites);
    let show = crate::sources::ShowQuery {
        kitsu_id: "1".into(),
        title: "A show".into(),
        aliases: Vec::new(),
        mal_id: Some(30),
        episode_count: Some(3),
        year: None,
        subtype: None,
        status: Some("finished".into()),
        filing: crate::sources::Filing::Alone,
        episodes: Vec::new(),
    };
    let cx = crate::sources::Cx {
        class: crate::sources::RequestClass::ShowPage,
        site: crate::sources::SiteAccess::Open,
    };
    for (n, (id, site)) in sites.iter().enumerate() {
        let built = source(*id, &state).expect("built");
        let survey = built
            .survey(
                &cx,
                &show,
                crate::sources::Audio::Sub,
                crate::sources::Ceiling::Count(3),
            )
            .await
            .expect("surveyed");
        assert_eq!(survey.reach, Some(3), "{id:?}");
        assert_eq!(site.asked(), vec![(30, 3)], "{id:?}");
        // The sources after it were not asked.
        for (_, later) in &sites[n + 1..] {
            assert!(later.asked().is_empty());
        }
        // As a witness it asks the same site, of an entry by number.
        let witness = witness(*id, &state).expect("a witness");
        assert_eq!(witness.id(), *id);
        assert!(witness.holds(&cx, 30, 2).await.expect("answered"));
        assert_eq!(site.asked(), vec![(30, 3), (30, 2)], "{id:?}");
    }
    assert!(witness(SourceId::Hianime, &state).is_none());
}

#[test]
fn a_source_asked_by_number_reads_the_pages_of_its_own_site_and_no_other() {
    // The production build's mapping, which a test build never
    // reaches through `pages_for`: each source is its own site.
    use crate::scraper::direct::DirectSite;
    assert_eq!(
        clients::direct_site(SourceId::Megaplay),
        Some(DirectSite::Megaplay)
    );
    assert_eq!(
        clients::direct_site(SourceId::Zokoanime),
        Some(DirectSite::Zokoanime)
    );
    assert_eq!(clients::direct_site(SourceId::Hianime), None);
}

#[test]
fn every_source_built_hands_the_dub_check_its_files() {
    // Without them a dub file that says nothing of its audio plays
    // unjudged ([`crate::sources::dub`]).
    let sites: Vec<_> = by_number()
        .into_iter()
        .map(|id| (id, std::sync::Arc::new(StoodIn::default())))
        .collect();
    let state = standing_in(&sites);
    for id in ORDER {
        let built = source(*id, &state).expect("built");
        assert!(built.files().is_some(), "{id:?}");
    }
}
