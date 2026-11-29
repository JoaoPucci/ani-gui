//! hianime's pick checked by the MyAnimeList id its server listing
//! names. Cases F1M1-10, F1M1-11, F1M1-12 and C-6 of
//! `.handoff/dr/cases.md`.

use std::sync::Mutex;

use base64::Engine as _;
use proptest::prelude::*;

use super::*;
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};
use crate::scraper::hianime::{mal_check, HianimeClient};
use crate::scraper::provider::{EpisodeRef, Provider, Vouch};

fn server(url: &str) -> ServerEmbed {
    ServerEmbed {
        mode: "sub".into(),
        name: "ZokoAnime".into(),
        embed_url: url.into(),
    }
}

#[test]
fn the_number_is_zokoanimes_direct_address() {
    let servers = [
        server("https://megaplay.buzz/stream/s-2/163517/sub?s=tcdn"),
        server("https://zokoanime.video/stream/mal/59978/1/sub"),
    ];
    assert_eq!(listed_mal(&servers), Some(59978));
}

#[test]
fn a_listing_without_zokoanimes_direct_address_names_none() {
    // JoJo Part 4's zokoanime row is keyed by the host's own id.
    assert_eq!(
        listed_mal(&[server("https://zokoanime.video/stream/anime/2510/1/sub")]),
        None
    );
    assert_eq!(
        listed_mal(&[server("https://megaplay.buzz/stream/mal/1/1/sub")]),
        None
    );
    assert_eq!(
        listed_mal(&[server("https://zokoanime.video/stream/mal/x/1/sub")]),
        None
    );
    assert_eq!(listed_mal(&[]), None);
}

proptest! {
    #[test]
    fn any_mal_id_reads_back_from_zokoanimes_address(
        mal in any::<u32>(),
        ep in 1u32..2000,
        dub in any::<bool>(),
        before in proptest::collection::vec("[a-z0-9-]{1,8}", 0..3),
    ) {
        let mode = if dub { "dub" } else { "sub" };
        let mut servers: Vec<ServerEmbed> = before
            .iter()
            .map(|p| server(&format!("https://megaplay.buzz/stream/s-2/{p}/{mode}")))
            .collect();
        servers.push(server(&format!("https://zokoanime.video/stream/mal/{mal}/{ep}/{mode}")));
        prop_assert_eq!(listed_mal(&servers), Some(mal));
    }
}

/// hianime's servers endpoint for episode 21418, listing one zokoanime
/// server on `zoko` and one megaplay server.
fn servers_body(zoko: &str) -> String {
    let hash = |u: &str| base64::engine::general_purpose::STANDARD.encode(u);
    let html = format!(
        "<div class=\"ps_-block servers-sub\"><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"{}\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"{}\"></div></div>",
        hash(zoko),
        hash("https://megaplay.buzz/stream/s-2/1/sub")
    );
    serde_json::json!({ "status": true, "html": html }).to_string()
}

struct Site {
    body: String,
    log: Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl Fetch for Site {
    async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        self.log.lock().expect("log").push(req.url.clone());
        Ok(FetchResponse {
            status: 200,
            body: self.body.clone(),
            url: req.url.clone(),
        })
    }
}

fn episodes() -> Vec<EpisodeRef> {
    vec![EpisodeRef {
        id: 21418,
        number: 1,
        number2: None,
        former_tag: None,
        title: None,
    }]
}

fn client(zoko: &str, mal: u32, pool: &crate::cache::SqlitePool) -> HianimeClient<Site> {
    HianimeClient::with_base(
        Site {
            body: servers_body(zoko),
            log: Mutex::new(Vec::new()),
        },
        "http://stub",
    )
    .checking_mal(mal_check::MalCheck {
        mal,
        pool: pool.clone(),
    })
}

#[tokio::test]
async fn a_pick_whose_listing_names_the_shows_id_is_vouched_for_and_kept() {
    // F1M1-10, C-6
    let pool = crate::cache::open_in_memory().expect("pool");
    let c = client("https://zokoanime.video/stream/mal/1/1/sub", 1, &pool);
    let first = c
        .vouches_for("cowboy-bebop-27", &episodes())
        .await
        .expect("read");
    assert_eq!(first, Vouch::Same);
    assert!(!c.screens_by_genre(), "the id decides, not the genre");
    // The number is kept: a second check reads no listing.
    let again = c
        .vouches_for("cowboy-bebop-27", &episodes())
        .await
        .expect("kept");
    assert_eq!(again, Vouch::Same);
    assert_eq!(c.transport().log.lock().expect("log").len(), 1);
}

#[tokio::test]
async fn a_pick_whose_listing_names_another_id_is_another_show() {
    // F1M1-11
    let pool = crate::cache::open_in_memory().expect("pool");
    let c = client("https://zokoanime.video/stream/mal/2/1/sub", 1, &pool);
    let got = c
        .vouches_for("sibling-28", &episodes())
        .await
        .expect("read");
    assert_eq!(got, Vouch::Other);
}

#[tokio::test]
async fn a_pick_whose_listing_names_no_id_is_unnamed_and_kept_for_a_day() {
    // F1M1-12
    let pool = crate::cache::open_in_memory().expect("pool");
    let c = client("https://zokoanime.video/stream/anime/2510/1/sub", 1, &pool);
    let got = c.vouches_for("jojo-29", &episodes()).await.expect("read");
    assert_eq!(got, Vouch::Unnamed);
    let empty = c
        .vouches_for("empty-30", &[])
        .await
        .expect("nothing to read");
    assert_eq!(empty, Vouch::Unnamed);
    // Kept, for a day rather than the filing's month.
    let again = c.vouches_for("jojo-29", &episodes()).await.expect("kept");
    assert_eq!(again, Vouch::Unnamed);
    assert_eq!(c.transport().log.lock().expect("log").len(), 1);
    let key = format!("{}jojo-29", crate::cache::families::HIANIME_MAL);
    let row = crate::cache::meta_cache_row(&pool, &key)
        .expect("read")
        .expect("kept");
    assert!(row.ttl_seconds <= 24 * 60 * 60, "{}", row.ttl_seconds);
}

#[tokio::test]
async fn without_an_id_the_client_checks_nothing_and_screens_by_genre() {
    // F0-1, F1M0-1
    let c = HianimeClient::with_base(
        Site {
            body: String::new(),
            log: Mutex::new(Vec::new()),
        },
        "http://stub",
    );
    assert!(c.screens_by_genre());
    let got = c
        .vouches_for("anything-1", &episodes())
        .await
        .expect("nothing");
    assert_eq!(got, Vouch::Same);
    assert!(c.transport().log.lock().expect("log").is_empty());
}
