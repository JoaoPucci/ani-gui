//! The sources as a card's check asks them: each site asked by number
//! at its own pace for cards, shared by every card of one app, and
//! nothing else waiting on it.

use std::sync::Mutex;
use std::time::Duration;

use tokio::time::Instant;

use super::*;
use crate::error::AniError;
use crate::scraper::direct::Staged;
use crate::scraper::provider::ResolvedStream;
use crate::sources::by_number::pacer::CARD_SPACING;
use crate::sources::by_number::site::Pages;
use crate::sources::{Audio, Cx, Filing, RequestClass, ShowQuery, SiteAccess};

/// A site that holds everything, answers after a moment, and logs
/// when each request reached it.
#[derive(Default)]
struct Timed {
    reached: Mutex<Vec<Instant>>,
}

impl Timed {
    fn reached(&self) -> Vec<Instant> {
        self.reached.lock().expect("log").clone()
    }
}

#[async_trait::async_trait]
impl Pages for Timed {
    async fn has(&self, _entry: u32, _episode: u32, _audio: Audio) -> Result<bool, AniError> {
        self.reached.lock().expect("log").push(Instant::now());
        tokio::time::sleep(Duration::from_millis(100)).await;
        Ok(true)
    }

    async fn resolve(
        &self,
        _entry: u32,
        _episode: u32,
        _audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        Ok(None)
    }
}

fn state_with(sites: &[(SourceId, Arc<Timed>)]) -> crate::scratch::Scratch<Arc<AppState>> {
    let mut providers = crate::provider_set::ProviderSet::for_tests();
    for (id, site) in sites {
        providers = providers.with_site(*id, Arc::clone(site) as Arc<dyn Pages>);
    }
    crate::offer::testing::state_providing(
        crate::offer::testing::NOWHERE,
        crate::offer::mode::decided(true),
        providers,
    )
}

/// Kitsu's show `kitsu`, alone on MyAnimeList entry `mal`.
fn show(kitsu: &str, mal: u32) -> ShowQuery {
    ShowQuery {
        kitsu_id: kitsu.to_string(),
        title: String::new(),
        aliases: Vec::new(),
        mal_id: Some(mal),
        episode_count: None,
        year: None,
        subtype: None,
        status: None,
        filing: Filing::Alone,
        episodes: Vec::new(),
    }
}

const CARD: Cx = Cx {
    class: RequestClass::CardCheck,
    site: SiteAccess::Open,
};

fn spaced(reached: &[Instant]) -> bool {
    reached
        .windows(2)
        .all(|pair| pair[1] - pair[0] >= CARD_SPACING)
}

#[tokio::test(start_paused = true)]
async fn every_card_of_one_app_asks_a_site_at_one_pace() {
    let site = Arc::new(Timed::default());
    let state = state_with(&[(SourceId::Megaplay, Arc::clone(&site))]);
    let first = card_source(SourceId::Megaplay, &state).expect("built");
    let second = card_source(SourceId::Megaplay, &state).expect("built");
    let witness = card_witness(SourceId::Megaplay, &state).expect("built");
    let (a, b) = (show("1", 10), show("2", 20));
    let (x, y, z) = tokio::join!(
        first.carries(&CARD, &a, Audio::Sub),
        second.carries(&CARD, &b, Audio::Sub),
        witness.holds(&CARD, 30, 1),
    );
    assert!(x.expect("answered") && y.expect("answered") && z.expect("answered"));
    let reached = site.reached();
    assert_eq!(reached.len(), 3);
    assert!(spaced(&reached), "{reached:?}");
}

#[tokio::test(start_paused = true)]
async fn each_site_has_a_pace_of_its_own() {
    let one = Arc::new(Timed::default());
    let other = Arc::new(Timed::default());
    let state = state_with(&[
        (SourceId::Megaplay, Arc::clone(&one)),
        (SourceId::Zokoanime, Arc::clone(&other)),
    ]);
    let a = card_source(SourceId::Megaplay, &state).expect("built");
    let b = card_source(SourceId::Zokoanime, &state).expect("built");
    let one_show = show("1", 10);
    let started = Instant::now();
    let (x, y) = tokio::join!(
        a.carries(&CARD, &one_show, Audio::Sub),
        b.carries(&CARD, &one_show, Audio::Sub),
    );
    assert!(x.expect("answered") && y.expect("answered"));
    assert_eq!(one.reached(), [started]);
    assert_eq!(other.reached(), [started]);
}

#[tokio::test(start_paused = true)]
async fn nothing_but_a_card_waits_on_a_cards_pace() {
    let site = Arc::new(Timed::default());
    let state = state_with(&[(SourceId::Megaplay, Arc::clone(&site))]);
    let card = card_source(SourceId::Megaplay, &state).expect("built");
    let page = source(SourceId::Megaplay, &state).expect("built");
    let shown = Cx {
        class: RequestClass::ShowPage,
        site: SiteAccess::Open,
    };
    let (a, b) = (show("1", 10), show("2", 20));
    let started = Instant::now();
    // A card asks first; the show's page, asked a moment after, does
    // not wait a second behind it.
    let (x, y) = tokio::join!(
        card.carries(&CARD, &a, Audio::Sub),
        page.carries(&shown, &b, Audio::Sub),
    );
    assert!(x.expect("answered") && y.expect("answered"));
    assert_eq!(site.reached(), [started, started]);
    // And a second card still waits its turn behind the first.
    card.carries(&CARD, &show("3", 30), Audio::Sub)
        .await
        .expect("answered");
    assert!(spaced(&[started, *site.reached().last().expect("asked")]));
}
