//! A media playlist's length, read as the player would play it.

use super::*;

#[test]
fn the_length_is_the_sum_of_the_segments() {
    let playlist = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:10\n\
                    #EXTINF:10.0,\nseg-0.ts\n#EXTINF:9.5,\nseg-1.ts\n#EXTINF:4.25,\nseg-2.ts\n\
                    #EXT-X-ENDLIST\n";
    assert_eq!(media_duration(playlist), Some(23.75));
}

#[test]
fn a_segment_with_a_title_is_read_by_its_length() {
    let playlist = "#EXTM3U\n#EXTINF:6.006,intro\na.ts\n#EXTINF:4,\nb.ts\n";
    assert_eq!(media_duration(playlist), Some(10.006));
}

#[test]
fn crlf_lines_and_leading_space_read_the_same() {
    let playlist = "  #EXTM3U\r\n#EXTINF:5.0,\r\na.ts\r\n#EXTINF:5.0,\r\nb.ts\r\n";
    assert_eq!(media_duration(playlist), Some(10.0));
}

#[test]
fn a_master_has_no_length_of_its_own() {
    let master = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360/index.m3u8\n";
    assert_eq!(media_duration(master), None);
}

#[test]
fn a_page_has_no_length() {
    assert_eq!(media_duration("<html>#EXTINF:10,</html>"), None);
    assert_eq!(media_duration(""), None);
}

#[test]
fn a_segment_whose_length_is_no_number_leaves_the_playlist_unread() {
    let playlist = "#EXTM3U\n#EXTINF:10,\na.ts\n#EXTINF:ten,\nb.ts\n";
    assert_eq!(media_duration(playlist), None);
    let negative = "#EXTM3U\n#EXTINF:-4,\na.ts\n";
    assert_eq!(media_duration(negative), None);
    let endless = "#EXTM3U\n#EXTINF:inf,\na.ts\n";
    assert_eq!(media_duration(endless), None);
}

#[test]
fn a_playlist_with_no_segment_has_no_length() {
    assert_eq!(media_duration("#EXTM3U\n#EXT-X-ENDLIST\n"), None);
}

/// Playlists by URL, and the URLs asked, in order.
#[derive(Default)]
struct Served {
    bodies: std::collections::HashMap<String, String>,
    asked: std::sync::Mutex<Vec<(String, Option<String>)>>,
}

impl Served {
    fn with(mut self, url: &str, body: &str) -> Self {
        self.bodies.insert(url.into(), body.into());
        self
    }

    fn asked(&self) -> Vec<String> {
        self.asked
            .lock()
            .expect("the log")
            .iter()
            .map(|(url, _)| url.clone())
            .collect()
    }
}

#[async_trait::async_trait]
impl crate::scraper::hls::PlaylistFetch for Served {
    async fn fetch_playlist(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> crate::error::Result<String> {
        self.fetch_playlist_at(url, referer)
            .await
            .map(|(body, _)| body)
    }

    async fn fetch_playlist_at(
        &self,
        url: &str,
        referer: Option<&str>,
    ) -> crate::error::Result<(String, String)> {
        self.asked
            .lock()
            .expect("the log")
            .push((url.into(), referer.map(str::to_owned)));
        self.bodies
            .get(url)
            .map(|body| (body.clone(), url.to_string()))
            .ok_or(crate::error::AniError::Network)
    }
}

const MASTER: &str = "https://cdn.test/show/master.m3u8";
const TWO_RENDITIONS: &str = "#EXTM3U\n\
    #EXT-X-STREAM-INF:BANDWIDTH=5300000,RESOLUTION=1920x1080\n1080/index.m3u8\n\
    #EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n360/index.m3u8\n";
const MEDIA: &str = "#EXTM3U\n#EXTINF:10,\na.ts\n#EXTINF:4.5,\nb.ts\n#EXT-X-ENDLIST\n";

#[tokio::test]
async fn a_masters_length_is_read_from_its_smallest_rendition() {
    let served = Served::default()
        .with(MASTER, TWO_RENDITIONS)
        .with("https://cdn.test/show/360/index.m3u8", MEDIA);
    let length = measured(&served, MASTER, Some("https://site.test/"))
        .await
        .expect("read");
    assert_eq!(length, Some(14.5));
    assert_eq!(
        served.asked(),
        vec![
            MASTER.to_string(),
            "https://cdn.test/show/360/index.m3u8".to_string()
        ]
    );
    assert!(served
        .asked
        .lock()
        .expect("the log")
        .iter()
        .all(|(_, referer)| referer.as_deref() == Some("https://site.test/")));
}

#[tokio::test]
async fn a_media_playlist_is_read_in_one_request() {
    let served = Served::default().with(MASTER, MEDIA);
    assert_eq!(
        measured(&served, MASTER, None).await.expect("read"),
        Some(14.5)
    );
    assert_eq!(served.asked().len(), 1);
}

#[tokio::test]
async fn a_rendition_that_fails_is_the_fetchers_error() {
    let served = Served::default().with(MASTER, TWO_RENDITIONS);
    assert!(measured(&served, MASTER, None).await.is_err());
}

#[tokio::test]
async fn a_page_names_no_length_and_asks_nothing_more() {
    let served = Served::default().with(MASTER, "<html></html>");
    assert_eq!(measured(&served, MASTER, None).await.expect("read"), None);
    assert_eq!(served.asked().len(), 1);
}
