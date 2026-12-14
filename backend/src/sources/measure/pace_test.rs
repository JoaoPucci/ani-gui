//! The pace: one request at a time, a gap after each, every request
//! counted.

use std::sync::Mutex;

use super::*;
use crate::sources::{RequestClass, SiteAccess};

const GAP: Duration = Duration::from_secs(2);
const TAKES: Duration = Duration::from_secs(1);

/// A transport and a file host that take [`TAKES`] to answer, noting
/// when each request started, from the test's start.
struct Slow {
    began: Instant,
    started: Mutex<Vec<Duration>>,
}

impl Slow {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            began: Instant::now(),
            started: Mutex::new(Vec::new()),
        })
    }

    async fn answer(&self) {
        self.started.lock().unwrap().push(self.began.elapsed());
        tokio::time::sleep(TAKES).await;
    }

    fn started(&self) -> Vec<u64> {
        let started = self.started.lock().unwrap();
        started.iter().map(Duration::as_secs).collect()
    }
}

#[async_trait::async_trait]
impl Fetch for Arc<Slow> {
    async fn fetch(&self, req: &FetchRequest) -> Result<FetchResponse> {
        self.answer().await;
        Ok(FetchResponse {
            status: 200,
            body: String::new(),
            url: req.url.clone(),
        })
    }
}

#[async_trait::async_trait]
impl StreamFiles for Slow {
    async fn text(
        &self,
        _cx: &Cx,
        url: &str,
        _referer: Option<&str>,
    ) -> std::result::Result<(String, String), AniError> {
        self.answer().await;
        Ok((String::new(), url.to_string()))
    }

    async fn bytes(
        &self,
        _cx: &Cx,
        _url: &str,
        _referer: Option<&str>,
    ) -> std::result::Result<Vec<u8>, AniError> {
        self.answer().await;
        Ok(Vec::new())
    }

    async fn range(
        &self,
        _cx: &Cx,
        _url: &str,
        _referer: Option<&str>,
        _range: ByteRange,
    ) -> std::result::Result<Vec<u8>, AniError> {
        self.answer().await;
        Ok(vec![1])
    }
}

const CX: Cx = Cx {
    class: RequestClass::Recheck,
    site: SiteAccess::Open,
};

#[tokio::test(start_paused = true)]
async fn each_request_starts_a_gap_after_the_last_ended() {
    let host = Slow::new();
    let pace = Pace::new(GAP);
    let fetch = PacedFetch::new(Arc::clone(&host), Arc::clone(&pace));
    for _ in 0..3 {
        fetch.get("https://site.invalid/").await.expect("answers");
    }
    assert_eq!(host.started(), vec![0, 3, 6]);
    assert_eq!(pace.sent(), 3);
}

#[tokio::test(start_paused = true)]
async fn requests_asked_together_go_one_at_a_time() {
    let host = Slow::new();
    let pace = Pace::new(GAP);
    let fetch = PacedFetch::new(Arc::clone(&host), Arc::clone(&pace));
    let (a, b) = tokio::join!(
        fetch.get("https://site.invalid/a"),
        fetch.get("https://site.invalid/b"),
    );
    a.expect("answers");
    b.expect("answers");
    assert_eq!(host.started(), vec![0, 3]);
}

#[tokio::test(start_paused = true)]
async fn the_sites_and_the_files_share_one_queue() {
    let host = Slow::new();
    let pace = Pace::new(GAP);
    let fetch = PacedFetch::new(Arc::clone(&host), Arc::clone(&pace));
    let files = PacedFiles::new(Arc::clone(&host) as Arc<dyn StreamFiles>, Arc::clone(&pace));
    fetch.get("https://site.invalid/").await.expect("answers");
    files
        .text(&CX, "https://cdn.invalid/m", None)
        .await
        .expect("reads");
    files
        .bytes(&CX, "https://cdn.invalid/s", None)
        .await
        .expect("reads");
    let range = ByteRange { start: 0, len: 1 };
    let read = files.range(&CX, "https://cdn.invalid/s", None, range).await;
    assert_eq!(read.expect("reads"), vec![1], "the inner read's answer");
    assert_eq!(host.started(), vec![0, 3, 6, 9]);
    assert_eq!(pace.sent(), 4);
}

#[tokio::test(start_paused = true)]
async fn a_request_its_caller_stopped_waiting_for_ends_there() {
    let host = Slow::new();
    let pace = Pace::new(GAP);
    let fetch = PacedFetch::new(Arc::clone(&host), Arc::clone(&pace));
    let cut = tokio::time::timeout(
        Duration::from_millis(500),
        fetch.get("https://site.invalid/a"),
    );
    assert!(cut.await.is_err(), "cut before it answered");
    fetch.get("https://site.invalid/b").await.expect("answers");
    let started = host.started.lock().unwrap().clone();
    assert_eq!(started, vec![Duration::ZERO, Duration::from_millis(2500)]);
    assert_eq!(pace.sent(), 2);
}
