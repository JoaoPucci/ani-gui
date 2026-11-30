//! Property coverage for the pure hianime parsers — the site's
//! markup, envelopes and embed payload generated rather than
//! tabulated, so the failures that live in shapes a table does not
//! think to write get written.

use super::*;
use crate::error::AniError;
use crate::scraper::provider::{BrowseHit, EpisodeRef};
use base64::Engine as _;
use proptest::prelude::*;

/// A subtitle row as the generator wrote it — language, label,
/// default flag, source — for comparing against what decoded.
type WrittenTrack = (String, String, bool, String);

/// A title as the site would print it in an attribute: the four
/// entities the parser decodes, encoded.
fn encode_title(title: &str) -> String {
    title
        .replace('&', "&amp;")
        .replace('\'', "&#039;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// A result list as the site renders it: every card leads with its
/// poster link — an href and title that are not the card's identity —
/// ahead of the detail block whose anchor is.
fn search_page(cards: &[(String, u64, String, String)]) -> String {
    let with_slugs: Vec<(String, String, String)> = cards
        .iter()
        .map(|(words, id, title, kind)| (format!("{words}-{id}"), title.clone(), kind.clone()))
        .collect();
    search_page_with_slugs(&with_slugs)
}

/// The same list with each card's slug given whole, so a card can
/// carry a slug of any shape.
fn search_page_with_slugs(cards: &[(String, String, String)]) -> String {
    let mut page = String::from(
        r#"<html><body><section class="block_area block_area_sidebar"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/decoy-1" title="Decoy">Decoy</a></h3></div></section><div class="film_list-wrap">"#,
    );
    for (slug, title, kind) in cards {
        page.push_str(&format!(
            r#"<div class="flw-item"><div class="film-poster"><a href="https://hianime.at/watch/poster-{slug}" class="film-poster-ahref item-qtip" title="Poster {slug}"></a></div><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/{slug}" title="{}" class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">{kind}</span><span class="dot"></span><span class="fdi-item fdi-duration">24m</span></div></div></div>"#,
            encode_title(title)
        ));
    }
    page.push_str(r#"</div><div id="main-sidebar"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/decoy-2" title="Decoy">Decoy</a></h3></div></div></body></html>"#);
    page
}

/// A failure a host can hand the server loop: an upstream status of
/// any shape, a rate limit, a dropped connection, or a page the
/// client could not read.
fn arb_weather() -> impl Strategy<Value = AniError> {
    prop_oneof![
        (100u16..600).prop_map(|status| AniError::Upstream { status }),
        "[a-z ]{1,20}".prop_map(|detail| AniError::ParseFailed { detail }),
        proptest::option::of(0u64..10_000).prop_map(|retry_after_secs| AniError::RateLimited {
            retry_after_secs,
            refused_by: None
        }),
        proptest::bool::ANY.prop_map(|dropped| if dropped {
            AniError::Network
        } else {
            AniError::Timeout
        }),
    ]
}

fn envelope(html: &str) -> String {
    serde_json::json!({"status": true, "html": html}).to_string()
}

/// The episode ref the reader gives the row at `index` (0-based) that
/// the site numbered `number`: the position is the slot, and the
/// number is the display tag unless it is the position itself.
fn episode_row(index: usize, number: &str, id: u64) -> EpisodeRef {
    let slot = u32::try_from(index + 1).expect("a listing fits");
    EpisodeRef {
        id,
        number: slot,
        number2: (number != slot.to_string()).then(|| number.to_string()),
        former_tag: None,
        title: None,
    }
}

proptest::proptest! {
    /// Every card inside the result list comes back as its hit, in
    /// order, title decoded, badge kept, read from its detail anchor
    /// and never from the poster link that leads it — and the decoy
    /// cards outside the list never do, however many results there
    /// are.
    #[test]
    fn search_cards_round_trip(
        cards in proptest::collection::vec(
            (
                "[a-z0-9]{1,6}(-[a-z0-9]{1,6}){0,3}",
                1u64..1_000_000,
                "[A-Za-z0-9,:!&'\"<>-][A-Za-z0-9 ,:!&'\"<>-]{0,29}",
                "(TV|Movie|OVA|ONA|Special)",
            ),
            1..5,
        )
    ) {
        let page = search_page(&cards);
        let expected: Vec<BrowseHit> = cards
            .iter()
            .map(|(words, id, title, kind)| BrowseHit {
                slug: format!("{words}-{id}"),
                title: title.clone(),
                kind: Some(kind.clone()),
                jname: None,
            })
            .collect();
        proptest::prop_assert_eq!(parse_search(&page).expect("search page"), expected);
    }

    /// A card whose slug carries no decimal tail cannot be resolved,
    /// and the listing is refused naming that card: the cards around
    /// it do not stand in for it, since the entry the user searched
    /// for may be the one that cannot be resolved. A list whose slugs
    /// all carry a tail comes back in order.
    #[test]
    fn a_card_whose_slug_carries_no_id_refuses_the_listing_naming_it(
        cards in proptest::collection::vec(
            (
                "[a-z]{1,6}(-[a-z]{1,6}){0,3}",
                proptest::option::of(1u64..1_000_000),
                "[A-Za-z0-9,:!&'\"<>-][A-Za-z0-9 ,:!&'\"<>-]{0,29}",
                "(TV|Movie|OVA|ONA|Special)",
            ),
            1..5,
        )
    ) {
        let with_slugs: Vec<(String, String, String)> = cards
            .iter()
            .map(|(words, id, title, kind)| {
                let slug = id.map_or_else(|| words.clone(), |id| format!("{words}-{id}"));
                (slug, title.clone(), kind.clone())
            })
            .collect();
        let page = search_page_with_slugs(&with_slugs);
        let expected: Vec<BrowseHit> = cards
            .iter()
            .filter_map(|(words, id, title, kind)| {
                id.map(|id| BrowseHit {
                    slug: format!("{words}-{id}"),
                    title: title.clone(),
                    kind: Some(kind.clone()),
                    jname: None,
                })
            })
            .collect();
        let unresolvable = cards.iter().position(|(_, id, _, _)| id.is_none());
        match (unresolvable, parse_search(&page)) {
            (Some(at), Err(AniError::ParseFailed { detail })) => {
                prop_assert!(detail.contains(&format!("card {}", at + 1)), "{detail}");
            }
            (Some(_), other) => prop_assert!(false, "a list with an unresolvable card read as {other:?}"),
            (None, Ok(hits)) => prop_assert_eq!(hits, expected),
            (None, Err(e)) => prop_assert!(false, "a list of resolvable cards refused: {e:?}"),
        }
    }

    /// A result list whose card boundary is not the one the parser
    /// splits on — renamed, or the list rendered with nothing inside
    /// and no notice — is refused however many cards it holds: the
    /// site's no-results page carries the notice and no list, so a
    /// list with no boundary inside is a changed shape, and read as
    /// "no results" it would persist absence for every title.
    #[test]
    fn a_result_list_without_the_card_boundary_is_refused(
        cards in proptest::collection::vec(
            (
                "[a-z0-9]{1,6}(-[a-z0-9]{1,6}){0,3}",
                1u64..1_000_000,
                "[A-Za-z0-9,:!&'\"<>-][A-Za-z0-9 ,:!&'\"<>-]{0,29}",
                "(TV|Movie|OVA|ONA|Special)",
            ),
            0..5,
        ),
        boundary in "[a-z]{2,8}(-[a-z]{2,8})?",
    ) {
        proptest::prop_assume!(boundary != "flw-item");
        proptest::prop_assume!(!cards.iter().any(|(words, _, title, _)| words.contains("flw-item") || title.contains("flw-item")));
        let page = search_page(&cards).replace("flw-item", &boundary);
        let refused = matches!(parse_search(&page), Err(AniError::ParseFailed { .. }));
        proptest::prop_assert!(refused, "a list without the card boundary read as an answer: {page}");
    }

    /// A body that shows neither the result list nor the no-results
    /// notice is refused whatever else it contains.
    #[test]
    fn a_page_without_the_search_shape_is_refused(body in ".*") {
        proptest::prop_assume!(!body.contains("film_list-wrap") && !body.contains("No animes found"));
        let refused = matches!(parse_search(&body), Err(AniError::ParseFailed { .. }));
        proptest::prop_assert!(refused);
    }

    /// The trailing decimal is the id, whatever words precede it.
    #[test]
    fn slug_id_is_exactly_the_decimal_tail(
        words in proptest::collection::vec("[a-z0-9]{1,8}", 1..6),
        id in 0u64..1_000_000,
    ) {
        proptest::prop_assert_eq!(slug_id(&format!("{}-{id}", words.join("-"))), Some(id));
    }

    /// The year is the first four-digit run of the Aired value.
    #[test]
    fn detail_year_is_the_aired_start(
        month in "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)",
        day in 1u32..29,
        year in 1917u32..2100,
        end in "(to \\?|to Dec 31, 2099|)",
    ) {
        let page = format!(
            r#"<div class="item item-title"><span class="item-head">Aired:</span><span class="name">{month} {day}, {year} {end}</span></div>"#
        );
        proptest::prop_assert_eq!(parse_detail_year(&page), Some(year));
    }

    /// The year comes from the Aired row or from nowhere: a page
    /// whose row is intact answers the row's year, one whose row
    /// lost its value span answers none, and a later `name` element
    /// carrying its own four-digit number never answers for either.
    #[test]
    fn detail_year_never_comes_from_outside_the_aired_row(
        month in "(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)",
        day in 1u32..29,
        year in 1917u32..2100,
        decoy in 1000u32..10000,
        intact in proptest::bool::ANY,
        wrapped in proptest::bool::ANY,
    ) {
        let value = if intact {
            format!(r#"<span class="name">{month} {day}, {year}</span>"#)
        } else {
            format!("<span>{month} {day}, {year}</span>")
        };
        let row = if wrapped {
            format!(r#"<div class="item item-title"><span class="item-head">Aired:</span>{value}</div>"#)
        } else {
            format!(r#"<span class="item-head">Aired:</span>{value}"#)
        };
        let page = format!(
            r#"{row}<div class="item item-list"><span class="item-head">Studios:</span><a class="name">Studio {decoy}</a></div>"#
        );
        let expected = if intact { Some(year) } else { None };
        proptest::prop_assert_eq!(parse_detail_year(&page), expected);
    }

    /// The rating is the mark in the stats under the show's own
    /// heading, trimmed, or none when the stats carry none — whatever
    /// marks other shows' cards carry further down the page, and
    /// whatever else the stats hold beside it.
    #[test]
    fn detail_rating_is_the_own_heading_s_mark_alone(
        own in proptest::option::of(prop_oneof![
            Just("G".to_string()), Just("PG".to_string()), Just("PG-13".to_string()),
            Just("R".to_string()), Just("R+".to_string()), Just("Rx".to_string()),
            "[A-Z][A-Za-z0-9+-]{0,5}",
        ]),
        pad in "[ \n]{0,3}",
        quality in proptest::bool::ANY,
        decoys in proptest::collection::vec(prop_oneof![Just("Rx"), Just("PG-13"), Just("18+")], 0..4),
        // 0: the show's buttons follow its stats; 1: the page carries no
        // buttons; 2: the buttons come before the stats, and another
        // buttons marker follows the cards further down.
        placement in 0u8..3,
    ) {
        let mark = own
            .as_ref()
            .map(|r| format!(r#"<div class="tick-item tick-pg">{pad}{r}{pad}</div>"#))
            .unwrap_or_default();
        let quality = if quality { r#"<div class="tick-item tick-quality">HD</div>"# } else { "" };
        let cards: String = decoys
            .iter()
            .map(|d| format!(r#"<div class="flw-item"><div class="tick-item tick-pg">{d}</div><div class="tick-item tick-rate">{d}</div></div>"#))
            .collect();
        let stats = format!(
            r#"<div class="film-stats"><div class="tick">{quality}{mark}<span class="item">TV</span></div></div>"#
        );
        let buttons = r#"<div class="film-buttons"></div>"#;
        let heading = r#"<h2 class="film-name dynamic-name">Show</h2>"#;
        let page = match placement {
            0 => format!("{heading}{stats}{buttons}{cards}"),
            1 => format!(r#"{heading}{stats}<div class="film-actions"></div>{cards}"#),
            _ => format!("{heading}{buttons}{stats}{cards}{buttons}"),
        };
        // Only a block running heading, stats, buttons is the show's own;
        // otherwise nothing says where its stats are, and none is read.
        let expected = if placement == 0 { own } else { None };
        proptest::prop_assert_eq!(parse_detail_rating(&page), expected);
    }

    /// The genres are the Genres row's links in order, whatever sits
    /// after the row: a later row's links or a genre menu elsewhere on
    /// the page never answer for the show.
    #[test]
    fn detail_genres_are_the_genre_row_s_links_alone(
        genres in proptest::collection::vec("[A-Z][a-z]{2,8}( [A-Z][a-z]{2,6})?", 0..6),
        decoys in proptest::collection::vec("[A-Z][a-z]{2,8}", 0..4),
        closed in proptest::bool::ANY,
    ) {
        let links: String = genres
            .iter()
            .map(|g| format!(r#"<a href="https://hianime.at/genres/{}" title="{g}"> {g} </a>"#, g.to_lowercase()))
            .collect();
        let close = if closed { "</div>" } else { "" };
        let menu: String = decoys
            .iter()
            .map(|g| format!(r#"<a href="https://hianime.at/genres/{}">{g}</a>"#, g.to_lowercase()))
            .collect();
        let page = format!(
            r#"<div class="item item-list"><span class="item-head">Genres:</span>{links}{close}<div class="item"><span class="item-head">Studios:</span></div>{menu}"#
        );
        proptest::prop_assert_eq!(parse_detail_genres(&page), genres);
    }

    /// The page's names are its Japanese and Synonyms values as
    /// written, trimmed, the Japanese first, a missing row giving none.
    #[test]
    fn detail_names_are_the_japanese_and_synonyms_values(
        japanese in proptest::option::of("[ぁ-んァ-ン一-龯]{1,12}"),
        synonyms in proptest::option::of("[A-Za-z][A-Za-z ,:]{0,30}[A-Za-z]"),
    ) {
        let row = |label: &str, value: &Option<String>| {
            value.as_ref().map_or(String::new(), |v| {
                format!(r#"<div class="item item-title"><span class="item-head">{label}:</span> <span class="name"> {v} </span></div>"#)
            })
        };
        let page = format!(
            r#"{}{}<div class="item"><span class="item-head">Aired:</span><span class="name">Apr 3, 1998</span></div>"#,
            row("Japanese", &japanese),
            row("Synonyms", &synonyms),
        );
        let expected: Vec<String> = japanese.into_iter().chain(synonyms).collect();
        proptest::prop_assert_eq!(parse_detail_names(&page), expected);
    }

    /// A card whose title is blank names nothing and refuses the
    /// listing naming that card, whatever its slug; a list whose
    /// cards all carry a title comes back in order.
    #[test]
    fn a_card_with_a_blank_title_refuses_the_listing_naming_it(
        cards in proptest::collection::vec(
            (
                "[a-z]{1,6}(-[a-z]{1,6}){0,3}",
                1u64..1_000_000,
                proptest::option::of("[A-Za-z0-9,:!-][A-Za-z0-9 ,:!-]{0,20}"),
                " {0,3}",
                "(TV|Movie|OVA|ONA|Special)",
            ),
            1..5,
        )
    ) {
        let with_slugs: Vec<(String, String, String)> = cards
            .iter()
            .map(|(words, id, title, pad, kind)| {
                let title = title.as_ref().map_or_else(|| pad.clone(), |t| format!("{pad}{t}{pad}"));
                (format!("{words}-{id}"), title, kind.clone())
            })
            .collect();
        let page = search_page_with_slugs(&with_slugs);
        let expected: Vec<String> = cards
            .iter()
            .map(|(words, id, _, _, _)| format!("{words}-{id}"))
            .collect();
        let blank = cards.iter().position(|(_, _, title, _, _)| title.is_none());
        match (blank, parse_search(&page)) {
            (Some(at), Err(AniError::ParseFailed { detail })) => {
                prop_assert!(detail.contains(&format!("card {}", at + 1)), "{detail}");
            }
            (Some(_), other) => prop_assert!(false, "a list with a blank-titled card read as {other:?}"),
            (None, Ok(hits)) => {
                let slugs: Vec<String> = hits.iter().map(|h| h.slug.clone()).collect();
                prop_assert_eq!(slugs, expected);
            }
            (None, Err(e)) => prop_assert!(false, "a list of titled cards refused: {e:?}"),
        }
    }

    /// An attribute is read by its whole name. A heading anchor can
    /// carry another attribute whose name ends in the one asked for
    /// — `data-title` before `title`, `data-href` before `href` — and
    /// a read that stops at the first occurrence of the shorter name
    /// takes the decoy's value as the card's identity: the wrong
    /// title, or a slug built from a number. The real attribute is
    /// read whatever decoys precede it.
    #[test]
    fn a_cards_attributes_are_read_by_their_whole_names(
        words in "[a-z]{1,6}(-[a-z]{1,6}){0,3}",
        id in 1u64..1_000_000,
        title in "[A-Za-z0-9,:!-][A-Za-z0-9 ,:!-]{0,20}",
        decoy_title in "[A-Za-z0-9 ,:!-]{0,20}",
        decoy_href in "[a-z0-9/-]{0,20}",
        decoys_first in proptest::bool::ANY,
    ) {
        let slug = format!("{words}-{id}");
        let real = format!(r#"href="https://hianime.at/{slug}" title="{}""#, encode_title(&title));
        let decoys = format!(r#"data-title="{}" data-href="{decoy_href}""#, encode_title(&decoy_title));
        let attrs = if decoys_first { format!("{decoys} {real}") } else { format!("{real} {decoys}") };
        let page = format!(
            r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-poster"><a href="https://hianime.at/watch/poster-{slug}" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail"><h3 class="film-name"><a {attrs} class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div></body></html>"#
        );
        let hits = parse_search(&page).expect("a titled card");
        prop_assert_eq!(hits.len(), 1);
        prop_assert_eq!(&hits[0].slug, &slug, "the slug is the href's, not the decoy's");
        prop_assert_eq!(&hits[0].title, &title, "the title is the title's, not the decoy's");
    }

    /// A card's identity is one anchor's href and title together,
    /// in whichever order the site writes them; a card whose detail
    /// block spreads the two over different anchors is unreadable
    /// and never comes back as a hit stitched from both. It refuses
    /// the listing naming that card instead, and a list whose cards
    /// each keep both on one anchor comes back in order.
    #[test]
    fn a_hit_is_never_stitched_from_two_anchors(
        cards in proptest::collection::vec(
            (
                "[a-z]{1,6}(-[a-z]{1,6}){0,3}",
                1u64..1_000_000,
                "[A-Za-z0-9,:!-][A-Za-z0-9 ,:!-]{0,20}",
                "(TV|Movie|OVA|ONA|Special)",
                proptest::sample::select(vec!["href-title", "title-href", "title-then-href", "href-then-title"]),
            ),
            1..5,
        )
    ) {
        let mut page = String::from(r#"<html><body><div class="film_list-wrap">"#);
        for (words, id, title, kind, shape) in &cards {
            let slug = format!("{words}-{id}");
            let title = encode_title(title);
            let detail = match *shape {
                "href-title" => format!(r#"<h3 class="film-name"><a href="https://hianime.at/{slug}" title="{title}" class="dynamic-name">x</a></h3>"#),
                "title-href" => format!(r#"<h3 class="film-name"><a class="dynamic-name" title="{title}" href="https://hianime.at/{slug}">x</a></h3>"#),
                "title-then-href" => format!(r#"<h3 class="film-name"><a title="{title}" class="dynamic-name">x</a></h3><div class="fd-infor"><a href="https://hianime.at/{slug}">more</a></div>"#),
                _ => format!(r#"<h3 class="film-name"><a href="https://hianime.at/{slug}" class="dynamic-name">x</a></h3><div class="fd-infor"><a title="{title}">more</a></div>"#),
            };
            page.push_str(&format!(
                r#"<div class="flw-item"><div class="film-poster"><a href="https://hianime.at/watch/poster-{slug}" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail">{detail}<div class="fd-infor"><span class="fdi-item">{kind}</span></div></div></div>"#
            ));
        }
        page.push_str("</div></body></html>");
        let expected: Vec<BrowseHit> = cards
            .iter()
            .map(|(words, id, title, kind, _)| BrowseHit {
                slug: format!("{words}-{id}"),
                title: title.clone(),
                kind: Some(kind.clone()),
                jname: None,
            })
            .collect();
        let spread = cards
            .iter()
            .position(|(_, _, _, _, shape)| !matches!(*shape, "href-title" | "title-href"));
        match (spread, parse_search(&page)) {
            (Some(at), Err(AniError::ParseFailed { detail })) => {
                prop_assert!(detail.contains(&format!("card {}", at + 1)), "{detail}");
            }
            (Some(_), other) => prop_assert!(false, "a list with a card spread over two anchors read as {other:?}"),
            (None, Ok(hits)) => prop_assert_eq!(hits, expected),
            (None, Err(e)) => prop_assert!(false, "a list of whole cards refused: {e:?}"),
        }
    }

    /// The listing is all of its cards or none of it. One card the
    /// reader cannot read — its heading anchor's href gone, its
    /// title gone, or the class naming its detail block gone —
    /// refuses the whole listing, naming that card's place in it,
    /// however many readable cards surround it: a shorter list still
    /// reads as an answer, and the pick, with no episode count or
    /// year to weigh, takes the first card that survived. The poster
    /// block comes and goes per card, as the site's own does, so the
    /// card left with nothing but its heading — no poster, no detail
    /// class — is among the shapes generated: it carries one mark of
    /// a card and is a card the site rendered broken, not furniture.
    /// With no card corrupted every card is read, in the site's
    /// order. And the first card can lose its boundary class as
    /// well, where a later card keeps it: its marks then sit before
    /// the first boundary, in the prefix the split leaves ahead of
    /// the cards, and that prefix is judged like any fragment — read
    /// as a card when it can be, coming back first, and refusing the
    /// listing at card one when it cannot, never passed over for the
    /// cards after it. A list with no boundary at all is the renamed
    /// shape, refused by its own rule.
    #[test]
    fn one_unreadable_card_refuses_the_listing_naming_its_place(
        cards in proptest::collection::vec(
            (
                "[a-z0-9]{1,6}(-[a-z0-9]{1,6}){0,3}",
                1u64..1_000_000,
                "[A-Za-z0-9,:!&'\"<>-][A-Za-z0-9 ,:!&'\"<>-]{0,29}",
                "(TV|Movie|OVA|ONA|Special)",
                proptest::bool::ANY,
            ),
            1..6,
        ),
        corrupted in proptest::option::of((
            any::<proptest::sample::Index>(),
            proptest::sample::select(vec!["href", "title", "detail-class"]),
        )),
        first_lost_boundary in proptest::bool::ANY,
    ) {
        prop_assume!(!cards.iter().any(|(words, _, title, _, _)| words.contains("flw-item") || title.contains("flw-item")));
        let (at, loses) = corrupted.map_or((None, ""), |(index, loses)| {
            (Some(index.index(cards.len())), loses)
        });
        let mut page = String::from(r#"<html><body><div class="film_list-wrap">"#);
        for (position, (words, id, title, kind, has_poster)) in cards.iter().enumerate() {
            let slug = format!("{words}-{id}");
            let title = encode_title(title);
            let here = at == Some(position);
            let heading = match (here, loses) {
                (true, "href") => format!(r#"<a title="{title}" class="dynamic-name">x</a>"#),
                (true, "title") => format!(r#"<a href="https://hianime.at/{slug}" class="dynamic-name">x</a>"#),
                _ => format!(r#"<a href="https://hianime.at/{slug}" title="{title}" class="dynamic-name">x</a>"#),
            };
            let detail_class = if here && loses == "detail-class" { "fd-block" } else { "film-detail" };
            // The first card can lose its boundary class on top of
            // whatever else is corrupted — where another card keeps
            // the boundary, so the list still has one: read from the
            // prefix when readable, refused from it when not.
            let item_class = if position == 0 && first_lost_boundary && cards.len() > 1 { "film-item" } else { "flw-item" };
            let poster = if *has_poster {
                format!(r#"<div class="film-poster"><a href="https://hianime.at/watch/poster-{position}" class="film-poster-ahref" title="Poster"></a></div>"#)
            } else {
                String::new()
            };
            page.push_str(&format!(
                r#"<div class="{item_class}">{poster}<div class="{detail_class}"><h3 class="film-name">{heading}</h3><div class="fd-infor"><span class="fdi-item">{kind}</span></div></div></div>"#
            ));
        }
        page.push_str(r#"</div><div id="main-sidebar"></div></body></html>"#);
        match (at, parse_search(&page)) {
            (Some(at), Err(AniError::ParseFailed { detail })) => {
                prop_assert!(detail.contains(&format!("card {}", at + 1)), "{detail}");
            }
            (Some(_), other) => prop_assert!(false, "a list with an unreadable card read as {other:?}"),
            (None, Ok(hits)) => {
                let expected: Vec<BrowseHit> = cards
                    .iter()
                    .map(|(words, id, title, kind, _)| BrowseHit {
                        slug: format!("{words}-{id}"),
                        title: title.clone(),
                        kind: Some(kind.clone()),
                        jname: None,
                    })
                    .collect();
                prop_assert_eq!(hits, expected);
            }
            (None, Err(e)) => prop_assert!(false, "a list of readable cards refused: {e:?}"),
        }
    }

    /// Every ep-item row comes back as its episode ref, in order:
    /// its position in the listing is its slot, and the site's number
    /// rides as the display tag whenever it is not that position.
    #[test]
    fn episode_rows_round_trip(
        rows in proptest::collection::vec((1u32..5000, 1u64..1_000_000_000), 1..8)
    ) {
        let html: String = rows
            .iter()
            .map(|(number, id)| format!(r#"<a class="ssl-item ep-item" data-number="{number}" data-id="{id}" href="/watch/x?ep={id}"><div class="ssli-order">{number}</div></a>"#))
            .collect();
        let expected: Vec<EpisodeRef> = rows
            .iter()
            .enumerate()
            .map(|(i, (number, id))| episode_row(i, &number.to_string(), *id))
            .collect();
        proptest::prop_assert_eq!(parse_episode_list(&envelope(&html)).expect("listing"), expected);
    }

    /// The envelope's own count is the number of page tabs the site
    /// draws over the listing, at a hundred rows to the tab: a
    /// listing of `r` rows declares `ceil(r / 100)`, and the reader
    /// takes the listing on that count or on none declared. Any
    /// other count is a listing short by whole pages, and refused.
    #[test]
    fn episode_rows_are_held_to_the_pages_the_envelope_declares(
        rows in proptest::collection::vec((1u32..5000, 1u64..1_000_000_000), 0..250),
        declared in proptest::option::of(0u64..5),
    ) {
        let html: String = rows
            .iter()
            .map(|(number, id)| format!(r#"<a class="ssl-item ep-item" data-number="{number}" data-id="{id}" href="/watch/x?ep={id}"></a>"#))
            .collect();
        let mut json = serde_json::json!({"status": true, "html": html});
        if let Some(count) = declared {
            json["totalItems"] = serde_json::json!(count);
        }
        let parsed = parse_episode_list(&json.to_string());
        let read = u64::try_from(rows.len()).expect("fits");
        // A hundred rows to the page tab, as the live listing draws
        // them: 366 rows under four tabs, 23 under one.
        let pages = read.div_ceil(100);
        match declared {
            Some(count) if count != pages => {
                proptest::prop_assert!(
                    matches!(parsed, Err(AniError::ParseFailed { .. })),
                    "declared {count}, {read} rows filling {pages} pages: {parsed:?}"
                );
            }
            _ => {
                let expected: Vec<EpisodeRef> = rows
                    .iter()
                    .enumerate()
                    .map(|(i, (number, id))| episode_row(i, &number.to_string(), *id))
                    .collect();
                proptest::prop_assert_eq!(parsed.expect("listing"), expected);
            }
        }
    }

    /// A listing mixing whole numbers with the site's recap and
    /// special numbers — `7.5`, `12.25` — loses no row: each keeps
    /// its position as its slot and its number as its display tag,
    /// so the fractional ones can be advertised and resolved by tag.
    #[test]
    fn episode_rows_keep_fractional_numbers_as_tags(
        rows in proptest::collection::vec(
            (
                prop_oneof![
                    (1u32..5000).prop_map(|n| n.to_string()),
                    (1u32..5000, prop_oneof![Just("5"), Just("25"), Just("75")])
                        .prop_map(|(n, f)| format!("{n}.{f}")),
                ],
                1u64..1_000_000_000,
            ),
            1..8,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(number, id)| format!(r#"<a class="ssl-item ep-item" data-number="{number}" data-id="{id}"></a>"#))
            .collect();
        let expected: Vec<EpisodeRef> = rows
            .iter()
            .enumerate()
            .map(|(i, (number, id))| episode_row(i, number, *id))
            .collect();
        let parsed = parse_episode_list(&envelope(&html)).expect("listing");
        proptest::prop_assert_eq!(&parsed, &expected);
        let tags: Vec<String> = parsed
            .iter()
            .map(|e| e.number2.clone().unwrap_or_else(|| e.number.to_string()))
            .collect();
        let written: Vec<String> = rows.iter().map(|(n, _)| n.clone()).collect();
        proptest::prop_assert_eq!(tags, written, "every row's display is the site's number");
    }

    /// A listing with a row the reader cannot read — an id missing or
    /// not a number, a number blank — is refused whole, however many
    /// readable rows sit beside it: the listing is the show's count,
    /// and one short of it is wrong.
    #[test]
    fn a_listing_with_an_unreadable_row_among_readable_ones_is_refused(
        rows in proptest::collection::vec((1u32..5000, 1u64..1_000_000_000), 0..6),
        at in 0usize..6,
        shape in prop_oneof![Just("no-id"), Just("bad-id"), Just("blank-number")],
    ) {
        let bad = match shape {
            "no-id" => r#"<a class="ssl-item ep-item" data-number="9"></a>"#.to_string(),
            "bad-id" => r#"<a class="ssl-item ep-item" data-number="9" data-id="x9"></a>"#.to_string(),
            _ => r#"<a class="ssl-item ep-item" data-number="" data-id="9"></a>"#.to_string(),
        };
        let mut html: Vec<String> = rows
            .iter()
            .map(|(number, id)| format!(r#"<a class="ssl-item ep-item" data-number="{number}" data-id="{id}"></a>"#))
            .collect();
        html.insert(at.min(html.len()), bad);
        let listing = envelope(&html.concat());
        let refused = matches!(parse_episode_list(&listing), Err(AniError::ParseFailed { .. }));
        prop_assert!(refused, "a listing with an unreadable row: {listing}");
    }

    /// A row is a row by its own attributes, and the site's row class
    /// only names it: a listing in which any row lost the class while
    /// its neighbours kept it is refused whole, naming that row's
    /// position, since read as complete it would be one row short and
    /// renumbered — and a row that lost its id attribute in the same
    /// change is still that row, known by its number, which no
    /// control anchor in the chrome carries; a listing whose rows all
    /// keep the class round-trips.
    #[test]
    fn a_listing_with_a_row_that_lost_its_marker_is_refused(
        rows in proptest::collection::vec(
            (1u32..5000, 1u64..1_000_000_000, proptest::bool::weighted(0.8), proptest::bool::weighted(0.3), proptest::option::of(0u8..3)),
            1..8,
        )
    ) {
        // Chrome beside a row carries at most one generic attribute —
        // a control's id, a tab's number — and is never a row.
        let chrome = |kind: u8, n: usize| match kind {
            0 => format!(r#"<a class="ssc-btn" data-id="ctl-{n}" href="/go">Go</a>"#),
            1 => format!(r#"<div class="ssc-page" data-number="{n}">Page {n}</div>"#),
            _ => format!(r#"<span data-id="badge-{n}">New</span>"#),
        };
        let html: String = rows
            .iter()
            .enumerate()
            .map(|(n, (number, id, marked, id_renamed, chrome_kind))| {
                let class = if *marked { "ssl-item ep-item" } else { "ssl-item" };
                // Only a row that lost the class may lose its id
                // attribute here: a marked row without one is the
                // unreadable row of its own rule.
                let id_attr = if !*marked && *id_renamed { "data-ep" } else { "data-id" };
                let before = chrome_kind.map_or(String::new(), |kind| chrome(kind, n));
                format!(r#"{before}<a class="{class}" data-number="{number}" {id_attr}="{id}" href="/watch/x?ep={id}"><div class="ssli-order">{number}</div></a>"#)
            })
            .collect();
        let lost = rows.iter().position(|(_, _, marked, _, _)| !*marked);
        match (lost, parse_episode_list(&envelope(&html))) {
            (Some(at), Err(AniError::ParseFailed { detail })) => {
                prop_assert!(detail.contains(&format!("row {}", at + 1)), "{detail}");
            }
            (Some(_), other) => prop_assert!(false, "a listing with a row that lost its marker read as {other:?}"),
            (None, Ok(parsed)) => {
                let expected: Vec<EpisodeRef> = rows
                    .iter()
                    .enumerate()
                    .map(|(i, (number, id, _, _, _))| episode_row(i, &number.to_string(), *id))
                    .collect();
                prop_assert_eq!(parsed, expected);
            }
            (None, Err(e)) => prop_assert!(false, "a listing of marked rows refused: {e:?}"),
        }
    }

    /// The row's attributes come in whatever order the site writes
    /// them — the marker class first, last, or between — and every
    /// row still comes back as its episode ref, in order.
    #[test]
    fn episode_rows_round_trip_whatever_order_their_attributes_come_in(
        rows in proptest::collection::vec(
            (1u32..5000, 1u64..1_000_000_000, Just(vec![0usize, 1, 2, 3]).prop_shuffle()),
            1..8,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(number, id, order)| {
                let attrs = [
                    r#"class="ssl-item ep-item""#.to_string(),
                    format!(r#"data-number="{number}""#),
                    format!(r#"data-id="{id}""#),
                    format!(r#"href="/watch/x?ep={id}""#),
                ];
                let tag: Vec<&str> = order.iter().map(|i| attrs[*i].as_str()).collect();
                format!(r#"<a {}><div class="ssli-order">{number}</div></a>"#, tag.join(" "))
            })
            .collect();
        let expected: Vec<EpisodeRef> = rows
            .iter()
            .enumerate()
            .map(|(i, (number, id, _))| episode_row(i, &number.to_string(), *id))
            .collect();
        proptest::prop_assert_eq!(parse_episode_list(&envelope(&html)).expect("listing"), expected);
    }

    /// A row's attributes are read by their whole names: an
    /// attribute whose name ends in the one asked for — `xdata-id`
    /// before `data-id`, `data-data-number` before `data-number` —
    /// is a decoy a read that stops at the first occurrence of the
    /// shorter name would take, and each is read past such decoys.
    #[test]
    fn episode_rows_read_their_attributes_by_whole_names(
        rows in proptest::collection::vec(
            (1u32..5000, 1u64..1_000_000_000, 1u64..1_000_000_000, 1u32..5000),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(number, id, decoy_id, decoy_number)| {
                format!(
                    r#"<a class="ssl-item ep-item" xdata-id="{decoy_id}" data-data-number="{decoy_number}" data-number="{number}" data-id="{id}" href="/watch/x?ep={id}"><div class="ssli-order">{number}</div></a>"#
                )
            })
            .collect();
        let expected: Vec<EpisodeRef> = rows
            .iter()
            .enumerate()
            .map(|(i, (number, id, _, _))| episode_row(i, &number.to_string(), *id))
            .collect();
        proptest::prop_assert_eq!(parse_episode_list(&envelope(&html)).expect("listing"), expected);
    }

    /// The listing container with only whitespace inside is the
    /// site's shape for an entry without episodes, whatever chrome
    /// surrounds it; the same container holding anything else and
    /// no row the parser knows is a changed shape, refused.
    #[test]
    fn a_blank_listing_container_is_no_episodes_and_a_filled_one_without_rows_is_refused(
        chrome_before in "[^<>\"]{0,40}",
        chrome_after in "[^<>\"]{0,40}",
        inside in "[ \t\n\r]{0,12}",
        filler in "[a-z][a-z ]{0,20}",
    ) {
        let blank = format!(
            r#"<div class="seasons-block">{chrome_before}<div class="ss-list">{inside}</div>{chrome_after}</div>"#
        );
        prop_assert_eq!(parse_episode_list(&envelope(&blank)).expect("answered"), Vec::<EpisodeRef>::new());
        let filled = format!(
            r#"<div class="seasons-block">{chrome_before}<div class="ss-list">{inside}<a class="ssl-item">{filler}</a></div>{chrome_after}</div>"#
        );
        let refused = matches!(parse_episode_list(&envelope(&filled)), Err(AniError::ParseFailed { .. }));
        prop_assert!(refused, "a filled container without rows: {filled}");
    }

    /// Every server row comes back with its type, its name and the
    /// URL its hash encodes, in order.
    #[test]
    fn server_rows_round_trip(
        rows in proptest::collection::vec(
            ("(sub|dub)", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}"),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path)| {
                let url = format!("https://{host}/{path}");
                let hash = base64::engine::general_purpose::STANDARD.encode(url.as_bytes());
                format!(r#"<div class="item server-item" data-type="{mode}" data-server-name="{name}" data-hash="{hash}"><a class="btn">{name}</a></div>"#)
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .map(|(mode, name, host, path)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        proptest::prop_assert_eq!(parse_servers(&envelope(&html)).expect("servers"), expected);
    }

    /// The server row reads the same whatever order its attributes
    /// come in: every row comes back with its type, name and URL,
    /// in order, and no mode is marked unreadable or unknown.
    #[test]
    fn server_rows_round_trip_whatever_order_their_attributes_come_in(
        rows in proptest::collection::vec(
            (
                "(sub|dub)",
                "(HD-1|HD-2|HD-3)",
                "[a-z]{2,10}\\.(video|buzz|to)",
                "[a-z0-9/]{0,20}",
                Just(vec![0usize, 1, 2, 3]).prop_shuffle(),
            ),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path, order)| {
                let url = format!("https://{host}/{path}");
                let hash = base64::engine::general_purpose::STANDARD.encode(url.as_bytes());
                let attrs = [
                    r#"class="item server-item""#.to_string(),
                    format!(r#"data-type="{mode}""#),
                    format!(r#"data-server-name="{name}""#),
                    format!(r#"data-hash="{hash}""#),
                ];
                let tag: Vec<&str> = order.iter().map(|i| attrs[*i].as_str()).collect();
                format!(r#"<div {}><a class="btn">{name}</a></div>"#, tag.join(" "))
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .map(|(mode, name, host, path, _)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        let listing = parse_server_listing(&envelope(&html)).expect("listing");
        proptest::prop_assert_eq!(listing.servers, expected);
        proptest::prop_assert!(listing.unreadable_modes.is_empty(), "{:?}", listing.unreadable_modes);
        proptest::prop_assert!(!listing.unknown_modes);
    }

    /// The listing keeps its uncertainty per mode. Over rows of either
    /// mode, readable or not: the readable rows come back as servers
    /// in order; a mode is marked unreadable exactly when at least one
    /// of its rows could not be read, whether or not another of its
    /// rows could; a mode answers present when it has a readable
    /// server, uncertain when it has none but an unreadable row, and
    /// absent when the listing carried no row of it; and a listing
    /// with no readable row at all is refused.
    #[test]
    fn a_mode_is_uncertain_exactly_when_its_rows_were_unreadable(
        rows in proptest::collection::vec(
            ("(sub|dub)", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}", proptest::bool::ANY),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path, readable)| {
                let hash = if *readable {
                    base64::engine::general_purpose::STANDARD.encode(format!("https://{host}/{path}").as_bytes())
                } else {
                    "!!!".to_string()
                };
                format!(r#"<div class="item server-item" data-type="{mode}" data-server-name="{name}" data-hash="{hash}"></div>"#)
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(_, _, _, _, readable)| *readable)
            .map(|(mode, name, host, path, _)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        match parse_server_listing(&envelope(&html)) {
            Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(expected.is_empty(), "refused with readable rows present"),
            Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
            Ok(listing) => {
                proptest::prop_assert_eq!(&listing.servers, &expected);
                for mode in ["sub", "dub"] {
                    let readable_of_mode = rows.iter().any(|(m, _, _, _, r)| m == mode && *r);
                    let unreadable_of_mode = rows.iter().any(|(m, _, _, _, r)| m == mode && !*r);
                    proptest::prop_assert_eq!(listing.unreadable_modes.iter().any(|m| m == mode), unreadable_of_mode);
                    match listing.mode_readable(mode) {
                        Ok(true) => proptest::prop_assert!(readable_of_mode),
                        Ok(false) => proptest::prop_assert!(!readable_of_mode && !unreadable_of_mode),
                        Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(!readable_of_mode && unreadable_of_mode),
                        Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
                    }
                }
            }
        }
    }

    /// Over rows of known and unknown modes, readable or not, a known
    /// mode answers present with a readable server of it; else
    /// uncertain when it had a row the client could not read or the
    /// listing had a row typed with a mode the client does not know —
    /// either may have been the mode's server under another name or
    /// shape; else absent. A listing with no readable row is refused.
    #[test]
    fn a_known_mode_is_absent_only_when_every_row_was_typed_and_read(
        rows in proptest::collection::vec(
            ("(sub|dub|softsub|raw|hardsub)", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}", proptest::bool::ANY),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path, readable)| {
                let hash = if *readable {
                    base64::engine::general_purpose::STANDARD.encode(format!("https://{host}/{path}").as_bytes())
                } else {
                    "!!!".to_string()
                };
                format!(r#"<div class="item server-item" data-type="{mode}" data-server-name="{name}" data-hash="{hash}"></div>"#)
            })
            .collect();
        let known = |m: &str| matches!(m, "sub" | "dub");
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(mode, _, _, _, readable)| known(mode) && *readable)
            .map(|(mode, name, host, path, _)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        let unknown_seen = rows.iter().any(|(m, _, _, _, _)| !known(m));
        match parse_server_listing(&envelope(&html)) {
            Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(expected.is_empty(), "refused with readable rows present"),
            Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
            Ok(listing) => {
                proptest::prop_assert_eq!(&listing.servers, &expected);
                for mode in ["sub", "dub"] {
                    let readable_of_mode = rows.iter().any(|(m, _, _, _, r)| m == mode && *r);
                    let unreadable_of_mode = rows.iter().any(|(m, _, _, _, r)| m == mode && !*r);
                    match listing.mode_readable(mode) {
                        Ok(true) => proptest::prop_assert!(readable_of_mode),
                        Ok(false) => proptest::prop_assert!(!readable_of_mode && !unreadable_of_mode && !unknown_seen),
                        Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(!readable_of_mode && (unreadable_of_mode || unknown_seen)),
                        Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
                    }
                }
            }
        }
    }

    /// Over rows that carry their mode attribute or not — typed with
    /// a known mode, an unknown one, or not typed at all — a known
    /// mode answers present with a readable server of it; else
    /// uncertain when it had a row the client could not read, or the
    /// listing had a row typed with a mode the client does not know
    /// or a row with no mode attribute — any of which may have been
    /// the mode's server under another name, shape or attribute;
    /// else absent. A listing with no readable row is refused.
    #[test]
    fn a_known_mode_is_absent_only_when_every_row_carried_a_known_mode_and_was_read(
        rows in proptest::collection::vec(
            (
                proptest::option::of("(sub|dub|softsub|raw)"),
                "(HD-1|HD-2|HD-3)",
                "[a-z]{2,10}\\.(video|buzz|to)",
                "[a-z0-9/]{0,20}",
                proptest::bool::ANY,
            ),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path, readable)| {
                let hash = if *readable {
                    base64::engine::general_purpose::STANDARD.encode(format!("https://{host}/{path}").as_bytes())
                } else {
                    "!!!".to_string()
                };
                let typed = mode.as_ref().map_or(String::new(), |m| format!(r#" data-type="{m}""#));
                format!(r#"<div class="item server-item"{typed} data-server-name="{name}" data-hash="{hash}"></div>"#)
            })
            .collect();
        let known = |m: &Option<String>| matches!(m.as_deref(), Some("sub" | "dub"));
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(mode, _, _, _, readable)| known(mode) && *readable)
            .map(|(mode, name, host, path, _)| ServerEmbed {
                mode: mode.clone().expect("known"),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        let unknown_seen = rows.iter().any(|(m, _, _, _, _)| !known(m));
        match parse_server_listing(&envelope(&html)) {
            Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(expected.is_empty(), "refused with readable rows present"),
            Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
            Ok(listing) => {
                proptest::prop_assert_eq!(&listing.servers, &expected);
                proptest::prop_assert_eq!(listing.unknown_modes, unknown_seen);
                for mode in ["sub", "dub"] {
                    let readable_of_mode = rows.iter().any(|(m, _, _, _, r)| m.as_deref() == Some(mode) && *r);
                    let unreadable_of_mode = rows.iter().any(|(m, _, _, _, r)| m.as_deref() == Some(mode) && !*r);
                    match listing.mode_readable(mode) {
                        Ok(true) => proptest::prop_assert!(readable_of_mode),
                        Ok(false) => proptest::prop_assert!(!readable_of_mode && !unreadable_of_mode && !unknown_seen),
                        Err(AniError::ParseFailed { .. }) => proptest::prop_assert!(!readable_of_mode && (unreadable_of_mode || unknown_seen)),
                        Err(e) => proptest::prop_assert!(false, "unexpected error {e:?}"),
                    }
                }
            }
        }
    }

    /// A server row that lost its marker is a row whose mode the
    /// client cannot tell, like a marked row without its mode
    /// attribute — and so is one that lost the marker and one of its
    /// three attributes in the same change, since a row keeps two of
    /// them and chrome carries at most one: the marked rows come back
    /// as servers in order; the listing carries unknown modes exactly
    /// when a row lost the marker; a known mode with a marked
    /// readable row is present, one with no marked row is uncertain
    /// while any row lost the marker and absent otherwise; and a
    /// listing with no marked readable row is refused.
    #[test]
    fn a_server_row_that_lost_its_marker_leaves_the_listing_uncertain(
        rows in proptest::collection::vec(
            ("(sub|dub)", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}", proptest::bool::weighted(0.7), proptest::option::of(0u8..3), proptest::option::of(0u8..3)),
            1..6,
        )
    ) {
        // Chrome beside a row carries at most one generic attribute —
        // a tab's id, a tab's mode, a badge's id — and is never a row.
        let chrome = |kind: u8, n: usize| match kind {
            0 => format!(r#"<div class="ps_-tab" data-id="tab-{n}">Tab</div>"#),
            1 => r#"<div class="ps_-tab" data-type="dub">Dub</div>"#.to_string(),
            _ => format!(r#"<span data-id="badge-{n}">New</span>"#),
        };
        let html: String = rows
            .iter()
            .enumerate()
            .map(|(n, (mode, name, host, path, marked, chrome_kind, renamed))| {
                let hash = base64::engine::general_purpose::STANDARD.encode(format!("https://{host}/{path}").as_bytes());
                let class = if *marked { "item server-item" } else { "item" };
                // Only a row that lost the class loses an attribute
                // here: a marked row's own rules cover its attributes.
                let renamed = if *marked { None } else { *renamed };
                let mode_attr = if renamed == Some(0) { "data-kind" } else { "data-type" };
                let name_attr = if renamed == Some(1) { "data-server" } else { "data-server-name" };
                let hash_attr = if renamed == Some(2) { "data-embed" } else { "data-hash" };
                let before = chrome_kind.map_or(String::new(), |kind| chrome(kind, n));
                format!(r#"{before}<div class="{class}" {mode_attr}="{mode}" {name_attr}="{name}" {hash_attr}="{hash}"><a class="btn">{name}</a></div>"#)
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(_, _, _, _, marked, _, _)| *marked)
            .map(|(mode, name, host, path, _, _, _)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        let lost = rows.iter().any(|(_, _, _, _, marked, _, _)| !*marked);
        match parse_server_listing(&envelope(&html)) {
            Err(AniError::ParseFailed { .. }) => prop_assert!(expected.is_empty(), "refused with marked rows present"),
            Err(e) => prop_assert!(false, "unexpected error {e:?}"),
            Ok(listing) => {
                prop_assert_eq!(&listing.servers, &expected);
                prop_assert_eq!(listing.unknown_modes, lost);
                for mode in ["sub", "dub"] {
                    let marked_of_mode = expected.iter().any(|s| s.mode == mode);
                    match listing.mode_readable(mode) {
                        Ok(true) => prop_assert!(marked_of_mode),
                        Ok(false) => prop_assert!(!marked_of_mode && !lost),
                        Err(AniError::ParseFailed { .. }) => prop_assert!(!marked_of_mode && lost),
                        Err(e) => prop_assert!(false, "unexpected error {e:?}"),
                    }
                }
            }
        }
    }

    /// A row whose mode is blank never comes back: the rows with a
    /// mode come back in order, and a listing of only blank rows is
    /// refused rather than read as no servers.
    #[test]
    fn rows_with_a_blank_mode_never_come_back_and_an_all_blank_listing_is_refused(
        rows in proptest::collection::vec(
            ("(sub|dub||[ \t]{1,3})", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}"),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path)| {
                let url = format!("https://{host}/{path}");
                let hash = base64::engine::general_purpose::STANDARD.encode(url.as_bytes());
                format!(r#"<div class="item server-item" data-type="{mode}" data-server-name="{name}" data-hash="{hash}"><a class="btn">{name}</a></div>"#)
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(mode, _, _, _)| !mode.trim().is_empty())
            .map(|(mode, name, host, path)| ServerEmbed {
                mode: mode.clone(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        if expected.is_empty() {
            let refused = matches!(parse_servers(&envelope(&html)), Err(AniError::ParseFailed { .. }));
            proptest::prop_assert!(refused, "an all-blank listing is a changed shape");
        } else {
            proptest::prop_assert_eq!(parse_servers(&envelope(&html)).expect("servers"), expected);
        }
    }

    /// A row whose mode is not one the client knows never comes
    /// back: the sub and dub rows come back in order, and a listing
    /// of only other modes is refused rather than read as no servers.
    #[test]
    fn rows_with_a_mode_the_client_does_not_know_never_come_back(
        rows in proptest::collection::vec(
            ("(sub|dub|softsub|raw|SUB|Dub|sub |[a-z]{1,8})", "(HD-1|HD-2|HD-3)", "[a-z]{2,10}\\.(video|buzz|to)", "[a-z0-9/]{0,20}"),
            1..6,
        )
    ) {
        let html: String = rows
            .iter()
            .map(|(mode, name, host, path)| {
                let url = format!("https://{host}/{path}");
                let hash = base64::engine::general_purpose::STANDARD.encode(url.as_bytes());
                format!(r#"<div class="item server-item" data-type="{mode}" data-server-name="{name}" data-hash="{hash}"><a class="btn">{name}</a></div>"#)
            })
            .collect();
        let expected: Vec<ServerEmbed> = rows
            .iter()
            .filter(|(mode, _, _, _)| matches!(mode.trim(), "sub" | "dub"))
            .map(|(mode, name, host, path)| ServerEmbed {
                mode: mode.trim().to_string(),
                name: name.clone(),
                embed_url: format!("https://{host}/{path}"),
            })
            .collect();
        if expected.is_empty() {
            let refused = matches!(parse_servers(&envelope(&html)), Err(AniError::ParseFailed { .. }));
            proptest::prop_assert!(refused, "a listing of only unknown modes is a changed shape");
        } else {
            proptest::prop_assert_eq!(parse_servers(&envelope(&html)).expect("servers"), expected);
        }
    }

    /// A body that is not the envelope is a parse failure, never an
    /// empty answer — a throttling page or a redesign must not read
    /// as "no episodes".
    #[test]
    fn a_non_envelope_body_is_a_parse_failure(body in ".*") {
        proptest::prop_assume!(serde_json::from_str::<serde_json::Value>(&body).map_or(true, |v| v.get("status").is_none()));
        let episodes_refused = matches!(parse_episode_list(&body), Err(AniError::ParseFailed { .. }));
        let servers_refused = matches!(parse_servers(&body), Err(AniError::ParseFailed { .. }));
        proptest::prop_assert!(episodes_refused);
        proptest::prop_assert!(servers_refused);
    }

    /// The payload survives the page's encoding: XOR under the key,
    /// base64, quoted into the script — and comes back field for field.
    #[test]
    fn embed_payload_round_trips(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        tracks in proptest::collection::vec(("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt"), 0..3),
    ) {
        let subtitles: Vec<serde_json::Value> = tracks
            .iter()
            .map(|(lang, label, default, url)| serde_json::json!({"lang": lang, "label": label, "default": default, "src": url}))
            .collect();
        let json = serde_json::json!({"src": src, "subtitles": subtitles, "skip": null}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("payload");
        proptest::prop_assert_eq!(&payload.src, &src);
        proptest::prop_assert_eq!(payload.subtitles.len(), tracks.len());
        for (got, (lang, label, default, url)) in payload.subtitles.iter().zip(&tracks) {
            proptest::prop_assert_eq!(&got.lang, lang);
            proptest::prop_assert_eq!(&got.label, label);
            proptest::prop_assert_eq!(got.default, *default);
            proptest::prop_assert_eq!(&got.url, url);
        }
    }

    /// Whatever the subtitle list looks like — absent, `null`, not a
    /// list, or a list mixing rows the client reads with rows missing
    /// a field, not objects at all — a list positionally shaped like
    /// a track included — naming a source the transport
    /// cannot fetch, or naming one longer than any a CDN signs — the
    /// stream comes back, and exactly the readable rows with a
    /// fetchable source of a sane length come with it, in order.
    #[test]
    fn a_payload_keeps_its_stream_and_its_readable_tracks_whatever_the_rest_of_the_list(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        list in prop_oneof![
            Just(None),
            Just(Some(serde_json::Value::Null)),
            Just(Some(serde_json::json!("en"))),
            Just(Some(serde_json::json!(3))),
            proptest::collection::vec(
                prop_oneof![
                    ("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, label, default, url)| {
                            let row = serde_json::json!({"lang": lang, "label": label, "default": default, "src": url});
                            (Some((lang, label, default, url)), row)
                        }),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"lang": lang, "label": "X"}))),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"label": "X", "src": format!("https://hls.example/{lang}.vtt")}))),
                    "[a-z]{2}".prop_map(|lang| (None, serde_json::json!({"lang": lang, "src": "https://hls.example/x.vtt"}))),
                    "[a-z]{2}".prop_map(|s| (None, serde_json::json!(s))),
                    Just((None, serde_json::json!(null))),
                    // A list positionally shaped like a track: serde
                    // would read a sequence into the struct.
                    ("[a-z]{2}", "[A-Za-z ]{1,12}", proptest::bool::ANY, "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, label, default, url)| (None, serde_json::json!([lang, label, default, url]))),
                    // Rows the client reads whose source it cannot
                    // fetch: relative, or under another scheme.
                    ("[a-z]{2}", "/[a-z0-9/]{1,20}\\.vtt")
                        .prop_map(|(lang, path)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": path}))),
                    ("[a-z]{2}", "(ftp|file|data)")
                        .prop_map(|(lang, scheme)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": format!("{scheme}://hls.example/{lang}.vtt")}))),
                    // Rows whose absolute source is longer than any
                    // track URL a CDN signs, which the hand-offs would
                    // put on the player's command line.
                    ("[a-z]{2}", 1100usize..3000)
                        .prop_map(|(lang, len)| (None, serde_json::json!({"lang": lang, "label": "X", "default": false, "src": format!("https://hls.example/{}/{lang}.vtt", "a".repeat(len))}))),
                ],
                0..6,
            )
            .prop_map(|rows| Some(serde_json::json!({"rows": rows.iter().map(|(_, v)| v.clone()).collect::<Vec<_>>(), "kept": rows.iter().filter_map(|(k, _)| k.clone()).collect::<Vec<_>>()}))),
        ],
    ) {
        let (subtitles, kept): (Option<serde_json::Value>, Vec<WrittenTrack>) = match list {
            Some(serde_json::Value::Object(ref m)) if m.contains_key("rows") => (
                Some(m["rows"].clone()),
                serde_json::from_value(m["kept"].clone()).expect("kept rows"),
            ),
            other => (other, Vec::new()),
        };
        let mut json = serde_json::json!({"src": src});
        if let Some(list) = subtitles {
            json["subtitles"] = list;
        }
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.to_string().bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("the stream is usable");
        proptest::prop_assert_eq!(&payload.src, &src);
        proptest::prop_assert_eq!(payload.subtitles.len(), kept.len());
        for (got, (lang, label, default, url)) in payload.subtitles.iter().zip(&kept) {
            proptest::prop_assert_eq!(&got.lang, lang);
            proptest::prop_assert_eq!(&got.label, label);
            proptest::prop_assert_eq!(got.default, *default);
            proptest::prop_assert_eq!(&got.url, url);
        }
    }

    /// Every track the payload carries has a source within the bound
    /// the hand-offs need, and a source at the bound is kept while
    /// one past it is not: the bound is on the URL as the page names
    /// it, in bytes.
    #[test]
    fn every_kept_track_source_is_within_the_hand_off_bound(
        src in "https://[a-z]{2,8}\\.example/[a-z0-9/]{1,20}\\.m3u8",
        lens in proptest::collection::vec(1usize..2 * crate::scraper::provider::SUBTITLE_URL_CAP, 0..6),
    ) {
        use crate::scraper::provider::SUBTITLE_URL_CAP;
        let prefix = "https://hls.example/";
        let rows: Vec<(bool, serde_json::Value)> = lens
            .iter()
            .map(|&len| {
                let url = format!("{prefix}{}", "a".repeat(len.max(prefix.len() + 1) - prefix.len()));
                (url.len() <= SUBTITLE_URL_CAP, serde_json::json!({"lang": "en", "label": "X", "default": false, "src": url}))
            })
            .collect();
        let json = serde_json::json!({"src": src, "subtitles": rows.iter().map(|(_, r)| r.clone()).collect::<Vec<_>>()}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let payload = decode_embed(&page).expect("the stream is usable");
        let kept = rows.iter().filter(|(within, _)| *within).count();
        proptest::prop_assert_eq!(payload.subtitles.len(), kept);
        for track in &payload.subtitles {
            proptest::prop_assert!(track.url.len() <= SUBTITLE_URL_CAP);
        }
    }

    /// A payload whose source is not an absolute http(s) URL is not a
    /// stream the client can fetch: blank, relative, or under another
    /// scheme, it is refused as a parse failure whatever else it says.
    #[test]
    fn a_payload_with_an_unfetchable_source_is_refused(
        src in prop_oneof![
            Just(String::new()),
            "/[a-z0-9/]{1,20}\\.m3u8",
            "[a-z]{3,10}",
            "(ftp|file|data|javascript)://?[a-z0-9./]{1,20}",
        ],
    ) {
        let json = serde_json::json!({"src": src, "subtitles": []}).to_string();
        let key = b"otaku-embed-v1";
        let blob = base64::engine::general_purpose::STANDARD.encode(
            json.bytes().enumerate().map(|(i, b)| b ^ key[i % key.len()]).collect::<Vec<u8>>(),
        );
        let page = format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#);
        let refused = matches!(decode_embed(&page), Err(AniError::ParseFailed { .. }));
        prop_assert!(refused, "accepted a source the client cannot fetch: {src:?}");
    }

    /// The origin is scheme and host with a trailing slash — the path
    /// never leaks into the referer.
    #[test]
    fn embed_origin_is_scheme_and_host(
        scheme in "(http|https)",
        host in "[a-z]{2,10}\\.(video|buzz)",
        path in "/[a-z0-9/]{0,20}",
    ) {
        proptest::prop_assert_eq!(
            embed_origin(&format!("{scheme}://{host}{path}")),
            Some(format!("{scheme}://{host}/"))
        );
    }

    /// The walk's verdict when no server served a stream: the kept
    /// failure as it stands, lifted to a parse failure when the mode
    /// had a row the client could not read — which never outranks a
    /// provider block — and the answered absence only when nothing
    /// was kept and every row was read. Whatever rides with the
    /// verdict rides with the side that won: the kept failure's
    /// attempt, or the listing's attempt when the doubt stands.
    #[test]
    fn the_final_verdict_keeps_the_doubt_of_an_unreadable_row(
        kept in proptest::option::of(arb_weather()),
        uncertain in proptest::bool::ANY,
    ) {
        fn rank(w: &AniError) -> u8 {
            match w {
                AniError::RateLimited { .. } | AniError::Upstream { status: 429 } => 4,
                w if w.is_provider_block() => 3,
                AniError::ParseFailed { .. } => 2,
                AniError::Network | AniError::Timeout => 1,
                _ => 0,
            }
        }
        let kept_rank = kept.as_ref().map(rank);
        let kept_repr = kept.as_ref().map(|k| format!("{k:?}"));
        // The kept failure rides with its attempt, the doubt with
        // the listing's; the verdict's is the winner's.
        let (verdict, at) = final_verdict(
            LABEL,
            kept.map(|k| (k, Some(1u8))),
            uncertain.then_some(Some(2u8)),
            "sub",
        );
        match (kept_rank, uncertain) {
            (None, false) => {
                prop_assert!(matches!(verdict, AniError::NoResults), "{verdict:?}");
                prop_assert_eq!(at, None);
            }
            (None, true) => {
                prop_assert!(matches!(verdict, AniError::ParseFailed { .. }), "{verdict:?}");
                prop_assert_eq!(at, Some(2));
            }
            (Some(_), false) => {
                prop_assert_eq!(Some(format!("{verdict:?}")), kept_repr);
                prop_assert_eq!(at, Some(1));
            }
            (Some(r), true) => {
                // The doubt is a parse failure; a louder kept failure
                // stands, a parse failure kept first stays, anything
                // quieter yields to the doubt.
                prop_assert_eq!(rank(&verdict), r.max(2));
                if r >= 2 {
                    prop_assert_eq!(Some(format!("{verdict:?}")), kept_repr);
                    prop_assert_eq!(at, Some(1));
                } else {
                    prop_assert!(matches!(verdict, AniError::ParseFailed { .. }), "{verdict:?}");
                    prop_assert_eq!(at, Some(2));
                }
            }
        }
    }

    /// Of two hosts' failures the kept one is the louder: a rate limit
    /// over everything, a provider block over a page the client could
    /// not read — the block stops the shared walk, the parse failure
    /// is transient to it — a parse failure over a dropped connection
    /// or a timeout, and those over an answered status — a server
    /// never heard from may carry the stream, an answered status is
    /// that host's own dead end; between two of a rank the first
    /// stays. Whatever rides with a failure — the instant of the
    /// attempt that produced it — rides with the kept one.
    #[test]
    fn the_kept_weather_is_the_louder_of_the_two(
        first in arb_weather(),
        second in arb_weather(),
    ) {
        fn rank(w: &AniError) -> u8 {
            match w {
                AniError::RateLimited { .. } | AniError::Upstream { status: 429 } => 4,
                w if w.is_provider_block() => 3,
                AniError::ParseFailed { .. } => 2,
                AniError::Network | AniError::Timeout => 1,
                _ => 0,
            }
        }
        let first_rank = rank(&first);
        let second_rank = rank(&second);
        let first_repr = format!("{first:?}");
        let second_repr = format!("{second:?}");
        let (kept, kept_at) = weightier((first, 1u8), (second, 2u8));
        prop_assert_eq!(rank(&kept), first_rank.max(second_rank));
        let kept_repr = format!("{kept:?}");
        if second_rank > first_rank {
            prop_assert_eq!(kept_repr, second_repr);
            prop_assert_eq!(kept_at, 2);
        } else {
            prop_assert_eq!(kept_repr, first_repr);
            prop_assert_eq!(kept_at, 1);
        }
    }

    /// Whatever the site names its servers, the ones to try for a mode
    /// are that mode's servers, one attempt per request — on
    /// megaplay's hosts a later row naming the page an earlier row
    /// named, whatever its query, is the same request and is dropped,
    /// and on every other host only a later row with the whole URL
    /// of an earlier one is — with the hosts the client can read
    /// ahead of the rest, megaplay's ahead of zokoanime's among
    /// those, and the site's order kept within each group.
    #[test]
    fn servers_for_a_mode_are_its_requests_once_megaplay_then_zokoanime_then_the_rest(
        servers in proptest::collection::vec(
            (
                proptest::sample::select(vec!["sub", "dub"]),
                "[A-Za-z0-9-]{1,10}",
                proptest::sample::select(vec![
                    "https://zokoanime.video/stream/mal/1/1/sub",
                    "https://megaplay.buzz/stream/s-2/1/sub",
                    "https://megaplay-1.buzz/stream/s-2/1/sub",
                    "https://vidtube.site/stream/abc/sub",
                ]),
                proptest::sample::select(vec!["", "?s=tcdn", "?s=bcdn"]),
            )
                .prop_map(|(mode, name, url, query)| ServerEmbed {
                    mode: mode.to_string(),
                    name,
                    embed_url: format!("{url}{query}"),
                }),
            0..8,
        ),
        mode in proptest::sample::select(vec!["sub", "dub"]),
    ) {
        let picked = servers_for(&servers, mode);
        let request = |s: &ServerEmbed| {
            let megaplay = s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/");
            if megaplay {
                s.embed_url.split('?').next().unwrap_or_default().to_string()
            } else {
                s.embed_url.clone()
            }
        };
        let mut seen: Vec<String> = Vec::new();
        let expected: Vec<&ServerEmbed> = servers
            .iter()
            .filter(|s| s.mode == mode)
            .filter(|s| {
                let r = request(s);
                if seen.contains(&r) {
                    false
                } else {
                    seen.push(r);
                    true
                }
            })
            .collect();
        prop_assert_eq!(picked.len(), expected.len(), "one attempt per request: {:?}", picked);
        for s in &expected {
            prop_assert!(picked.iter().any(|p| std::ptr::eq(*p, *s)));
        }
        let readable = |s: &ServerEmbed| {
            s.embed_url.starts_with("https://zokoanime.video/")
                || s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/")
        };
        let first_unreadable = picked.iter().position(|s| !readable(s));
        let last_readable = picked.iter().rposition(|s| readable(s));
        if let (Some(u), Some(r)) = (first_unreadable, last_readable) {
            prop_assert!(r < u, "readable hosts lead: {picked:?}");
        }
        let megaplay = |s: &ServerEmbed| {
            s.embed_url.starts_with("https://megaplay.buzz/")
                || s.embed_url.starts_with("https://megaplay-1.buzz/")
        };
        let readable_order: Vec<&ServerEmbed> = picked.iter().copied().filter(|s| readable(s)).collect();
        let readable_expected: Vec<&ServerEmbed> = expected
            .iter()
            .copied()
            .filter(|s| megaplay(s))
            .chain(expected.iter().copied().filter(|s| readable(s) && !megaplay(s)))
            .collect();
        prop_assert_eq!(readable_order.len(), readable_expected.len());
        prop_assert!(
            readable_order.iter().zip(&readable_expected).all(|(a, b)| std::ptr::eq(*a, *b)),
            "megaplay's servers in site order, then zokoanime's in site order: {picked:?}"
        );
    }
}

// ── a page without the payload, by host ─────────────────────────────

proptest! {
    /// A page without the payload marker is a parse failure exactly
    /// when its host is one the client reads: such a host has changed
    /// shape under the client, while a host the client never read
    /// says nothing and is stepped over. The verdict names the host.
    #[test]
    fn a_missing_payload_is_a_parse_failure_exactly_on_a_readable_host(
        host in prop_oneof![
            Just("zokoanime.video".to_string()),
            "[a-z]{3,10}\\.(buzz|site|video|net)",
        ],
        path in "/stream/[a-z0-9/-]{1,20}",
    ) {
        let embed_url = format!("https://{host}{path}");
        let verdict = payload_missing_verdict(LABEL, &embed_url);
        if ajax::readable(&embed_url) {
            match verdict {
                Some(AniError::ParseFailed { detail }) => prop_assert!(detail.contains(&host), "{detail}"),
                other => prop_assert!(false, "expected a parse failure, got {other:?}"),
            }
        } else {
            prop_assert!(verdict.is_none(), "{verdict:?}");
        }
    }
}

proptest::proptest! {
    /// The rows of a listing by their own signature: over tags that
    /// carry three, two, one or none of the row's attributes, marked
    /// with the row class or not, and of any element, the row-shaped
    /// tags at a threshold come back exactly — whole, in page order,
    /// whatever class they carry — as the tags carrying at least that
    /// many of the attributes, and a tag carrying fewer never does,
    /// however it is classed: a row keeps at least two of its three
    /// attributes through a change of shape that renames one, and the
    /// chrome beside the rows carries a generic id or number of its
    /// own, never two of the row's.
    #[test]
    fn row_shaped_tags_are_exactly_the_tags_carrying_enough_of_the_signature(
        tags in proptest::collection::vec(
            (
                proptest::bool::ANY,
                proptest::bool::ANY,
                proptest::bool::ANY,
                proptest::bool::ANY,
                "(a|div|span)",
                "[a-z0-9]{1,6}",
                "[a-z ]{0,8}",
            ),
            0..8,
        ),
        at_least in 1usize..=3,
    ) {
        let written: Vec<String> = tags
            .iter()
            .map(|(mode, name, hash, marked, element, value, text)| {
                let class = if *marked { r#" class="item server-item""# } else { r#" class="item""# };
                let mode = if *mode { format!(r#" data-type="{value}""#) } else { String::new() };
                let name = if *name { format!(r#" data-server-name="{value}""#) } else { String::new() };
                let hash = if *hash { format!(r#" data-hash="{value}""#) } else { String::new() };
                format!("<{element}{class}{mode}{name}{hash}>{text}</{element}>")
            })
            .collect();
        let html = written.concat();
        let expected: Vec<String> = tags
            .iter()
            .zip(&written)
            .filter(|((mode, name, hash, _, _, _, _), _)| {
                [*mode, *name, *hash].iter().filter(|present| **present).count() >= at_least
            })
            .map(|(_, tag)| {
                let (open, _) = tag.split_once('>').expect("an open tag");
                format!("{open}>")
            })
            .collect();
        let found: Vec<String> = super::ajax::row_shaped_tags(
            &html,
            &[r#"data-type=""#, r#"data-server-name=""#, r#"data-hash=""#],
            at_least,
        )
        .into_iter()
        .map(str::to_string)
        .collect();
        prop_assert_eq!(found, expected, "{}", html);
    }
}

// ── the last server the walk can use ────────────────────────────────

proptest! {
    /// The remainder of the walk's budget belongs to the last server
    /// on a host the client names as one it reads, wherever unnamed
    /// hosts sit in the listing; when no listed host is named, to the
    /// listing's last server, since a page's shape can be read from
    /// any host and which one cannot be known before the fetch. The
    /// helper names that position, and none for an empty listing.
    #[test]
    fn the_remainder_goes_to_the_last_named_server_else_the_last_listed(
        hosts in proptest::collection::vec(
            prop_oneof![
                Just("zokoanime.video".to_string()),
                Just("megaplay.buzz".to_string()),
                "megaplay-[0-9]{1,3}\\.buzz",
                "[a-z]{3,10}\\.(buzz|site|video|net)",
            ],
            0..6,
        ),
    ) {
        let servers: Vec<ServerEmbed> = hosts
            .iter()
            .enumerate()
            .map(|(i, host)| ServerEmbed {
                mode: "sub".into(),
                name: format!("S{i}"),
                embed_url: format!("https://{host}/stream/{i}"),
            })
            .collect();
        let refs: Vec<&ServerEmbed> = servers.iter().collect();
        let expected = refs
            .iter()
            .rposition(|s| ajax::readable(&s.embed_url))
            .or_else(|| refs.len().checked_sub(1));
        prop_assert_eq!(ajax::remainder_index(&refs), expected);
    }
}

// ── a bounded server's share of the attempt's remainder ─────────────

proptest! {
    /// Told what the attempt had left where the walk began and how
    /// many servers ran ahead of the remainder's there, a walk caps
    /// a bounded server at the larger of two windows, and never at
    /// more than the fixed bound or than what the attempt has left
    /// when it asks: the server's share of what remains once one
    /// chain's worth — the reserve — is held back for the last
    /// server, and the floor the walk set out with, which is the
    /// window a server ahead has where what remains is the reserve
    /// exactly, that reserve split evenly among the servers ahead
    /// and the last alike. With no remainder known, the fixed bound;
    /// with no server ahead of the last (the last already behind),
    /// the remainder itself under the bound, nothing held back.
    ///
    /// The reserve gives way before a share does, and by as much as
    /// it has to. Below the reserve there is nothing left over to
    /// hold back and the even split is the whole rule, so every
    /// server ahead has a window to spend. Just above it the split
    /// still governs: the share of what is over is a sliver there,
    /// and a server capped at a sliver is a healthy chain cut off
    /// mid-request while the last server — which may be the dead one
    /// — takes the rest. So the reserve shrinks in that band rather
    /// than the share. From reserve·(2·ahead+1)/(ahead+1) upward the
    /// share of what is over has grown to that same window and
    /// governs alone, and the reserve is whole again: what the
    /// bounded servers spend between them never reaches into it.
    ///
    /// The floor is the walk's for the whole walk. Worked out again
    /// against what a later server finds — less of the attempt, and
    /// fewer servers to split the reserve with — it climbs, and a
    /// server that runs later is handed a wider window than the one
    /// before it had out of more. The share is what is read afresh,
    /// so a server that finished early leaves what it did not spend
    /// to the servers after it.
    #[test]
    fn a_bounded_servers_cap_is_its_share_of_the_remainder_after_the_reserve(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in proptest::option::of(0u64..60_000),
        ahead_at_start in 0usize..8,
        spent_ms in 0u64..60_000,
        run_down in 0usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ajax::ServerCaps::for_walk(ms(reserve_ms), start_ms.map(ms), ahead_at_start);
        // Where the walk stands at one of its servers: never more of
        // the attempt left than it set out with, never more servers
        // ahead of the remainder's than it counted there.
        let ahead = ahead_at_start.saturating_sub(run_down);
        let remaining_ms = start_ms.map(|s| s.saturating_sub(spent_ms));
        let cap = caps.cap(ms(bound_ms), remaining_ms.map(ms), ahead);
        prop_assert!(cap <= ms(bound_ms));
        match remaining_ms {
            None => prop_assert_eq!(cap, ms(bound_ms)),
            Some(r) if ahead == 0 => prop_assert_eq!(cap, ms(bound_ms).min(ms(r))),
            Some(r) => {
                let ahead32 = u32::try_from(ahead).unwrap();
                let counted = u32::try_from(ahead_at_start).unwrap();
                let started_with = ms(start_ms.expect("a walk told a remainder began with one"));
                let floor = started_with.min(ms(reserve_ms)) / (counted + 1);
                let free = r.saturating_sub(reserve_ms);
                let after_reserve = ms(free) / ahead32;
                prop_assert_eq!(cap, ms(bound_ms).min(ms(r)).min(after_reserve.max(floor)));
                prop_assert!(cap <= ms(r), "{cap:?} of the {r}ms the attempt has");
                if r > 0 {
                    prop_assert!(
                        !cap.is_zero(),
                        "a server ahead of the remainder's was capped at nothing \
                         with {r}ms of the attempt left"
                    );
                }
                // Never narrower than the walk's floor, whatever is
                // over the reserve when this server is asked.
                prop_assert!(
                    cap >= ms(bound_ms).min(ms(r)).min(floor),
                    "{cap:?} is narrower than the {floor:?} the walk set out with"
                );
                if free >= bound_ms * ahead as u64 {
                    prop_assert_eq!(cap, ms(bound_ms));
                }
                let spent = cap * ahead32;
                if after_reserve >= floor {
                    // Above the band: what the bounded servers can
                    // spend between them never reaches into the
                    // reserve, so the server that runs on the
                    // remainder still finds the reserve there
                    // whenever the remainder held it in the first
                    // place.
                    prop_assert!(spent <= ms(free), "{spent:?} of {free}ms");
                    if r >= reserve_ms {
                        prop_assert!(
                            ms(r) - spent >= ms(reserve_ms),
                            "the last server was left {:?} of a {reserve_ms}ms reserve",
                            ms(r) - spent,
                        );
                    }
                } else if ms(r) >= floor * (ahead32 + 1) {
                    // In the band, and below it: the reserve is what
                    // gives way, and the remainder's server is still
                    // left no less than any one server ahead of it —
                    // which the floor affords for as long as the
                    // attempt still holds a window for each server
                    // ahead and one for the remainder's. A walk
                    // never asks below that: it funded the floor out
                    // of what it had at its first server, and the
                    // windows it hands out cannot spend past it (the
                    // walk-long property below).
                    prop_assert!(spent <= ms(r) - cap, "{spent:?} of {r}ms");
                }
            }
        }
    }
}

proptest! {
    /// The first bounded server's window is what the attempt holds
    /// over the reserve less the floor owed to each server after it,
    /// up to its bound and to what the attempt has: never narrower
    /// than its share would be, never so wide that a server after it
    /// is left less than its floor over the reserve, and the bound
    /// itself outside an attempt.
    #[test]
    fn the_first_bounded_servers_window_leaves_the_others_their_floors(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        ahead in 1usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ajax::ServerCaps::for_walk(ms(reserve_ms), Some(ms(start_ms)), ahead);
        let first = caps.first_cap(ms(bound_ms), Some(ms(start_ms)), ahead);
        let share = caps.cap(ms(bound_ms), Some(ms(start_ms)), ahead);
        let ahead32 = u32::try_from(ahead).unwrap();
        let floor = ms(start_ms).min(ms(reserve_ms)) / (ahead32 + 1);
        prop_assert!(first <= ms(bound_ms));
        prop_assert!(first <= ms(start_ms));
        prop_assert!(first >= share, "{:?} narrower than the share {:?}", first, share);
        let over = ms(start_ms).saturating_sub(ms(reserve_ms));
        let owed = floor * (ahead32 - 1);
        if over >= owed + floor {
            prop_assert!(
                over - first >= owed,
                "{:?} of {:?} over the reserve leaves the {} servers after it less than their {:?} floors",
                first, over, ahead - 1, floor
            );
        }
        prop_assert_eq!(caps.first_cap(ms(bound_ms), None, ahead), ms(bound_ms));
    }

    /// And a cap only ever widens as the attempt gains time. The
    /// walk reads what is left afresh before each bounded server,
    /// and a remainder that is larger must never buy a server a
    /// narrower window: a rule with a step down in it cuts a healthy
    /// chain short on the attempts that were going better, which is
    /// the failure nobody thinks to look for. Holding the reserve
    /// back whole from the first moment over it had exactly that
    /// step — a server ahead capped at half the reserve with the
    /// reserve left, and at a millisecond with the reserve and a
    /// millisecond.
    #[test]
    fn a_bounded_servers_cap_never_narrows_as_the_attempt_gains_time(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        remaining_ms in 0u64..60_000,
        gained_ms in 0u64..60_000,
        ahead in 0usize..8,
    ) {
        let ms = std::time::Duration::from_millis;
        let caps = ajax::ServerCaps::for_walk(ms(reserve_ms), Some(ms(start_ms)), ahead);
        let cap = |r: u64| caps.cap(ms(bound_ms), Some(ms(r)), ahead);
        let less = cap(remaining_ms);
        let more = cap(remaining_ms + gained_ms);
        prop_assert!(
            more >= less,
            "{gained_ms}ms more of the attempt cut a server's cap from {less:?} to {more:?}"
        );
    }
}

proptest! {
    /// And the floor, being the walk's, is one the walk can afford
    /// all the way down its servers. Every window it hands out
    /// leaves the server that runs on the remainder either the
    /// reserve entire or a window as wide as the one just spent, so
    /// no server ahead is funded by cutting the last one short; and
    /// where the attempt set out able to fund the reserve and a
    /// share for each server ahead — where what was over the reserve
    /// at the first server, split among them, already reached the
    /// floor — the servers ahead never touch the reserve at all,
    /// however each of them spends what it was given. The first
    /// bounded server is asked as the only one ahead, as the walk
    /// asks it — its window is the whole of what is over the
    /// reserve, up to the bound — and the rest share what it leaves.
    ///
    /// That is the guarantee a floor read afresh for each server
    /// loses. Two servers ahead and a walk holding the reserve and
    /// two shares of it: the first takes its share, and the second,
    /// asked against the reserve split two ways rather than three,
    /// takes more than its own — so the chain behind them is
    /// cancelled on an attempt that had funded it.
    #[test]
    fn a_walk_leaves_the_remainders_server_the_reserve_it_set_out_able_to_fund(
        bound_ms in 1u64..10_000,
        reserve_ms in 0u64..10_000,
        start_ms in 0u64..60_000,
        ahead_at_start in 1usize..8,
        stalls in proptest::collection::vec(0u64..60_000, 8),
    ) {
        let ms = std::time::Duration::from_millis;
        let reserve = ms(reserve_ms);
        let start = ms(start_ms);
        let counted = u32::try_from(ahead_at_start).unwrap();
        let caps = ajax::ServerCaps::for_walk(reserve, Some(start), ahead_at_start);
        let floor = start.min(reserve) / (counted + 1);
        // An attempt that can fund the reserve and a window apiece:
        // it set out with the reserve in hand, and what is over the
        // reserve, split among the servers ahead, reaches the floor
        // under those windows. Short of the reserve there is nothing
        // over it to split, and a floor of zero would otherwise call
        // that funded.
        let funded = start >= reserve && start.saturating_sub(reserve) / counted >= floor;
        let mut remaining = start;
        for (i, stall) in stalls.iter().take(ahead_at_start).enumerate() {
            let ahead = ahead_at_start - i;
            let ahead32 = u32::try_from(ahead).unwrap();
            // The first bounded server is asked for its own window —
            // what is over the reserve less the floors owed to the
            // servers after it — as the walk asks it; the rest for
            // their share.
            let cap = if i == 0 {
                caps.first_cap(ms(bound_ms), Some(remaining), ahead)
            } else {
                caps.cap(ms(bound_ms), Some(remaining), ahead)
            };
            prop_assert!(cap <= remaining, "{cap:?} of the {remaining:?} left");
            // What the servers ahead are set to spend between them:
            // the first its own window and each server after it its
            // floor, or every one of them this same share.
            let spent_ahead = if i == 0 {
                cap + floor * (ahead32 - 1)
            } else {
                cap * ahead32
            };
            prop_assert!(
                remaining.saturating_sub(spent_ahead) >= reserve
                    || cap * (ahead32 + 1) <= remaining,
                "with {remaining:?} left and {ahead} ahead, a window of {cap:?} leaves the \
                 remainder's server neither the {reserve:?} reserve nor a window of its own"
            );
            // A server spends its window or answers inside it.
            remaining -= cap.min(ms(*stall));
        }
        if funded {
            prop_assert!(
                remaining >= reserve,
                "the servers ahead left {remaining:?} of a {reserve:?} reserve the attempt \
                 had funded at its first server"
            );
        }
    }
}

// ── the reserve a whole chain is worth ──────────────────────────────

proptest! {
    /// The reserve held back for the server that runs on the
    /// remainder is a whole chain's worth, and a chain is several
    /// sequential requests: whatever the per-server bound, the
    /// reserve outlasts it, since a bound spread over the chain's
    /// requests is what leaves a healthy loaded host cancelled. It
    /// is derived from the bound rather than fixed, so the seam that
    /// shortens the bound to milliseconds for the stalled-host tests
    /// shortens the reserve with it, and a longer bound never buys
    /// the last server less.
    /// A chain's worth grows with the requests it is sized for and
    /// with the base it is carved from, and the longest chain's worth
    /// is the reserve: the window every bounded server is given,
    /// whatever host the listing names, since which chain a page runs
    /// is known only once it is fetched.
    #[test]
    fn a_chains_worth_grows_with_its_requests_and_the_longest_is_the_reserve(
        bound_ms in 1u64..10_000,
        longer_ms in 0u64..10_000,
        requests in 1u32..ajax::CHAIN_REQUESTS,
    ) {
        let ms = std::time::Duration::from_millis;
        let worth = ajax::chain_worth(ms(bound_ms), requests);
        prop_assert!(worth > std::time::Duration::ZERO);
        prop_assert!(worth <= ajax::chain_worth(ms(bound_ms), requests + 1));
        prop_assert!(worth <= ajax::chain_worth(ms(bound_ms.max(longer_ms)), requests));
        prop_assert!(worth < ajax::chain_reserve(ms(bound_ms)));
        prop_assert_eq!(
            ajax::chain_worth(ms(bound_ms), ajax::CHAIN_REQUESTS),
            ajax::chain_reserve(ms(bound_ms))
        );
    }

    #[test]
    fn the_reserve_outlasts_the_bound_and_is_derived_from_it(
        bound_ms in 1u64..10_000,
        longer_ms in 1u64..10_000,
    ) {
        let ms = std::time::Duration::from_millis;
        let reserve = ajax::chain_reserve(ms(bound_ms));
        prop_assert!(
            reserve > ms(bound_ms),
            "a {bound_ms}ms bound reserved only {reserve:?}"
        );
        prop_assert!(
            reserve <= ms(bound_ms) * ajax::CHAIN_REQUESTS,
            "the reserve reached past the chain measured at a whole bound a request: {reserve:?}"
        );
        let longer = bound_ms.max(longer_ms);
        prop_assert!(ajax::chain_reserve(ms(longer)) >= reserve);
    }
}

// ── the hosts the client reads ───────────────────────────────────────

proptest! {
    /// The client reads zokoanime's host, megaplay's, and the numbered
    /// mirrors the site serves megaplay's player from — `megaplay-`
    /// then digits then `.buzz`, nothing more on either side — and no
    /// other host: not one that only starts with a read host's name,
    /// not a mirror with no number, not a read host under another
    /// domain.
    #[test]
    fn the_hosts_the_client_reads_are_the_named_ones_and_megaplays_numbered_mirrors(
        number in "[0-9]{1,6}",
        other in "[a-z]{3,10}\\.(buzz|site|video|net)",
    ) {
        let mirror = format!("megaplay-{number}.buzz");
        let mirror_url = format!("https://{mirror}/stream/s-2/1/sub");
        let wrong_suffix = format!("megaplay-{number}.buzzy");
        let wrong_prefix = format!("notmegaplay-{number}.buzz");
        let not_a_number = format!("megaplay-{number}x.buzz");
        let under_another = format!("megaplay-{number}.buzz.evil.example");
        prop_assert!(ajax::readable_host("zokoanime.video"));
        prop_assert!(ajax::readable_host("megaplay.buzz"));
        prop_assert!(ajax::readable_host(&mirror), "{mirror}");
        prop_assert!(ajax::readable(&mirror_url), "{mirror_url}");
        prop_assert!(!ajax::readable_host("megaplay-.buzz"));
        prop_assert!(!ajax::readable_host(&wrong_suffix), "{wrong_suffix}");
        prop_assert!(!ajax::readable_host(&wrong_prefix), "{wrong_prefix}");
        prop_assert!(!ajax::readable_host(&not_a_number), "{not_a_number}");
        prop_assert!(!ajax::readable_host("megaplay.buzz.evil.example"));
        prop_assert!(!ajax::readable_host(&under_another), "{under_another}");
        prop_assert_eq!(
            ajax::readable_host(&other),
            other == "zokoanime.video" || other == "megaplay.buzz"
        );
    }
}

proptest! {
    /// A megaplay embed URL is one the client reads whatever content
    /// delivery network its query names. The network is chosen by the
    /// request the client makes, not by the server the site listed —
    /// the sources endpoint honours the selector for any media id —
    /// so a page's own selector says nothing about whether this
    /// client gets a stream from it, and the host is the whole
    /// question again.
    #[test]
    fn a_megaplay_embed_reads_whatever_family_its_url_names(
        host in "(megaplay\\.buzz|megaplay-[0-9]{1,3}\\.buzz)",
        path in "/stream/s-2/[0-9]{1,6}/(sub|dub)",
        // The networks the site names, and the ones it does not: a
        // generator of bare letters would name `tcdn` about never.
        family in proptest::option::of(prop_oneof![
            Just("tcdn".to_string()),
            Just("bcdn".to_string()),
            "[a-z]{1,6}",
        ]),
        trailing in "(&autoplay=1|&t=[0-9]{1,3}|)",
    ) {
        let query = family
            .as_ref()
            .map_or_else(String::new, |family| format!("?s={family}{trailing}"));
        let embed = format!("https://{host}{path}{query}");
        prop_assert!(ajax::readable_host(&host), "{host}");
        prop_assert!(ajax::readable(&embed), "{}", embed);
    }
}

// ── the stream server's verdict, the not-found card, the host of a URL ──

/// A failure the server walk can end on: everything a host can hand
/// the loop, the gate's refusal, and the answered absence.
fn arb_chain_end() -> impl Strategy<Value = AniError> {
    prop_oneof![
        arb_weather(),
        any::<()>().prop_map(|()| AniError::GateRefused),
        any::<()>().prop_map(|()| AniError::NoResults),
    ]
}

/// A host as a URL names one: labels of letters and digits, each
/// starting with a letter so the last is never read as a number.
fn arb_host() -> impl Strategy<Value = String> {
    "[a-z][a-z0-9]{0,11}(\\.[a-z][a-z0-9]{0,11}){0,3}"
}

/// Where a chain can stand: the listing on the site's own origin, an
/// embed page, a playlist on the CDN.
fn arb_site() -> impl Strategy<Value = Site> {
    prop_oneof![
        arb_host().prop_map(|h| Site::at("servers", &format!("https://{h}"))),
        arb_host().prop_map(|h| Site::at("embed", &format!("https://{h}/stream/mal/1/1/sub"))),
        arb_host().prop_map(|h| Site::at("playlist", &format!("https://{h}/v/master.m3u8"))),
    ]
}

proptest::proptest! {
    /// Exactly the failures that are not an answer — a dropped
    /// connection, a timeout, a page the client could not read —
    /// become the stream server not serving, named for where the
    /// chain stood; every other end of the walk is handed back as it
    /// came, so a block, a rate limit, an answered status, the gate's
    /// refusal and the answered absence keep their meaning.
    #[test]
    fn the_stream_server_verdict_names_exactly_the_failures_that_are_not_answers(
        weather in arb_chain_end(),
        site in arb_site(),
    ) {
        let before = format!("{weather:?}");
        let not_an_answer = matches!(
            weather,
            AniError::Network | AniError::Timeout | AniError::ParseFailed { .. }
        );
        let verdict = stream_server_verdict(weather, site.clone());
        if not_an_answer {
            match verdict {
                AniError::StreamServerFailed { stage, host } => {
                    prop_assert_eq!(stage, site.stage);
                    prop_assert_eq!(host, Some(site.host));
                }
                other => prop_assert!(false, "{} -> {:?}", before, other),
            }
        } else {
            prop_assert_eq!(format!("{verdict:?}"), before);
        }
    }

    /// The host of a URL is the host it names, whatever its scheme or
    /// path; text that is not a URL stands as itself, so a failure is
    /// never named for an empty host.
    #[test]
    fn the_host_of_a_url_is_its_host_and_of_anything_else_the_text_itself(
        host in arb_host(),
        path in "[a-z0-9/._-]{0,24}",
        bare in "[a-z ]{1,24}",
    ) {
        prop_assert_eq!(host_of(&format!("https://{host}/{path}")), host.clone());
        prop_assert_eq!(host_of(&format!("http://{host}")), host);
        prop_assert_eq!(host_of(&bare), bare);
    }

    /// The card's code is the one mark: a page carrying it is the
    /// card whatever surrounds it, and a page without it is not,
    /// whatever else it says.
    #[test]
    fn the_not_found_card_is_recognised_by_its_code_alone(
        before in ".{0,64}",
        after in ".{0,64}",
        other in ".{0,120}",
    ) {
        let card = format!("{before}class=\"code\">404<{after}");
        prop_assert!(is_not_found_page(&card));
        prop_assume!(!other.contains("class=\"code\">404<"));
        prop_assert!(!is_not_found_page(&other));
    }
}
