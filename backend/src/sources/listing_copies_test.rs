//! The copy a source with a list of its own serves: the one an ask
//! names, or none. The released resolve moves on to another copy when
//! the one asked dead-ends; a named ask is not answered by that one.

use std::sync::Arc;

use super::*;
use crate::commands::play_native_versions::VersionKind;
use crate::error::AniError;
use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::provider::BrowseHit;
use crate::scraper::table_provider::{listing_of, Answer, TableProvider};
use crate::sources::{registry, Addressing, Filing, RequestClass};

const PLAIN: &str = "https://cdn.invalid/plain/master.m3u8";
const UNCENSORED: &str = "https://cdn.invalid/uncensored/master.m3u8";
const YEAR: u32 = 2020;

fn card(slug: &str, title: &str) -> BrowseHit {
    BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    }
}

/// "The Show" listed twice, three episodes each: episode 2 streams in
/// the plain copy, and in the uncensored one only when `both`.
fn two_copies(both: bool) -> Arc<TableProvider> {
    let table = TableProvider::new()
        .search_default(vec![
            card("the-show-1", "The Show"),
            card("the-show-2", "The Show (Uncensored)"),
        ])
        .listing(1, listing_of(1, 3))
        .listing(2, listing_of(2, 3))
        .year(1, Some(YEAR))
        .year(2, Some(YEAR))
        .stream(1002, "sub", PLAIN);
    Arc::new(if both {
        table.stream(2002, "sub", UNCENSORED)
    } else {
        table.stream_from(2002, "sub", Answer::fails(|| AniError::NoResults))
    })
}

fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".to_string(),
        title: "The Show".to_string(),
        aliases: Vec::new(),
        mal_id: None,
        episode_count: Some(3),
        year: Some(YEAR),
        subtype: Some("TV".to_string()),
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    }
}

fn ask(version: Option<&str>) -> EpisodeAsk {
    EpisodeAsk {
        episode: "2".to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: version.map(str::to_string),
        captions: crate::sources::Captions::default(),
        budget: crate::sources::Budget::default(),
    }
}

async fn served(table: &Arc<TableProvider>, version: Option<&str>) -> Result<String, String> {
    served_with_copy(table, version).await.map(|(url, _)| url)
}

/// The stream served for an ask naming `version`, and the copy the
/// source says served it.
async fn served_with_copy(
    table: &Arc<TableProvider>,
    version: Option<&str>,
) -> Result<(String, Option<VersionKind>), String> {
    let state = state_providing(
        NOWHERE,
        decided(true),
        ProviderSet::for_tests().with_stub(Arc::clone(table)),
    );
    let descriptor = registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own");
    let source = ListingSource::new(Arc::clone(&state), descriptor, ProviderSet::TEST_DEFAULT);
    let cx = Cx {
        class: RequestClass::ViewerPlay,
        site: SiteAccess::Open,
    };
    source
        .resolve(&cx, &show(), &ask(version))
        .await
        .map(|served| {
            let copy = served.listed.and_then(|row| row.copy);
            (served.stream.url, copy)
        })
        .map_err(|failed| format!("{failed:?}"))
}

#[tokio::test]
async fn the_source_names_the_copy_that_served() {
    assert_eq!(
        served_with_copy(&two_copies(true), None).await,
        Ok((PLAIN.to_string(), Some(VersionKind::Standard)))
    );
    assert_eq!(
        served_with_copy(&two_copies(true), Some("uncensored")).await,
        Ok((UNCENSORED.to_string(), Some(VersionKind::Uncensored)))
    );
    // The standard copy has nothing for the episode, and the copy that
    // has it serves an ask naming none: it is named as the one that
    // served.
    let only_uncensored = Arc::new(
        TableProvider::new()
            .search_default(vec![
                card("the-show-1", "The Show"),
                card("the-show-2", "The Show (Uncensored)"),
            ])
            .listing(1, listing_of(1, 3))
            .listing(2, listing_of(2, 3))
            .year(1, Some(YEAR))
            .year(2, Some(YEAR))
            .stream_from(1002, "sub", Answer::fails(|| AniError::NoResults))
            .stream(2002, "sub", UNCENSORED),
    );
    assert_eq!(
        served_with_copy(&only_uncensored, None).await,
        Ok((UNCENSORED.to_string(), Some(VersionKind::Uncensored)))
    );
}

#[tokio::test]
async fn a_copy_named_serves_from_that_copy() {
    assert_eq!(
        served(&two_copies(true), Some("uncensored")).await,
        Ok(UNCENSORED.to_string())
    );
}

#[tokio::test]
async fn a_copy_named_that_lacks_the_episode_does_not_have_it_though_another_copy_does() {
    // The released resolve plays the plain copy here: asked for the
    // uncensored one, the source says it does not have the episode,
    // and the plan asks for the numbered copy in its own step, or not
    // at all for a range kept to the uncensored copy.
    assert_eq!(
        served(&two_copies(false), Some("uncensored")).await,
        Err("NoSuchEpisode".to_string())
    );
}

#[tokio::test]
async fn an_ask_naming_no_copy_is_served_from_the_one_its_number_plays() {
    // The released resolve plays the uncensored copy of a show that
    // has both when no copy is named. An ask naming none asks for the
    // numbered copy, the standard one.
    assert_eq!(served(&two_copies(true), None).await, Ok(PLAIN.to_string()));
    assert_eq!(
        served(&two_copies(false), None).await,
        Ok(PLAIN.to_string())
    );
    // When the numbered copy has nothing for the episode, the copy
    // that has it serves, as it does on the released path.
    let only_uncensored = Arc::new(
        TableProvider::new()
            .search_default(vec![
                card("the-show-1", "The Show"),
                card("the-show-2", "The Show (Uncensored)"),
            ])
            .listing(1, listing_of(1, 3))
            .listing(2, listing_of(2, 3))
            .year(1, Some(YEAR))
            .year(2, Some(YEAR))
            .stream_from(1002, "sub", Answer::fails(|| AniError::NoResults))
            .stream(2002, "sub", UNCENSORED),
    );
    assert_eq!(
        served(&only_uncensored, None).await,
        Ok(UNCENSORED.to_string())
    );
}

#[test]
fn a_named_copy_is_answered_by_that_copy_alone() {
    use VersionKind::{Standard, Uncensored};
    for (asked, played, answers) in [
        // An ask naming no copy takes whichever copy served.
        (None, None, true),
        (None, Some(Standard), true),
        (None, Some(Uncensored), true),
        // A named copy is answered by that copy only.
        (Some("uncensored"), Some(Uncensored), true),
        (Some("uncensored"), Some(Standard), false),
        // A show listed once has no named copy to serve.
        (Some("uncensored"), None, false),
        (Some("standard"), Some(Standard), true),
        (Some("standard"), Some(Uncensored), false),
        // A label no copy carries is answered by none.
        (Some("remastered"), Some(Uncensored), false),
    ] {
        assert_eq!(
            super::answer::the_copy_asked(asked, played),
            answers,
            "{asked:?} answered by {played:?}"
        );
    }
}
