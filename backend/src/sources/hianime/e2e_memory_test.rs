//! hianime's memory as the Electron end-to-end specs seed it, held to
//! what this source reads.
//!
//! A spec that shows a recap kept from hianime's listing while hianime
//! cannot be asked writes the memory's rows itself
//! (`electron/lib/e2e-catalogue.cjs`), with its own SQLite connection,
//! and nothing ties what it writes to what is read here but
//! `electron/e2e/fixtures/hianime-memory.json`. Its sample's rows,
//! written with the insert the replay rows are written with, are read
//! here as a show whose recap 12.5 plays from memory, asking no site,
//! so a change to a key, the listing's shape or the rows' fails in this
//! crate's tests, naming the fixture, rather than as a spec whose
//! recap never appears.

use std::sync::Arc;

use serde_json::Value;

use crate::offer::mode::decided;
use crate::offer::testing::{state_providing, NOWHERE};
use crate::provider_set::ProviderSet;
use crate::scraper::provider::ProviderId;
use crate::sources::by_number::site::Pages;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::registry::memory::testing::standing_in;
use crate::sources::{registry, Audio, Filing, ShowQuery, SourceId};

fn fixture(name: &str) -> Value {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../electron/e2e/fixtures")
        .join(name);
    let text = std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    serde_json::from_str(&text).expect("the fixture is JSON")
}

/// Writes `rows` as the spec does: the replay rows' insert, fresh as
/// of now, kept for the replay rows' time.
fn seeded(pool: &crate::cache::SqlitePool, rows: &Value) {
    let replay = fixture("replay-row.json");
    let now = i64::try_from(crate::sources::facts::now()).expect("fits");
    let conn = pool.get().expect("conn");
    for row in rows.as_array().expect("rows") {
        conn.execute(
            replay["insert"].as_str().expect("insert"),
            rusqlite::params![
                row["key"].as_str().expect("key"),
                row["body"].to_string(),
                now,
                replay["ttl_seconds"].as_i64().expect("ttl")
            ],
        )
        .expect("the insert runs against this build's schema");
    }
}

#[tokio::test]
async fn the_seeded_memory_plays_its_recap_with_nobody_asked() {
    let memory = fixture("hianime-memory.json");
    let sample = &memory["sample"];
    // The sites asked by number stood in, holding nothing: a row on
    // their host is one the memory can play, and none is asked.
    let site = Arc::new(StoodIn::holding(5114, []));
    let state = state_providing(
        NOWHERE,
        decided(true),
        standing_in(
            ProviderSet::listing(vec![ProviderId::Hianime]),
            &(Arc::clone(&site) as Arc<dyn Pages>),
        ),
    );
    seeded(&state.cache_pool, &sample["rows"]);
    let show = ShowQuery {
        kitsu_id: sample["kitsu"].as_str().expect("kitsu").to_string(),
        title: "Stand-in Show".to_string(),
        aliases: Vec::new(),
        mal_id: Some(5114),
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Unread,
        episodes: Vec::new(),
    };
    let kept = registry::source(SourceId::Hianime, &state)
        .expect("hianime")
        .kept_playable(&show, Audio::Sub);
    assert_eq!(kept.extras, ["12.5"]);
    assert!(site.asked().is_empty());
    // The templates the spec fills give the sample's keys.
    let kitsu = sample["kitsu"].as_str().expect("kitsu");
    for (template, row) in [&memory["listing"], &memory["rows"]]
        .into_iter()
        .zip(sample["rows"].as_array().expect("rows"))
    {
        let key = template["key"]
            .as_str()
            .expect("key")
            .replace("{kitsu}", kitsu);
        assert_eq!(key, row["key"].as_str().expect("key"));
        assert_eq!(template["body"], row["body"]);
    }
}
