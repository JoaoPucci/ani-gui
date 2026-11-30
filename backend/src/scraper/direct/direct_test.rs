//! The direct route's client against the hosts as they answer: the
//! recorded pages under `tests/fixtures/direct/` and zokoanime's card
//! under `tests/fixtures/hianime/embed/`, through a transport stub that
//! answers by URL and logs what it was asked.
//!
//! Cases named here are the ones `.handoff/dr/cases.md` lists for the
//! direct route's client: F1M1-1 (megaplay serves), F1M1-2 (megaplay's
//! card, zokoanime serves), F1M1-3 (both cards: the episode's absence),
//! F1M1-4/5 (dub present, dub absent), F1M1-7 (hosts unreachable),
//! F1M1-9 (a page neither card nor player).

use std::collections::HashMap;
use std::sync::Mutex;

use base64::Engine as _;

use super::*;
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};

/// Cowboy Bebop's MyAnimeList entry, which the recorded pages are for.
const MAL: u32 = 1;

fn fixture(path: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .join("tests/fixtures")
        .join(path);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn megaplay_player() -> String {
    fixture("direct/megaplay-player.html")
}

fn megaplay_card() -> String {
    fixture("direct/megaplay-error-card.html")
}

fn zokoanime_card() -> String {
    fixture("hianime/embed/zokoanime-not-found.html")
}

/// A zokoanime player page carrying `src` as its payload, written the
/// way the host writes it: the player's JSON XOR'd under the versioned
/// key and base64'd into `window.__P`.
fn zokoanime_player(src: &str) -> String {
    let json = serde_json::json!({ "src": src, "subtitles": [] }).to_string();
    let key = b"otaku-embed-v1";
    let blob: Vec<u8> = json
        .bytes()
        .enumerate()
        .map(|(i, b)| b ^ key[i % key.len()])
        .collect();
    let encoded = base64::engine::general_purpose::STANDARD.encode(blob);
    format!("<html><body><script>window.__P=\"{encoded}\";</script></body></html>")
}

const MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nv.m3u8\n";

/// The hosts, answering by URL; a URL nobody listed is a dropped
/// connection.
struct Hosts {
    pages: HashMap<String, (u16, String)>,
    stalled: Vec<String>,
    log: Mutex<Vec<FetchRequest>>,
    /// When each request was made, in order: the transport's attempt
    /// stamps, as the gated transport reports them.
    at: Mutex<Vec<tokio::time::Instant>>,
}

impl Hosts {
    fn new() -> Self {
        Self {
            pages: HashMap::new(),
            stalled: Vec::new(),
            log: Mutex::new(Vec::new()),
            at: Mutex::new(Vec::new()),
        }
    }

    fn page(mut self, url: &str, body: impl Into<String>) -> Self {
        self.pages.insert(url.to_string(), (200, body.into()));
        self
    }

    fn status(mut self, url: &str, status: u16) -> Self {
        self.pages.insert(url.to_string(), (status, String::new()));
        self
    }

    /// A host that holds the connection open and never answers `url`.
    fn stalling(mut self, url: &str) -> Self {
        self.stalled.push(url.to_string());
        self
    }

    fn asked(&self) -> Vec<String> {
        self.log
            .lock()
            .expect("log")
            .iter()
            .map(|r| r.url.clone())
            .collect()
    }

    fn referer_of(&self, url: &str) -> Option<String> {
        self.log
            .lock()
            .expect("log")
            .iter()
            .find(|r| r.url == url)
            .and_then(|r| {
                r.headers
                    .iter()
                    .find(|(n, _)| n.eq_ignore_ascii_case("Referer"))
                    .map(|(_, v)| v.clone())
            })
    }
}

#[async_trait::async_trait]
impl Fetch for Hosts {
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        self.at.lock().expect("at").last().copied()
    }

    async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        self.log.lock().expect("log").push(req.clone());
        self.at
            .lock()
            .expect("at")
            .push(tokio::time::Instant::now());
        if self.stalled.contains(&req.url) {
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
        match self.pages.get(&req.url) {
            Some((status, body)) => Ok(FetchResponse {
                status: *status,
                body: body.clone(),
                url: req.url.clone(),
            }),
            None => Err(AniError::Network),
        }
    }
}

fn megaplay(episode: u32, mode: &str) -> String {
    format!("https://megaplay.buzz/stream/mal/{MAL}/{episode}/{mode}")
}

fn zokoanime(episode: u32, mode: &str) -> String {
    format!("https://zokoanime.video/stream/mal/{MAL}/{episode}/{mode}")
}

/// The sources endpoint megaplay's recorded player page names: its
/// player element's `data-id`, asked for the one network the client
/// plays.
const MEGAPLAY_SOURCES: &str = "https://megaplay.buzz/stream/getSourcesNew?id=41019&s=bcdn";

fn show() -> DirectShow {
    DirectShow {
        kitsu_id: "1".into(),
        title: "Cowboy Bebop".into(),
        listing: (1..=26)
            .map(|n| EpisodeRef {
                id: pack(MAL, n),
                number: n,
                number2: None,
                former_tag: None,
                title: None,
            })
            .collect(),
    }
}

fn client(hosts: Hosts) -> DirectClient<Hosts> {
    DirectClient::new(hosts, show())
}

#[test]
fn the_client_names_the_show_it_was_built_for_as_its_pick() {
    let c = client(Hosts::new());
    let (hit, listing) = c.identified().expect("a client known by id");
    assert_eq!(hit.slug, "1", "the show key carries the Kitsu id");
    assert_eq!(hit.title, "Cowboy Bebop");
    assert_eq!(listing, show().listing);
    assert_eq!(c.id(), ProviderId::Megaplay);
}

#[tokio::test]
async fn a_title_finds_nothing_and_no_host_is_asked() {
    let c = client(Hosts::new());
    assert_eq!(c.search("Cowboy Bebop").await.expect("answered"), vec![]);
    assert!(c.transport().asked().is_empty());
}

#[tokio::test]
async fn megaplays_player_page_is_the_mode_present_in_one_request() {
    // F1M1-1
    let c = client(Hosts::new().page(&megaplay(1, "sub"), megaplay_player()));
    assert!(c.has_mode(pack(MAL, 1), "sub").await.expect("answered"));
    assert_eq!(c.transport().asked(), vec![megaplay(1, "sub")]);
}

#[tokio::test]
async fn megaplays_card_sends_the_mode_question_on_to_zokoanime() {
    // F1M1-2
    let c = client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_card())
            .page(
                &zokoanime(1, "sub"),
                zokoanime_player("https://cdn.example/m.m3u8"),
            ),
    );
    assert!(c.has_mode(pack(MAL, 1), "sub").await.expect("answered"));
    assert_eq!(
        c.transport().asked(),
        vec![megaplay(1, "sub"), zokoanime(1, "sub")]
    );
}

#[tokio::test]
async fn both_hosts_cards_are_the_modes_absence() {
    // F1M1-5: a sub-only show asked for dub.
    let c = client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_card())
            .page(&zokoanime(1, "dub"), zokoanime_card()),
    );
    assert!(!c.has_mode(pack(MAL, 1), "dub").await.expect("answered"));
}

#[tokio::test]
async fn a_page_neither_card_nor_player_leaves_the_mode_unknown() {
    // F1M1-9: never an absence the probe would persist.
    let c = client(
        Hosts::new()
            .page(
                &megaplay(1, "sub"),
                "<html><title>Something else</title></html>",
            )
            .page(&zokoanime(1, "sub"), zokoanime_card()),
    );
    let err = c.has_mode(pack(MAL, 1), "sub").await.expect_err("unknown");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[tokio::test]
async fn hosts_that_do_not_answer_leave_the_mode_unknown() {
    // F1M1-7
    let c = client(Hosts::new());
    let err = c
        .has_mode(pack(MAL, 1), "sub")
        .await
        .expect_err("unreachable");
    assert!(matches!(err, AniError::Network), "{err:?}");
}

#[tokio::test]
async fn an_episode_streams_from_megaplays_sources_with_megaplays_origin_as_referer() {
    // F1M1-1, F1M1-4
    let master = "https://cdn.example/bebop/master.m3u8";
    let sources = format!(r#"{{"sources":{{"file":"{master}"}},"tracks":[]}}"#);
    let c = client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(
                "https://megaplay.buzz/stream/getSourcesNew?id=41019&s=bcdn",
                sources,
            )
            .page(master, MASTER),
    );
    let stream = c
        .stream_for(pack(MAL, 1), "dub", crate::scraper::hls::MASTER)
        .await
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    // The page is asked as megaplay's own, as no site sent the viewer.
    assert_eq!(
        c.transport().referer_of(&megaplay(1, "dub")).as_deref(),
        Some("https://megaplay.buzz/")
    );
    assert!(c
        .transport()
        .asked()
        .contains(&MEGAPLAY_SOURCES.to_string()));
}

#[tokio::test]
async fn megaplays_card_steps_the_walk_on_to_zokoanimes_payload() {
    // F1M1-2
    let master = "https://zcdn.example/bebop/master.m3u8";
    let c = client(
        Hosts::new()
            .page(&megaplay(2, "sub"), megaplay_card())
            .page(&zokoanime(2, "sub"), zokoanime_player(master))
            .page(master, MASTER),
    );
    let stream = c
        .stream_for(pack(MAL, 2), "sub", crate::scraper::hls::MASTER)
        .await
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
}

#[tokio::test]
async fn both_hosts_cards_are_the_episodes_absence_not_a_server_failure() {
    // F1M1-3: the 404 the episode step reads as the episode's absence.
    let c = client(
        Hosts::new()
            .page(&megaplay(27, "sub"), megaplay_card())
            .page(&zokoanime(27, "sub"), zokoanime_card()),
    );
    let err = c
        .stream_for(pack(MAL, 27), "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("absent");
    assert!(matches!(err, AniError::Upstream { status: 404 }), "{err:?}");
}

#[tokio::test]
async fn hosts_that_do_not_answer_are_the_stream_server_failing() {
    // F1M1-7: what sends the walk on to the next provider.
    let c = client(Hosts::new());
    let err = c
        .stream_for(pack(MAL, 1), "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unreachable");
    assert!(
        matches!(err, AniError::StreamServerFailed { .. }),
        "{err:?}"
    );
}

#[test]
fn megaplays_error_card_is_its_absence_and_its_player_page_is_not() {
    assert!(crate::scraper::embed_hosts::megaplay::is_error_card(
        &megaplay_card()
    ));
    assert!(!crate::scraper::embed_hosts::megaplay::is_error_card(
        &megaplay_player()
    ));
    assert!(!crate::scraper::embed_hosts::megaplay::is_error_card(
        &zokoanime_card()
    ));
}

#[test]
fn a_walk_over_listed_servers_keeps_reading_megaplays_card_as_a_page_it_does_not_know() {
    // F0-3: hianime's walk meets the card only for a listed row gone
    // bad, and reads it as it always has.
    let listed = HostWalk::new(
        Hosts::new(),
        "hianime",
        "https://hianime.fm/".into(),
        std::time::Duration::from_secs(6),
    );
    assert!(!listed.is_absence(&megaplay_card()));
    assert!(listed.is_absence(&zokoanime_card()));
}

#[tokio::test]
async fn both_hosts_answering_gone_is_the_modes_absence() {
    // A 410 is the not-found shape the episode step reads as absence;
    // the mode question reads it the same way.
    let c = client(
        Hosts::new()
            .status(&megaplay(1, "dub"), 410)
            .status(&zokoanime(1, "dub"), 404),
    );
    assert!(!c.has_mode(pack(MAL, 1), "dub").await.expect("answered"));
}

#[tokio::test]
async fn a_stalled_megaplay_page_leaves_the_mode_question_to_zokoanime() {
    // F1M1-7: one host holding its connection open costs that page's
    // bound, not the probe's whole attempt.
    let c = DirectClient::new(
        Hosts::new().stalling(&megaplay(1, "sub")).page(
            &zokoanime(1, "sub"),
            zokoanime_player("https://cdn.example/m.m3u8"),
        ),
        show(),
    )
    .with_server_budget(std::time::Duration::from_millis(60));
    let answered = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        c.has_mode(pack(MAL, 1), "sub"),
    )
    .await
    .expect("bounded");
    assert!(answered.expect("zokoanime answered"));
}

#[tokio::test]
async fn pages_neither_card_nor_player_are_no_absence_of_the_episode() {
    // F1M1-9: the hosts changed shape under the client — the stream
    // server failing, which fails over, never the episode's absence.
    let odd = "<html><title>Something else</title></html>";
    let c = client(
        Hosts::new()
            .page(&megaplay(1, "sub"), odd)
            .page(&zokoanime(1, "sub"), odd),
    );
    let err = c
        .stream_for(pack(MAL, 1), "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unread");
    assert!(
        matches!(err, AniError::StreamServerFailed { .. }),
        "{err:?}"
    );
}

#[tokio::test]
async fn megaplays_card_beside_an_unreachable_zokoanime_is_no_absence() {
    // zokoanime was never heard from, so the episode may be there.
    let c = client(Hosts::new().page(&megaplay(1, "sub"), megaplay_card()));
    let err = c
        .stream_for(pack(MAL, 1), "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("not served");
    assert!(
        matches!(err, AniError::StreamServerFailed { .. }),
        "{err:?}"
    );
}

#[tokio::test]
async fn a_rate_limit_from_the_second_host_outranks_the_first_hosts_failure() {
    // The rate limit opens the breaker's advertised pause at once, so
    // it is the failure the mode question answers, as the stream walk
    // keeps the loudest of its hosts' failures.
    let c = client(
        Hosts::new()
            .page(
                &megaplay(1, "sub"),
                "<html><title>Something else</title></html>",
            )
            .status(&zokoanime(1, "sub"), 429),
    );
    let err = c.has_mode(pack(MAL, 1), "sub").await.expect_err("limited");
    assert!(
        matches!(
            err,
            AniError::Upstream { status: 429 } | AniError::RateLimited { .. }
        ),
        "{err:?}"
    );
}

#[tokio::test]
async fn the_listing_is_the_shows_alone_and_no_entry_page_is_read() {
    let c = client(Hosts::new());
    assert_eq!(c.episodes("1").await.expect("its own"), show().listing);
    assert!(matches!(
        c.episodes("2").await,
        Err(AniError::Upstream { status: 404 })
    ));
    assert_eq!(c.detail_year("1").await.expect("none"), None);
    assert_eq!(
        c.detail_page("1").await.expect("empty"),
        crate::scraper::provider::EntryPage::default()
    );
    assert!(c.transport().asked().is_empty());
}

#[tokio::test]
async fn the_master_is_megaplays_and_its_playlist_reads_with_the_referer_given() {
    let master = "https://cdn.example/bebop/m.m3u8";
    let sources = format!(r#"{{"sources":{{"file":"{master}"}},"tracks":[]}}"#);
    let c = DirectClient::with_bases(
        Hosts::new()
            .page(&megaplay(3, "sub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, sources)
            .page(master, MASTER),
        show(),
        "https://megaplay.buzz/",
        "https://zokoanime.video",
    );
    let source = c
        .master_playlist_url(pack(MAL, 3), "sub")
        .await
        .expect("served");
    assert_eq!(source.master_url, master);
    assert_eq!(source.referer.as_deref(), Some("https://megaplay.buzz/"));
    let body = c
        .playlist(master, Some("https://megaplay.buzz/"))
        .await
        .expect("a playlist");
    assert_eq!(body, MASTER);
    assert_eq!(
        c.transport().referer_of(master).as_deref(),
        Some("https://megaplay.buzz/")
    );
    // The attempt's bound is told to the walk and taken back.
    c.bound_attempt(Some(tokio::time::Instant::now()));
    c.bound_attempt(None);
    assert!(c.last_attempt_at().is_some(), "the transport's stamp");
}

#[tokio::test]
async fn the_mode_questions_failure_carries_the_attempt_that_met_it() {
    // megaplay's rate limit is the verdict; zokoanime's later answer is
    // not the moment the gate must be told it was observed, or a
    // recovery recorded between the two would not discard it.
    let c = client(
        Hosts::new()
            .status(&megaplay(1, "sub"), 429)
            .page(&zokoanime(1, "sub"), zokoanime_card()),
    );
    let err = c.has_mode(pack(MAL, 1), "sub").await.expect_err("limited");
    assert!(matches!(err, AniError::Upstream { status: 429 }), "{err:?}");
    let at = c.transport().at.lock().expect("at").clone();
    assert_eq!(at.len(), 2);
    assert_eq!(c.last_attempt_at(), Some(at[0]));
}

#[tokio::test]
async fn a_master_with_audio_of_its_own_is_kept_whatever_the_quality() {
    // megaplay's dub masters carry their audio in renditions of their
    // own: a variant alone is silent, so a quality setting keeps the
    // master and the tool selects from it, as on hianime's walk.
    let master = "https://cdn.example/bebop/master.m3u8";
    let sources = format!(r#"{{"sources":{{"file":"{master}"}},"tracks":[]}}"#);
    let dual = fixture("hls/dual_audio_japanese_default.m3u8");
    let c = client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, sources)
            .page(master, dual),
    );
    let stream = c
        .stream_for(pack(MAL, 1), "dub", "720")
        .await
        .expect("served");
    assert_eq!(stream.url, master);
}
