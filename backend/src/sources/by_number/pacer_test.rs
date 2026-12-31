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
    /// What the site's stream measures, in seconds.
    measures: Option<f64>,
    reached: Mutex<Vec<(u32, Instant)>>,
    in_flight: AtomicUsize,
    most_at_once: AtomicUsize,
}

impl Site {
    fn answering_after(after: Duration) -> Arc<Self> {
        Arc::new(Self {
            after: Some(after),
            measures: None,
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

    async fn length(&self, _stream: &ResolvedStream) -> Option<f64> {
        self.measures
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

fn stream() -> ResolvedStream {
    ResolvedStream {
        url: "https://cdn.invalid/1/1/master.m3u8".to_string(),
        referer: None,
        subtitles: Vec::new(),
        read_from: Default::default(),
        separate_audio: false,
    }
}

/// A request with a deadline of its own, a play's, waits its turn as
/// any other; once sent it is cut at the earlier of its deadline and
/// the budget, which is the site's silence.
#[tokio::test(start_paused = true)]
async fn a_request_with_a_deadline_is_cut_at_its_deadline_or_its_budget_whichever_comes_first() {
    let site = Site::silent();
    let pages = paced(&site);

    let started = Instant::now();
    let soon = started + Duration::from_secs(2);
    let answer = bounded(pages.has_by(1, 1, Audio::Sub, soon)).await;
    assert!(matches!(answer, Err(AniError::Timeout)), "{answer:?}");
    assert_eq!(Instant::now(), soon);

    let started = Instant::now();
    let late = started + CARD_BUDGET * 2;
    let resolved = bounded(pages.resolve_by(1, 2, Audio::Sub, "best", late)).await;
    assert!(
        matches!(
            resolved,
            Err(Staged {
                stage: Stage::Page,
                error: AniError::Timeout
            })
        ),
        "{resolved:?}"
    );
    assert_eq!(started.elapsed(), CARD_BUDGET);
    assert_eq!(site.reached().len(), 2);
}

/// A request whose deadline passes while it waits its turn never
/// reached the site: it is the app's own hold, which counts against no
/// source, and it gives up no turn of the requests behind it.
#[tokio::test(start_paused = true)]
async fn a_request_whose_deadline_passes_while_it_waits_its_turn_is_held_not_the_sites_silence() {
    let site = Site::answering_after(Duration::from_secs(3));
    let pages = paced(&site);
    let first = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move { pages.has(1, 1, Audio::Sub).await })
    };
    tokio::task::yield_now().await;

    let by = Instant::now() + Duration::from_secs(1);
    let held = bounded(pages.has_by(1, 2, Audio::Sub, by)).await;
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    let by = Instant::now() + Duration::from_secs(1);
    let held = bounded(pages.resolve_by(1, 3, Audio::Sub, "best", by)).await;
    assert!(
        matches!(
            held,
            Err(Staged {
                stage: Stage::Page,
                error: AniError::GateRefused
            })
        ),
        "{held:?}"
    );

    assert!(matches!(first.await.expect("joined"), Ok(true)));
    // Neither held request reached the site, and the next is sent in
    // its turn: a second after the first started.
    let next = bounded(pages.has(1, 4, Audio::Sub)).await;
    assert!(matches!(next, Ok(true)), "{next:?}");
    let reached: Vec<u32> = site.reached().iter().map(|(episode, _)| *episode).collect();
    assert_eq!(reached, [1, 4]);
}

/// A deadline that cannot be met by the time the site's spacing lets
/// the request go is held at once, without waiting out the spacing.
#[tokio::test(start_paused = true)]
async fn a_request_that_could_only_start_past_its_deadline_is_held_at_once() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    bounded(pages.has(1, 1, Audio::Sub))
        .await
        .expect("answered");
    let asked = Instant::now();
    let by = asked + Duration::from_millis(500);
    let held = bounded(pages.has_by(1, 2, Audio::Sub, by)).await;
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    assert_eq!(Instant::now(), asked);
    assert_eq!(site.reached().len(), 1);
}

/// A stream's length is read from the stream's own host, not the
/// site's pages: the inner pages measure it, and it waits for no turn.
#[tokio::test(start_paused = true)]
async fn a_streams_length_is_the_inner_pages_measure_and_waits_for_no_turn() {
    let site = Arc::new(Site {
        measures: Some(1440.5),
        ..Arc::into_inner(Site::silent()).expect("one owner")
    });
    let pages = paced(&site);
    let busy = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move { pages.has(1, 1, Audio::Sub).await })
    };
    tokio::task::yield_now().await;
    let asked = Instant::now();
    assert_eq!(pages.length(&stream()).await, Some(1440.5));
    assert_eq!(Instant::now(), asked);
    busy.abort();
}

/// A turn that comes only at the deadline is past it: the request is
/// held, never sent with no time left to answer.
#[tokio::test(start_paused = true)]
async fn a_request_whose_turn_comes_only_at_its_deadline_is_held() {
    let site = Site::answering_after(Duration::from_secs(3));
    let pages = paced(&site);
    let started = Instant::now();
    let first = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move { pages.has(1, 1, Audio::Sub).await })
    };
    tokio::task::yield_now().await;
    let held = bounded(pages.has_by(1, 2, Audio::Sub, started + Duration::from_secs(3))).await;
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    assert!(matches!(first.await.expect("joined"), Ok(true)));
    let reached: Vec<u32> = site.reached().iter().map(|(episode, _)| *episode).collect();
    assert_eq!(reached, [1]);
}

/// A request asked with its deadline already passed is held, even with
/// no request before it.
#[tokio::test(start_paused = true)]
async fn a_request_asked_past_its_deadline_is_held() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    let held = bounded(pages.has_by(1, 1, Audio::Sub, Instant::now())).await;
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    let held = bounded(pages.resolve_by(1, 2, Audio::Sub, "best", Instant::now())).await;
    assert!(
        matches!(
            held,
            Err(Staged {
                stage: Stage::Page,
                error: AniError::GateRefused
            })
        ),
        "{held:?}"
    );
    assert!(site.reached().is_empty());
}

/// A request with a deadline its turn comes before waits out the
/// spacing and is then sent, and answered.
#[tokio::test(start_paused = true)]
async fn a_request_with_a_deadline_waits_out_its_spacing_and_is_then_sent() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    let started = Instant::now();
    bounded(pages.has(1, 1, Audio::Sub))
        .await
        .expect("answered");
    let answer =
        bounded(pages.has_by(1, 2, Audio::Sub, started + Duration::from_millis(1500))).await;
    assert!(matches!(answer, Ok(true)), "{answer:?}");
    let reached = site.reached();
    assert_eq!(reached.len(), 2);
    assert_eq!(reached[1].1, started + CARD_SPACING);
}

/// A request held because its turn would come after its deadline takes
/// no turn: the next is sent a spacing after the last one sent.
#[tokio::test(start_paused = true)]
async fn a_request_held_for_its_turn_takes_no_turn_from_the_next() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    let started = Instant::now();
    bounded(pages.has(1, 1, Audio::Sub))
        .await
        .expect("answered");
    tokio::time::sleep_until(started + Duration::from_millis(600)).await;
    let held = bounded(pages.has_by(1, 2, Audio::Sub, started + Duration::from_millis(900))).await;
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    bounded(pages.has(1, 3, Audio::Sub))
        .await
        .expect("answered");
    let reached = site.reached();
    assert_eq!(
        reached
            .iter()
            .map(|(episode, _)| *episode)
            .collect::<Vec<_>>(),
        [1, 3]
    );
    assert_eq!(reached[1].1, started + CARD_SPACING);
}

/// A request whose turn came in time, but which woke from waiting for
/// it only past its deadline (a loaded machine oversleeping), is held:
/// it is never sent with no time left.
#[tokio::test(start_paused = true)]
async fn a_request_that_wakes_for_its_turn_past_its_deadline_is_held() {
    let site = Site::answering_after(Duration::from_millis(10));
    let pages = paced(&site);
    let started = Instant::now();
    bounded(pages.has(1, 1, Audio::Sub))
        .await
        .expect("answered");
    let waiting = {
        let pages = Arc::clone(&pages);
        tokio::spawn(async move {
            pages
                .has_by(1, 2, Audio::Sub, started + Duration::from_millis(1500))
                .await
        })
    };
    // Let it take the lock and sleep until its turn, a second after
    // the first; then wake it only past its deadline.
    tokio::task::yield_now().await;
    tokio::time::advance(Duration::from_secs(2)).await;
    let held = waiting.await.expect("joined");
    assert!(matches!(held, Err(AniError::GateRefused)), "{held:?}");
    assert_eq!(site.reached().len(), 1);
}
