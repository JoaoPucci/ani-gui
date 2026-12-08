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
