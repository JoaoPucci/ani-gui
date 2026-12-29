//! A site the walks could not reach is asked for one of the show's
//! names, not for each of them: a search whose request never reached
//! the site ends the walk of the show's names, in a check (the pick
//! walk) and in a play (the resolve walk) alike, on the transient
//! verdict of the failures it met.
//! A search that failed after the site had the request keeps the walk
//! going as before. The same over the real transport, against a
//! loopback site, is tested in the source's own directory.

use crate::commands::play_native_resolve::{resolve_native, NativeError, NativeResolveRequest};
use crate::commands::play_native_walk::pick_native_walk;
use crate::error::AniError;
use crate::scraper::table_provider::{Answer, TableProvider};

use super::super::play_native_test_provider::{scripted, Pool, THE_SHOW};

/// The pick walk over `title` and `alts`.
async fn pick<P: crate::scraper::provider::Provider + ?Sized>(
    provider: &P,
    title: &str,
    alts: &[String],
) -> Result<crate::commands::play_native::PickedShow, NativeError> {
    pick_native_walk(provider, title, alts, Some(3), None, None, None).await
}

/// The resolve walk for episode 2 of `title` and `alts`.
async fn play<P: crate::scraper::provider::Provider + ?Sized>(
    provider: &P,
    title: &str,
    alts: &[String],
) -> Result<crate::commands::play_native_resolve::NativeResolved, NativeError> {
    resolve_native(
        provider,
        NativeResolveRequest {
            title,
            alt_titles: alts,
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
}

fn names(alts: &[&str]) -> Vec<String> {
    alts.iter().map(|s| (*s).to_string()).collect()
}

/// The verdict a refused site gets: the connection's failure under its
/// own name, never a miss, stamped with the failing attempt.
fn assert_refused_verdict(ne: &NativeError, stamp: tokio::time::Instant) {
    assert!(matches!(ne.error, AniError::Network), "{:?}", ne.error);
    assert!(!ne.clean_miss, "a site not reached proves nothing absent");
    assert!(!ne.refused_by_name);
    assert_eq!(
        ne.failed_at,
        Some(stamp),
        "stamped with the failing attempt"
    );
}

#[tokio::test]
async fn a_check_asks_a_site_that_refused_the_connection_for_one_name() {
    let stamp = tokio::time::Instant::now();
    let provider = TableProvider::new().refusing_connections().stamped(stamp);
    let ne = pick(&provider, "the title", &names(&["other one", "other two"]))
        .await
        .expect_err("the site was not reached");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(
        provider.searched(),
        vec!["the title"],
        "no further name is asked of a site the first could not reach"
    );
}

#[tokio::test]
async fn a_play_asks_a_site_that_refused_the_connection_for_one_name() {
    let stamp = tokio::time::Instant::now();
    let provider = TableProvider::new().refusing_connections().stamped(stamp);
    let ne = play(&provider, "the title", &names(&["other one", "other two"]))
        .await
        .expect_err("the site was not reached");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(provider.searched(), vec!["the title"]);
}

/// The names before the refusal were answered; the walk stops at the
/// refusal, on the transient verdict of what it met.
#[tokio::test]
async fn a_walk_stops_at_the_name_the_site_stopped_answering_on() {
    let stamp = tokio::time::Instant::now();
    let table = || {
        scripted(&[])
            .refusing_connection("second")
            .refusing_connection("third")
            .stamped(stamp)
    };
    let alts = names(&["second", "third"]);
    let checked = table();
    let ne = pick(&checked, "first", &alts)
        .await
        .expect_err("the site went away");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(checked.searched(), vec!["first", "second"]);
    let played = table();
    let ne = play(&played, "first", &alts)
        .await
        .expect_err("the site went away");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(played.searched(), vec!["first", "second"]);
}

/// A search that failed after the site had the request — the transport
/// failing past the connection, a page the client could not read —
/// keeps the walk going: the next name may be answered.
#[tokio::test]
async fn a_walk_goes_on_past_a_search_the_site_had() {
    let unreadable = || {
        Answer::fails(|| AniError::ParseFailed {
            detail: "the page is not the search shape".into(),
        })
    };
    for first in [Answer::fails(|| AniError::Network), unreadable()] {
        let table = scripted(&[("the show", THE_SHOW)]).hits("dropped", first);
        let picked = pick(&table, "dropped", &names(&["the show"]))
            .await
            .expect("the next name finds the show");
        assert_eq!(picked.hit.slug, "the-show-77");
        assert_eq!(table.searched(), vec!["dropped", "the show"]);
    }
    let table =
        scripted(&[("the show", THE_SHOW)]).hits("dropped", Answer::fails(|| AniError::Network));
    play(&table, "dropped", &names(&["the show"]))
        .await
        .expect("the next name plays the show");
    assert_eq!(table.searched(), vec!["dropped", "the show"]);
}

/// A block stops the walk as before, refused or not: the reading only
/// adds a stop, it moves none.
#[tokio::test]
async fn a_block_still_stops_the_walk_typed() {
    let table = scripted(&[("blocked", Pool::Blocked)]).refusing_connections();
    let ne = pick(&table, "blocked", &names(&["never asked"]))
        .await
        .expect_err("blocked");
    assert!(matches!(ne.error, AniError::Upstream { status: 403 }));
    assert_eq!(table.searched(), vec!["blocked"]);
}

/// The stopped walk is stamped with the refused search's own attempt,
/// not an earlier failure's: each search starts a second after the one
/// before it, the first fails after the site had it, the second never
/// reaches the site.
#[tokio::test(start_paused = true)]
async fn a_stopped_walk_is_stamped_with_the_refused_search() {
    let table = || {
        let t = scripted(&[])
            .hits("dropped", Answer::fails(|| AniError::Network))
            .refusing_connection("refused")
            .delaying(std::time::Duration::from_secs(1));
        crate::scraper::table_provider::Gated::new(
            t,
            None,
            crate::scraper::gate::ScrapePriority::Interactive,
        )
    };
    let alts = names(&["refused", "never asked"]);
    for walk in ["check", "play"] {
        let gated = table();
        let start = tokio::time::Instant::now();
        let ne = if walk == "check" {
            pick(&gated, "dropped", &alts).await.err()
        } else {
            play(&gated, "dropped", &alts).await.err()
        }
        .expect("the site went away");
        assert!(matches!(ne.error, AniError::Network), "{:?}", ne.error);
        assert_eq!(
            ne.failed_at,
            Some(start + std::time::Duration::from_secs(1)),
            "{walk}: stamped with the second search, the one that never reached the site"
        );
    }
}
