//! An extra the source with a list of its own listed still plays while
//! that source is down: what it remembers names the address on the
//! first site asked by number, which is asked for it as the listing's
//! own play asks it, with the listing's origin as `Referer`, and the
//! source's own site is asked nothing, for the extra or for an episode
//! it remembers nothing of.

use std::sync::{Arc, Mutex};

use axum::http::StatusCode;
use serde_json::json;

use super::{by_number, kitsu, send, told, with};
use crate::api::test_router;
use crate::app::AppState;
use crate::error::AniError;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::direct::Staged;
use crate::scraper::provider::ResolvedStream;
use crate::scraper::table_provider::TableProvider;
use crate::sources::by_number::site::Pages;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{self, memory::testing::page_on};
use crate::sources::{Addressing, Audio, SourceId};

/// Where the listing source's client is pointed.
const LISTING_ORIGIN: &str = "https://listing.invalid";

/// The source with a list of its own.
fn listing() -> SourceId {
    registry::descriptors()
        .find(|d| d.addressing == Addressing::ByOwnListing)
        .expect("a source with a list of its own")
        .id
}

/// The address the listing source's memory names for the recap.
fn recap_page() -> String {
    page_on(0, "stream/s-2/1003/sub")
}

/// A site asked by number that plays every address another catalogue
/// listed for it, logging each with the `Referer` it was asked with,
/// and holds nothing by number.
#[derive(Default)]
struct Addresses {
    asked: Mutex<Vec<(String, String)>>,
    numbered: Mutex<Vec<(u32, u32)>>,
}

#[async_trait::async_trait]
impl Pages for Addresses {
    async fn has(&self, entry: u32, episode: u32, _: Audio) -> Result<bool, AniError> {
        self.numbered.lock().expect("log").push((entry, episode));
        Ok(false)
    }

    async fn resolve(
        &self,
        entry: u32,
        episode: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.numbered.lock().expect("log").push((entry, episode));
        Ok(None)
    }

    async fn resolve_at(
        &self,
        url: &str,
        _quality: &str,
        listed_by: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.asked
            .lock()
            .expect("log")
            .push((url.to_string(), listed_by.to_string()));
        Ok(Some(ResolvedStream {
            url: format!("{url}/master.m3u8"),
            referer: None,
            subtitles: Vec::new(),
            separate_audio: false,
            read_from: Default::default(),
        }))
    }
}

/// The listing source's memory of show 1: its two episodes, a recap
/// 2.5 after them, and a server row for the recap on the first site
/// asked by number.
fn remember_a_recap(state: &AppState) {
    let label = listing().label();
    let copy = format!("{label}:show-1-7");
    let listed = json!({
        "copies": [{
            "label": null,
            "key": copy,
            "title": "Show 1",
            "listed": [[1, "1"], [2, "2"], [3, "2.5"]],
            "offset": 0,
            "unread_past": null,
            "extras": [{ "label": "2.5", "slot": 3, "appended": true }],
            "ids": []
        }],
        "alignment": "Plain"
    });
    let rows = json!({
        "slot": 3,
        "rows": [{ "mode": "sub", "name": "HD-1", "embed_url": recap_page() }]
    });
    let families = (
        crate::cache::families::SOURCE_MEMORY,
        crate::cache::families::SOURCE_MEMORY_ROWS,
    );
    for (key, body) in [
        (format!("{}{label}:1", families.0), listed),
        (format!("{}{label}:1|{copy}|2.5", families.1), rows),
    ] {
        crate::cache::meta_cache_put(&state.cache_pool, &key, &body.to_string(), u64::MAX)
            .expect("the memory is kept");
    }
}

#[tokio::test]
async fn a_recap_remembered_plays_while_the_listing_source_is_down_and_its_site_is_asked_nothing() {
    let kitsu = kitsu().await;
    let walk = registry::legacy_walk();
    let table = Arc::new(TableProvider::unreachable().answering_as(walk[0]));
    let first = Arc::new(Addresses::default());
    let second = Arc::new(StoodIn::holding(1, []));
    let [first_id, second_id] = by_number();
    let mut providers = ProviderSet::listing(walk.clone())
        .with_stub(Arc::clone(&table))
        .with_site(first_id, Arc::clone(&first) as Arc<dyn Pages>)
        .with_site(second_id, second.clone());
    providers.set_origin(walk[0], LISTING_ORIGIN);
    let state = state_providing(&kitsu.uri(), decided(true), providers);
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    remember_a_recap(&state);
    health::record(
        &state.cache_pool,
        listing(),
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    let app = test_router(Arc::clone(&state));

    let asked = with(&json!({ "episode": "2.5" })).to_string();
    let played = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(played.status, StatusCode::OK, "{}", played.body);
    let answer: serde_json::Value = serde_json::from_str(&played.body).expect("a session");
    assert_eq!(answer["episode"], "2.5", "{answer}");
    // The remembered address, asked as the listing's own play asks it.
    assert_eq!(
        *first.asked.lock().expect("log"),
        [(recap_page(), format!("{LISTING_ORIGIN}/"))]
    );
    // Nothing asked the listing source's site, nor any site by number.
    assert_eq!(table.asked(), []);
    assert_eq!(*first.numbered.lock().expect("log"), []);
    assert_eq!(second.asked(), []);

    // An episode it remembers no row for cannot be had from its site
    // while it is down: the play cannot be played now, its site still
    // asked nothing.
    let asked = with(&json!({ "episode": "2" })).to_string();
    let played = told(send(&app, "POST", "/api/play", Some(&asked)).await).await;
    assert_eq!(
        played.status,
        StatusCode::SERVICE_UNAVAILABLE,
        "{}",
        played.body
    );
    assert_eq!(table.asked(), [], "the down source's site was asked");
}
