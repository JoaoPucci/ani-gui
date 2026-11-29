//! A provider that checks its pick by the show's id has the id decide
//! in the genre screen's place: a listing it does not vouch for is left
//! out of the pool and the pick is made again, as a listing the genre
//! refuses is. Cases F1M1-10..13 and F1M0-5 of `.handoff/dr/cases.md`.

use super::super::play_native_test_provider::{scripted, THE_SHOW};
use super::*;
use crate::scraper::provider::{BrowseHit, Vouch};
use crate::scraper::table_provider::{listing_of, Answer, Asked, TableProvider};

async fn resolve_with(
    provider: &TableProvider,
    year: Option<u32>,
) -> Result<NativeResolved, NativeError> {
    resolve_native(
        provider,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &[],
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year,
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

async fn resolve(provider: &TableProvider) -> Result<NativeResolved, NativeError> {
    resolve_with(provider, None).await
}

fn hit(slug: &str, title: &str) -> BrowseHit {
    BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: None,
        jname: None,
    }
}

/// Two listings named for the show, the first another entry's: a pool
/// where only the id tells the two apart.
fn two_named() -> TableProvider {
    TableProvider::new()
        .unscreened()
        .search_default(vec![
            hit("the-show-5", "The Show"),
            hit("the-show-6", "The Show"),
        ])
        .listing(5, listing_of(5, 3))
        .listing(6, listing_of(6, 3))
        .stream(5_002, "sub", "https://cdn.example/5/master.m3u8")
        .stream(6_002, "sub", "https://cdn.example/6/master.m3u8")
}

#[tokio::test]
async fn a_listing_filed_under_another_id_leaves_the_pool_and_the_next_is_picked() {
    // F1M1-11: the walk does not stop at the first title match.
    let provider = two_named().vouching("the-show-5", Vouch::Other);
    let resolved = resolve(&provider).await.expect("the other listing");
    assert_eq!(resolved.master_url, "https://cdn.example/6/master.m3u8");
}

#[tokio::test]
async fn a_pool_with_nothing_filed_under_the_id_is_the_clean_miss() {
    let provider = scripted(&[("the show", THE_SHOW)])
        .unscreened()
        .vouching("the-show-77", Vouch::Other);
    let ne = resolve(&provider).await.expect_err("not the show");
    assert!(ne.clean_miss, "nothing the catalogue lists is the show");
    assert!(
        !provider
            .asked()
            .iter()
            .any(|a| matches!(a, Asked::Master(..))),
        "no episode of a refused listing is asked"
    );
}

#[tokio::test]
async fn a_listing_that_names_no_id_is_left_out_and_the_miss_is_not_clean() {
    // F1M1-12: it may have been the show.
    let provider = scripted(&[("the show", THE_SHOW)])
        .unscreened()
        .vouching("the-show-77", Vouch::Unnamed);
    let ne = resolve(&provider).await.expect_err("unnamed");
    assert!(!ne.clean_miss);
}

#[tokio::test]
async fn a_vouched_pick_plays_as_before() {
    // F1M1-10
    let provider = scripted(&[("the show", THE_SHOW)])
        .unscreened()
        .vouching("the-show-77", Vouch::Same);
    assert!(resolve(&provider).await.is_ok());
}

#[tokio::test]
async fn a_failed_check_is_transient_and_a_block_ends_the_walk() {
    let transient = scripted(&[("the show", THE_SHOW)])
        .unscreened()
        .vouching("the-show-77", Answer::fails(|| AniError::Network));
    let ne = resolve(&transient).await.expect_err("transient");
    assert!(
        crate::commands::providers::fails_over(&ne.error),
        "{:?}",
        ne.error
    );
    let blocked = scripted(&[("the show", THE_SHOW)]).unscreened().vouching(
        "the-show-77",
        Answer::fails(|| AniError::Upstream { status: 403 }),
    );
    let ne = resolve(&blocked).await.expect_err("blocked");
    assert!(ne.error.is_provider_block(), "{:?}", ne.error);
}

#[tokio::test]
async fn checked_by_id_a_listing_filed_under_hentai_is_picked_dated_or_not() {
    // F1M1-13: the id, not the genre, says it is the show — through
    // the undated pick's page reads and the dated year filter alike.
    for year in [None, Some(2001)] {
        let provider = scripted(&[("the show", THE_SHOW)])
            .genres("the-show-77", &["Hentai"])
            .year(77u64, year)
            .unscreened();
        assert!(resolve_with(&provider, year).await.is_ok(), "{year:?}");
    }
}

#[tokio::test]
async fn screened_a_listing_filed_under_hentai_is_never_picked_dated_or_not() {
    // F1M0-5: no id to check by, today's guard.
    for year in [None, Some(2001)] {
        let provider = scripted(&[("the show", THE_SHOW)])
            .genres("the-show-77", &["Hentai"])
            .year(77u64, year);
        assert!(resolve_with(&provider, year).await.is_err(), "{year:?}");
    }
}

#[tokio::test]
async fn the_pick_walk_leaves_out_a_listing_filed_under_another_id_too() {
    let provider = two_named().vouching("the-show-5", Vouch::Other);
    let picked = super::super::play_native_walk::pick_native_walk(
        &provider,
        "the show",
        &[],
        Some(3),
        None,
        None,
        None,
    )
    .await
    .expect("picked");
    assert_eq!(picked.hit.slug, "the-show-6");
}

#[tokio::test]
async fn every_version_the_pick_would_serve_is_checked() {
    // A copy under another version tag plays when it is asked for, so
    // it answers to the id as the pick does.
    use super::super::play_native::PickedShow;
    use super::super::play_native_versions::{ShowVersion, VersionKind};
    let provider = TableProvider::new()
        .unscreened()
        .vouching("the-show-6", Vouch::Other);
    let picked = PickedShow {
        versions: vec![ShowVersion {
            kind: VersionKind::Uncensored,
            hit: hit("the-show-6", "The Show (Uncensored)"),
            episodes: listing_of(6, 3),
        }],
        ..PickedShow::listed(hit("the-show-5", "The Show"), listing_of(5, 3))
    };
    let mut gate = super::super::play_native_genre::GenreRefusals::default();
    let refused = super::super::play_native_vouch::refused_by_id(&provider, &picked, &mut gate)
        .await
        .expect("checked");
    assert!(refused);
    assert_eq!(gate.excluded, ["the-show-6"]);
    assert!(!gate.unread);
}

/// Steel Ball Run as hianime lists it mid-season: two listings, Kitsu's
/// one entry of twelve, stitched. Each listing is its own MyAnimeList
/// entry, the second the lead's sequel there.
fn steel_ball_run() -> crate::commands::play_native::PickedShow {
    let lead = "Steel Ball Run: JoJo's Bizarre Adventure";
    let second = "Steel Ball Run: JoJo's Bizarre Adventure 2nd Stage";
    let (a, b) = (hit("sbr-1", lead), hit("sbr-2", second));
    // Distances from Kitsu's twelve: 11 and 10.
    let probed = vec![
        (&a, listing_of(100, 1), 11, true),
        (&b, listing_of(200, 2), 10, true),
    ];
    let titles = [lead];
    let entry = crate::commands::play_native_title_marker::EntryTitles::new(&titles);
    let picked =
        crate::commands::play_native_split::stitched(&probed, 12, 10, entry).expect("stitched");
    assert!(picked.stitched);
    picked
}

#[tokio::test]
async fn a_stitched_picks_later_part_is_not_held_to_the_leads_id() {
    // MyAnimeList files the second cour as an entry of its own, so the
    // part names another id by construction: the id decides the lead
    // alone.
    let provider = TableProvider::new()
        .unscreened()
        .vouching("sbr-2", Vouch::Other);
    let mut gate = super::super::play_native_genre::GenreRefusals::default();
    let refused =
        super::super::play_native_vouch::refused_by_id(&provider, &steel_ball_run(), &mut gate)
            .await
            .expect("checked");
    assert!(!refused, "the second cour is the show's");
    assert!(gate.excluded.is_empty());
}

#[tokio::test]
async fn a_stitched_picks_later_part_its_page_files_as_hentai_refuses_the_pick() {
    // The id cannot decide a later part, so its page's genre does, as
    // the genre screen decided every part before the id check.
    let provider = TableProvider::new()
        .unscreened()
        .vouching("sbr-2", Vouch::Other)
        .genres("sbr-2", &["Hentai"]);
    let mut gate = super::super::play_native_genre::GenreRefusals::default();
    let refused =
        super::super::play_native_vouch::refused_by_id(&provider, &steel_ball_run(), &mut gate)
            .await
            .expect("checked");
    assert!(refused, "a later part filed as hentai is not the show's");
    assert_eq!(gate.excluded, ["sbr-2"]);
}

#[tokio::test]
async fn a_stitched_picks_lead_answers_to_the_id() {
    let provider = TableProvider::new()
        .unscreened()
        .vouching("sbr-1", Vouch::Other);
    let mut gate = super::super::play_native_genre::GenreRefusals::default();
    let refused =
        super::super::play_native_vouch::refused_by_id(&provider, &steel_ball_run(), &mut gate)
            .await
            .expect("checked");
    assert!(refused);
    assert_eq!(gate.excluded, ["sbr-1"]);
}
