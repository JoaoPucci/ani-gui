//! The production reader of the dub check against a stream host a
//! test serves on this machine.

use super::*;
use crate::sources::{RequestClass, SiteAccess};
use wiremock::matchers::{header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// The reader over a client built as the proxy's is, which follows
/// redirects itself, hop by hop, keeping the referer. Every address
/// here is a loopback one, never looked up.
fn reader() -> ProxyFiles {
    ProxyFiles::new(
        crate::proxy::upstream::build_client().expect("a client"),
        crate::proxy::host_budget::HostBudget::fresh(),
    )
}

fn cx(class: RequestClass) -> Cx {
    Cx {
        class,
        site: SiteAccess::Open,
    }
}

#[tokio::test]
async fn a_playlist_is_read_with_its_referer_beside_where_it_landed() {
    let host = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/old/master.m3u8"))
        .respond_with(ResponseTemplate::new(302).insert_header("location", "/new/master.m3u8"))
        .mount(&host)
        .await;
    Mock::given(method("GET"))
        .and(path("/new/master.m3u8"))
        .and(header("referer", "https://site.invalid/"))
        .respond_with(ResponseTemplate::new(200).set_body_string("#EXTM3U\n"))
        .mount(&host)
        .await;
    for class in [RequestClass::ViewerPlay, RequestClass::Preparing] {
        let (body, from) = reader()
            .text(
                &cx(class),
                &format!("{}/old/master.m3u8", host.uri()),
                Some("https://site.invalid/"),
            )
            .await
            .expect("read");
        assert_eq!(body, "#EXTM3U\n");
        assert_eq!(from, format!("{}/new/master.m3u8", host.uri()));
    }
}

#[tokio::test]
async fn a_segment_is_read_whole_as_bytes() {
    let host = MockServer::start().await;
    let bytes: Vec<u8> = (0..=255u8).cycle().take(4096).collect();
    Mock::given(method("GET"))
        .and(path("/seg.ts.jpg"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(bytes.clone()))
        .mount(&host)
        .await;
    let got = reader()
        .bytes(
            &cx(RequestClass::ViewerPlay),
            &format!("{}/seg.ts.jpg", host.uri()),
            None,
        )
        .await
        .expect("read");
    assert_eq!(got, bytes, "no byte lost to a text decoding");
}

#[tokio::test]
async fn a_refusal_or_a_segment_past_the_cap_is_a_failure() {
    let host = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/gone.m3u8"))
        .respond_with(ResponseTemplate::new(404))
        .mount(&host)
        .await;
    Mock::given(method("GET"))
        .and(path("/huge.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![0x47; SEGMENT_CAP + 1]))
        .mount(&host)
        .await;
    let reader = reader();
    let class = cx(RequestClass::ViewerPlay);
    assert!(matches!(
        reader
            .text(&class, &format!("{}/gone.m3u8", host.uri()), None)
            .await,
        Err(AniError::Upstream { status: 404 })
    ));
    assert!(reader
        .bytes(&class, &format!("{}/huge.ts", host.uri()), None)
        .await
        .is_err());
    assert!(reader.text(&class, "not a url", None).await.is_err());
}

#[tokio::test]
async fn a_segment_within_what_its_address_serves_is_asked_for_by_its_range() {
    let host = MockServer::start().await;
    let whole: Vec<u8> = (0..=255u8).cycle().take(4096).collect();
    Mock::given(method("GET"))
        .and(path("/all.ts"))
        .and(header("range", "bytes=1000-1999"))
        .respond_with(ResponseTemplate::new(206).set_body_bytes(whole[1000..2000].to_vec()))
        .mount(&host)
        .await;
    let got = reader()
        .range(
            &cx(RequestClass::ViewerPlay),
            &format!("{}/all.ts", host.uri()),
            None,
            ByteRange {
                start: 1000,
                len: 1000,
            },
        )
        .await
        .expect("read");
    assert_eq!(got, whole[1000..2000]);
}

#[tokio::test]
async fn a_host_that_answers_a_range_with_the_whole_has_the_range_taken_from_it() {
    let host = MockServer::start().await;
    let whole: Vec<u8> = (0..=255u8).cycle().take(4096).collect();
    Mock::given(method("GET"))
        .and(path("/all.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(whole.clone()))
        .mount(&host)
        .await;
    let url = format!("{}/all.ts", host.uri());
    let read = |start, len| {
        let url = url.clone();
        async move {
            reader()
                .range(
                    &cx(RequestClass::ViewerPlay),
                    &url,
                    None,
                    ByteRange { start, len },
                )
                .await
        }
    };
    assert_eq!(read(1000, 1000).await.expect("read"), whole[1000..2000]);
    assert!(read(4000, 1000).await.is_err(), "past the end");
}

#[tokio::test]
async fn a_range_of_no_bytes_is_asked_for_whole_and_reads_nothing() {
    let host = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/all.ts"))
        .respond_with(ResponseTemplate::new(200).set_body_bytes(vec![0x47; 400]))
        .mount(&host)
        .await;
    let got = reader()
        .range(
            &cx(RequestClass::ViewerPlay),
            &format!("{}/all.ts", host.uri()),
            None,
            ByteRange { start: 0, len: 0 },
        )
        .await
        .expect("read");
    assert!(got.is_empty());
    let asked = host.received_requests().await.expect("recorded");
    assert!(
        asked.iter().all(|r| !r.headers.contains_key("range")),
        "no last byte to name"
    );
}

#[tokio::test]
async fn a_range_answered_with_other_bytes_than_asked_is_a_failure() {
    // A host that clips a range at its end, or answers with a range of
    // its own: what came back is not the segment asked for.
    for served in [500usize, 1500] {
        let host = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/all.ts"))
            .respond_with(ResponseTemplate::new(206).set_body_bytes(vec![0x47; served]))
            .mount(&host)
            .await;
        let read = reader()
            .range(
                &cx(RequestClass::ViewerPlay),
                &format!("{}/all.ts", host.uri()),
                None,
                ByteRange {
                    start: 1000,
                    len: 1000,
                },
            )
            .await;
        assert!(read.is_err(), "{served} bytes for 1000 asked");
    }
}

#[tokio::test]
async fn a_range_answered_from_another_place_is_a_failure() {
    // As many bytes as asked, from where the host says they start:
    // another place than asked is another segment's bytes.
    for (said, fails) in [
        ("bytes 0-999/4096", true),
        ("bytes 1000-1999/4096", false),
        ("bytes 1000-1999/*", false),
    ] {
        let host = MockServer::start().await;
        Mock::given(method("GET"))
            .and(path("/all.ts"))
            .respond_with(
                ResponseTemplate::new(206)
                    .insert_header("content-range", said)
                    .set_body_bytes(vec![0x47; 1000]),
            )
            .mount(&host)
            .await;
        let read = reader()
            .range(
                &cx(RequestClass::ViewerPlay),
                &format!("{}/all.ts", host.uri()),
                None,
                ByteRange {
                    start: 1000,
                    len: 1000,
                },
            )
            .await;
        assert_eq!(read.is_err(), fails, "{said}");
    }
}

#[tokio::test]
async fn the_turns_reads_wait_at_a_spent_budget_are_not_the_hosts_time() {
    // One request at once, then one every 600 ms: three reads wait
    // over a second for their turns, longer than the clock gives the
    // host, which answers each at once.
    let host = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/media.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string("#EXTM3U\n"))
        .mount(&host)
        .await;
    let url = format!("{}/media.m3u8", host.uri());
    for class in [RequestClass::ViewerPlay, RequestClass::Preparing] {
        let reader = ProxyFiles::new(
            crate::proxy::upstream::build_client().expect("a client"),
            Arc::new(crate::proxy::host_budget::HostBudget::new(
                1,
                std::time::Duration::from_millis(600),
            )),
        );
        let mut clock = crate::proxy::turn_wait::HostClock::new(std::time::Duration::from_secs(1));
        let started = tokio::time::Instant::now();
        let reads = async {
            for _ in 0..3 {
                reader.text(&cx(class), &url, None).await.expect("read");
            }
        };
        assert_eq!(clock.within(reads).await, Some(()), "{class:?}");
        assert!(
            started.elapsed() >= std::time::Duration::from_millis(1100),
            "{class:?}: {:?}",
            started.elapsed()
        );
    }
}
