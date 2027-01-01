//! A play begun before its show was removed from history writes
//! nothing of the show afterwards.
//!
//! A play waits on the network — the provider's pages, the CDN's
//! answer for a cached stream — and writes when it has its stream: the
//! history row, the show's numbering, the resolution row. The user can
//! leave the page and remove the show from history while it waits, and
//! what the play then wrote would outlive the removal. A removal wins
//! over a play begun before it; a play begun after it is new.

use super::tests::{cached_blank, state_with_proxy_origin};
use super::*;
use crate::commands::play_native_record::{stamp_numbering, write_history};
use crate::history::guard::epoch;

const SHOW: &str = "the-show-77";
const KEY: &str = "play:v14:The Show:sub:best:1:::";

fn state_in(dir: &std::path::Path) -> crate::scratch::Scratch<AppState> {
    // These cases store resolutions under a fixed key from an earlier
    // version; which version is beside the point here.
    crate::cache::families::allow_undeclared_on_this_thread();
    let mut state = state_with_proxy_origin();
    state.history_path = dir.join("history");
    state
}

fn seed_row(state: &AppState, id: &str) {
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: id.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("seed row");
}

fn native() -> NativeResolved {
    NativeResolved {
        slug: SHOW.into(),
        title: "The Show".into(),
        master_url: "https://cdn.example/x/master.m3u8".into(),
        episode_cap: Some(3),
        numbering_offset: 12,
        extra_tags: Vec::new(),
        resolved_slot: 2,
        resolved_tag: None,
        provider: crate::scraper::provider::ProviderId::TestA,
        referer: None,
        subtitles: Vec::new(),
        versions: Vec::new(),
        version: None,
        former_tags: Vec::new(),
        other_copies: Vec::new(),
        listing: Vec::new(),
        unread_past: None,
        heard: None,
        read_from: Default::default(),
        separate_audio: false,
    }
}

fn cached() -> CachedResolution {
    let mut cached = cached_blank(
        "https://cdn.example/x/master.m3u8".into(),
        String::new(),
        MediaKind::Hls,
    );
    cached.show_id = SHOW.into();
    cached.show_title = "The Show".into();
    cached.resolved_slot = Some(2);
    cached
}

fn args() -> PlayArgs {
    PlayArgs {
        locale: None,
        title: "The Show".into(),
        episode: "2".into(),
        mode: "sub".into(),
        subtype: None,
        episode_count: None,
        year: None,
        alt_titles: vec![],
        prefetch: false,
        record_later: false,
        kitsu_id: None,
        version: None,
        guess_row: None,
        card_row: None,
        guess_id: None,
        shown_id: None,
        caption: None,
    }
}

/// Everything a play writes once it has its stream, for a play that
/// began at `begun`: the row a fresh resolve writes, the row a cached
/// stream writes, the show's numbering, and the resolution row.
fn finish_play(state: &AppState, begun: crate::history::guard::Epoch) {
    finish_asked(state, crate::history::guard::Asked { begun, page: None });
}

/// [`finish_play`] for a play asked for from a Kitsu page.
fn finish_asked(state: &AppState, asked: crate::history::guard::Asked<'_>) {
    write_history(state, &native(), "2", asked, None);
    write_history_on_cache_hit(state, &args(), &cached(), asked);
    stamp_numbering(state, &native(), asked);
    play_resolution_cache::store(state, asked, KEY, &cached());
}

/// What a finished play left of the show: its row, its numbering, its
/// resolution row.
fn left(state: &AppState) -> (usize, u32, bool) {
    (
        crate::history::read_all(&state.history_path)
            .expect("rows")
            .iter()
            .filter(|r| r.id == SHOW)
            .count(),
        crate::commands::numbering_offset::get(state, SHOW),
        crate::cache::meta_cache_get(&state.cache_pool, KEY)
            .expect("cache")
            .is_some(),
    )
}

#[test]
fn a_play_begun_before_a_delete_writes_nothing_of_the_show() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, SHOW);
    let begun = epoch(&state.history_path);

    assert!(crate::commands::history::history_delete(&state, SHOW).unwrap());
    finish_play(&state, begun);

    assert_eq!(left(&state), (0, 0, false));
}

#[test]
fn a_play_begun_before_a_clear_writes_nothing_of_the_show() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, SHOW);
    let begun = epoch(&state.history_path);

    crate::commands::history::history_clear(&state).unwrap();
    finish_play(&state, begun);

    assert_eq!(left(&state), (0, 0, false));
}

/// A play begun after the removal is the user playing the show again:
/// it records as any play does.
#[test]
fn a_play_begun_after_the_removal_records_as_any_play() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, SHOW);
    assert!(crate::commands::history::history_delete(&state, SHOW).unwrap());

    finish_play(&state, epoch(&state.history_path));

    assert_eq!(left(&state), (1, 12, true));
}

/// Only the removed show's plays are affected.
#[test]
fn removing_another_show_leaves_a_pending_play_whole() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, "another-show-5");
    let begun = epoch(&state.history_path);

    assert!(crate::commands::history::history_delete(&state, "another-show-5").unwrap());
    finish_play(&state, begun);

    assert_eq!(left(&state), (1, 12, true));
}

/// A row for the show under another provider's key, recording the
/// Kitsu page it was played from.
fn seed_row_of_page(state: &AppState, id: &str, page: &str) {
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "1".into(),
            id: id.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: Some(page.into()),
            own_number: false,
        },
    )
    .expect("seed row");
}

/// A play resolves its show under the key of whichever provider
/// answers — another provider's when the walk fails over. Removing the
/// show's row, keyed as it was played before, has to stop the play's
/// writes under the new key too: the play was asked for from the
/// show's Kitsu page, and the removed row was known by that page.
#[test]
fn a_play_that_resolves_under_another_key_loses_to_the_removal_too() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row_of_page(&state, "hianime:the-show-100", "77");
    let asked = crate::history::guard::Asked::now(&state.history_path, Some("77"));

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());
    finish_asked(&state, asked);

    assert_eq!(left(&state), (0, 0, false));
}

/// While another row still claims the page, the show is still in
/// history, and a play of it records under whatever key it resolved.
#[test]
fn a_page_a_remaining_row_still_claims_keeps_its_play() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row_of_page(&state, "hianime:the-show-100", "77");
    seed_row_of_page(&state, "the-show-old-3", "77");
    let asked = crate::history::guard::Asked::now(&state.history_path, Some("77"));

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());
    finish_asked(&state, asked);

    assert_eq!(left(&state), (1, 12, true));
}

/// The row a play writes does not record its Kitsu page — the watch's
/// verdict does that later — but a removal has to know the page: the
/// skip times the player fetched are cached under it.
#[test]
fn removing_a_row_a_play_just_wrote_takes_the_skip_times_of_its_page() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    finish_asked(
        &state,
        crate::history::guard::Asked::now(&state.history_path, Some("77")),
    );
    crate::cache::meta_cache_put(&state.cache_pool, "aniskip:v2:77:5:2", "[]", 3600).unwrap();

    assert!(crate::commands::history::history_delete(&state, SHOW).unwrap());

    assert_eq!(
        crate::cache::meta_cache_get(&state.cache_pool, "aniskip:v2:77:5:2").unwrap(),
        None
    );
}

/// A page is noted for a row that was written. A play whose row could
/// not be written leaves no page behind for a later row under the same
/// key to answer for: that row's removal takes nothing of a page it
/// was never played from.
#[test]
fn a_row_that_failed_to_write_leaves_no_page_behind() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    // Block the history's atomic write, as an unwritable state
    // directory would.
    std::fs::create_dir(tmp.path().join("history.new")).unwrap();
    write_history(
        &state,
        &native(),
        "2",
        crate::history::guard::Asked::now(&state.history_path, Some("77")),
        None,
    );
    std::fs::remove_dir(tmp.path().join("history.new")).unwrap();
    write_history(
        &state,
        &native(),
        "2",
        crate::history::guard::Asked::now(&state.history_path, None),
        None,
    );
    crate::cache::meta_cache_put(&state.cache_pool, "aniskip:v2:77:5:2", "[]", 3600).unwrap();

    assert!(crate::commands::history::history_delete(&state, SHOW).unwrap());

    assert!(
        crate::cache::meta_cache_get(&state.cache_pool, "aniskip:v2:77:5:2")
            .unwrap()
            .is_some(),
        "the removed row was never played from that page"
    );
}

// — what a show's page resolved under another key ——————————————————
//
// A page warms its episodes whether or not the show is in history, and
// a warm that fails over resolves under the other provider's key: a
// resolution row and a numbering for a key the show's history row does
// not have. A removal finds those by the page they were resolved from.

fn resolution(state: &AppState, key: &str) -> Option<CachedResolution> {
    play_resolution_cache::get(&state.cache_pool, key).expect("cache")
}

#[test]
fn a_resolution_row_records_the_page_it_was_resolved_from() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());

    finish_asked(
        &state,
        crate::history::guard::Asked::now(&state.history_path, Some("77")),
    );

    assert_eq!(
        resolution(&state, KEY).expect("stored").kitsu_id.as_deref(),
        Some("77")
    );
}

#[test]
fn removing_a_show_takes_what_its_page_resolved_under_another_key() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row_of_page(&state, "hianime:the-show-100", "77");
    // A warm of the show's page that resolved under the other key: a
    // resolution row and a numbering, and no history row.
    let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    stamp_numbering(&state, &native(), warm);
    play_resolution_cache::store(&state, warm, KEY, &cached());
    // Another page's warm, which the removal has no business with.
    let other_key = "play:v14:Other Show:sub:best:1:::";
    let mut other = cached();
    other.show_id = "other-show-9".into();
    play_resolution_cache::store(
        &state,
        crate::history::guard::Asked::now(&state.history_path, Some("88")),
        other_key,
        &other,
    );
    crate::commands::numbering_offset::put(&state, "other-show-9", 3);

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert_eq!(left(&state), (0, 0, false), "the show's, under either key");
    assert!(
        resolution(&state, other_key).is_some(),
        "another page's stays"
    );
    assert_eq!(
        crate::commands::numbering_offset::get(&state, "other-show-9"),
        3
    );
}

/// A key with a history row of its own keeps its numbering: the row
/// needs it to be read, whatever page its resolution rows name.
#[test]
fn a_key_with_a_row_of_its_own_keeps_its_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row_of_page(&state, "hianime:the-show-100", "77");
    // A row under the other key that the history never linked to the
    // page, with the numbering and resolution row a play left it.
    seed_row(&state, SHOW);
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    stamp_numbering(&state, &native(), play);
    play_resolution_cache::store(&state, play, KEY, &cached());

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    // The resolution row was resolved from the removed show's page and
    // goes with it; the remaining row's next play resolves afresh.
    assert_eq!(
        left(&state),
        (1, 12, false),
        "the remaining row and its numbering"
    );
}

/// An empty id names no page. A removed row whose title match was
/// stored with an empty id is not thereby known by "the page" of every
/// resolution row that records none.
#[test]
fn a_resolution_row_with_no_page_is_no_removed_shows() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, "hianime:the-show-100");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "{}hianime:the show:c1",
            crate::cache::families::title_match()
        ),
        "",
        3600,
    )
    .unwrap();
    let other_key = "play:v14:Other Show:sub:best:1:::";
    let mut other = cached();
    other.show_id = "other-show-9".into();
    play_resolution_cache::put(&state.cache_pool, other_key, &other);

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert!(resolution(&state, other_key).is_some());
}

// — the pages the guard notes ———————————————————————————————————————

const SKIPS: &str = "aniskip:v2:77:5:2";

fn page_77(state: &AppState) -> crate::history::guard::Asked<'static> {
    crate::history::guard::Asked::now(&state.history_path, Some("77"))
}

fn no_page(state: &AppState) -> crate::history::guard::Asked<'static> {
    crate::history::guard::Asked::now(&state.history_path, None)
}

fn seed_skips(state: &AppState) {
    crate::cache::meta_cache_put(&state.cache_pool, SKIPS, "[]", 3600).unwrap();
}

fn skips_left(state: &AppState) -> bool {
    crate::cache::meta_cache_get(&state.cache_pool, SKIPS)
        .unwrap()
        .is_some()
}

fn delete_show(state: &AppState) {
    assert!(crate::commands::history::history_delete(state, SHOW).unwrap());
}

/// The fresh-resolve row notes its page on its own.
#[test]
fn the_fresh_rows_page_is_known_to_its_removal() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    write_history(&state, &native(), "2", page_77(&state), None);
    seed_skips(&state);

    delete_show(&state);

    assert!(!skips_left(&state));
}

/// So does the cached-stream row.
#[test]
fn the_cached_rows_page_is_known_to_its_removal() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    write_history_on_cache_hit(&state, &args(), &cached(), page_77(&state));
    seed_skips(&state);

    delete_show(&state);

    assert!(!skips_left(&state));
}

/// A page noted for a remaining row is claimed like an id it records:
/// two rows of one show, each written by a play from the page and
/// neither recording it yet. Removing one leaves the page's skip times
/// with the other.
#[test]
fn a_page_noted_for_a_remaining_row_keeps_its_skip_times() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    write_history(&state, &native(), "2", page_77(&state), None);
    let mut other_key = native();
    other_key.slug = "hianime:the-show-100".into();
    write_history(&state, &other_key, "2", page_77(&state), None);
    seed_skips(&state);

    delete_show(&state);

    assert!(skips_left(&state));
}

/// What was noted for a removed row goes with it: a row written again
/// under the key, from no page, is not known by the old one.
#[test]
fn a_removed_rows_page_does_not_outlive_it() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    write_history(&state, &native(), "2", page_77(&state), None);
    delete_show(&state);
    write_history(&state, &native(), "2", no_page(&state), None);
    seed_skips(&state);

    delete_show(&state);

    assert!(skips_left(&state));
}

/// A clear forgets every noted page as it forgets every row.
#[test]
fn a_clear_forgets_the_noted_pages() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    write_history(&state, &native(), "2", page_77(&state), None);
    crate::commands::history::history_clear(&state).unwrap();
    write_history(&state, &native(), "2", no_page(&state), None);
    seed_skips(&state);

    delete_show(&state);

    assert!(skips_left(&state));
}

// — the numbering of a key with no row ————————————————————————————————
//
// A resolve stamps a key's numbering before the key has a history row,
// and a cached stream played later writes that row through it. So a
// rowless key's numbering goes only when nothing can play the key
// without resolving it again: when no resolution row names it.

const PAGELESS: &str = "play:v14:The Show:sub:best:3:::";

/// The show's row under one key, and what its page resolved under the
/// other: numbering and a resolution row that records the page.
fn other_key_leftovers(state: &AppState) {
    seed_row_of_page(state, "hianime:the-show-100", "77");
    let warm = page_77(state);
    stamp_numbering(state, &native(), warm);
    play_resolution_cache::store(state, warm, KEY, &cached());
}

/// A resolution row from before rows recorded their page survives the
/// delete: the key it names keeps the numbering a play served from that
/// row would write its row through.
#[test]
fn a_key_a_surviving_resolution_row_names_keeps_its_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    play_resolution_cache::put(&state.cache_pool, PAGELESS, &cached());

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert!(resolution(&state, KEY).is_none(), "the page's row goes");
    assert!(
        resolution(&state, PAGELESS).is_some(),
        "the pageless one stays"
    );
    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 12);
}

/// A clear takes what a delete of each show would: the numbering its
/// shows' pages resolved under another key goes with the rest. That of
/// a show only browsed stays, as the numbering of any show a page
/// resolved and nobody played does.
#[test]
fn a_clear_takes_the_numbering_its_shows_pages_resolved_under_another_key() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    let mut browsed = cached();
    browsed.show_id = "other-show-9".into();
    play_resolution_cache::store(
        &state,
        crate::history::guard::Asked::now(&state.history_path, Some("88")),
        "play:v14:Other Show:sub:best:1:::",
        &browsed,
    );
    crate::commands::numbering_offset::put(&state, "other-show-9", 3);

    crate::commands::history::history_clear(&state).unwrap();

    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
    assert_eq!(
        crate::commands::numbering_offset::get(&state, "other-show-9"),
        3
    );
}

/// A delete whose history write fails, while the offsets file beside
/// it can still be written, has already forgotten the resolution rows
/// that named the other key. The retry that removes the row must not
/// find the key's numbering beyond its reach. (A state directory that
/// refuses both writes leaves that numbering behind: the docs say so.)
#[test]
fn a_delete_retried_after_its_history_write_failed_takes_the_other_keys_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    std::fs::create_dir(tmp.path().join("history.new")).unwrap();
    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").is_err());
    std::fs::remove_dir(tmp.path().join("history.new")).unwrap();

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
}

/// A clear takes every resolution row, so one that names the other key
/// without recording a page keeps nothing playable: the key's
/// numbering goes with the clear all the same.
#[test]
fn a_clear_takes_the_other_keys_numbering_whatever_else_named_it() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    play_resolution_cache::put(&state.cache_pool, PAGELESS, &cached());

    crate::commands::history::history_clear(&state).unwrap();

    assert!(resolution(&state, PAGELESS).is_none(), "every row goes");
    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
}

// A removal that fails part-way is retried, and the retry finds the
// other key only through the resolution rows that name it. So a
// failure must not come after those rows are gone and before the
// key's numbering is.

/// Make the cache refuse to delete any row whose key starts `prefix`.
fn refuse_deletes(state: &AppState, prefix: &str) {
    state
        .cache_pool
        .get()
        .unwrap()
        .execute_batch(&format!(
            "CREATE TRIGGER refused BEFORE DELETE ON meta_cache \
             WHEN old.key LIKE '{prefix}%' BEGIN SELECT RAISE(ABORT, 'refused'); END;"
        ))
        .unwrap();
}

fn allow_deletes(state: &AppState) {
    state
        .cache_pool
        .get()
        .unwrap()
        .execute_batch("DROP TRIGGER refused;")
        .unwrap();
}

#[test]
fn a_delete_retried_after_the_skip_times_failed_takes_the_other_keys_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    seed_skips(&state);
    refuse_deletes(&state, "aniskip:");
    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").is_err());
    allow_deletes(&state);

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
}

#[test]
fn a_clear_retried_after_the_skip_times_failed_takes_the_other_keys_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    seed_skips(&state);
    refuse_deletes(&state, "aniskip:");
    assert!(crate::commands::history::history_clear(&state).is_err());
    allow_deletes(&state);

    crate::commands::history::history_clear(&state).unwrap();

    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
}

/// The page's rows are deleted one by one: one that refuses, after
/// another was taken, still leaves the retry the taken row's key.
#[test]
fn a_delete_retried_after_a_resolution_row_failed_takes_the_other_keys_numbering() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    other_key_leftovers(&state);
    let mut third = cached();
    third.show_id = "third-show-5".into();
    let refused = "play:v14:The Show:sub:best:9:::";
    play_resolution_cache::store(&state, page_77(&state), refused, &third);
    refuse_deletes(&state, refused);
    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").is_err());
    allow_deletes(&state);

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert_eq!(crate::commands::numbering_offset::get(&state, SHOW), 0);
}

/// A row from before rows recorded the Kitsu id is known by its
/// mapping, and the retry finds the show's page through it: a failure
/// part-way must not have taken the mapping already.
#[test]
fn a_retried_delete_still_knows_an_older_rows_page_by_its_mapping() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, "hianime:the-show-100");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "allmanga2kitsu:v{}:hianime:the-show-100",
            crate::commands::kitsu::ALLMANGA_KITSU_VERSION
        ),
        "77",
        3600,
    )
    .unwrap();
    let warm = page_77(&state);
    stamp_numbering(&state, &native(), warm);
    play_resolution_cache::store(&state, warm, KEY, &cached());
    seed_skips(&state);
    refuse_deletes(&state, "aniskip:");
    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").is_err());
    allow_deletes(&state);

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert!(!skips_left(&state), "the page's skip times");
    assert_eq!(left(&state), (0, 0, false), "the other key's");
}

/// The retry of a delete whose history write failed has lost the
/// mapping an older row's Kitsu id was known by: the removal must still
/// stand against a skip-time lookup for that id begun before it.
#[test]
fn a_retried_delete_still_stands_against_a_lookup_by_its_mappings_id() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row(&state, "hianime:the-show-100");
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!(
            "allmanga2kitsu:v{}:hianime:the-show-100",
            crate::commands::kitsu::ALLMANGA_KITSU_VERSION
        ),
        "77",
        3600,
    )
    .unwrap();
    let begun = epoch(&state.history_path);
    std::fs::create_dir(tmp.path().join("history.new")).unwrap();
    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").is_err());
    std::fs::remove_dir(tmp.path().join("history.new")).unwrap();

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert!(crate::history::guard::hold(&state.history_path, |held| {
        held.kitsu_removed_since(begun, "77")
    }));
}

/// A provider can rename a show, and the row takes the new title. The
/// title match Continue Watching stored under the old title names the
/// show's Kitsu entry, and goes with the row.
#[test]
fn a_delete_takes_the_title_match_stored_under_the_rows_old_title() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_row_of_page(&state, "hianime:the-show-100", "77");
    let old = format!(
        "{}1",
        crate::commands::kitsu::title_match_prefix(
            Some(crate::scraper::provider::ProviderId::Hianime),
            "The Show"
        )
    );
    crate::cache::meta_cache_put(&state.cache_pool, &old, "77", 3600).unwrap();
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "2".into(),
            id: "hianime:the-show-100".into(),
            title: "The Show: Renamed".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .unwrap();

    assert!(crate::commands::history::history_delete(&state, "hianime:the-show-100").unwrap());

    assert_eq!(
        crate::cache::meta_cache_get(&state.cache_pool, &old).unwrap(),
        None
    );
}

/// A play's row is the user's latest pick only while nothing newer has
/// been recorded: a watch of a later episode recorded while the play
/// resolved keeps the row, and the play's late write does not pair its
/// episode with that watch's moment.
#[test]
fn a_play_begun_before_a_watch_leaves_the_watchs_row() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let begun = epoch(&state.history_path);
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "5".into(),
            id: SHOW.into(),
            title: "The Show".into(),
            watched_at: Some(1_000),
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("the later watch");

    write_history(
        &state,
        &native(),
        "2",
        crate::history::guard::Asked { begun, page: None },
        None,
    );
    write_history_on_cache_hit(
        &state,
        &args(),
        &cached(),
        crate::history::guard::Asked { begun, page: None },
    );

    let rows = crate::history::read_all(&state.history_path).unwrap();
    let row = rows.iter().find(|e| e.id == SHOW).expect("row");
    assert_eq!(row.ep_no, "5", "the later watch's episode stands");
}

/// A provider listing [1..7, 7.5, 8, 9]: the recap is slot 8 tagged
/// "7.5", and episodes 8 and 9 are slots 9 and 10. A resolve of
/// `episode` landing on `slot` under `tag`.
fn displaced(slot: u32, tag: &str) -> NativeResolved {
    let mut n = native();
    n.numbering_offset = 0;
    n.resolved_slot = slot;
    n.resolved_tag = Some(tag.into());
    n
}

fn listed_episode(state: &AppState) -> String {
    crate::commands::history::history_list(state)
        .expect("history list")
        .into_iter()
        .find(|e| e.id == SHOW)
        .expect("the show's row")
        .ep_no
}

#[test]
fn a_watched_episode_reads_back_as_itself_after_any_later_resolve() {
    // Watch episode 8 (slot 9), then warm 9 (slot 10) and the recap
    // (slot 8). The row must still name episode 8: storing the slot and
    // translating it through the one stamp the warms replaced read it
    // back as 9, and Continue skipped episode 9.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let watch = displaced(9, "8");
    stamp_numbering(&state, &watch, play);
    write_history(&state, &watch, "8", play, None);
    for (slot, tag) in [(10, "9"), (8, "7.5")] {
        let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
        stamp_numbering(&state, &displaced(slot, tag), warm);
    }
    assert_eq!(listed_episode(&state), "8");
    let row = crate::history::read_all(&state.history_path)
        .expect("read")
        .into_iter()
        .find(|e| e.id == SHOW)
        .expect("row");
    assert_eq!(row.ep_no, "8", "the row holds the episode the user watched");
    assert!(row.own_number, "and says it is the app's own number");
}

#[test]
fn a_watched_recap_reads_back_as_itself() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let recap = displaced(8, "7.5");
    stamp_numbering(&state, &recap, play);
    write_history(&state, &recap, "7.5", play, None);
    let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    stamp_numbering(&state, &displaced(9, "8"), warm);
    assert_eq!(listed_episode(&state), "7.5");
}

#[test]
fn a_row_in_the_apps_own_numbering_ignores_offset_and_stamps() {
    // A continuation listed cumulatively re-listed per season (offset
    // 40 now, 0 before), and a stamp on the row's number: the app's own
    // number needs neither.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "2".into(),
            id: SHOW.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        },
    )
    .expect("write");
    crate::commands::numbering_offset::put_display(&state, SHOW, 40, 2, "41.5");
    assert_eq!(listed_episode(&state), "2");
}

#[test]
fn a_legacy_slot_row_keeps_reading_through_its_stamp_after_a_warm() {
    // A row written before rows carried the app's own number holds the
    // slot (9 for episode 8) and reads through the show's stamp. A warm
    // no longer moves that stamp, so the row keeps reading as 8.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "9".into(),
            id: SHOW.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("write");
    crate::commands::numbering_offset::put_display(&state, SHOW, 0, 9, "8");
    let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    stamp_numbering(&state, &displaced(10, "9"), warm);
    assert_eq!(listed_episode(&state), "8");
}

#[test]
fn a_legacy_continuation_row_keeps_its_offset_after_a_re_listing() {
    // A row written before rows carried the app's own number holds the
    // provider's 41 for the entry's episode 1, read through offset 40.
    // The provider re-lists the cour from 1 (offset 0) and a warm
    // resolves it: the row must still read as episode 1, not 41.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "41".into(),
            id: SHOW.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: false,
        },
    )
    .expect("write");
    crate::commands::numbering_offset::put(&state, SHOW, 40);
    let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let mut relisted = native();
    relisted.numbering_offset = 0;
    stamp_numbering(&state, &relisted, warm);
    assert_eq!(listed_episode(&state), "1");
}

#[test]
fn a_row_in_the_apps_own_numbering_above_the_offset_reads_as_itself() {
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    crate::history::upsert_and_write(
        &state.history_path,
        crate::history::HistoryEntry {
            ep_no: "45".into(),
            id: SHOW.into(),
            title: "The Show".into(),
            watched_at: None,
            kitsu_id: None,
            own_number: true,
        },
    )
    .expect("write");
    crate::commands::numbering_offset::put(&state, SHOW, 40);
    assert_eq!(listed_episode(&state), "45");
}

#[test]
fn a_watch_records_the_episode_the_resolve_matched() {
    // A request can name a row by a tag other than its own (a stitched
    // recap an earlier version tagged "24.5", now "12.5"): the row
    // records the matched episode's own number, not the request's.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let recap = displaced(13, "12.5");
    write_history(&state, &recap, "24.5", play, None);
    assert_eq!(listed_episode(&state), "12.5");
    let watch = crate::commands::play_native_record::Watch::of(&recap, "24.5");
    assert_eq!(watch.ep_no, "12.5");
}

#[test]
fn a_continuations_watch_records_the_entrys_own_number() {
    // Offset 40, the row tagged "41": the entry's episode 1.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let mut first = displaced(1, "41");
    first.numbering_offset = 40;
    write_history(&state, &first, "1", play, None);
    assert_eq!(listed_episode(&state), "1");
    let mut untagged = native();
    untagged.numbering_offset = 0;
    untagged.resolved_slot = 4;
    untagged.resolved_tag = None;
    assert_eq!(
        crate::commands::play_native_record::Watch::of(&untagged, "4").ep_no,
        "4"
    );
}

#[test]
fn a_cached_resolution_records_the_episode_it_matched() {
    let recap = displaced(13, "12.5");
    let cached = crate::commands::play::cached_resolution_for(&recap);
    assert_eq!(cached.played.as_deref(), Some("12.5"));
}

#[test]
fn an_integer_valued_tag_records_the_whole_number() {
    // A provider tag "41.0" under offset 40 is the entry's episode 1,
    // as the request named it; "3.0" at offset 0 is 3.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    let play = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let mut first = displaced(1, "41.0");
    first.numbering_offset = 40;
    write_history(&state, &first, "1", play, None);
    assert_eq!(listed_episode(&state), "1");
    let three = displaced(3, "3.0");
    assert_eq!(
        crate::commands::play_native_record::Watch::of(&three, "3").ep_no,
        "3"
    );
}

#[test]
fn a_matched_row_without_a_number_records_the_request() {
    let blank = displaced(4, "");
    assert_eq!(
        crate::commands::play_native_record::Watch::of(&blank, "4").ep_no,
        "4"
    );
}

#[test]
fn a_former_tag_in_the_sidecar_gives_way_to_the_rows_tag_on_its_next_watch() {
    // A watch of a stitched recap under an earlier version left the
    // history row's slot 13 stamped "24.5". Asked for again, the resolve
    // finds the recap by that former tag and reports its tag now; the
    // watch's stamp then reads the row back as "12.5".
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_former_recap_row(&state);
    let mut recap = native();
    recap.numbering_offset = 0;
    recap.resolved_slot = 13;
    let listed = || {
        crate::commands::history::history_list(&state)
            .expect("list")
            .into_iter()
            .find(|e| e.id == SHOW)
            .expect("row")
            .ep_no
    };
    assert_eq!(listed(), "24.5");
    let again = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    recap.resolved_tag = Some("12.5".into());
    stamp_numbering(&state, &recap, again);
    write_history(&state, &recap, "24.5", again, None);
    assert_eq!(listed(), "12.5");
}

#[test]
fn any_resolve_of_the_show_puts_a_former_tag_in_the_sidecar_right() {
    // The history row's slot 13 was stamped "24.5" by an earlier
    // version. A resolve of any episode of the show — a warm of
    // episode 5 — has the listing at hand and knows slot 13 is "12.5"
    // now: the row reads back as the recap it is from then on.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_former_recap_row(&state);
    let warm = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    let mut five = native();
    five.numbering_offset = 0;
    five.resolved_slot = 5;
    five.resolved_tag = None;
    five.former_tags = vec![(13, "24.5".into(), "12.5".into())];
    stamp_numbering(&state, &five, warm);
    let listed = crate::commands::history::history_list(&state)
        .expect("list")
        .into_iter()
        .find(|e| e.id == SHOW)
        .expect("row")
        .ep_no;
    assert_eq!(listed, "12.5");
}

#[tokio::test]
async fn a_former_tag_repair_survives_the_players_mark_watched() {
    // After the repaired watch, the player marks the episode watched
    // from the cached resolution — keyed by the request, "24.5". That
    // must not put the row back to the former tag.
    let tmp = tempfile::tempdir().unwrap();
    let state = state_in(tmp.path());
    seed_former_recap_row(&state);
    let mut recap = native();
    recap.numbering_offset = 0;
    recap.resolved_slot = 13;
    let again = crate::history::guard::Asked::now(&state.history_path, Some("77"));
    recap.resolved_tag = Some("12.5".into());
    stamp_numbering(&state, &recap, again);
    write_history(&state, &recap, "24.5", again, None);
    let cached = crate::commands::play::cached_resolution_for(&recap);
    let watch = crate::commands::play_cache::cached_watch(&cached, "24.5");
    crate::commands::play_native_record::record_watch(&state, &watch, None).await;
    let listed = crate::commands::history::history_list(&state)
        .expect("list")
        .into_iter()
        .find(|e| e.id == SHOW)
        .expect("row")
        .ep_no;
    assert_eq!(listed, "12.5");
}

/// A history row from before stitched recaps were renumbered: the slot an
/// earlier version stored (13) and the stamp it left, "24.5" — written
/// as that version left them, not through this version's writers.
fn seed_former_recap_row(state: &AppState) {
    let row = crate::history::parse(&format!("13\t{SHOW}\tThe Show\n"))
        .pop()
        .expect("a row");
    crate::history::upsert_and_write(&state.history_path, row).expect("write");
    crate::commands::numbering_offset::put_display(state, SHOW, 0, 13, "24.5");
}

/// The note of which Continue card a row's play came from
/// (`guessed_from`) is settled with the row's write, under the same
/// guard: a write the guard turns away — a play begun before a newer
/// watch of the listing — settles no note, and the newer guessed play's
/// note stands, so Home's card stands for the line the user clicked.
mod card_note_follows_the_row {
    use super::*;
    use crate::commands::play_native_record::{
        record_fresh_watch, record_watch_requested_at, Watch,
    };

    /// A guessed card of another listing whose play landed on `SHOW`.
    const CARD: &str = "hianime:another-listing-5182";

    fn note(state: &AppState) -> Option<String> {
        crate::commands::guessed_from::all(state)
            .unwrap()
            .remove(SHOW)
    }

    fn watch() -> Watch {
        Watch {
            show_id: SHOW.into(),
            title: "The Show".into(),
            ep_no: "3".into(),
        }
    }

    /// The newer play: the guessed card's, its watch recorded on `SHOW`.
    async fn newer_guessed_watch(state: &AppState) {
        let now = crate::history::guard::WatchAsked::now(&state.history_path);
        record_watch_requested_at(state, &watch(), None, now, Some(CARD)).await;
        assert_eq!(note(state).as_deref(), Some(CARD));
    }

    #[tokio::test]
    async fn an_older_fresh_resolve_turned_away_keeps_the_newer_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        let older = no_page(&state);
        newer_guessed_watch(&state).await;
        record_fresh_watch(&state, &native(), "2", older, None, None);
        assert_eq!(note(&state).as_deref(), Some(CARD));
    }

    #[tokio::test]
    async fn an_older_cache_hit_turned_away_keeps_the_newer_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        let older = no_page(&state);
        newer_guessed_watch(&state).await;
        write_history_on_cache_hit(&state, &args(), &cached(), older);
        assert_eq!(note(&state).as_deref(), Some(CARD));
    }

    #[tokio::test]
    async fn an_older_watch_turned_away_keeps_the_newer_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        let older = crate::history::guard::WatchAsked::now(&state.history_path);
        newer_guessed_watch(&state).await;
        record_watch_requested_at(&state, &watch(), None, older, None).await;
        assert_eq!(note(&state).as_deref(), Some(CARD));
    }

    #[tokio::test]
    async fn an_older_guessed_play_turned_away_sets_no_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        let older = no_page(&state);
        let now = crate::history::guard::WatchAsked::now(&state.history_path);
        record_watch_requested_at(&state, &watch(), None, now, None).await;
        record_fresh_watch(&state, &native(), "2", older, None, Some(CARD));
        assert_eq!(note(&state), None);
    }

    #[tokio::test]
    async fn a_guessed_play_of_a_removed_show_sets_no_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        seed_row(&state, SHOW);
        let older = no_page(&state);
        delete_show(&state);
        record_fresh_watch(&state, &native(), "2", older, None, Some(CARD));
        assert_eq!(note(&state), None);
    }

    #[tokio::test]
    async fn an_older_guessed_watch_turned_away_sets_no_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        let older = crate::history::guard::WatchAsked::now(&state.history_path);
        let now = crate::history::guard::WatchAsked::now(&state.history_path);
        record_watch_requested_at(&state, &watch(), None, now, None).await;
        record_watch_requested_at(&state, &watch(), None, older, Some(CARD)).await;
        assert_eq!(note(&state), None);
    }

    #[tokio::test]
    async fn a_guessed_watch_of_a_removed_show_sets_no_note() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        seed_row(&state, SHOW);
        let older = crate::history::guard::WatchAsked::now(&state.history_path);
        delete_show(&state);
        record_watch_requested_at(&state, &watch(), None, older, Some(CARD)).await;
        assert_eq!(note(&state), None);
    }

    #[tokio::test]
    async fn an_accepted_play_of_the_row_itself_clears_it() {
        let tmp = tempfile::tempdir().unwrap();
        let state = state_in(tmp.path());
        newer_guessed_watch(&state).await;
        let later = no_page(&state);
        record_fresh_watch(&state, &native(), "2", later, None, None);
        assert_eq!(note(&state), None);
    }
}
