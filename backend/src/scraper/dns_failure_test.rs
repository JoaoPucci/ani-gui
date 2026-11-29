use super::*;
use proptest::prelude::*;

// ── curl ────────────────────────────────────────────────────────────

/// curl 8's line for a host that did not resolve, as the packaged
/// builds print it on Linux and Windows alike.
#[test]
fn curls_unresolved_host_is_the_host_its_error_line_names() {
    let err = curl_failure(
        Some(6),
        "curl: (6) Could not resolve host: hianime.invalid\n",
        "https://hianime.invalid/search?keyword=x",
    );
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "hianime.invalid"),
        "{err:?}"
    );
}

/// Redirects followed, the lookup that failed can be a later hop's:
/// the host is the one curl names, not the request's.
#[test]
fn a_redirects_unresolved_host_is_the_hop_curl_names() {
    let host = curl_unresolved_host(
        Some(6),
        "curl: (6) Could not resolve host: cdn.invalid",
        "https://hianime.invalid/watch",
    );
    assert_eq!(host.as_deref(), Some("cdn.invalid"));
}

/// Older builds append the resolver's own words after a semicolon.
#[test]
fn an_older_curls_trailing_resolver_message_is_not_the_host() {
    let host = curl_unresolved_host(
        Some(6),
        "curl: (6) Could not resolve host: hianime.invalid; Name or service not known",
        "https://hianime.invalid/",
    );
    assert_eq!(host.as_deref(), Some("hianime.invalid"));
}

/// A build that printed nothing (stderr lost, or a wording this code
/// does not know) still failed the lookup: the request's host stands.
#[test]
fn an_unresolved_host_curl_did_not_name_is_the_requests() {
    let host = curl_unresolved_host(Some(6), "", "https://hianime.invalid/x");
    assert_eq!(host.as_deref(), Some("hianime.invalid"));
}

/// Behind a proxy whose own name did not resolve, the name that
/// failed is the proxy's, which curl names; the request's host never
/// stood in for it.
#[test]
fn a_proxys_unresolved_name_is_the_proxy_curl_names() {
    let err = curl_failure(
        Some(5),
        "curl: (5) Could not resolve proxy: proxy.invalid\n",
        "https://hianime.invalid/",
    );
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "proxy.invalid"),
        "{err:?}"
    );
    assert_eq!(
        curl_unresolved_host(Some(5), "", "https://hianime.invalid/"),
        None,
        "a proxy curl did not name is not the request's host"
    );
}

/// A refused connection is exit 7, a timeout 28, a TLS failure 35 or
/// 60: each resolved fine, and is the transport failing.
#[test]
fn curls_other_failures_stay_the_transport_failing() {
    for code in [Some(7), Some(28), Some(35), Some(60), None] {
        let err = curl_failure(
            code,
            "curl: (7) Failed to connect to hianime.invalid port 443",
            "https://hianime.invalid/",
        );
        assert!(matches!(err, AniError::Network), "{code:?}: {err:?}");
    }
}

/// A host label of the shape a URL can carry.
fn host() -> impl Strategy<Value = String> {
    "[a-z][a-z0-9-]{0,14}(\\.[a-z][a-z0-9-]{0,14}){0,3}\\.invalid"
}

proptest! {
    /// Exit 6 is the lookup, whatever curl's line names; every other
    /// code is the transport, whatever its stderr says.
    #[test]
    fn exactly_exit_six_is_a_lookup_failure(
        code in prop::option::of(-1i32..100),
        named in host(),
        asked in host(),
        line in prop::bool::ANY,
    ) {
        let stderr = if line {
            format!("curl: (6) Could not resolve host: {named}\n")
        } else {
            String::new()
        };
        let url = format!("https://{asked}/path?q=1");
        let err = curl_failure(code, &stderr, &url);
        if code == Some(CURLE_COULDNT_RESOLVE_HOST) {
            let want = if line { &named } else { &asked };
            prop_assert!(
                matches!(&err, AniError::DnsFailed { host } if host == want),
                "{:?}", err
            );
        } else if code == Some(CURLE_COULDNT_RESOLVE_PROXY) {
            // The host's line is not the proxy's: nothing names it.
            prop_assert!(matches!(err, AniError::Network), "{:?}", err);
        } else {
            prop_assert!(matches!(err, AniError::Network), "{:?}", err);
        }
    }

    /// Whatever follows the name on curl's line — the resolver's own
    /// words, a newline, more lines — the host is the name alone.
    #[test]
    fn the_host_is_the_name_alone_whatever_follows_it(
        named in host(),
        tail in prop_oneof![
            Just(String::new()),
            "; [A-Za-z ]{0,24}",
            "\n[ -~]{0,40}",
            " [ -~]{0,40}",
        ],
    ) {
        let stderr = format!("curl: (6) Could not resolve host: {named}{tail}");
        let got = curl_unresolved_host(Some(6), &stderr, "https://other.invalid/");
        prop_assert_eq!(got.as_deref(), Some(named.as_str()));
    }
}

// ── reqwest ─────────────────────────────────────────────────────────

/// A resolver that answers no name: the lookup failure as the
/// connector sees it, without asking any DNS server.
struct NoSuchName;

impl reqwest::dns::Resolve for NoSuchName {
    fn resolve(&self, _name: reqwest::dns::Name) -> reqwest::dns::Resolving {
        Box::pin(async {
            Err::<reqwest::dns::Addrs, _>(Box::new(std::io::Error::new(
                std::io::ErrorKind::NotFound,
                "no such name",
            ))
                as Box<dyn std::error::Error + Send + Sync>)
        })
    }
}

/// A client that asks the system resolver itself: the test runner's
/// proxy variables would put the proxy's lookup in place of the
/// host's.
fn no_proxy_client() -> reqwest::Client {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .expect("client")
}

/// The error a GET of `url` meets through `client`.
async fn send_error(client: &reqwest::Client, url: &str) -> reqwest::Error {
    client.get(url).send().await.expect_err("nothing answers")
}

#[tokio::test]
async fn reqwests_failed_lookup_is_the_host_it_was_for() {
    let client = reqwest::Client::builder()
        .no_proxy()
        .dns_resolver(std::sync::Arc::new(NoSuchName))
        .build()
        .expect("client");
    let err = send_error(&client, "http://cdn.invalid/v/master.m3u8").await;
    assert_eq!(
        reqwest_unresolved_host(&err).as_deref(),
        Some("cdn.invalid")
    );
    assert!(matches!(reqwest_failure(&err), AniError::DnsFailed { host } if host == "cdn.invalid"));
}

/// The system resolver's own answer for a name that cannot exist
/// (RFC 6761 reserves `.invalid`): the path the shipped client takes.
#[tokio::test]
async fn reqwests_system_lookup_of_a_name_that_cannot_exist_is_a_lookup_failure() {
    let client = no_proxy_client();
    let err = send_error(&client, "http://ani-gui-test.invalid/").await;
    assert_eq!(
        reqwest_unresolved_host(&err).as_deref(),
        Some("ani-gui-test.invalid"),
        "{err:?}"
    );
}

/// A refused connection resolved fine: it is the transport failing.
#[tokio::test]
async fn reqwests_refused_connection_is_not_a_lookup_failure() {
    // Bound and dropped, so nothing listens on the port.
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .expect("bind")
        .local_addr()
        .expect("addr")
        .port();
    let client = no_proxy_client();
    let err = send_error(&client, &format!("http://127.0.0.1:{port}/")).await;
    assert_eq!(reqwest_unresolved_host(&err), None, "{err:?}");
    assert!(matches!(reqwest_failure(&err), AniError::Network));
}

/// An error whose message is `msg`, with `source` beneath it.
#[derive(Debug)]
struct Link {
    msg: String,
    source: Option<Box<Link>>,
}

impl std::fmt::Display for Link {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.msg)
    }
}

impl std::error::Error for Link {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        self.source.as_deref().map(|l| l as _)
    }
}

/// A chain of `msgs`, outermost first.
fn chain(msgs: &[String]) -> Option<Box<Link>> {
    msgs.iter().rev().fold(None, |source, msg| {
        Some(Box::new(Link {
            msg: msg.clone(),
            source,
        }))
    })
}

proptest! {
    /// The lookup failure is found at any depth of the chain, and a
    /// chain without it is never read as one — not even a link that
    /// merely mentions DNS.
    #[test]
    fn a_lookup_failure_is_found_at_any_depth_and_only_there(
        mut msgs in prop::collection::vec("[a-z ]{0,20}", 1..6),
        at in 0usize..6,
        present in prop::bool::ANY,
    ) {
        for m in &mut msgs {
            if m == "dns error" {
                m.push('!');
            }
        }
        if present {
            let at = at % msgs.len();
            msgs[at] = "dns error".to_string();
        } else {
            msgs.push("dns error: resolver said no".to_string());
        }
        let top = chain(&msgs).expect("one link at least");
        prop_assert_eq!(chain_has_lookup_failure(&*top), present);
    }
}
