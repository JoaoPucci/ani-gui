//! The catalogue's rows the Electron end-to-end specs seed, held to
//! what this module reads.
//!
//! With the video sources switched on, a play is placed by what the
//! catalogue keeps of its show, read from Kitsu and kept. A test
//! launch reaches no host beyond its machine, so a spec that plays an
//! episode with the switch on writes those rows itself
//! (`electron/lib/e2e-catalogue.cjs`), with its own SQLite connection,
//! and nothing ties what it writes to what is read here but
//! `electron/e2e/fixtures/catalogue-rows.json`. Its sample's rows,
//! written with the insert the replay rows are written with, place
//! the show here with Kitsu and AniList asking nobody, so a change to
//! a key, a body or the schema fails in this crate's tests, naming the
//! fixture, rather than as a spec whose play cannot be placed.

use serde_json::Value;
use wiremock::MockServer;

use super::*;
use crate::offer::testing::state_switched;
use crate::sources::RequestClass;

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
    let now = i64::try_from(filing::now()).expect("fits");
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
async fn the_seeded_rows_place_the_show_with_nobody_asked() {
    let rows = fixture("catalogue-rows.json");
    let sample = &rows["sample"];
    let kitsu_id = sample["show"]["kitsu"].as_str().expect("kitsu");
    let mal = u32::try_from(sample["show"]["mal"].as_u64().expect("mal")).expect("fits");
    let kitsu = MockServer::start().await;
    let anilist = MockServer::start().await;
    let state = state_switched(&kitsu.uri(), true);
    seeded(&state.cache_pool, &sample["rows"]);
    let on = crate::offer::mode::on_in(&state).await;
    let ask = Ask {
        kitsu_id,
        title: "Stand-in Show",
        aliases: &[],
        episode: None,
    };
    let cx = Cx {
        class: RequestClass::ViewerPlay,
        site: crate::sources::SiteAccess::Open,
    };
    let uri = anilist.uri();
    let seams = Seams {
        anilist: Some(&uri),
        today: 20_794,
    };
    let show = show_at(&state, on, &ask, &cx, &[], &seams).await;
    assert_eq!(show.query.mal_id, Some(mal));
    assert_eq!(show.query.filing, Filing::Alone);
    let entry = &rows["entry"]["body"];
    assert_eq!(
        show.query.episode_count,
        entry["episode_count"]
            .as_u64()
            .map(|n| u32::try_from(n).expect("fits"))
    );
    assert_eq!(show.query.status.as_deref(), entry["status"].as_str());
    assert_eq!(show.query.subtype.as_deref(), entry["subtype"].as_str());
    assert_eq!(show.query.year, Some(2024));
    for (server, name) in [(&kitsu, "Kitsu"), (&anilist, "AniList")] {
        let asked = server.received_requests().await.map_or(0, |r| r.len());
        assert_eq!(asked, 0, "{name} was asked for what the rows keep");
    }
}
