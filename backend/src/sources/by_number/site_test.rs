//! The direct client as the pages a source asked by number reads.

use super::*;
use crate::error::AniError;

#[test]
fn a_read_cut_off_while_the_gate_still_held_it_is_the_gates_and_not_the_sites() {
    // The site never saw the request: the app's own pacing held it.
    let held = admitted(Err::<bool, _>(AniError::Timeout), true);
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    // Cut off with the request let through: the site was silent.
    let silent = admitted(Err::<bool, _>(AniError::Timeout), false);
    assert!(matches!(silent, Err(AniError::Timeout)), "{silent:?}");
    // Anything else passes as it came.
    assert!(matches!(admitted(Ok(true), true), Ok(true)));
    assert!(matches!(
        admitted(Err::<bool, _>(AniError::Network), true),
        Err(AniError::Network)
    ));
    // And the gate's failure counts against no site.
    assert_eq!(
        crate::sources::health::failure_of(&AniError::GateRefused),
        None
    );
}

/// A transport whose gate holds every request until the client cuts
/// it off: no site ever sees one.
struct Held;

#[async_trait::async_trait]
impl crate::scraper::fetch::Fetch for Held {
    async fn fetch(
        &self,
        _req: &crate::scraper::fetch::FetchRequest,
    ) -> crate::error::Result<crate::scraper::fetch::FetchResponse> {
        Err(AniError::Timeout)
    }

    fn awaiting_admission(&self) -> bool {
        true
    }
}

#[tokio::test]
async fn a_play_cut_off_while_the_gate_held_it_is_the_gates_as_a_check_is() {
    use crate::scraper::direct::{DirectClient, Stage};
    use crate::sources::registry::{clients::direct_site, ORDER};
    let site = direct_site(ORDER[0]).expect("asked by number");
    let pages = DirectClient::new(Held, site);
    let has = Pages::has(&pages, 1, 1, Audio::Sub).await;
    assert!(matches!(has, Err(AniError::GateRefused)), "{has:?}");
    let played = Pages::resolve(&pages, 1, 1, Audio::Sub, crate::scraper::hls::MASTER).await;
    match played {
        Err(staged) => {
            assert_eq!(staged.stage, Stage::Page);
            assert!(
                matches!(staged.error, AniError::GateRefused),
                "{:?}",
                staged.error
            );
        }
        Ok(answer) => panic!("answered {answer:?}"),
    }
}

/// A transport nothing ever answers, whose gate holds every request
/// (`awaiting`) or let every one through.
struct Silent {
    awaiting: bool,
}

#[async_trait::async_trait]
impl crate::scraper::fetch::Fetch for Silent {
    async fn fetch(
        &self,
        _req: &crate::scraper::fetch::FetchRequest,
    ) -> crate::error::Result<crate::scraper::fetch::FetchResponse> {
        std::future::pending().await
    }

    fn awaiting_admission(&self) -> bool {
        self.awaiting
    }
}

#[tokio::test(start_paused = true)]
async fn a_play_cut_at_its_deadline_is_the_sites_silence_unless_the_gate_held_it() {
    use crate::scraper::direct::{DirectClient, Stage};
    use crate::sources::registry::{clients::direct_site, ORDER};
    let site = direct_site(ORDER[0]).expect("asked by number");
    for (awaiting, gates) in [(true, true), (false, false)] {
        let pages = DirectClient::new(Silent { awaiting }, site);
        let by = tokio::time::Instant::now() + std::time::Duration::from_secs(6);
        let has = Pages::has_by(&pages, 1, 1, Audio::Sub, by).await;
        let played =
            Pages::resolve_by(&pages, 1, 1, Audio::Sub, crate::scraper::hls::MASTER, by).await;
        let Err(staged) = played else {
            panic!("answered {played:?}");
        };
        assert_eq!(staged.stage, Stage::Page);
        if gates {
            assert!(matches!(has, Err(AniError::GateRefused)), "{has:?}");
            assert!(
                matches!(staged.error, AniError::GateRefused),
                "{:?}",
                staged.error
            );
        } else {
            assert!(matches!(has, Err(AniError::Timeout)), "{has:?}");
            assert!(
                matches!(staged.error, AniError::Timeout),
                "{:?}",
                staged.error
            );
        }
    }
}

/// Pages that read nothing but by number.
struct ByNumberOnly;

#[async_trait::async_trait]
impl Pages for ByNumberOnly {
    async fn has(&self, _: u32, _: u32, _: Audio) -> Result<bool, AniError> {
        Ok(true)
    }

    async fn resolve(
        &self,
        _: u32,
        _: u32,
        _: Audio,
        _: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        Ok(None)
    }
}

#[tokio::test]
async fn pages_that_read_no_remembered_address_refuse_it_and_measure_nothing() {
    let refused = ByNumberOnly
        .resolve_at(
            "https://host.invalid/e/1",
            "best",
            "https://catalogue.invalid/",
        )
        .await;
    match refused {
        Err(staged) => {
            assert_eq!(staged.stage, crate::scraper::direct::Stage::Page);
            assert!(
                matches!(staged.error, AniError::ParseFailed { .. }),
                "{:?}",
                staged.error
            );
        }
        Ok(answer) => panic!("refused, not {answer:?}"),
    }
    let stream = ResolvedStream {
        url: "https://host.invalid/master.m3u8".to_string(),
        referer: None,
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    };
    assert_eq!(ByNumberOnly.length(&stream).await, None);
}

#[tokio::test]
async fn a_remembered_address_cut_off_while_the_gate_held_it_is_the_gates() {
    use crate::scraper::direct::{DirectClient, Stage};
    use crate::sources::registry::{clients::direct_site, ORDER};
    let site = direct_site(ORDER[0]).expect("asked by number");
    let pages = DirectClient::new(Held, site);
    let url = format!("{}/stream/mal/1/1/sub", site.base());
    match Pages::resolve_at(
        &pages,
        &url,
        crate::scraper::hls::MASTER,
        "https://catalogue.invalid/",
    )
    .await
    {
        Err(staged) => {
            assert_eq!(staged.stage, Stage::Page);
            assert!(
                matches!(staged.error, AniError::GateRefused),
                "{:?}",
                staged.error
            );
        }
        Ok(answer) => panic!("cut off, not {answer:?}"),
    }
    let stream = ResolvedStream {
        url: format!("{}/master.m3u8", site.base()),
        referer: None,
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    };
    assert_eq!(Pages::length(&pages, &stream).await, None);
}
