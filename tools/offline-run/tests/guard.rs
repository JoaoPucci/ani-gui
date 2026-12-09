//! The proxy itself: what it records, and that it answers nothing.

use std::io::{Read, Write};
use std::net::TcpStream;

use offline_run::{report, Guard, LOOPBACK, NO_REQUEST_LINE};

/// The guard's address, read off the URL it hands the environment.
fn addr(guard: &Guard) -> String {
    guard
        .url()
        .strip_prefix("http://")
        .expect("an http url")
        .to_string()
}

/// Send `request` to the guard and read until it hangs up.
fn ask(guard: &Guard, request: &str) -> Vec<u8> {
    let mut stream = TcpStream::connect(addr(guard)).expect("connect");
    stream.write_all(request.as_bytes()).expect("write");
    let mut answer = Vec::new();
    // The guard may close with the rest of the request unread, which
    // some systems report as a reset rather than an end; both are a
    // refusal, and what arrived before either is what counts.
    let _ = stream.read_to_end(&mut answer);
    answer
}

#[test]
fn a_tunnel_request_is_recorded_by_its_request_line() {
    let guard = Guard::start().expect("start");
    ask(
        &guard,
        "CONNECT graphql.anilist.co:443 HTTP/1.1\r\nHost: graphql.anilist.co:443\r\n\r\n",
    );
    assert_eq!(
        guard.finish().expect("finish"),
        vec!["CONNECT graphql.anilist.co:443 HTTP/1.1".to_string()]
    );
}

#[test]
fn a_plain_request_through_the_proxy_is_recorded_too() {
    let guard = Guard::start().expect("start");
    ask(
        &guard,
        "GET http://kitsu.invalid/api/edge/anime HTTP/1.1\r\nHost: kitsu.invalid\r\n\r\n",
    );
    assert_eq!(
        guard.finish().expect("finish"),
        vec!["GET http://kitsu.invalid/api/edge/anime HTTP/1.1".to_string()]
    );
}

#[test]
fn every_request_is_recorded_in_the_order_it_arrived() {
    let guard = Guard::start().expect("start");
    ask(&guard, "CONNECT a.invalid:443 HTTP/1.1\r\n\r\n");
    ask(&guard, "CONNECT b.invalid:443 HTTP/1.1\r\n\r\n");
    ask(&guard, "CONNECT a.invalid:443 HTTP/1.1\r\n\r\n");
    assert_eq!(
        guard.finish().expect("finish"),
        vec![
            "CONNECT a.invalid:443 HTTP/1.1".to_string(),
            "CONNECT b.invalid:443 HTTP/1.1".to_string(),
            "CONNECT a.invalid:443 HTTP/1.1".to_string(),
        ]
    );
}

#[test]
fn a_connection_that_never_says_what_it_wants_still_counts() {
    let guard = Guard::start().expect("start");
    drop(TcpStream::connect(addr(&guard)).expect("connect"));
    assert_eq!(
        guard.finish().expect("finish"),
        vec![NO_REQUEST_LINE.to_string()]
    );
}

#[test]
fn a_connection_still_waiting_when_the_run_ends_is_counted() {
    // Connected but not yet read when finish is called: the request
    // is in flight, not absent.
    let guard = Guard::start().expect("start");
    let mut stream = TcpStream::connect(addr(&guard)).expect("connect");
    stream
        .write_all(b"CONNECT late.invalid:443 HTTP/1.1\r\n\r\n")
        .expect("write");
    let requests = guard.finish().expect("finish");
    drop(stream);
    assert_eq!(
        requests,
        vec!["CONNECT late.invalid:443 HTTP/1.1".to_string()]
    );
}

#[test]
fn nothing_asked_is_nothing_recorded() {
    let guard = Guard::start().expect("start");
    assert!(guard.finish().expect("finish").is_empty());
}

#[test]
fn the_proxy_answers_nothing() {
    let guard = Guard::start().expect("start");
    let answer = ask(&guard, "CONNECT cdn.example:443 HTTP/1.1\r\n\r\n");
    assert!(
        answer.is_empty(),
        "the request is refused, not answered: {}",
        String::from_utf8_lossy(&answer)
    );
    guard.finish().expect("finish");
}

#[test]
fn every_proxy_variable_names_the_guard_and_only_loopback_goes_direct() {
    let guard = Guard::start().expect("start");
    let env = guard.env();
    for name in [
        "http_proxy",
        "https_proxy",
        "all_proxy",
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
    ] {
        assert!(
            env.iter()
                .any(|(set, value)| *set == name && *value == guard.url()),
            "{name} is the guard: {env:?}"
        );
    }
    for name in ["no_proxy", "NO_PROXY"] {
        assert!(
            env.iter()
                .any(|(set, value)| *set == name && value == LOOPBACK),
            "{name} lets only loopback through: {env:?}"
        );
    }
    assert_eq!(LOOPBACK, "127.0.0.1,localhost,::1");
    guard.finish().expect("finish");
}

#[test]
fn the_report_counts_each_request_once_in_the_order_first_seen() {
    let text = report(&[
        "CONNECT b.invalid:443 HTTP/1.1".to_string(),
        "CONNECT a.invalid:443 HTTP/1.1".to_string(),
        "CONNECT b.invalid:443 HTTP/1.1".to_string(),
    ]);
    let b = text
        .find("2 x CONNECT b.invalid:443")
        .expect("b counted twice");
    let a = text
        .find("1 x CONNECT a.invalid:443")
        .expect("a counted once");
    assert!(b < a, "first seen first: {text}");
    assert!(text.contains("sent 3 request(s)"), "{text}");
}
