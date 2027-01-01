//! hianime's client as production builds it, over the curl on this
//! machine, against a loopback site: a site that refuses the
//! connection is asked once per walk of a show's names, a check's and a
//! play's alike, and one that takes each request and answers none is
//! asked for every name, as before
//! ([`crate::commands::play_native_walk`]).

use crate::commands::play_native_resolve::{resolve_native, NativeError, NativeResolveRequest};
use crate::commands::play_native_walk::pick_native_walk;
use crate::error::AniError;

/// The pick walk over `title` and `alts`.
async fn pick<P: crate::scraper::provider::Provider + ?Sized>(
    provider: &P,
    title: &str,
    alts: &[String],
) -> Result<crate::commands::play_native::PickedShow, NativeError> {
    pick_native_walk(provider, title, alts, Some(3), None, None, None).await
}

/// The resolve walk for episode 2 of `title` and `alts`.
async fn play<P: crate::scraper::provider::Provider + ?Sized>(
    provider: &P,
    title: &str,
    alts: &[String],
) -> Result<crate::commands::play_native_resolve::NativeResolved, NativeError> {
    resolve_native(
        provider,
        NativeResolveRequest {
            title,
            alt_titles: alts,
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
}

fn names(alts: &[&str]) -> Vec<String> {
    alts.iter().map(|s| (*s).to_string()).collect()
}

/// A transport that counts the requests it is asked to make.
struct Counted<F> {
    inner: F,
    asked: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

#[async_trait::async_trait]
impl<F: crate::scraper::fetch::Fetch> crate::scraper::fetch::Fetch for Counted<F> {
    async fn fetch(
        &self,
        req: &crate::scraper::fetch::FetchRequest,
    ) -> crate::error::Result<crate::scraper::fetch::FetchResponse> {
        self.asked.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.fetch(req).await
    }
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        self.inner.last_attempt_at()
    }
    fn last_attempt_unreached(&self) -> bool {
        self.inner.last_attempt_unreached()
    }
}

type Client<'g> = crate::scraper::hianime::HianimeClient<
    crate::scraper::gated::GatedFetch<'g, Counted<crate::scraper::fetch::CurlImpersonateFetch>>,
>;

/// The requests a [`Counted`] transport was asked to make.
type Asked = std::sync::Arc<std::sync::atomic::AtomicUsize>;

/// hianime's client as production builds it — the curl on PATH behind
/// the gate's transport — pointed at `base`, with the count of its
/// requests.
fn client(base: &str) -> Option<(Client<'static>, Asked)> {
    let curl = crate::scraper::fetch::CurlImpersonateFetch::resolve(
        None,
        &std::env::var("PATH").unwrap_or_default(),
    )?;
    let asked = Asked::default();
    let counted = Counted {
        inner: curl,
        asked: asked.clone(),
    };
    let client = crate::scraper::hianime::HianimeClient::with_base(
        crate::scraper::gated::GatedFetch::new(
            counted,
            None,
            crate::scraper::gate::ScrapePriority::Interactive,
        ),
        base,
    );
    Some((client, asked))
}

fn count(asked: &Asked) -> usize {
    asked.load(std::sync::atomic::Ordering::SeqCst)
}

/// A loopback port nothing listens on.
fn refused_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("addr").port()
}

/// A loopback site that takes each request and closes without an
/// answer.
async fn unanswering_site() -> u16 {
    use tokio::io::AsyncReadExt;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind");
    let port = listener.local_addr().expect("addr").port();
    tokio::spawn(async move {
        while let Ok((mut socket, _)) = listener.accept().await {
            let mut buf = [0u8; 1024];
            let _ = socket.read(&mut buf).await;
        }
    });
    port
}

#[tokio::test]
async fn a_site_that_refuses_the_connection_gets_one_request_per_walk() {
    let alts = names(&["second name", "third name", "fourth name"]);
    let base = format!("http://127.0.0.1:{}", refused_port());
    let Some((checked, checks)) = client(&base) else {
        eprintln!("no curl on PATH: the refused-site walk did not run");
        return;
    };
    let ne = pick(&checked, "first name", &alts)
        .await
        .expect_err("nothing listens");
    assert!(matches!(ne.error, AniError::Network), "{:?}", ne.error);
    assert_eq!(count(&checks), 1, "a check asks a refused site once");
    let (played, plays) = client(&base).expect("curl resolved above");
    let ne = play(&played, "first name", &alts)
        .await
        .expect_err("nothing listens");
    assert!(matches!(ne.error, AniError::Network), "{:?}", ne.error);
    assert_eq!(count(&plays), 1, "a play asks a refused site once");
}

/// The counterpart: a site that had each request and answered none is
/// asked for every name, as before.
#[tokio::test]
async fn a_site_that_had_the_request_is_asked_for_every_name() {
    let alts = names(&["second name", "third name", "fourth name"]);
    let base = format!("http://127.0.0.1:{}", unanswering_site().await);
    let Some((checked, checks)) = client(&base) else {
        eprintln!("no curl on PATH: the unanswering-site walk did not run");
        return;
    };
    pick(&checked, "first name", &alts)
        .await
        .expect_err("nothing answers");
    assert_eq!(
        count(&checks),
        4,
        "every name is asked of a site that had the request"
    );
    let (played, plays) = client(&base).expect("curl resolved above");
    play(&played, "first name", &alts)
        .await
        .expect_err("nothing answers");
    assert_eq!(count(&plays), 4);
}
