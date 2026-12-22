//! Every response the gate lets through says how many times what the steps route reads of
//! the sources' keeping has changed ([`super::FACTS_HEADER`]), and each
//! writer of it moves the count: a hole noted or dropped, a file kept
//! as holding two episodes, or its own alone, or forgotten, a file's
//! length measured or dropped, a page of Kitsu's episodes kept with the
//! switch on (or before the launch's flags are decided), the cache cleared, and a Settings save that changes the
//! list of sources switched off. A card's check that notes a hole is covered beside
//! the other card checks (`availability_by_number_test`).
//!
//! The count is the process's, and tests running beside these move it
//! too. A case asserts it moved across its write: a writer that stopped
//! moving it still fails, unless another test wrote in that moment.

use std::sync::Arc;

use axum::response::Response;

use crate::api::play_routes::tests::{kitsu, seated, send, Holding};
use crate::api::test_router;
use crate::sources::facts::ShowScope;
use crate::sources::joins::{self, Join};
use crate::sources::notes;
use crate::sources::registry::ORDER;
use crate::sources::Audio;

/// The count `response` says.
pub(super) fn facts_of(response: &Response) -> u64 {
    response
        .headers()
        .get(super::FACTS_HEADER)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .expect("the response says the count")
}

/// A writer, named.
type Write<'a> = (&'static str, Box<dyn Fn() + 'a>);

const JOIN: Join = Join {
    first: 1,
    last: 2,
    secs: 2_868,
    split: 1_440,
};

#[tokio::test]
async fn every_response_says_the_count_and_each_writer_moves_it() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let pool = &seated.state.cache_pool;
    let scope = ShowScope::new(ORDER[0], "1", Audio::Sub);
    let at = || async { facts_of(&send(&app, "GET", "/api/app-info", None).await) };
    let spot = notes::Spot {
        source: ORDER[0],
        kitsu_id: "1".into(),
        audio: Audio::Sub,
        at: String::new(),
        episode: 2,
    };
    let writes: [Write<'_>; 7] = [
        (
            "a hole noted",
            Box::new(|| notes::note_not_there_at(pool, &scope, "", 2, 1)),
        ),
        (
            "a length measured",
            Box::new(|| notes::note_length(pool, &spot, 1_440.0)),
        ),
        (
            "a file found wrong, its length dropped",
            Box::new(|| notes::note_bad(pool, &spot, 1)),
        ),
        (
            "a hole dropped",
            Box::new(|| notes::note_there_at(pool, &scope, "", 2)),
        ),
        (
            "a join recorded",
            Box::new(|| joins::record(pool, &scope, JOIN)),
        ),
        (
            "a join forgotten",
            Box::new(|| joins::forget(pool, &scope, 1)),
        ),
        (
            "a file alone",
            Box::new(|| joins::note_alone(pool, &scope, 1)),
        ),
    ];
    for (what, write) in writes {
        let before = at().await;
        write();
        assert!(at().await > before, "{what} moves the count");
    }
    let batch = r#"{"kitsu_ids":["1"],"mode":"sub"}"#;
    let read = send(&app, "POST", "/api/availability/batch", Some(batch)).await;
    let before = facts_of(&read);
    let cleared = send(&app, "DELETE", "/api/cache", None).await;
    assert!(
        facts_of(&cleared) > before,
        "the cache cleared moves the count"
    );
}

/// The count moves once the change is written, never before it: a
/// response that says the new count before the row lands would let the
/// renderer ask the steps, read the old row, and keep that answer
/// against the new count. Each writer's row is watched as it lands,
/// and the count must move after that moment.
#[tokio::test]
async fn the_count_moves_once_the_change_is_written() {
    use std::cell::Cell;
    use std::rc::Rc;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let pool = &seated.state.cache_pool;
    let scope = ShowScope::new(ORDER[0], "1", Audio::Sub);
    let writes: [Write<'_>; 3] = [
        (
            "a hole noted",
            Box::new(|| notes::note_not_there_at(pool, &scope, "", 2, 1)),
        ),
        (
            "a join recorded",
            Box::new(|| joins::record(pool, &scope, JOIN)),
        ),
        (
            "a file alone",
            Box::new(|| joins::note_alone(pool, &scope, 1)),
        ),
    ];
    for (what, write) in writes {
        let at_put = Rc::new(Cell::new(None));
        let seen = Rc::clone(&at_put);
        let watching = crate::cache::put_observer::observe_puts(move |_| {
            seen.set(Some(crate::sources::kept_revision::now()));
        });
        write();
        drop(watching);
        let at_put = at_put.get().expect("the writer stores its row");
        assert!(
            crate::sources::kept_revision::now() > at_put,
            "{what} moves the count after its row is written"
        );
    }
}

/// Switching a source off or on changes which sources' joins the steps
/// route reads, so the settings saved with a different list of sources
/// off move the count, and saved with the same list do not need to.
#[tokio::test]
async fn a_source_switched_off_or_on_moves_the_count() {
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let app = test_router(Arc::clone(&seated.state));
    let read =
        crate::api::play_routes::tests::told(send(&app, "GET", "/api/settings", None).await).await;
    let mut config: serde_json::Value = serde_json::from_str(&read.body).expect("the settings");
    for off in [vec![ORDER[0].label()], vec![]] {
        config["sources_off"] = serde_json::json!(off);
        let body = config.to_string();
        let before = facts_of(&send(&app, "GET", "/api/app-info", None).await);
        let saved = send(&app, "PUT", "/api/settings", Some(&body)).await;
        assert!(saved.status().is_success(), "the settings saved");
        assert!(
            facts_of(&saved) > before,
            "the sources off as {off:?} move the count"
        );
    }
}

/// As [`the_count_moves_once_the_change_is_written`], for a change that
/// drops its row: the count moves after the row is gone.
#[tokio::test]
async fn the_count_moves_once_a_dropped_row_is_gone() {
    use std::cell::Cell;
    use std::rc::Rc;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let pool = &seated.state.cache_pool;
    let scope = ShowScope::new(ORDER[0], "1", Audio::Sub);
    // Each write sets the row up, then the drop is watched.
    let drops: [(Write<'_>, Write<'_>); 3] = [
        (
            (
                "",
                Box::new(|| notes::note_not_there_at(pool, &scope, "", 2, 1)),
            ),
            (
                "a hole dropped",
                Box::new(|| notes::note_there_at(pool, &scope, "", 2)),
            ),
        ),
        (
            ("", Box::new(|| joins::record(pool, &scope, JOIN))),
            (
                "a join forgotten",
                Box::new(|| joins::forget(pool, &scope, 1)),
            ),
        ),
        (
            ("", Box::new(|| joins::note_alone(pool, &scope, 1))),
            (
                "the last file alone dropped",
                Box::new(|| joins::record(pool, &scope, JOIN)),
            ),
        ),
    ];
    for ((_, set_up), (what, drop_it)) in drops {
        set_up();
        let at_drop = Rc::new(Cell::new(None));
        let seen = Rc::clone(&at_drop);
        let watching = crate::cache::put_observer::observe_drops(move |_| {
            seen.set(Some(crate::sources::kept_revision::now()));
        });
        drop_it();
        drop(watching);
        let at_drop = at_drop.get().expect("the writer drops its row");
        assert!(
            crate::sources::kept_revision::now() > at_drop,
            "{what} moves the count after its row is dropped"
        );
    }
}

/// A page of Kitsu's episodes kept moves the count: the steps route
/// reads Kitsu's lengths from the pages kept, to judge a file measured
/// at an episode inside a joined file.
#[tokio::test]
async fn a_page_of_kitsus_episodes_kept_moves_the_count() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, ResponseTemplate};

    let kitsu = kitsu().await;
    Mock::given(method("GET"))
        .and(path("/anime/1/episodes"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"data":[]}"#))
        .mount(&kitsu)
        .await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let before = crate::sources::kept_revision::now();
    crate::commands::kitsu::kitsu_episodes_with(&seated.state, "1", 1, true)
        .await
        .expect("the page read");
    assert!(
        crate::cache::meta_cache_get(&seated.state.cache_pool, "kitsu:episodes:1:p1")
            .expect("the cache reads")
            .is_some(),
        "the page is kept"
    );
    assert!(
        crate::sources::kept_revision::now() > before,
        "a page kept moves the count"
    );
}

/// A page of Kitsu's episodes fetched while the launch's flags are still
/// being decided is answered without waiting for them. Whether keeping
/// it moves the count depends on the mode, which waits up to three
/// seconds for the flags ([`crate::flags::store::SETTLE_LIMIT`]); a
/// Home card waits a second for its episode details before it settles
/// on the poster, and the page itself has nothing to wait on. A count
/// moved for nothing costs the renderer a re-read of its steps answers.
#[tokio::test]
async fn a_page_kept_before_the_flags_are_decided_is_not_held_for_them() {
    use wiremock::matchers::{method, path};
    use wiremock::{Mock, ResponseTemplate};

    let kitsu = kitsu().await;
    Mock::given(method("GET"))
        .and(path("/anime/1/episodes"))
        .respond_with(ResponseTemplate::new(200).set_body_string(r#"{"data":[]}"#))
        .mount(&kitsu)
        .await;
    let flags = crate::flags::FlagStore::pending(crate::flags::DECLARED);
    let state = crate::offer::testing::state(&kitsu.uri(), flags.clone());
    let before = crate::sources::kept_revision::now();
    let read = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        crate::commands::kitsu::kitsu_episodes_with(&state, "1", 1, true),
    )
    .await;
    assert!(
        !flags.is_settled(),
        "the read decided the launch's flags by waiting them out"
    );
    read.expect("the page waited for the launch's flags")
        .expect("the page read");
    assert!(
        crate::sources::kept_revision::now() > before,
        "a page kept before the mode is known moves the count"
    );
}

/// Only the steps route with the switch on reads Kitsu's lengths, so,
/// once the launch's flags are decided, only then does a page of Kitsu's
/// episodes kept move the count: with it off, every page the catalogue
/// reads leaves the renderer's steps answers standing, as before.
#[tokio::test]
async fn a_page_of_kitsus_episodes_moves_the_count_only_with_the_switch_on() {
    let kitsu = kitsu().await;
    for on in [true, false] {
        let seated = seated(&kitsu, on, &Holding::everything());
        assert_eq!(
            crate::commands::kitsu::page_moves_facts(&seated.state).await,
            on,
            "switch on: {on}"
        );
    }
}

/// Whether a show's notes hold its episodes back turns on Kitsu's entry
/// as the app keeps it ([`crate::sources::notes::holds_kept`]), which
/// the steps route reads for a hole. So keeping an entry that changes
/// it moves the count once the row is written: here the first entry
/// kept for a show, finished, which makes a note hold.
#[tokio::test]
async fn an_entry_that_changes_whether_a_note_holds_moves_the_count() {
    use std::cell::Cell;
    use std::rc::Rc;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let at_put = Rc::new(Cell::new(None));
    let seen = Rc::clone(&at_put);
    let watching = crate::cache::put_observer::observe_puts(move |key| {
        if key.starts_with(crate::cache::families::KITSU_ANIME) {
            seen.set(Some(crate::sources::kept_revision::now()));
        }
    });
    crate::commands::kitsu::warm_anime_detail_cache(&seated.state, &finished_entry("4401"));
    drop(watching);
    let at_put = at_put.get().expect("the entry is kept");
    assert!(
        crate::sources::kept_revision::now() > at_put,
        "a kept entry that makes a note hold moves the count after its row is written"
    );
}

/// Kitsu's entry for `id`, finished, as Kitsu serves it.
fn finished_entry(id: &str) -> crate::meta::kitsu::KitsuAnimeRef {
    serde_json::from_value(serde_json::json!({
        "id": id,
        "canonical_title": "A Film",
        "titles": {},
        "abbreviated_titles": [],
        "episode_count": 1,
        "subtype": "movie",
        "status": "finished",
        "cover_image": { "tiny": null, "small": null, "large": null, "original": null }
    }))
    .expect("an entry")
}
