//! A site the walks could not reach is asked for one of the show's
//! names, not for each of them: a search whose request never reached
//! the site ends the walk of the show's names, in a check (the pick
//! walk) and in a play (the resolve walk) alike, with the verdict the
//! walk of every name would have given had the rest been refused too.
//! A search that failed after the site had the request keeps the walk
//! going as before.

use crate::commands::play_native_resolve::{resolve_native, NativeError, NativeResolveRequest};
use crate::commands::play_native_walk::pick_native_walk;
use crate::error::AniError;
use crate::scraper::table_provider::{Answer, TableProvider};

use super::super::play_native_test_provider::{scripted, Pool, THE_SHOW};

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

/// The verdict a refused site gets: the connection's failure under its
/// own name, never a miss, stamped with the failing attempt.
fn assert_refused_verdict(ne: &NativeError, stamp: tokio::time::Instant) {
    assert!(matches!(ne.error, AniError::Network), "{:?}", ne.error);
    assert!(!ne.clean_miss, "a site not reached proves nothing absent");
    assert!(!ne.refused_by_name);
    assert_eq!(
        ne.failed_at,
        Some(stamp),
        "stamped with the failing attempt"
    );
}

#[tokio::test]
async fn a_check_asks_a_site_that_refused_the_connection_for_one_name() {
    let stamp = tokio::time::Instant::now();
    let provider = TableProvider::new().refusing_connections().stamped(stamp);
    let ne = pick(&provider, "the title", &names(&["other one", "other two"]))
        .await
        .expect_err("the site was not reached");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(
        provider.searched(),
        vec!["the title"],
        "no further name is asked of a site the first could not reach"
    );
}

#[tokio::test]
async fn a_play_asks_a_site_that_refused_the_connection_for_one_name() {
    let stamp = tokio::time::Instant::now();
    let provider = TableProvider::new().refusing_connections().stamped(stamp);
    let ne = play(&provider, "the title", &names(&["other one", "other two"]))
        .await
        .expect_err("the site was not reached");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(provider.searched(), vec!["the title"]);
}

/// The names before the refusal were answered; the walk stops at the
/// refusal and gives the verdict every name after it would have left.
#[tokio::test]
async fn a_walk_stops_at_the_name_the_site_stopped_answering_on() {
    let stamp = tokio::time::Instant::now();
    let table = || {
        scripted(&[])
            .refusing_connection("second")
            .refusing_connection("third")
            .stamped(stamp)
    };
    let alts = names(&["second", "third"]);
    let checked = table();
    let ne = pick(&checked, "first", &alts)
        .await
        .expect_err("the site went away");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(checked.searched(), vec!["first", "second"]);
    let played = table();
    let ne = play(&played, "first", &alts)
        .await
        .expect_err("the site went away");
    assert_refused_verdict(&ne, stamp);
    assert_eq!(played.searched(), vec!["first", "second"]);
}

/// A search that failed after the site had the request — the transport
/// failing past the connection, a page the client could not read —
/// keeps the walk going: the next name may be answered.
#[tokio::test]
async fn a_walk_goes_on_past_a_search_the_site_had() {
    let unreadable = || {
        Answer::fails(|| AniError::ParseFailed {
            detail: "the page is not the search shape".into(),
        })
    };
    for first in [Answer::fails(|| AniError::Network), unreadable()] {
        let table = scripted(&[("the show", THE_SHOW)]).hits("dropped", first);
        let picked = pick(&table, "dropped", &names(&["the show"]))
            .await
            .expect("the next name finds the show");
        assert_eq!(picked.hit.slug, "the-show-77");
        assert_eq!(table.searched(), vec!["dropped", "the show"]);
    }
    let table =
        scripted(&[("the show", THE_SHOW)]).hits("dropped", Answer::fails(|| AniError::Network));
    play(&table, "dropped", &names(&["the show"]))
        .await
        .expect("the next name plays the show");
    assert_eq!(table.searched(), vec!["dropped", "the show"]);
}

/// A block stops the walk as before, refused or not: the reading only
/// adds a stop, it moves none.
#[tokio::test]
async fn a_block_still_stops_the_walk_typed() {
    let table = scripted(&[("blocked", Pool::Blocked)]).refusing_connections();
    let ne = pick(&table, "blocked", &names(&["never asked"]))
        .await
        .expect_err("blocked");
    assert!(matches!(ne.error, AniError::Upstream { status: 403 }));
    assert_eq!(table.searched(), vec!["blocked"]);
}

// ---- the real transport: curl against a loopback site ----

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
