//! megaplay's and zokoanime's clients, through a transport stub that
//! answers by URL and logs what it was asked. megaplay's player page
//! and card (`tests/fixtures/direct/`) and zokoanime's card (there,
//! and as reached through hianime in `tests/fixtures/hianime/embed/`)
//! are the sites' own, recorded,
//! and so is megaplay's dub master (`tests/fixtures/hls/`);
//! zokoanime's player page, megaplay's sources answer and the other
//! playlists are written here, in the shapes the readers accept.

use std::collections::HashMap;
use std::sync::Mutex;

use base64::Engine as _;

use super::*;
use crate::error::AniError;
use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};

/// Cowboy Bebop's MyAnimeList entry, which megaplay's recorded pages
/// are for.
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
pub(super) fn zokoanime_player(src: &str) -> String {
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

/// Both sites and their CDNs behind one transport, answering by URL;
/// a URL nobody listed is a dropped connection. Each test lists both
/// sites' pages where it matters that a client asks only its own.
struct Hosts {
    pages: HashMap<String, (u16, String)>,
    /// Addresses a redirect leads away from, and where each ends.
    moved: HashMap<String, String>,
    stalled: Vec<String>,
    log: Mutex<Vec<FetchRequest>>,
}

impl Hosts {
    fn new() -> Self {
        Self {
            pages: HashMap::new(),
            moved: HashMap::new(),
            stalled: Vec::new(),
            log: Mutex::new(Vec::new()),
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

    /// `url` answered with `body` under `status`.
    fn answering(mut self, url: &str, status: u16, body: &str) -> Self {
        self.pages
            .insert(url.to_string(), (status, body.to_string()));
        self
    }

    /// `url` answered from `served`, as after a redirect the transport
    /// followed: what `url` answers, reported as coming from there.
    fn served_from(mut self, url: &str, served: &str) -> Self {
        self.moved.insert(url.to_string(), served.to_string());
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
    async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        self.log.lock().expect("log").push(req.clone());
        if self.stalled.contains(&req.url) {
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
        match self.pages.get(&req.url) {
            Some((status, body)) => Ok(FetchResponse {
                status: *status,
                body: body.clone(),
                url: self.moved.get(&req.url).unwrap_or(&req.url).clone(),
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

/// A sources answer naming `master`, in the clear shape megaplay's
/// reader also accepts.
fn megaplay_sources(master: &str) -> String {
    format!(r#"{{"sources":{{"file":"{master}"}},"tracks":[]}}"#)
}

/// A page that is neither a player nor either site's card.
const ODD: &str = "<html><title>Something else</title></html>";

fn megaplay_client(hosts: Hosts) -> DirectClient<Hosts> {
    DirectClient::new(hosts, DirectSite::Megaplay)
}

fn zokoanime_client(hosts: Hosts) -> DirectClient<Hosts> {
    DirectClient::new(hosts, DirectSite::Zokoanime)
}

/// Whether any request went to a host whose name carries `site`.
fn asked_of(c: &DirectClient<Hosts>, site: &str) -> bool {
    c.transport().asked().iter().any(|url| url.contains(site))
}

#[test]
fn each_site_has_a_name_and_an_origin_of_its_own() {
    assert_eq!(DirectSite::Megaplay.name(), "megaplay");
    assert_eq!(DirectSite::Megaplay.base(), "https://megaplay.buzz");
    assert_eq!(DirectSite::Zokoanime.name(), "zokoanime");
    assert_eq!(DirectSite::Zokoanime.base(), "https://zokoanime.video");
    assert_eq!(megaplay_client(Hosts::new()).site(), DirectSite::Megaplay);
    assert_eq!(zokoanime_client(Hosts::new()).site(), DirectSite::Zokoanime);
}

#[tokio::test]
async fn megaplays_player_page_is_the_episode_present_in_one_request() {
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_player())
            .page(&zokoanime(1, "sub"), zokoanime_card()),
    );
    assert!(c.has(MAL, 1, "sub").await.expect("answered"));
    assert_eq!(c.transport().asked(), vec![megaplay(1, "sub")]);
    // The page is asked as megaplay's own, as no site sent the viewer.
    assert_eq!(
        c.transport().referer_of(&megaplay(1, "sub")).as_deref(),
        Some("https://megaplay.buzz/")
    );
}

#[tokio::test]
async fn zokoanimes_player_page_is_the_episode_present_in_one_request() {
    let c = zokoanime_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_card())
            .page(
                &zokoanime(1, "sub"),
                zokoanime_player("https://cdn.example/m.m3u8"),
            ),
    );
    assert!(c.has(MAL, 1, "sub").await.expect("answered"));
    assert_eq!(c.transport().asked(), vec![zokoanime(1, "sub")]);
    assert_eq!(
        c.transport().referer_of(&zokoanime(1, "sub")).as_deref(),
        Some("https://zokoanime.video/")
    );
}

#[tokio::test]
async fn megaplays_card_is_megaplays_absence_and_zokoanime_is_not_asked() {
    // zokoanime has the episode; that is zokoanime's client's to say.
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_card())
            .page(
                &zokoanime(1, "dub"),
                zokoanime_player("https://cdn.example/m.m3u8"),
            ),
    );
    assert!(!c.has(MAL, 1, "dub").await.expect("answered"));
    assert_eq!(c.transport().asked(), vec![megaplay(1, "dub")]);
}

#[tokio::test]
async fn zokoanimes_card_is_zokoanimes_absence_and_megaplay_is_not_asked() {
    let c = zokoanime_client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(&zokoanime(1, "dub"), zokoanime_card()),
    );
    assert!(!c.has(MAL, 1, "dub").await.expect("answered"));
    assert_eq!(c.transport().asked(), vec![zokoanime(1, "dub")]);
}

#[tokio::test]
async fn a_page_neither_card_nor_player_leaves_the_episode_unknown() {
    // Never an absence a caller would keep.
    let m = megaplay_client(Hosts::new().page(&megaplay(1, "sub"), ODD));
    let err = m.has(MAL, 1, "sub").await.expect_err("unknown");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let z = zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), ODD));
    let err = z.has(MAL, 1, "sub").await.expect_err("unknown");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[tokio::test]
async fn the_other_sites_card_is_not_a_sites_own_absence() {
    // Each client reads the card its own site answers with. The other
    // site's card on its pages is a page it does not recognise: the
    // episode is unknown, to the question and to the stream alike.
    let m = megaplay_client(Hosts::new().page(&megaplay(1, "sub"), zokoanime_card()));
    let err = m.has(MAL, 1, "sub").await.expect_err("unknown");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let err = m
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unread");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let z = zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), megaplay_card()));
    let err = z.has(MAL, 1, "sub").await.expect_err("unknown");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let err = z
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unread");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[tokio::test]
async fn a_site_that_does_not_answer_leaves_the_episode_unknown() {
    for c in [
        megaplay_client(Hosts::new()),
        zokoanime_client(Hosts::new()),
    ] {
        let err = c.has(MAL, 1, "sub").await.expect_err("unreachable");
        assert!(matches!(err, AniError::Network), "{err:?}");
    }
}

#[tokio::test]
async fn an_episode_streams_from_megaplays_sources_with_megaplays_origin_as_referer() {
    let master = "https://cdn.example/bebop/master.m3u8";
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER)
            .page(&zokoanime(1, "dub"), zokoanime_card()),
    );
    let stream = c
        .resolve(MAL, 1, "dub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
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
    assert!(!asked_of(&c, "zokoanime"));
}

#[tokio::test]
async fn an_episode_streams_from_zokoanimes_payload_with_zokoanimes_origin_as_referer() {
    let master = "https://zcdn.example/bebop/master.m3u8";
    let c = zokoanime_client(
        Hosts::new()
            .page(&megaplay(2, "sub"), megaplay_card())
            .page(&zokoanime(2, "sub"), zokoanime_player(master))
            .page(master, MASTER),
    );
    let stream = c
        .resolve(MAL, 2, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
    assert_eq!(
        c.transport().referer_of(&zokoanime(2, "sub")).as_deref(),
        Some("https://zokoanime.video/")
    );
    assert!(!asked_of(&c, "megaplay"));
}

#[tokio::test]
async fn a_sites_card_is_the_episodes_absence_there_not_a_failure() {
    // The site answered with its card: it has nothing at the address.
    // megaplay's card is recorded for an episode past the show's last;
    // zokoanime's, recorded for another entry, is read the same way
    // here.
    let m = megaplay_client(
        Hosts::new()
            .page(&megaplay(27, "sub"), megaplay_card())
            .page(
                &zokoanime(27, "sub"),
                zokoanime_player("https://cdn.example/m.m3u8"),
            ),
    );
    let answer = m
        .resolve(MAL, 27, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered");
    assert_eq!(answer, None);
    assert!(!asked_of(&m, "zokoanime"));
    let z = zokoanime_client(Hosts::new().page(&zokoanime(27, "sub"), zokoanime_card()));
    let answer = z
        .resolve(MAL, 27, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered");
    assert_eq!(answer, None);
}

#[tokio::test]
async fn a_site_that_does_not_answer_fails_the_resolve_as_the_transport_failed() {
    // megaplay's card says nothing of zokoanime: a zokoanime that was
    // never heard from may have the episode, and its client says so,
    // with the failure the transport gave. A caller tells a site it
    // could not reach from a page it could not read by that failure.
    let z = zokoanime_client(Hosts::new().page(&megaplay(1, "sub"), megaplay_card()));
    let err = z
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unreachable");
    assert!(matches!(err, AniError::Network), "{err:?}");
    let m = megaplay_client(Hosts::new());
    let err = m
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unreachable");
    assert!(matches!(err, AniError::Network), "{err:?}");
}

#[tokio::test]
async fn a_player_whose_sources_or_master_do_not_answer_fails_the_resolve_too() {
    // The page answered; what it leads to did not.
    let m = megaplay_client(Hosts::new().page(&megaplay(1, "sub"), megaplay_player()));
    let err = m
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("no sources");
    assert!(matches!(err, AniError::Network), "{err:?}");
    let z = zokoanime_client(Hosts::new().page(
        &zokoanime(1, "sub"),
        zokoanime_player("https://cdn.example/m.m3u8"),
    ));
    let err = z
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("no master");
    assert!(matches!(err, AniError::Network), "{err:?}");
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
fn zokoanimes_card_reader_reads_zokoanimes_card_and_not_megaplays() {
    // The reader the walk of listed servers uses: megaplay's card is
    // no card to it.
    assert!(!crate::scraper::embed_hosts::is_not_found_page(
        &megaplay_card()
    ));
    assert!(crate::scraper::embed_hosts::is_not_found_page(
        &zokoanime_card()
    ));
}

#[tokio::test]
async fn a_site_answering_not_found_or_gone_is_the_episodes_absence_there() {
    // A 404 or a 410 status says what the card says.
    for status in [404, 410] {
        let m = megaplay_client(Hosts::new().status(&megaplay(1, "dub"), status));
        assert!(!m.has(MAL, 1, "dub").await.expect("answered"), "{status}");
        let answer = m
            .resolve(MAL, 1, "dub", crate::scraper::hls::MASTER)
            .await
            .expect("answered");
        assert_eq!(answer, None, "{status}");
        let z = zokoanime_client(Hosts::new().status(&zokoanime(1, "dub"), status));
        assert!(!z.has(MAL, 1, "dub").await.expect("answered"), "{status}");
        let answer = z
            .resolve(MAL, 1, "dub", crate::scraper::hls::MASTER)
            .await
            .expect("answered");
        assert_eq!(answer, None, "{status}");
    }
}

#[tokio::test]
async fn megaplays_sources_endpoint_answering_not_found_is_a_failure_not_megaplays_absence() {
    // megaplay's page named the media: the site said it has the
    // episode. Its sources endpoint answering 404 or 410 after that is
    // the endpoint not serving — moved, or gone — and nothing the
    // site said about the address. The question and the stream do not
    // disagree about one page.
    for status in [404, 410] {
        let c = megaplay_client(
            Hosts::new()
                .page(&megaplay(1, "sub"), megaplay_player())
                .status(MEGAPLAY_SOURCES, status),
        );
        assert!(c.has(MAL, 1, "sub").await.expect("answered"));
        let err = c
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("no sources");
        assert!(
            matches!(err, AniError::Upstream { status: s } if s == status),
            "{err:?}"
        );
    }
}

#[tokio::test]
async fn a_challenge_page_under_a_not_found_status_is_a_refusal_not_the_sites_absence() {
    // A challenge in front of the site is not the site answering. Under
    // a 404 or a 410 status it would read as the site having nothing
    // at the address, and an absence is an answer a caller keeps.
    let challenge = "<html><title>Just a moment...</title></html>";
    for status in [404, 410] {
        let m = megaplay_client(Hosts::new().answering(&megaplay(1, "sub"), status, challenge));
        let err = m.has(MAL, 1, "sub").await.expect_err("refused");
        assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
        let err = m
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("refused");
        assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
        let z = zokoanime_client(Hosts::new().answering(&zokoanime(1, "sub"), status, challenge));
        let err = z.has(MAL, 1, "sub").await.expect_err("refused");
        assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
        let err = z
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("refused");
        assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
    }
}

#[tokio::test]
async fn a_master_the_cdn_no_longer_has_is_a_failure_not_the_sites_absence() {
    // The site answered with a player. The CDN answering 404 or 410
    // for the master is the stream being gone, which is not the site
    // saying it has nothing at the address: the failure is handed on
    // with its status.
    let master = "https://cdn.example/bebop/master.m3u8";
    for status in [404, 410] {
        let z = zokoanime_client(
            Hosts::new()
                .page(&zokoanime(1, "sub"), zokoanime_player(master))
                .status(master, status),
        );
        let err = z
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("gone");
        assert!(
            matches!(err, AniError::Upstream { status: s } if s == status),
            "{err:?}"
        );
        // The page itself was a player: the question says present.
        assert!(z.has(MAL, 1, "sub").await.expect("answered"));
        let m = megaplay_client(
            Hosts::new()
                .page(&megaplay(1, "sub"), megaplay_player())
                .page(MEGAPLAY_SOURCES, megaplay_sources(master))
                .status(master, status),
        );
        let err = m
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("gone");
        assert!(
            matches!(err, AniError::Upstream { status: s } if s == status),
            "{err:?}"
        );
    }
}

#[tokio::test]
async fn a_master_that_is_not_a_playlist_fails_the_resolve() {
    let master = "https://cdn.example/bebop/master.m3u8";
    let c = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), zokoanime_player(master))
            .page(master, ODD),
    );
    let err = c
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("no playlist");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[tokio::test]
async fn a_payload_that_does_not_open_is_neither_a_player_nor_an_absence() {
    // The page carries zokoanime's payload marker and a blob the key
    // does not open: zokoanime changed under the client. Not a player
    // the question may say yes to — and not an absence either, even
    // on a page that carries the card's mark too.
    let broken = r#"<html><script>window.__P="not base64!";</script></html>"#;
    let with_card = format!(r#"{broken}<span class="code">404</span>"#);
    for body in [broken.to_string(), with_card] {
        let c = zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), body));
        let err = c.has(MAL, 1, "sub").await.expect_err("unread");
        assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
        let err = c
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("unread");
        assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    }
}

#[tokio::test(start_paused = true)]
async fn a_stalled_page_costs_the_question_one_requests_worth_of_the_budget() {
    // A site holding its connection open is cut off after one
    // request's allowance of the budget and leaves the episode
    // unknown; it does not hold the question for as long as the
    // transport would wait. Of a 60 ms budget the allowance is 25 ms,
    // and that is what the question took.
    let c = DirectClient::new(
        Hosts::new().stalling(&megaplay(1, "sub")),
        DirectSite::Megaplay,
    )
    .with_server_budget(std::time::Duration::from_millis(60));
    let asked = tokio::time::Instant::now();
    let err = c.has(MAL, 1, "sub").await.expect_err("cut off");
    assert!(matches!(err, AniError::Timeout), "{err:?}");
    assert_eq!(asked.elapsed(), std::time::Duration::from_millis(25));
}

#[tokio::test]
async fn a_page_neither_card_nor_player_is_no_absence_of_the_episode() {
    // The site changed shape under the client: a page it could not
    // read, never the episode's absence.
    // The failure names the site and the address asked.
    for (c, name, url) in [
        (
            megaplay_client(Hosts::new().page(&megaplay(1, "sub"), ODD)),
            "megaplay",
            megaplay(1, "sub"),
        ),
        (
            zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), ODD)),
            "zokoanime",
            zokoanime(1, "sub"),
        ),
    ] {
        let err = c
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("unread");
        let named = matches!(
            &err,
            AniError::ParseFailed { detail }
                if detail.starts_with(&format!("{name}: ")) && detail.ends_with(&url)
        );
        assert!(named, "{err:?}");
    }
}

#[tokio::test]
async fn a_stand_in_origin_is_read_as_the_site_is() {
    // Whatever origin the client is built at, a page of no shape there
    // is a page it could not read: the client built the address.
    let page = "http://127.0.0.1:9/stream/mal/1/1/sub";
    let c = DirectClient::at(
        Hosts::new().page(page, ODD),
        DirectSite::Megaplay,
        "http://127.0.0.1:9",
    );
    let err = c
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("unread");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    assert_eq!(c.transport().asked(), vec![page.to_string()]);
    assert_eq!(
        c.transport().referer_of(page).as_deref(),
        Some("http://127.0.0.1:9/")
    );
}

#[tokio::test]
async fn a_rate_limit_is_the_failure_the_site_is_answered_with() {
    // The limit is the site's answer about the client, not about the
    // episode: never an absence, and handed on with its status.
    let m = megaplay_client(Hosts::new().status(&megaplay(1, "sub"), 429));
    let err = m.has(MAL, 1, "sub").await.expect_err("limited");
    assert!(matches!(err, AniError::Upstream { status: 429 }), "{err:?}");
    let err = m
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("limited");
    assert!(matches!(err, AniError::Upstream { status: 429 }), "{err:?}");
}

#[tokio::test]
async fn a_rendition_is_the_fourth_request_from_megaplays_page_and_the_third_from_a_payload() {
    // The page, megaplay's sources, the master and the rendition the
    // quality picks, each asked once and in that order; a page that
    // carries its payload, as zokoanime's does, has no sources to ask.
    let master = "https://cdn.example/bebop/master.m3u8";
    let rendition = "https://cdn.example/bebop/v.m3u8";
    let segments = "#EXTM3U\n#EXTINF:4,\ns0.ts\n";
    let m = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER)
            .page(rendition, segments),
    );
    let stream = m
        .resolve(MAL, 1, "sub", "1080")
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, rendition);
    assert_eq!(
        m.transport().asked(),
        vec![
            megaplay(1, "sub"),
            MEGAPLAY_SOURCES.to_string(),
            master.to_string(),
            rendition.to_string(),
        ]
    );
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), zokoanime_player(master))
            .page(master, MASTER)
            .page(rendition, segments),
    );
    let stream = z
        .resolve(MAL, 1, "sub", "1080")
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, rendition);
    assert_eq!(
        z.transport().asked(),
        vec![
            zokoanime(1, "sub"),
            master.to_string(),
            rendition.to_string(),
        ]
    );
}

#[tokio::test]
async fn a_page_megaplay_serves_from_a_mirror_is_read_at_the_mirror() {
    // The transport follows redirects. A page that came from one of
    // megaplay's mirrors has its sources asked under the mirror's
    // origin, and the mirror's origin is the referer of the master and
    // of the stream handed on.
    let mirror = "https://megaplay-1.buzz/stream/mal/1/1/sub";
    let mirror_sources = "https://megaplay-1.buzz/stream/getSourcesNew?id=41019&s=bcdn";
    let master = "https://cdn.example/bebop/master.m3u8";
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_player())
            .served_from(&megaplay(1, "sub"), mirror)
            .page(mirror_sources, megaplay_sources(master))
            .page(master, MASTER),
    );
    assert!(c.has(MAL, 1, "sub").await.expect("answered"));
    let stream = c
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay-1.buzz/"));
    let asked = c.transport();
    // The page is asked as megaplay's own; what follows, as the
    // mirror's.
    assert_eq!(
        asked.referer_of(&megaplay(1, "sub")).as_deref(),
        Some("https://megaplay.buzz/")
    );
    assert_eq!(
        asked.referer_of(mirror_sources).as_deref(),
        Some("https://megaplay-1.buzz/")
    );
    assert_eq!(
        asked.referer_of(master).as_deref(),
        Some("https://megaplay-1.buzz/")
    );
    assert!(!asked.asked().contains(&MEGAPLAY_SOURCES.to_string()));
}

#[tokio::test]
async fn a_zokoanime_address_landing_on_a_megaplay_page_is_read_by_the_pages_shape() {
    // A redirect can land zokoanime's address on a page of megaplay's
    // shape. The page names its media, so it is a player, and its
    // sources are asked where the page came from.
    let landed = "https://megaplay.buzz/stream/s-2/41019/sub";
    let master = "https://cdn.example/bebop/master.m3u8";
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), megaplay_player())
            .served_from(&zokoanime(1, "sub"), landed)
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
    );
    assert!(z.has(MAL, 1, "sub").await.expect("answered"));
    let stream = z
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

#[tokio::test]
async fn only_sub_and_dub_are_asked_for() {
    let c = megaplay_client(Hosts::new());
    let err = c.has(MAL, 1, "raw").await.expect_err("no address");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let err = c
        .resolve(MAL, 1, "raw", crate::scraper::hls::MASTER)
        .await
        .expect_err("no address");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    assert!(c.transport().asked().is_empty());
}

#[tokio::test]
async fn a_base_given_with_a_trailing_slash_is_asked_at_the_same_address() {
    let master = "https://cdn.example/bebop/m.m3u8";
    let c = DirectClient::at(
        Hosts::new()
            .page(&megaplay(3, "sub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
        DirectSite::Megaplay,
        "https://megaplay.buzz/",
    );
    let stream = c
        .resolve(MAL, 3, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    // The master is read with megaplay's origin as its referer, as the
    // stream is handed on with it.
    assert_eq!(
        c.transport().referer_of(master).as_deref(),
        Some("https://megaplay.buzz/")
    );
}

#[tokio::test]
async fn a_master_with_audio_of_its_own_is_kept_whatever_the_quality() {
    // megaplay's recorded dub master carries its audio in renditions
    // of their own: a variant alone is silent, so a quality setting
    // keeps the master and the tool selects from it, as on hianime's
    // walk.
    let master = "https://cdn.example/bebop/master.m3u8";
    let dual = fixture("hls/dual_audio_japanese_default.m3u8");
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, dual),
    );
    let stream = c
        .resolve(MAL, 1, "dub", "720")
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
}

#[tokio::test]
async fn a_no_from_a_host_a_redirect_led_to_is_not_the_sites_absence() {
    // The transport follows redirects. A card, or a not-found status,
    // answered by a host the site's address was redirected to is that
    // host's word, not the site's: it is never read as the site having
    // nothing there, which a caller keeps. It is a page that is not
    // the one asked for.
    let elsewhere = "https://parked.example/stream/mal/1/1/sub";
    let cases = [
        (
            DirectSite::Megaplay,
            megaplay(1, "sub"),
            Some(megaplay_card()),
        ),
        (DirectSite::Megaplay, megaplay(1, "sub"), None),
        (
            DirectSite::Zokoanime,
            zokoanime(1, "sub"),
            Some(zokoanime_card()),
        ),
        (DirectSite::Zokoanime, zokoanime(1, "sub"), None),
    ];
    for (site, address, card) in cases {
        let hosts = match &card {
            Some(card) => Hosts::new().page(&address, card.clone()),
            None => Hosts::new().status(&address, 404),
        };
        let c = DirectClient::new(hosts.served_from(&address, elsewhere), site);
        let err = c.has(MAL, 1, "sub").await.expect_err("no absence");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{site:?} {}: {err:?}",
            card.is_some()
        );
        let err = c
            .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect_err("no absence");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{site:?} {}: {err:?}",
            card.is_some()
        );
    }
}

#[tokio::test]
async fn megaplays_no_from_one_of_its_numbered_mirrors_is_megaplays_absence() {
    // A mirror serves megaplay's own pages (`embed_hosts::servers`),
    // so its card and its not-found are megaplay's.
    let mirror = "https://megaplay-2.buzz/stream/mal/1/1/sub";
    for hosts in [
        Hosts::new().page(&megaplay(1, "sub"), megaplay_card()),
        Hosts::new().status(&megaplay(1, "sub"), 410),
    ] {
        let c = megaplay_client(hosts.served_from(&megaplay(1, "sub"), mirror));
        assert!(!c.has(MAL, 1, "sub").await.expect("answered"));
        assert_eq!(
            c.resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
                .await
                .expect("answered"),
            None
        );
    }
    // Not zokoanime's: a megaplay mirror is another site to it.
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), zokoanime_card())
            .served_from(&zokoanime(1, "sub"), mirror),
    );
    assert!(z.has(MAL, 1, "sub").await.is_err());
}

#[tokio::test]
async fn a_no_from_the_stand_in_origin_is_the_sites_absence() {
    let page = "http://127.0.0.1:9/stream/mal/1/1/sub";
    for site in [DirectSite::Megaplay, DirectSite::Zokoanime] {
        let card = match site {
            DirectSite::Megaplay => megaplay_card(),
            DirectSite::Zokoanime => zokoanime_card(),
        };
        let c = DirectClient::at(Hosts::new().page(page, card), site, "http://127.0.0.1:9/");
        assert!(!c.has(MAL, 1, "sub").await.expect("answered"), "{site:?}");
    }
}

/// What the staged resolve said: `Some(stage)` for a failure.
async fn stage_of(c: &DirectClient<Hosts>, mode: &str) -> Option<(Stage, String)> {
    match c
        .resolve_staged(MAL, 1, mode, crate::scraper::hls::MASTER)
        .await
    {
        Ok(_) => None,
        Err(failed) => Some((failed.stage, format!("{:?}", failed.error))),
    }
}

#[tokio::test]
async fn a_failure_of_the_sites_own_pages_is_the_sites() {
    // The page, and megaplay's sources endpoint on the host that
    // served it, are the site's: their failures are the page stage's.
    let cases = [
        megaplay_client(Hosts::new()),
        megaplay_client(Hosts::new().status(&megaplay(1, "sub"), 503)),
        megaplay_client(Hosts::new().page(&megaplay(1, "sub"), ODD)),
        megaplay_client(
            Hosts::new()
                .page(&megaplay(1, "sub"), megaplay_player())
                .status(MEGAPLAY_SOURCES, 500),
        ),
        megaplay_client(Hosts::new().page(&megaplay(1, "sub"), megaplay_player())),
        zokoanime_client(Hosts::new().status(&zokoanime(1, "sub"), 403)),
        zokoanime_client(
            Hosts::new().page(&zokoanime(1, "sub"), "<script>window.__P=\"!!\";</script>"),
        ),
    ];
    for c in &cases {
        let (stage, error) = stage_of(c, "sub").await.expect("a failure");
        assert_eq!(stage, Stage::Page, "{error}");
    }
    // And a failure of the page stage is the failure `resolve` gives.
    let c = megaplay_client(Hosts::new().status(&megaplay(1, "sub"), 503));
    let err = c
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect_err("down");
    assert!(matches!(err, AniError::Upstream { status: 503 }), "{err:?}");
}

#[tokio::test]
async fn a_failure_of_the_stream_a_player_names_is_not_the_sites() {
    // Past a player page, the master and its rendition are the CDN's:
    // the site answered, and their failures are the stream stage's.
    let master = "https://cdn.example/bebop/master.m3u8";
    let cases = [
        zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), zokoanime_player(master))),
        zokoanime_client(
            Hosts::new()
                .page(&zokoanime(1, "sub"), zokoanime_player(master))
                .status(master, 500),
        ),
        zokoanime_client(
            Hosts::new()
                .page(&zokoanime(1, "sub"), zokoanime_player(master))
                .status(master, 404),
        ),
        zokoanime_client(
            Hosts::new()
                .page(&zokoanime(1, "sub"), zokoanime_player(master))
                .page(master, ODD),
        ),
        megaplay_client(
            Hosts::new()
                .page(&megaplay(1, "sub"), megaplay_player())
                .page(MEGAPLAY_SOURCES, megaplay_sources(master))
                .status(master, 503),
        ),
    ];
    for c in &cases {
        let (stage, error) = stage_of(c, "sub").await.expect("a failure");
        assert_eq!(stage, Stage::Stream, "{error}");
    }
}

#[tokio::test]
async fn the_staged_resolve_answers_as_resolve_does() {
    let master = "https://cdn.example/bebop/master.m3u8";
    let served = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), zokoanime_player(master))
            .page(master, MASTER),
    );
    let stream = served
        .resolve_staged(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    let absent = zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), zokoanime_card()));
    assert_eq!(
        absent
            .resolve_staged(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect("answered"),
        None
    );
}

#[tokio::test]
async fn zokoanimes_card_at_its_own_numbered_address_is_its_absence() {
    // Recorded at zokoanime's own address by number, for an id that
    // names no entry and for an episode a show lacks alike.
    let card = fixture("direct/zokoanime-not-found.html");
    let z = zokoanime_client(Hosts::new().page(&zokoanime(1, "sub"), card.clone()));
    assert!(!z.has(MAL, 1, "sub").await.expect("answered"));
    assert_eq!(
        z.resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
            .await
            .expect("answered"),
        None
    );
    // Not megaplay's card: to megaplay's client it is a page that is
    // neither its player nor its absence.
    let m = megaplay_client(Hosts::new().page(&megaplay(1, "sub"), card));
    assert!(matches!(
        m.has(MAL, 1, "sub").await,
        Err(AniError::ParseFailed { .. })
    ));
}

#[tokio::test]
async fn a_stream_is_measured_through_the_hosts_walk_from_its_smallest_rendition() {
    // A master and its one rendition, asked with the stream's referer:
    // the file's length is the sum of the rendition's segments.
    let master = "https://cdn.invalid/1/master.m3u8";
    let rendition = "https://cdn.invalid/1/low.m3u8";
    // Listed smallest first, so the order read is the resolution's.
    let listed = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360\nlow.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=9,RESOLUTION=1920x1080\nhigh.m3u8\n";
    let media = "#EXTM3U\n#EXTINF:600.0,\na.ts\n#EXTINF:840.5,\nb.ts\n#EXT-X-ENDLIST\n";
    let c = megaplay_client(Hosts::new().page(master, listed).page(rendition, media));
    let stream = crate::scraper::provider::ResolvedStream {
        url: master.into(),
        referer: Some("https://megaplay.buzz/".into()),
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    };
    assert_eq!(c.measured(&stream).await, Some(1_440.5));
    assert!(
        !c.transport()
            .asked()
            .iter()
            .any(|url| url.ends_with("high.m3u8")),
        "the larger rendition is not fetched"
    );
    assert_eq!(
        c.transport().referer_of(rendition).as_deref(),
        Some("https://megaplay.buzz/")
    );
}

#[tokio::test]
async fn a_stream_that_cannot_be_read_has_no_length() {
    let c = megaplay_client(Hosts::new());
    let stream = crate::scraper::provider::ResolvedStream {
        url: "https://cdn.invalid/gone/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    };
    assert_eq!(c.measured(&stream).await, None);
}

#[tokio::test(start_paused = true)]
async fn a_play_cut_while_the_stream_stalls_is_cut_at_the_stream_not_the_site() {
    // The site served its player page and its sources: it answered. A
    // master the CDN holds open past the play's deadline is the
    // stream's failure, which says nothing of whether the site
    // answers.
    let master = "https://cdn.example/bebop/master.m3u8";
    let c = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "dub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .stalling(master),
    );
    let by = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
    let played = c
        .resolve_staged_by(MAL, 1, "dub", crate::scraper::hls::MASTER, by)
        .await;
    let Err(staged) = played else {
        panic!("answered {played:?}");
    };
    assert_eq!(staged.stage, Stage::Stream);
    assert!(
        matches!(staged.error, AniError::Timeout),
        "{:?}",
        staged.error
    );
    assert!(c.transport().asked().contains(&master.to_string()));
}

#[tokio::test(start_paused = true)]
async fn a_play_cut_while_the_page_stalls_is_cut_at_the_site() {
    let c = megaplay_client(Hosts::new().stalling(&megaplay(1, "dub")));
    let by = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
    let played = c
        .resolve_staged_by(MAL, 1, "dub", crate::scraper::hls::MASTER, by)
        .await;
    let Err(staged) = played else {
        panic!("answered {played:?}");
    };
    assert_eq!(staged.stage, Stage::Page);
    assert!(
        matches!(staged.error, AniError::Timeout),
        "{:?}",
        staged.error
    );
}

/// A page another catalogue listed for a copy, at an address of
/// megaplay's that names no MyAnimeList number.
const MEGAPLAY_COPY: &str = "https://megaplay.buzz/stream/s-2/5001/sub";

/// The `Referer` of the catalogue that listed a remembered address.
const LISTED_BY: &str = "https://catalogue.invalid/";

#[test]
fn a_page_is_the_site_its_host_is() {
    assert_eq!(
        DirectSite::of_page(MEGAPLAY_COPY),
        Some(DirectSite::Megaplay)
    );
    assert_eq!(
        DirectSite::of_page("https://megaplay-2.buzz/stream/mal/1/1/sub"),
        Some(DirectSite::Megaplay)
    );
    assert_eq!(
        DirectSite::of_page(&zokoanime(1, "sub")),
        Some(DirectSite::Zokoanime)
    );
    assert_eq!(
        DirectSite::of_page("https://vidtube.site/embed/1/sub"),
        None
    );
    assert_eq!(DirectSite::of_page("not a page"), None);
}

#[tokio::test]
async fn a_remembered_address_is_asked_as_the_catalogue_that_listed_it_asks_it() {
    // The catalogue's own play asks the page alone, without the network
    // its listing named, with the catalogue's origin as `Referer`; the
    // page's own requests go as the site's do.
    let master = "https://cdn.example/copy/master.m3u8";
    let m = megaplay_client(
        Hosts::new()
            .page(MEGAPLAY_COPY, megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
    );
    let listed = format!("{MEGAPLAY_COPY}?network=cdn-3");
    let stream = m
        .resolve_at(&listed, crate::scraper::hls::MASTER, LISTED_BY)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, master);
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    assert_eq!(
        m.transport().referer_of(MEGAPLAY_COPY).as_deref(),
        Some(LISTED_BY)
    );
    assert_eq!(m.transport().referer_of(&listed), None);
    let zmaster = "https://zcdn.example/copy/master.m3u8";
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(13, "sub"), zokoanime_player(zmaster))
            .page(zmaster, MASTER),
    );
    let stream = z
        .resolve_at(
            &zokoanime(13, "sub"),
            crate::scraper::hls::MASTER,
            LISTED_BY,
        )
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.url, zmaster);
}

/// A stream read at an address another catalogue listed keeps the host
/// of its page, the site's own included: that catalogue's row was
/// served from this site's page, which is what a debug build's player
/// names it by (`via <host>`). Only a read by number leaves the site's
/// own host out.
#[tokio::test]
async fn a_remembered_address_keeps_the_host_of_its_page() {
    let master = "https://cdn.example/copy/master.m3u8";
    let m = megaplay_client(
        Hosts::new()
            .page(MEGAPLAY_COPY, megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
    );
    let stream = m
        .resolve_at(MEGAPLAY_COPY, crate::scraper::hls::MASTER, LISTED_BY)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.read_from.host.as_deref(), Some("megaplay.buzz"));
    assert_eq!(stream.read_from.server, None);
    let zmaster = "https://zcdn.example/copy/master.m3u8";
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(13, "sub"), zokoanime_player(zmaster))
            .page(zmaster, MASTER),
    );
    let stream = z
        .resolve_at(
            &zokoanime(13, "sub"),
            crate::scraper::hls::MASTER,
            LISTED_BY,
        )
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(stream.read_from.host.as_deref(), Some("zokoanime.video"));
}

#[tokio::test]
async fn a_remembered_address_answering_its_card_or_not_found_or_gone_is_gone() {
    let m = megaplay_client(Hosts::new().page(MEGAPLAY_COPY, megaplay_card()));
    let answer = m
        .resolve_at(MEGAPLAY_COPY, crate::scraper::hls::MASTER, LISTED_BY)
        .await
        .expect("answered");
    assert_eq!(answer, None);
    let z = zokoanime_client(Hosts::new().page(&zokoanime(13, "sub"), zokoanime_card()));
    let answer = z
        .resolve_at(
            &zokoanime(13, "sub"),
            crate::scraper::hls::MASTER,
            LISTED_BY,
        )
        .await
        .expect("answered");
    assert_eq!(answer, None);
    for status in [404, 410] {
        let m = megaplay_client(Hosts::new().status(MEGAPLAY_COPY, status));
        let answer = m
            .resolve_at(MEGAPLAY_COPY, crate::scraper::hls::MASTER, LISTED_BY)
            .await
            .expect("answered");
        assert_eq!(answer, None, "{status}");
    }
}

#[tokio::test]
async fn a_remembered_address_that_fails_otherwise_is_not_gone() {
    // A server error, a page the client does not read, a site that does
    // not answer, and a stream the page named that is not served.
    let cases = [
        Hosts::new().status(MEGAPLAY_COPY, 503),
        Hosts::new().page(MEGAPLAY_COPY, ODD),
        Hosts::new(),
        Hosts::new()
            .page(MEGAPLAY_COPY, megaplay_player())
            .status(MEGAPLAY_SOURCES, 404),
    ];
    for hosts in cases {
        let m = megaplay_client(hosts);
        let failed = m
            .resolve_at_staged(MEGAPLAY_COPY, crate::scraper::hls::MASTER, LISTED_BY)
            .await;
        assert!(failed.is_err(), "{failed:?}");
    }
}

#[tokio::test]
async fn an_address_on_another_sites_host_is_not_asked() {
    let m = megaplay_client(Hosts::new().page(&zokoanime(1, "sub"), zokoanime_card()));
    let failed = m
        .resolve_at(&zokoanime(1, "sub"), crate::scraper::hls::MASTER, LISTED_BY)
        .await;
    assert!(failed.is_err(), "{failed:?}");
    assert!(m.transport().asked().is_empty());
}

/// A stream a site served by number names no server, since no listing
/// named one, and no host when its page was the site's own, a mirror's
/// included: only the host of another site's page a redirect landed
/// on. What is the site's own is the client's to say ([`DirectClient::own`]),
/// so the code that shows the origin knows no site's hosts.
#[tokio::test]
async fn a_stream_names_no_server_and_only_another_sites_host() {
    let master = "https://cdn.example/bebop/master.m3u8";
    let host_of = |stream: crate::scraper::provider::ResolvedStream| {
        assert_eq!(stream.read_from.server, None);
        stream.read_from.host
    };
    let own = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_player())
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
    );
    let stream = own
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(host_of(stream), None);
    // The same read cut at a time, as a source's play asks it.
    let by = tokio::time::Instant::now() + std::time::Duration::from_secs(30);
    let stream = own
        .resolve_staged_by(MAL, 1, "sub", crate::scraper::hls::MASTER, by)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(host_of(stream), None);

    let mirror = "https://megaplay-1.buzz/stream/mal/1/1/sub";
    let mirrored = megaplay_client(
        Hosts::new()
            .page(&megaplay(1, "sub"), megaplay_player())
            .served_from(&megaplay(1, "sub"), mirror)
            .page(
                "https://megaplay-1.buzz/stream/getSourcesNew?id=41019&s=bcdn",
                megaplay_sources(master),
            )
            .page(master, MASTER),
    );
    let stream = mirrored
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(host_of(stream), None);

    let landed = "https://megaplay.buzz/stream/s-2/41019/sub";
    let z = zokoanime_client(
        Hosts::new()
            .page(&zokoanime(1, "sub"), megaplay_player())
            .served_from(&zokoanime(1, "sub"), landed)
            .page(MEGAPLAY_SOURCES, megaplay_sources(master))
            .page(master, MASTER),
    );
    let stream = z
        .resolve(MAL, 1, "sub", crate::scraper::hls::MASTER)
        .await
        .expect("answered")
        .expect("served");
    assert_eq!(host_of(stream).as_deref(), Some("megaplay.buzz"));
}
