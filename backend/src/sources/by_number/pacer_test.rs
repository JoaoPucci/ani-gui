//! A card's requests to a site: one at a time, a second apart, each
//! cut at its budget, and a request waiting its turn never read as
//! the site's silence.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

use super::*;

/// A site that answers after `after`, or never, logging when each
/// request reached it and how many were in flight at once.
struct Site {
    after: Option<Duration>,
    reached: Mutex<Vec<(u32, Instant)>>,
    in_flight: AtomicUsize,
    most_at_once: AtomicUsize,
}

impl Site {
    fn answering_after(after: Duration) -> Arc<Self> {
        Arc::new(Self {
            after: Some(after),
            reached: Mutex::new(Vec::new()),
            in_flight: AtomicUsize::new(0),
            most_at_once: AtomicUsize::new(0),
        })
    }

    fn silent() -> Arc<Self> {
        Arc::new(Self {
            after: None,
            ..Arc::into_inner(Self::answering_after(Duration::ZERO)).expect("one owner")
        })
    }

    fn reached(&self) -> Vec<(u32, Instant)> {
        self.reached.lock().expect("log").clone()
    }

    async fn answer(&self, episode: u32) {
        self.reached
            .lock()
            .expect("log")
            .push((episode, Instant::now()));
        let now = self.in_flight.fetch_add(1, Ordering::SeqCst) + 1;
        self.most_at_once.fetch_max(now, Ordering::SeqCst);
        match self.after {
            Some(after) => tokio::time::sleep(after).await,
            None => std::future::pending::<()>().await,
        }
        self.in_flight.fetch_sub(1, Ordering::SeqCst);
    }
}

#[async_trait::async_trait]
impl Pages for Site {
    async fn has(&self, _entry: u32, episode: u32, _audio: Audio) -> Result<bool, AniError> {
        self.answer(episode).await;
        Ok(true)
    }

    async fn resolve(
        &self,
        _entry: u32,
        episode: u32,
        _audio: Audio,
        _quality: &str,
    ) -> Result<Option<ResolvedStream>, Staged> {
        self.answer(episode).await;
        Ok(None)
    }
}

/// `ask`, or a failure of the test once three budgets have passed: a
/// request nothing cuts would otherwise wait forever.
async fn bounded<T>(ask: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(CARD_BUDGET * 3, ask)
        .await
        .expect("the request was never cut")
}

fn paced(site: &Arc<Site>) -> Arc<Paced> {
    Arc::new(Paced::new(
        Arc::clone(site) as Arc<dyn Pages>,
        Arc::new(Pacer::default()),
    ))
}

#[tokio::test(start_paused = true)]
async fn one_request_is_in_flight_at_a_time_and_each_starts_a_second_after_the_last() {
    let site = Site::answering_after(Duration::from_millis(300));
    let pages = paced(&site);
    let asks = (1..=4).map(|episode| {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move { pages.has(1, episode, Audio::Sub).await })
    });
    for ask in asks.collect::<Vec<_>>() {
        assert!(matches!(ask.await.expect("joined"), Ok(true)));
    }
    assert_eq!(site.most_at_once.load(Ordering::SeqCst), 1);
    let reached = site.reached();
    assert_eq!(reached.len(), 4);
    for pair in reached.windows(2) {
        assert!(
            pair[1].1 - pair[0].1 >= CARD_SPACING,
            "{reached:?} started closer than a second apart"
        );
    }
}

#[tokio::test(start_paused = true)]
async fn requests_reach_the_site_in_the_order_they_were_asked() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    let mut asks = Vec::new();
    for episode in 1..=5 {
        let pages = Arc::clone(&pages);
        asks.push(tokio::spawn(async move {
            pages.has(1, episode, Audio::Sub).await
        }));
        // Each asks before the next, as cards in a list do.
        tokio::task::yield_now().await;
    }
    for ask in asks {
        ask.await.expect("joined").expect("answered");
    }
    let order: Vec<u32> = site.reached().iter().map(|(episode, _)| *episode).collect();
    assert_eq!(order, [1, 2, 3, 4, 5]);
}

#[tokio::test(start_paused = true)]
async fn a_request_the_site_does_not_answer_is_cut_at_its_budget_as_the_sites_silence() {
    let site = Site::silent();
    let pages = paced(&site);
    let started = Instant::now();
    let answer = bounded(pages.has(1, 1, Audio::Sub)).await;
    assert!(matches!(answer, Err(AniError::Timeout)), "{answer:?}");
    assert_eq!(started.elapsed(), CARD_BUDGET);

    let resolved = bounded(pages.resolve(1, 2, Audio::Sub, "best")).await;
    assert!(matches!(
        resolved,
        Err(Staged {
            stage: Stage::Page,
            error: AniError::Timeout
        })
    ));
}

#[tokio::test(start_paused = true)]
async fn a_request_waiting_its_turn_is_never_cut_by_the_budget() {
    // The first takes five seconds; the four behind it wait their turn
    // far past one budget in all, and each still reaches the site.
    let site = Site::answering_after(Duration::from_secs(5));
    let pages = paced(&site);
    let asks: Vec<_> = (1..=4)
        .map(|episode| {
            let pages = Arc::clone(&pages);
            tokio::spawn(async move { pages.has(1, episode, Audio::Sub).await })
        })
        .collect();
    for ask in asks {
        assert!(matches!(ask.await.expect("joined"), Ok(true)));
    }
    assert_eq!(site.reached().len(), 4);
}

/// Two callers at once on a site that has stopped answering: the one
/// in flight is cut as the site's silence even while another waits,
/// and the one waiting, dropped by its own caller before its turn,
/// never reached the site, said nothing of it, and left the next
/// request its turn.
#[tokio::test(start_paused = true)]
async fn a_concurrent_caller_tells_a_held_request_from_a_silent_site() {
    let site = Site::silent();
    let pages = paced(&site);

    let in_flight = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move { pages.has(1, 1, Audio::Sub).await })
    };
    tokio::task::yield_now().await;
    let held = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move {
            tokio::time::timeout(Duration::from_secs(2), pages.has(1, 2, Audio::Sub)).await
        })
    };

    // The waiting request's caller gives up while it is still held.
    assert!(held.await.expect("joined").is_err(), "it was never held");
    // The one in flight is the site's silence, with another waiting.
    let answer = bounded(in_flight).await.expect("joined");
    assert!(matches!(answer, Err(AniError::Timeout)), "{answer:?}");

    // The dropped request never reached the site, and the next one
    // gets its turn.
    let next = pages.has(1, 3, Audio::Sub);
    let next = tokio::time::timeout(CARD_BUDGET * 2, next).await;
    assert!(matches!(next, Ok(Err(AniError::Timeout))), "{next:?}");
    let reached: Vec<u32> = site.reached().iter().map(|(episode, _)| *episode).collect();
    assert_eq!(reached, [1, 3]);
}
