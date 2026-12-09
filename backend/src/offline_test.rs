//! An HTTP client for a test state that keeps its requests on this
//! machine.
//!
//! A test state carries a client for each outside service the app
//! reads: the trackers, Kitsu, the stream hosts. A test that serves
//! only some of those reads still holds clients that would make the
//! rest, and built with `reqwest::Client::new()` they go to the real
//! host. Such a test passes or fails with that host's answer, waits as
//! long as the host takes, and meets a different failure on a runner
//! that refuses the network than on a machine that does not. CI fails a
//! run that sends one at all (tools/offline-run).
//!
//! [`client`] fails a request for any named host at once, here, the
//! way a machine with no network does: it consults no proxy from the
//! environment, and no name resolves. An address written out
//! (`127.0.0.1:<port>`, as a wiremock URI is) is never looked up, so a
//! test's own servers still answer through it.
//!
//! A read the test means to answer is served by a mock on loopback;
//! this client is for the reads it does not.

use std::sync::Arc;

/// A client that never leaves this machine.
pub(crate) fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(Arc::new(NoName))
        .build()
        .expect("an offline client")
}

/// A resolver with no names in it.
struct NoName;

impl reqwest::dns::Resolve for NoName {
    fn resolve(&self, _name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async {
            Err::<reqwest::dns::Addrs, _>(Box::new(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "offline: no name resolves in a test",
            ))
                as Box<dyn std::error::Error + Send + Sync>)
        })
    }
}

#[tokio::test]
async fn a_named_host_fails_as_a_lookup_without_leaving_the_machine() {
    let err = client()
        .get("https://graphql.anilist.co/")
        .send()
        .await
        .expect_err("no name resolves");
    assert_eq!(
        crate::scraper::dns_failure::reqwest_unresolved_host(&err).as_deref(),
        Some("graphql.anilist.co"),
        "{err:?}"
    );
}

#[tokio::test]
async fn a_server_on_loopback_still_answers() {
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(wiremock::matchers::any())
        .respond_with(wiremock::ResponseTemplate::new(200).set_body_string("here"))
        .mount(&server)
        .await;
    let body = client()
        .get(server.uri())
        .send()
        .await
        .expect("loopback answers")
        .text()
        .await
        .expect("body");
    assert_eq!(body, "here");
}

/// The offer's test state, through which the play, download and copy
/// tests reach their table sites, fails a read of a named host here, at
/// once: no proxy from the environment is asked, and no name resolves.
/// A read the test serves is at loopback.
#[tokio::test]
async fn the_offers_test_state_reads_stay_on_this_machine() {
    let state = crate::offer::testing::state(
        crate::offer::testing::NOWHERE,
        crate::offer::mode::decided(true),
    );
    for (which, client) in [("proxy", &state.proxy_http), ("meta", &state.meta_http)] {
        let err = client
            .get("https://cdn.invalid/a-show/master.m3u8")
            .send()
            .await
            .expect_err("nothing answers a named host");
        assert_eq!(
            crate::scraper::dns_failure::reqwest_unresolved_host(&err).as_deref(),
            Some("cdn.invalid"),
            "{which}: {err:?}"
        );
    }
}
