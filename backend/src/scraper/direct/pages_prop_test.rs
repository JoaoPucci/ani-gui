//! What a page says, over every page: the reading the question and
//! the stream share. And which answers the page's fetch refuses before
//! a status is read.

use super::*;
use crate::scraper::embed_hosts::is_not_found_page;
use crate::scraper::embed_hosts::megaplay::is_error_card;
use proptest::prelude::*;

/// zokoanime's payload marker, megaplay's player element, and the mark
/// of each site's card.
const PAYLOAD: &str = "window.__P";
const PLAYER: &str = "id=\"megaplay-player\"";
const MEGAPLAY_CARD: &str = "Error Code: <span>404</span>";
const ZOKOANIME_CARD: &str = "class=\"code\">404<";

/// Prose carrying none of the four marks.
fn prose() -> impl Strategy<Value = String> {
    "[ -~]{0,80}".prop_filter("no mark of any shape", |s| {
        ![PAYLOAD, PLAYER, MEGAPLAY_CARD, ZOKOANIME_CARD]
            .iter()
            .any(|mark| s.contains(mark))
    })
}

proptest! {
    /// A page naming megaplay's media is a player, whatever card it
    /// also carries and whichever site is asking.
    #[test]
    fn a_page_naming_its_media_is_a_player_whatever_else_it_says(
        before in prose(),
        after in prose(),
        n in 0u64..100_000,
        megaplay_card in any::<bool>(),
        zokoanime_card in any::<bool>(),
    ) {
        let mut page = format!(r#"{before}<div id="megaplay-player" data-id="{n}"></div>{after}"#);
        if megaplay_card {
            page.push_str(MEGAPLAY_CARD);
        }
        if zokoanime_card {
            page.push_str(ZOKOANIME_CARD);
        }
        prop_assert_eq!(says(&page, is_error_card).expect("read"), PageSays::Player);
        prop_assert_eq!(says(&page, is_not_found_page).expect("read"), PageSays::Player);
    }

    /// A page whose payload opens is a player, whatever card it also
    /// carries and whichever site is asking.
    #[test]
    fn a_page_whose_payload_opens_is_a_player_whatever_else_it_says(
        path in "[a-z0-9/]{1,24}",
        after in prose(),
        megaplay_card in any::<bool>(),
        zokoanime_card in any::<bool>(),
        megaplay_element in any::<bool>(),
    ) {
        let src = format!("https://cdn.example/{path}.m3u8");
        let mut page = crate::scraper::direct::tests::zokoanime_player(&src);
        page.push_str(&after);
        if megaplay_element {
            page.push_str(r#"<div id="megaplay-player" data-id="7"></div>"#);
        }
        if megaplay_card {
            page.push_str(MEGAPLAY_CARD);
        }
        if zokoanime_card {
            page.push_str(ZOKOANIME_CARD);
        }
        prop_assert_eq!(says(&page, is_error_card).expect("read"), PageSays::Player);
        prop_assert_eq!(says(&page, is_not_found_page).expect("read"), PageSays::Player);
    }

    /// A challenge page is refused as an absence under a 404 or a 410
    /// status alone; every other answer passes to the fetch's own
    /// reading.
    #[test]
    fn only_a_challenge_under_a_not_found_status_is_refused(
        status in prop_oneof![Just(404u16), Just(410u16), 100u16..600],
        before in prose(),
        after in prose(),
        challenge in any::<bool>(),
        shout in any::<bool>(),
    ) {
        let mark = if shout { "JUST A MOMENT" } else { "Just a moment" };
        let body = if challenge { format!("{before}{mark}{after}") } else { format!("{before}{after}") };
        prop_assume!(challenge || !body.to_ascii_lowercase().contains("just a moment"));
        let answer = FetchResponse { status, body, url: "https://megaplay.buzz/stream/mal/1/1/sub".into() };
        let judged = no_challenge_as_absence(&answer);
        if challenge && matches!(status, 404 | 410) {
            let refused = matches!(judged, Err(AniError::Upstream { status: 403 }));
            prop_assert!(refused);
        } else {
            prop_assert!(judged.is_ok());
        }
    }

    /// A card is its own site's absence and a page the other site's
    /// client does not recognise.
    #[test]
    fn a_card_is_the_absence_of_the_site_whose_card_it_is(before in prose(), after in prose()) {
        let megaplays = format!("{before}{MEGAPLAY_CARD}{after}");
        prop_assert_eq!(says(&megaplays, is_error_card).expect("read"), PageSays::Absent);
        prop_assert_eq!(says(&megaplays, is_not_found_page).expect("read"), PageSays::Unknown);
        let zokoanimes = format!("{before}{ZOKOANIME_CARD}{after}");
        prop_assert_eq!(says(&zokoanimes, is_not_found_page).expect("read"), PageSays::Absent);
        prop_assert_eq!(says(&zokoanimes, is_error_card).expect("read"), PageSays::Unknown);
    }

    /// A page with no mark of any shape is unknown to both.
    #[test]
    fn a_page_with_no_mark_is_unknown(page in prose()) {
        prop_assert_eq!(says(&page, is_error_card).expect("read"), PageSays::Unknown);
        prop_assert_eq!(says(&page, is_not_found_page).expect("read"), PageSays::Unknown);
    }

    /// A page carrying the payload marker over a blob the key does not
    /// open is a failure to read it — never a player, and never an
    /// absence, whatever card it also carries.
    #[test]
    fn a_payload_that_does_not_open_is_a_failure_whatever_else_the_page_says(
        before in prose(),
        after in prose(),
        megaplay_card in any::<bool>(),
        zokoanime_card in any::<bool>(),
    ) {
        let mut page = format!(r#"{before}<script>window.__P="not base64!";</script>{after}"#);
        if megaplay_card {
            page.push_str(MEGAPLAY_CARD);
        }
        if zokoanime_card {
            page.push_str(ZOKOANIME_CARD);
        }
        for card in [is_error_card as fn(&str) -> bool, is_not_found_page] {
            let unread = matches!(says(&page, card), Err(AniError::ParseFailed { .. }));
            prop_assert!(unread, "{}", page);
        }
    }
}
