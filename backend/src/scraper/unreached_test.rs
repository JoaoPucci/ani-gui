//! Each way a curl child fails, read for whether its host had the
//! request. The error lines are curl's own, captured from the system
//! curl and the impersonate builds the Linux packages stage.

use super::never_reached;

/// A failure no host had the request for: it was never sent.
#[test]
fn a_transfer_that_made_no_connection_never_reached_its_host() {
    for (code, stderr, what) in [
        (
            6,
            "curl: (6) Could not resolve host: site.invalid",
            "the host's name did not resolve",
        ),
        (
            5,
            "curl: (5) Could not resolve proxy: proxy.invalid",
            "the proxy's name did not resolve",
        ),
        (
            7,
            "curl: (7) Failed to connect to 127.0.0.1 port 1 after 0 ms: Could not connect to server",
            "the host refused the connection",
        ),
        (
            7,
            "curl: (7) CONNECT tunnel failed, response 403",
            "the proxy refused the tunnel to the host",
        ),
        (
            7,
            "curl: (7) Failed to connect to site.invalid:443 over proxy 127.0.0.1 after 0 ms: Could not connect to server",
            "the proxy refused the connection",
        ),
        (
            28,
            "curl: (28) Connection timed out after 10002 milliseconds",
            "the connection was not made in time",
        ),
        (
            28,
            "curl: (28) Failed to connect to site.invalid port 443 after 10001 ms: Timeout was reached",
            "the connection was not made in time, as curl's later builds say it",
        ),
        (
            28,
            "curl: (28) Resolving timed out after 10000 milliseconds",
            "the lookup did not answer in time",
        ),
        (
            35,
            "curl: (35) BoringSSL SSL_connect: Connection reset by peer in connection to site.invalid:443",
            "the TLS handshake was cut, as a filter on the host's name cuts it",
        ),
        (
            60,
            "curl: (60) SSL certificate problem: unable to get local issuer certificate",
            "the host's certificate was not trusted",
        ),
        (
            97,
            "curl: (97) Can't complete SOCKS5 connection to site.invalid. (4)",
            "the proxy's handshake failed",
        ),
        (
            56,
            "curl: (56) Received HTTP code 403 from proxy after CONNECT",
            "the proxy refused the tunnel, as curl's oldest builds say it",
        ),
        (
            56,
            "curl: (56) CONNECT tunnel failed, response 403",
            "the proxy refused the tunnel, as curl 7.88 and 8.5 say it",
        ),
        (
            28,
            "curl: (28) SSL connection timeout",
            "the TLS handshake was not done in time",
        ),
        (
            28,
            "curl: (28) Proxy CONNECT aborted due to timeout",
            "the proxy's tunnel was not made in time",
        ),
        (
            58,
            "curl: (58) unable to set private key file",
            "this machine's client certificate could not be used",
        ),
        (
            59,
            "curl: (59) failed setting cipher list: ECDHE-ECDSA-AES128-GCM-SHA256",
            "this machine's curl could not use the cipher list it was given",
        ),
        (
            77,
            "curl: (77) error setting certificate verify locations",
            "this machine's CA file could not be read",
        ),
    ] {
        assert!(
            never_reached(Some(code), stderr),
            "exit {code}: {what} — no host had the request"
        );
    }
}

/// A failure after the host had the request, and every failure curl
/// does not say the side of: the walks keep today's reading of them.
#[test]
fn a_transfer_the_host_had_or_that_says_no_side_reached_it() {
    for (code, stderr, what) in [
        (
            28,
            "curl: (28) Operation timed out after 10002 milliseconds with 0 bytes received",
            "the host had the request and did not answer it in time",
        ),
        (
            52,
            "curl: (52) Empty reply from server",
            "the host closed the connection without an answer",
        ),
        (
            56,
            "curl: (56) Recv failure: Connection reset by peer",
            "the host's answer was cut off",
        ),
        (
            18,
            "curl: (18) transfer closed with 97 bytes remaining to read",
            "the host's answer ended short",
        ),
        (
            47,
            "curl: (47) Maximum (50) redirects followed",
            "the host answered with one redirect too many",
        ),
        (
            61,
            "curl: (61) Unrecognized content encoding type",
            "the host's answer could not be decoded",
        ),
        (
            23,
            "curl: (23) Failure writing output to destination",
            "the answer could not be written out",
        ),
        (1, "", "curl did not say"),
    ] {
        assert!(
            !never_reached(Some(code), stderr),
            "exit {code}: {what} — read as reached"
        );
    }
}

/// A child that ended on a signal exited with no code: nothing says
/// where it was.
#[test]
fn a_child_with_no_exit_code_reached_its_host_as_far_as_anyone_can_say() {
    assert!(!never_reached(None, "curl: (7) Failed to connect"));
    assert!(!never_reached(None, ""));
}
