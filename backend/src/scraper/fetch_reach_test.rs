//! The transport's reading of whether its latest request reached its
//! host ([`Fetch::last_attempt_unreached`]), against the curl on this
//! machine on every platform it runs on, and against stubs where a
//! failure cannot be made to happen on demand.

use super::*;

/// The curl on PATH, or `None` — and the test says it did not run.
fn system_curl(case: &str) -> Option<CurlImpersonateFetch> {
    let found = CurlImpersonateFetch::resolve(None, &std::env::var("PATH").unwrap_or_default());
    if found.is_none() {
        eprintln!("no curl on PATH: {case} did not run");
    }
    found
}

/// A loopback port nothing listens on: bound, read, and let go, so a
/// connection to it is refused.
pub(crate) fn refused_port() -> u16 {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
    listener.local_addr().expect("addr").port()
}

/// A loopback server that takes each connection and the request on it,
/// then closes it without an answer: a host that had the request.
async fn closes_unanswered() -> u16 {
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
async fn a_refused_connection_never_reached_its_host() {
    let Some(curl) = system_curl("the refused-connection case") else {
        return;
    };
    let url = format!("http://127.0.0.1:{}/search", refused_port());
    for req in [
        FetchRequest::get(url.clone()),
        FetchRequest::get(url.clone()).held_to_origin(),
    ] {
        let err = curl.fetch(&req).await.expect_err("nothing listens");
        assert!(matches!(err, AniError::Network), "{err:?}");
        assert!(
            curl.last_attempt_unreached(),
            "a refused connection is a request no host had (held: {})",
            req.held_to_origin
        );
    }
}

#[tokio::test]
async fn a_host_that_had_the_request_and_did_not_answer_reached_it() {
    let Some(curl) = system_curl("the unanswered-request case") else {
        return;
    };
    let port = closes_unanswered().await;
    let err = curl
        .get(&format!("http://127.0.0.1:{port}/search"))
        .await
        .expect_err("the host closes without an answer");
    assert!(matches!(err, AniError::Network), "{err:?}");
    assert!(
        !curl.last_attempt_unreached(),
        "the host had the request: it was reached"
    );
}

#[tokio::test]
async fn an_answer_of_any_status_reached_its_host_and_clears_the_reading() {
    use wiremock::matchers::method;
    let Some(curl) = system_curl("the answered case") else {
        return;
    };
    let server = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .respond_with(wiremock::ResponseTemplate::new(503))
        .mount(&server)
        .await;
    assert!(!curl.last_attempt_unreached(), "no request yet");
    let refused = format!("http://127.0.0.1:{}/", refused_port());
    curl.get(&refused).await.expect_err("nothing listens");
    assert!(curl.last_attempt_unreached());
    let resp = curl
        .get(&format!("{}/search", server.uri()))
        .await
        .expect("the host answered");
    assert_eq!(resp.status, 503);
    assert!(
        !curl.last_attempt_unreached(),
        "the latest request was answered: the earlier refusal is not its reading"
    );
}

/// A copy of a transport is one of its own, with no latest request.
#[tokio::test]
async fn a_copy_of_the_transport_has_no_latest_request() {
    let Some(curl) = system_curl("the copied-transport case") else {
        return;
    };
    curl.get(&format!("http://127.0.0.1:{}/", refused_port()))
        .await
        .expect_err("nothing listens");
    assert!(curl.last_attempt_unreached());
    assert!(!curl.clone().last_attempt_unreached());
}

#[cfg(unix)]
fn stage_stub(dir: &std::path::Path, script: &str) -> CurlImpersonateFetch {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join("curl_firefox135");
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
    CurlImpersonateFetch::resolve(Some(dir), "").expect("resolve stub")
}

/// A connection that was not made in time and a TLS handshake that was
/// cut never reached the host; a transfer timed out with the answer
/// under way did. Staged, since neither can be made to happen on
/// demand against a loopback host on every platform.
#[cfg(unix)]
#[tokio::test]
async fn the_transport_reads_each_failure_by_the_exit_and_the_line_curl_gave() {
    for (script, unreached) in [
        (
            "echo 'curl: (28) Connection timed out after 10002 milliseconds' >&2; printf '\\n000'; exit 28",
            true,
        ),
        (
            "echo 'curl: (35) BoringSSL SSL_connect: Connection reset by peer' >&2; printf '\\n000'; exit 35",
            true,
        ),
        (
            "echo 'curl: (28) Operation timed out after 10002 milliseconds with 0 bytes received' >&2; printf '\\n000'; exit 28",
            false,
        ),
        (
            "echo 'curl: (56) Recv failure: Connection reset by peer' >&2; printf 'abc\\n200'; exit 56",
            false,
        ),
    ] {
        let dir = tempfile::tempdir().expect("tmp");
        let fetch = stage_stub(dir.path(), script);
        let err = fetch
            .get("https://example.test/search")
            .await
            .expect_err("the child failed");
        assert!(matches!(err, AniError::Network), "{script}: {err:?}");
        assert_eq!(fetch.last_attempt_unreached(), unreached, "{script}");
    }
}

/// A transport that could not be started sent the request nowhere:
/// every request after it fails the same way, which is what the
/// reading is for.
#[cfg(unix)]
#[tokio::test]
async fn a_transport_that_could_not_start_never_reached_the_host() {
    let dir = tempfile::tempdir().expect("tmp");
    let fetch = stage_stub(dir.path(), "printf 'body\\n200'");
    std::fs::remove_file(dir.path().join("curl_firefox135")).expect("remove the stub");
    let err = fetch
        .get("https://example.test/search")
        .await
        .expect_err("nothing to start");
    assert!(matches!(err, AniError::Network), "{err:?}");
    assert!(fetch.last_attempt_unreached());
}
