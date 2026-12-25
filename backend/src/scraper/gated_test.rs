use super::*;
use crate::error::AniError;
use crate::scraper::gate::ScrapeOutcome;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

/// Inner fetch that only counts how often the transport actually ran.
struct Counting {
    calls: Arc<AtomicUsize>,
}

#[async_trait::async_trait]
impl Fetch for Counting {
    async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        self.calls.fetch_add(1, Ordering::SeqCst);
        Ok(FetchResponse {
            url: req.url.clone(),
            status: 200,
            body: "ok".into(),
        })
    }
}

fn counting() -> (Counting, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    (
        Counting {
            calls: calls.clone(),
        },
        calls,
    )
}

/// A gate whose breaker is open: three fresh consecutive failures.
fn open_gate() -> ScraperGate {
    let gate = ScraperGate::new();
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(ScrapeOutcome::Failure, tokio::time::Instant::now());
    }
    gate
}

#[tokio::test]
async fn an_open_breaker_refuses_a_background_fetch_before_the_transport() {
    // The per-request contract: a background provider request that
    // the gate refuses must never reach the transport — otherwise a
    // background resolve's candidate probes and episode chain ride a
    // single pre-flight admit and burst past the breaker.
    let (inner, calls) = counting();
    let gate = open_gate();
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Background);
    let err = fetch
        .get("https://provider.test/x")
        .await
        .expect_err("refused");
    // The refusal keeps its identity: mapped to Network it would be
    // recorded as an upstream failure, and each background warmup
    // would refresh the open breaker's cooldown without ever
    // contacting the provider — half-open recovery never arrives.
    assert!(matches!(err, AniError::GateRefused), "got {err:?}");
    assert_eq!(
        calls.load(Ordering::SeqCst),
        0,
        "transport ran while refused"
    );
}

#[tokio::test]
async fn an_open_breaker_still_admits_interactive_fetches() {
    // Interactive requests ignore the breaker by the gate's own
    // contract — a user click must not be refused by background
    // weather.
    let (inner, calls) = counting();
    let gate = open_gate();
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Interactive);
    fetch
        .get("https://provider.test/x")
        .await
        .expect("admitted");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn a_healthy_gate_admits_each_background_fetch() {
    // Paced, not refused: with the breaker closed every request
    // takes its own slot and reaches the transport. Paused time
    // fast-forwards the 500 ms spacing.
    let (inner, calls) = counting();
    let gate = ScraperGate::new();
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Background);
    fetch.get("https://provider.test/a").await.expect("first");
    fetch.get("https://provider.test/b").await.expect("second");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test(start_paused = true)]
async fn a_recovered_breaker_lets_a_background_chain_run() {
    // The half-open trial admits the chain's first fetch; without
    // the sanction carried to the next fetch, the same resolve's
    // second request saw an outstanding trial, was refused before
    // the transport, and the chain died mid-walk — recording a
    // failure that re-opened the breaker on its own refusal.
    let (inner, calls) = counting();
    let gate = open_gate();
    tokio::time::sleep(crate::scraper::gate::BREAKER_COOLDOWN + std::time::Duration::from_secs(1))
        .await;
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Background);
    fetch
        .get("https://provider.test/search")
        .await
        .expect("the trial fetch runs");
    fetch
        .get("https://provider.test/episodes")
        .await
        .expect("the chained fetch rides the sanction");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn no_gate_is_a_passthrough() {
    let (inner, calls) = counting();
    let fetch = GatedFetch::new(inner, None, ScrapePriority::Background);
    fetch.get("https://provider.test/x").await.expect("through");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn the_stamp_is_the_post_admission_attempt_start() {
    // The orchestrator records breaker outcomes with the resolve
    // chain's start time, but the gate's stale filters read the
    // timestamp as when the request that PRODUCED the outcome began:
    // a long chain that observes a fresh 429 after another resolve
    // recorded recovery gets its evidence discarded as pre-recovery.
    // The transport therefore stamps each attempt's own start —
    // taken after admission, so time spent queueing in the paced
    // background slot never backdates the evidence.
    let (inner, _calls) = counting();
    let gate = ScraperGate::new();
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Background);
    assert!(fetch.last_attempt_at().is_none());
    fetch.get("http://s/one").await.expect("first");
    let first = fetch.last_attempt_at().expect("first attempt stamped");
    let before_second = tokio::time::Instant::now();
    fetch.get("http://s/two").await.expect("second");
    let second = fetch.last_attempt_at().expect("second attempt stamped");
    assert!(second > first, "each attempt re-stamps");
    assert!(
        second >= before_second + crate::scraper::gate::BACKGROUND_INTERVAL,
        "the stamp postdates the paced admission wait, not the call"
    );
}

/// An inner transport whose responses come from somewhere other than
/// the URL asked for — a redirect the transport followed.
struct Landed;

#[async_trait::async_trait]
impl Fetch for Landed {
    async fn fetch(&self, _req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        Ok(FetchResponse {
            status: 200,
            body: "ok".into(),
            url: "https://landed.test/e/1".into(),
        })
    }
}

/// The gate decides whether a request runs, never what it found. A
/// wrapper that rebuilt the response from the request would hand the
/// client back the URL it asked for, and every host-keyed decision
/// downstream — the referer a CDN checks, which hosts the client
/// reads — would be made against a host that served nothing.
#[tokio::test]
async fn the_wrapper_passes_the_url_the_transfer_ended_on_through() {
    let gated = GatedFetch::new(Landed, None, ScrapePriority::Interactive);
    let resp = gated
        .fetch(&FetchRequest::get("https://asked.test/e/1"))
        .await
        .expect("passthrough");
    assert_eq!(resp.url, "https://landed.test/e/1");
}

/// A background request waits on the gate for its paced slot before
/// it is admitted to a host, and the walk that bounds a server's
/// chain needs to know which of the two it cut off: a request the
/// gate admitted and a host is not answering, or one the gate was
/// still holding, which no host has seen. The transport says whether
/// its latest request is still waiting on the gate — and keeps saying
/// so once the wait is cancelled, since the request never left the
/// gate — until the next request is admitted.
#[tokio::test(start_paused = true)]
async fn the_transport_says_whether_its_latest_request_waits_on_the_gate() {
    let (inner, calls) = counting();
    let gate = ScraperGate::new();
    let fetch = GatedFetch::new(inner, Some(&gate), ScrapePriority::Background);
    assert!(!fetch.awaiting_admission(), "nothing asked yet");
    fetch.get("http://s/one").await.expect("first");
    assert!(
        !fetch.awaiting_admission(),
        "the first request took the slot that was free"
    );
    // The second takes the slot 500 ms on; cut off a tenth of the way
    // there, it is still waiting on the gate.
    let cut = tokio::time::timeout(
        std::time::Duration::from_millis(50),
        fetch.get("http://s/two"),
    )
    .await;
    assert!(cut.is_err(), "the paced request was cut off while waiting");
    assert!(
        fetch.awaiting_admission(),
        "the cut-off request never left the gate"
    );
    assert_eq!(calls.load(Ordering::SeqCst), 1, "no host saw it");
    fetch.get("http://s/three").await.expect("third");
    assert!(!fetch.awaiting_admission(), "the next request was admitted");
    assert_eq!(calls.load(Ordering::SeqCst), 2);
}

/// Without a gate nothing waits: every request a passthrough starts
/// is at a host.
#[tokio::test]
async fn a_passthrough_never_waits_on_a_gate() {
    let (inner, _calls) = counting();
    let fetch = GatedFetch::new(inner, None, ScrapePriority::Background);
    fetch.get("http://s/one").await.expect("through");
    assert!(!fetch.awaiting_admission());
}

/// A transport no site answers.
struct Unanswered;

#[async_trait::async_trait]
impl Fetch for Unanswered {
    async fn fetch(&self, _req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        Err(AniError::Network)
    }
}

#[tokio::test]
async fn any_response_is_the_provider_heard_and_no_response_is_not() {
    let gate = ScraperGate::new();
    let before = tokio::time::Instant::now();
    assert!(!gate.has_heard());
    let silent = GatedFetch::new(Unanswered, Some(&gate), ScrapePriority::Interactive);
    drop(silent.get("https://site.test/").await);
    assert!(!gate.has_heard(), "a transport failure is nothing heard");
    let (inner, _) = counting();
    let answering = GatedFetch::new(inner, Some(&gate), ScrapePriority::Interactive);
    drop(answering.get("https://site.test/").await);
    assert!(gate.has_heard());
    assert!(gate.heard_since(before));
    assert!(!gate.heard_since(tokio::time::Instant::now() + std::time::Duration::from_secs(1)));
}
