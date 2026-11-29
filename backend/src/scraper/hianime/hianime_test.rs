use super::*;
use crate::error::AniError;
use crate::scraper::provider::{BrowseHit, EpisodeRef, SubtitleTrack};

// ── search page ─────────────────────────────────────────────────────

/// A search page carries result cards inside `film_list-wrap` and
/// unrelated cards elsewhere — the top-10 widget, the sidebar — in
/// the same `film-detail` markup. Only the result list is the answer.
const SEARCH_PAGE: &str = r##"<html><body>
<section class="block_area block_area_sidebar hianime-top10-widget">
  <div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/one-piece-100" title="One Piece">One Piece</a></h3></div>
</section>
<div class="tab-content"><div class="block_area-content block_area-list film_list film_list-grid film_list-wfeature">
<div class="film_list-wrap">
  <div class="flw-item">
    <div class="film-poster"><div class="tick ltr"><div class="tick-item tick-sub">26</div><div class="tick-item tick-dub">26</div></div></div>
    <div class="film-detail">
      <h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name" data-jname="Cowboy Bebop">Cowboy Bebop</a></h3>
      <div class="fd-infor"><span class="fdi-item">TV</span><span class="dot"></span><span class="fdi-item fdi-duration">24m</span></div>
    </div>
  </div>
  <div class="flw-item">
    <div class="film-detail">
      <h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-the-movie-1282" title="Cowboy Bebop: The Movie &amp; Tengoku no Tobira &#039;01" class="dynamic-name">Cowboy Bebop: The Movie</a></h3>
      <div class="fd-infor"><span class="fdi-item">Movie</span><span class="dot"></span><span class="fdi-item fdi-duration">115m</span></div>
    </div>
  </div>
</div>
</div></div>
<div id="main-sidebar">
  <div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/naruto-5" title="Naruto">Naruto</a></h3></div>
</div>
</body></html>"##;

#[test]
fn search_cards_inside_the_result_list_become_hits() {
    let hits = parse_search(SEARCH_PAGE).expect("parsed");
    assert_eq!(
        hits,
        vec![
            BrowseHit {
                slug: "cowboy-bebop-1281".into(),
                title: "Cowboy Bebop".into(),
                kind: Some("TV".into()),
                jname: Some("Cowboy Bebop".into()),
            },
            BrowseHit {
                slug: "cowboy-bebop-the-movie-1282".into(),
                title: "Cowboy Bebop: The Movie & Tengoku no Tobira '01".into(),
                kind: Some("Movie".into()),
                jname: None,
            },
        ],
        "the widget and sidebar cards share the markup and are not results; \
         a card's romanized name is its anchor's data-jname, and a card \
         without one carries none"
    );
}

/// The romanized name is the heading anchor's own `data-jname`,
/// entity-decoded and trimmed; an empty one names nothing, and one on
/// the poster link that leads the card is not read.
#[test]
fn a_card_s_romanized_name_is_its_heading_anchor_s() {
    let page = |anchor: &str| {
        format!(
            r#"<div class="film_list-wrap"><div class="flw-item">
            <div class="film-poster"><a href="https://hianime.at/watch/x-1" title="X" data-jname="Poster Name"></a></div>
            <div class="film-detail"><h3 class="film-name">{anchor}X</a></h3></div>
            </div></div><div id="main-sidebar"></div>"#
        )
    };
    let read = |anchor: &str| {
        parse_search(&page(anchor)).expect("parsed")[0]
            .jname
            .clone()
    };
    assert_eq!(
        read(r#"<a href="https://hianime.at/x-1" title="X" data-jname=" Gintama&#039; ">"#),
        Some("Gintama'".to_string())
    );
    assert_eq!(
        read(r#"<a href="https://hianime.at/x-1" title="X" data-jname="">"#),
        None
    );
    assert_eq!(read(r#"<a href="https://hianime.at/x-1" title="X">"#), None);
}

/// Each result card leads with its poster link — `href` and `title`
/// of its own — ahead of the detail block the parser reads. The
/// middle card's heading is not an anchor at all: a card the reader
/// cannot read.
const SEARCH_PAGE_WITH_POSTER_LINKS: &str = r##"<html><body>
<div class="film_list-wrap">
  <div class="flw-item">
    <div class="film-poster"><a href="https://hianime.at/watch/cowboy-bebop-1281" class="film-poster-ahref item-qtip" title="Cowboy Bebop"></a></div>
    <div class="film-detail">
      <h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name">Cowboy Bebop</a></h3>
      <div class="fd-infor"><span class="fdi-item">TV</span></div>
    </div>
  </div>
  <div class="flw-item">
    <div class="film-poster"><a href="https://hianime.at/watch/unreadable-7" class="film-poster-ahref item-qtip" title="Unreadable"></a></div>
    <div class="film-detail">
      <h3 class="film-name"><span data-slug="unreadable-7">Unreadable</span></h3>
    </div>
  </div>
  <div class="flw-item">
    <div class="film-poster"><a href="https://hianime.at/watch/cowboy-bebop-the-movie-1282" class="film-poster-ahref item-qtip" title="Cowboy Bebop: The Movie"></a></div>
    <div class="film-detail">
      <h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-the-movie-1282" title="Cowboy Bebop: The Movie" class="dynamic-name">Cowboy Bebop: The Movie</a></h3>
      <div class="fd-infor"><span class="fdi-item">Movie</span></div>
    </div>
  </div>
</div>
<div id="main-sidebar"></div>
</body></html>"##;

#[test]
fn a_card_the_parser_cannot_read_refuses_the_listing_naming_it() {
    // A card whose detail block has no anchor is the list having
    // changed shape under that card, and the readable cards around
    // it do not make the page an answer: read as one, the entry the
    // user searched for is missing from a list that still looks
    // complete, and the pick takes a neighbour.
    match parse_search(SEARCH_PAGE_WITH_POSTER_LINKS).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(detail.contains("card 2"), "{detail}"),
        other => panic!("{other:?}"),
    }
    // With that card's heading anchor restored, each card is read
    // once and from its own detail block: a card never borrows the
    // next card's poster link as its identity, and none comes back
    // twice.
    let intact = SEARCH_PAGE_WITH_POSTER_LINKS.replace(
        r#"<span data-slug="unreadable-7">Unreadable</span>"#,
        r#"<a href="https://hianime.at/unreadable-7" title="Unreadable" class="dynamic-name">Unreadable</a>"#,
    );
    let hits = parse_search(&intact).expect("parsed");
    assert_eq!(
        hits.iter()
            .map(|h| (h.slug.as_str(), h.title.as_str()))
            .collect::<Vec<_>>(),
        vec![
            ("cowboy-bebop-1281", "Cowboy Bebop"),
            ("unreadable-7", "Unreadable"),
            ("cowboy-bebop-the-movie-1282", "Cowboy Bebop: The Movie"),
        ],
        "{hits:?}"
    );
}

/// The card the user searched for lost its heading anchor's `href`
/// while a later card stayed readable. The listing is refused naming
/// that card: dropped, it would leave a list that still reads as an
/// answer, and a pick with no episode count or year to go on takes
/// the first card that survived — the app resolving and playing
/// another show instead of surfacing the drift.
#[test]
fn a_card_that_lost_its_href_refuses_the_listing_though_a_later_card_is_readable() {
    let card = |heading: &str| {
        format!(
            r#"<div class="flw-item"><div class="film-poster"><a href="https://hianime.at/watch/poster" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail"><h3 class="film-name">{heading}</h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div>"#
        )
    };
    let page = |cards: String| {
        format!(
            r#"<html><body><div class="film_list-wrap">{cards}</div><div id="main-sidebar"></div></body></html>"#
        )
    };
    let refused_at_card_1 = |page: &str| match parse_search(page).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(detail.contains("card 1"), "{detail}"),
        other => panic!("{other:?}"),
    };
    let lost_href = r#"<a title="Cowboy Bebop" class="dynamic-name">Cowboy Bebop</a>"#;
    let readable = r#"<a href="https://hianime.at/cowboy-bebop-the-movie-1282" title="Cowboy Bebop: The Movie" class="dynamic-name">x</a>"#;
    refused_at_card_1(&page(format!("{}{}", card(lost_href), card(readable))));
    refused_at_card_1(&page(card(lost_href)));
}

/// Not everything the boundary splits at is a card. The boundary is
/// a class name, and a card whose class list names it twice leaves a
/// fragment between the two mentions carrying none of a card's own
/// marks. That fragment is the list's furniture and is passed over —
/// held to being readable, it would refuse every page the site
/// renders that way — and the cards are numbered as cards, not as
/// fragments.
#[test]
fn a_fragment_between_two_mentions_of_the_boundary_is_not_a_card() {
    let page = |heading: &str| {
        format!(
            r#"<html><body><div class="film_list-wrap"><div class="flw-item flw-item-big"><div class="film-poster"><a href="https://hianime.at/watch/poster" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail"><h3 class="film-name">{heading}</h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div><div id="main-sidebar"></div></body></html>"#
        )
    };
    let hits = parse_search(&page(
        r#"<a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name">x</a>"#,
    ))
    .expect("parsed");
    assert_eq!(hits.len(), 1, "{hits:?}");
    assert_eq!(hits[0].slug, "cowboy-bebop-1281");
    match parse_search(&page(
        r#"<a title="Cowboy Bebop" class="dynamic-name">x</a>"#,
    ))
    .expect_err("refused")
    {
        AniError::ParseFailed { detail } => assert!(
            detail.contains("card 1"),
            "the fragment before the card is not counted as one: {detail}"
        ),
        other => panic!("{other:?}"),
    }
    // The same sliver ahead of a list of several cards leaves both
    // the reading and the numbering alone: every card comes back in
    // the site's order, and a card the reader cannot read is named
    // by its place among the cards, not among the fragments.
    let two_cards = |second: &str| {
        format!(
            r#"<html><body><div class="film_list-wrap"><div class="flw-item flw-item-big"><div class="film-poster"><a href="https://hianime.at/watch/poster" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name">x</a></h3></div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name">{second}</h3></div></div></div><div id="main-sidebar"></div></body></html>"#
        )
    };
    let hits = parse_search(&two_cards(
        r#"<a href="https://hianime.at/naruto-5" title="Naruto" class="dynamic-name">x</a>"#,
    ))
    .expect("parsed");
    assert_eq!(
        hits.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(),
        vec!["cowboy-bebop-1281", "naruto-5"],
        "{hits:?}"
    );
    match parse_search(&two_cards(
        r#"<a title="Naruto" class="dynamic-name">x</a>"#,
    ))
    .expect_err("refused")
    {
        AniError::ParseFailed { detail } => assert!(
            detail.contains("card 2"),
            "the sliver does not shift the cards' numbering: {detail}"
        ),
        other => panic!("{other:?}"),
    }
}

/// A card the site rendered broken still carries a mark of its own;
/// the slivers the split leaves behind carry none. So a fragment
/// carrying even one mark is a card — whole or broken — and refuses
/// the listing when it cannot be read. This one has no poster block,
/// which the search shape permits, and the class naming its detail
/// block has gone, leaving the heading that names the entry the user
/// searched for. Held to carrying two marks it would have been
/// furniture: passed over in silence, the card after it left to
/// stand as the answer, and a pick with no episode count or year to
/// weigh resolving and playing that unrelated entry instead of
/// surfacing the drift.
#[test]
fn a_card_left_with_only_its_heading_refuses_the_listing_naming_it() {
    let page = |cards: String| {
        format!(
            r#"<html><body><div class="film_list-wrap">{cards}</div><div id="main-sidebar"></div></body></html>"#
        )
    };
    let lost_its_detail_class = r#"<div class="flw-item"><div class="fd-block"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div>"#;
    let readable = r#"<div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/naruto-5" title="Naruto" class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div>"#;
    match parse_search(&page(format!("{lost_its_detail_class}{readable}"))).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(
            detail.contains("card 1"),
            "the readable card does not stand in for the broken one: {detail}"
        ),
        other => panic!("{other:?}"),
    }
    // Alone it is still a card, and still one the reader cannot
    // read: the page refuses rather than answering none.
    let err = parse_search(&page(lost_its_detail_class.to_string())).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    // With the detail block's class back, the same card reads, and
    // the list is the answer it looks like.
    let whole = lost_its_detail_class.replace("fd-block", "film-detail");
    let hits = parse_search(&page(format!("{whole}{readable}"))).expect("parsed");
    assert_eq!(
        hits.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(),
        vec!["cowboy-bebop-1281", "naruto-5"],
        "{hits:?}"
    );
}

/// A card whose title is blank names nothing: picked, it would put
/// an empty title on the resolve, the download's file name and the
/// progress copy, and match no title the user typed. It is a card
/// the reader cannot read, and it refuses the listing naming it —
/// whether or not a readable card follows it.
#[test]
fn a_card_whose_title_is_blank_refuses_the_listing_naming_it() {
    let card = |slug: &str, title: &str| {
        format!(
            r#"<div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/{slug}" title="{title}" class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div>"#
        )
    };
    let page = |cards: String| {
        format!(r#"<html><body><div class="film_list-wrap">{cards}</div></body></html>"#)
    };
    let mixed = page(format!(
        "{}{}",
        card("nameless-1", "   "),
        card("cowboy-bebop-1281", "Cowboy Bebop")
    ));
    match parse_search(&mixed).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(detail.contains("card 1"), "{detail}"),
        other => panic!("{other:?}"),
    }
    let all_blank = page(format!(
        "{}{}",
        card("nameless-1", ""),
        card("nameless-2", " \t ")
    ));
    let err = parse_search(&all_blank).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}
/// A card's identity is one anchor's href and title together. A
/// detail block whose first anchor carries only a title, followed by
/// a link that carries only an href, is not a card the parser can
/// read: read as one, the title would be paired with a slug that is
/// not its own, and an apparent exact-title match would send the
/// picker to the wrong entry. The same the other way round. Either
/// shape refuses the listing naming that card, rather than leaving
/// the readable cards around it to stand as the answer.
/// A heading anchor carrying `data-title` and `data-href` before its
/// `title` and `href` — the site's markup can decorate the anchor
/// with data attributes — is read by the whole attribute names, so
/// the card's identity is the title and slug, not the decoys. The
/// same for a server row carrying an attribute whose name ends in
/// `data-type` before `data-type` itself.
#[test]
fn attributes_are_read_by_their_whole_names_past_prefixed_decoys() {
    let page = r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-poster"><a href="https://hianime.at/watch/poster-x" class="film-poster-ahref" title="Poster"></a></div><div class="film-detail"><h3 class="film-name"><a data-title="Japanese" data-href="123" href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop" class="dynamic-name">x</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div></body></html>"#;
    let hits = parse_search(page).expect("a titled card");
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].slug, "cowboy-bebop-1281");
    assert_eq!(hits[0].title, "Cowboy Bebop");

    let listing = r#"{"status":true,"html":"<div class=\"item server-item\" xdata-type=\"legacy\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let servers = parse_servers(listing).expect("parsed");
    assert_eq!(servers.len(), 1);
    assert_eq!(
        servers[0].mode, "sub",
        "the mode is data-type's, not the decoy's"
    );
}

/// The split leaves whatever precedes the first boundary as a prefix
/// the cards do not include. Normally that is the list's own opening
/// chrome, but a first card that lost its boundary class sits there
/// with its detail block and film name intact, and a parse that
/// discards the prefix unseen answers with the cards after it — a
/// list one card short that reads as complete, and a pick with
/// nothing to weigh takes the wrong one. The prefix is judged like
/// any fragment: card-shaped, it is read as a card, and comes back
/// first; card-shaped and unreadable, it refuses the listing at card
/// one.
#[test]
fn a_first_card_that_lost_its_boundary_is_still_read_first() {
    let page = r#"<html><body><div class="film_list-wrap"><div class="film-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/lost-1" title="Lost">x</a></h3></div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/kept-2" title="Kept">x</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    let hits = parse_search(page).expect("both cards read");
    assert_eq!(
        hits.iter().map(|h| h.slug.as_str()).collect::<Vec<_>>(),
        vec!["lost-1", "kept-2"],
        "the card ahead of the first boundary is read, in its place"
    );

    let broken = r#"<html><body><div class="film_list-wrap"><div class="film-item"><div class="film-detail"><h3 class="film-name"><a title="Lost">x</a></h3></div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/kept-2" title="Kept">x</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    match parse_search(broken) {
        Err(AniError::ParseFailed { detail }) => {
            assert!(detail.contains("card 1"), "{detail}");
        }
        other => panic!("a list whose unreadable first card lost its boundary read as {other:?}"),
    }
}

#[test]
fn a_card_whose_title_and_slug_sit_on_different_anchors_refuses_the_listing() {
    let page = |detail: &str| {
        format!(
            r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-detail">{detail}</div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/naruto-5" title="Naruto" class="dynamic-name">Naruto</a></h3><div class="fd-infor"><span class="fdi-item">TV</span></div></div></div></div></body></html>"#
        )
    };
    let refused_at_card_1 = |page: &str| match parse_search(page).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(detail.contains("card 1"), "{detail}"),
        other => panic!("{other:?}"),
    };
    refused_at_card_1(&page(
        r#"<h3 class="film-name"><a title="Cowboy Bebop" class="dynamic-name">Cowboy Bebop</a></h3><div class="fd-infor"><a href="https://hianime.at/wrong-123">more</a><span class="fdi-item">TV</span></div>"#,
    ));
    refused_at_card_1(&page(
        r#"<h3 class="film-name"><a href="https://hianime.at/wrong-123" class="dynamic-name">x</a></h3><div class="fd-infor"><a title="Cowboy Bebop">more</a><span class="fdi-item">TV</span></div>"#,
    ));
}

#[test]
fn a_card_whose_slug_carries_no_id_refuses_the_listing_naming_it() {
    // The episode listing is keyed on the decimal tail of a slug; a
    // card without one cannot be resolved, and every entry the site
    // lists has one. It is a card the reader cannot read, and it
    // refuses the listing naming it: dropped, the card the user
    // searched for would be gone and the count-less pick would take
    // the card after it.
    let mixed = r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop" title="Cowboy Bebop">Cowboy Bebop</a></h3></div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop">Cowboy Bebop</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    match parse_search(mixed).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(detail.contains("card 1"), "{detail}"),
        other => panic!("{other:?}"),
    }
    let unresolvable_only = r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop" title="Cowboy Bebop">Cowboy Bebop</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    let err = parse_search(unresolvable_only).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn a_search_page_that_says_no_animes_found_is_an_empty_answer() {
    let page = r#"<html><body><div class="tab-content"><div class="block_area-content block_area-list film_list film_list-grid film_list-wfeature"><p>No animes found.</p></div></div><div id="main-sidebar"></div></body></html>"#;
    assert_eq!(parse_search(page).expect("parsed"), Vec::<BrowseHit>::new());
}

#[test]
fn a_page_without_the_search_shape_is_a_parse_failure() {
    // Zero hits are only an answer when the page shows the search
    // shape; a throttling page, a redirect landing, or a redesign
    // must never read as absence.
    let err =
        parse_search("<html><body><h1>Something else</h1></body></html>").expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn a_result_list_whose_cards_all_fail_to_parse_is_a_parse_failure() {
    // The cards are there and the title anchor is not what the parser
    // knows: read as "no results", every title searched would be
    // persisted as absent.
    let page = r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><span data-slug="cowboy-bebop-1281" data-title="Cowboy Bebop">Cowboy Bebop</span></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    let err = parse_search(page).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let some_readable = r#"<html><body><div class="film_list-wrap"><div class="flw-item"><div class="film-detail"><h3 class="film-name"><span data-slug="x">X</span></h3></div></div><div class="flw-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop">Cowboy Bebop</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    match parse_search(some_readable).expect_err("refused") {
        AniError::ParseFailed { detail } => assert!(
            detail.contains("card 1"),
            "a readable card does not stand in for the one before it: {detail}"
        ),
        other => panic!("{other:?}"),
    }
    let no_cards = r#"<html><body><div class="film_list-wrap"></div><div id="main-sidebar"></div></body></html>"#;
    let err = parse_search(no_cards).expect_err("refused");
    assert!(
        matches!(err, AniError::ParseFailed { .. }),
        "a result region with no card boundary and no notice is not an answer: {err:?}"
    );
    let boundary_only = r#"<html><body><div class="film_list-wrap"><div class="flw-item"></div></div><div id="main-sidebar"></div></body></html>"#;
    let err = parse_search(boundary_only).expect_err("refused");
    assert!(
        matches!(err, AniError::ParseFailed { .. }),
        "a boundary with nothing of a card behind it is not an answer: {err:?}"
    );
}

/// The site's no-results page carries the notice and no list, so a
/// list region with no card boundary inside is not a shape the site
/// renders for an empty search — it is what the list looks like once
/// the boundary is renamed, whether the cards are there or not. Read
/// as "no results", every title searched would be persisted as
/// absent for as long as the rename lasts.
#[test]
fn a_result_list_without_card_boundaries_is_a_parse_failure_unless_the_notice_says_none() {
    let renamed = r#"<html><body><div class="film_list-wrap"><div class="film-item"><div class="film-detail"><h3 class="film-name"><a href="https://hianime.at/cowboy-bebop-1281" title="Cowboy Bebop">Cowboy Bebop</a></h3></div></div></div><div id="main-sidebar"></div></body></html>"#;
    let err = parse_search(renamed).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let with_notice = r#"<html><body><div class="film_list-wrap"><p>No animes found.</p></div><div id="main-sidebar"></div></body></html>"#;
    assert_eq!(
        parse_search(with_notice).expect("parsed"),
        Vec::<BrowseHit>::new(),
        "the notice beside an empty region is still the provider answering none"
    );
}

#[test]
fn slug_id_is_the_trailing_number() {
    assert_eq!(slug_id("cowboy-bebop-1281"), Some(1281));
    assert_eq!(slug_id("cowboy-bebop"), None);
    assert_eq!(slug_id(""), None);
}

// ── entry page ──────────────────────────────────────────────────────

/// An entry page as hianime writes one: the Japanese, Synonyms, Aired
/// and Genres rows, then a sidebar genre menu the show is not filed
/// under.
const ENTRY_PAGE: &str = r#"<div class="anisc-info">
    <div class="item item-title"><span class="item-head">Japanese:</span>
        <span class="name">銀魂&#039; 延長戦</span></div>
    <div class="item item-title"><span class="item-head">Synonyms:</span>
        <span class="name">Shingeki no Kyojin: Final Season, Part 1</span></div>
    <div class="item item-title"><span class="item-head">Aired:</span>
        <span class="name">Oct 3, 2021 to Mar 19, 2022</span></div>
    <div class="item item-list"><span class="item-head">Genres:</span>
        <a href="https://hianime.at/genres/drama" title="Drama">
            Drama
        </a>
        <a href="https://hianime.at/genres/sci-fi" title="Sci-Fi">Sci-Fi</a>
    </div>
    <div class="item item-list"><span class="item-head">Studios:</span>
        <a class="name" href="https://hianime.at/studios/a-1-pictures">A-1 Pictures</a></div>
</div>
<div id="main-sidebar"><a href="https://hianime.at/genres/hentai" title="Hentai">Hentai</a></div>"#;

/// The page's other names are its Japanese row and its Synonyms row,
/// decoded and trimmed, in that order; a synonyms row is one name,
/// however many commas it carries.
#[test]
fn the_entry_page_names_are_its_japanese_and_synonyms_rows() {
    assert_eq!(
        parse_detail_names(ENTRY_PAGE),
        vec![
            "銀魂' 延長戦".to_string(),
            "Shingeki no Kyojin: Final Season, Part 1".to_string()
        ]
    );
    assert_eq!(
        parse_detail_names("<div>Duration: 24m</div>"),
        Vec::<String>::new()
    );
    let empty = r#"<div class="item item-title"><span class="item-head">Japanese:</span><span class="name"> </span></div>"#;
    assert_eq!(
        parse_detail_names(empty),
        Vec::<String>::new(),
        "an empty row names nothing"
    );
}

/// The genres are the links of the Genres row, read inside it: the
/// sidebar's genre menu, which links every genre the site has, is not
/// the show's.
#[test]
fn the_entry_page_genres_are_its_genre_row_s_links() {
    assert_eq!(
        parse_detail_genres(ENTRY_PAGE),
        vec!["Drama".to_string(), "Sci-Fi".to_string()]
    );
    assert_eq!(
        parse_detail_genres("<div>Duration: 24m</div>"),
        Vec::<String>::new()
    );
    let unclosed = r#"<span class="item-head">Genres:</span><a href="/genres/drama">Drama</a>
        <span class="item-head">Studios:</span><a href="/studios/x">X</a>
        <a href="https://hianime.at/genres/hentai">Hentai</a>"#;
    assert_eq!(
        parse_detail_genres(unclosed),
        vec!["Drama".to_string()],
        "a row that lost its closing tag ends at the next row's label"
    );
}

/// The entry page read once: the year, the names, the genres and the
/// rating.
#[test]
fn the_entry_page_is_its_year_names_and_genres() {
    let page = parse_entry_page(ENTRY_PAGE);
    assert_eq!(page.year, Some(2021));
    assert_eq!(page.names.len(), 2);
    assert_eq!(page.genres, vec!["Drama".to_string(), "Sci-Fi".to_string()]);
    assert_eq!(page.rating, None, "the sample's heading carries no rating");
    let rated = parse_entry_page(RATED_HEADING);
    assert_eq!(rated.rating.as_deref(), Some("Rx"));
}

/// The heading of an entry page as hianime writes one, reduced from a
/// live page (an adult OVA, 2026-10-28): the show's name, then its stats
/// — the rating mark, the quality, the counts, the format — then the
/// page's buttons; further down, another show's card carrying marks of
/// its own.
const RATED_HEADING: &str = r#"<div class="anisc-detail">
    <h2 class="film-name dynamic-name" data-jname="Show"> Show </h2>
    <div class="film-stats"> <div class="tick">
        <div class="tick-item tick-pg">Rx</div>
        <div class="tick-item tick-quality">HD</div>
        <div class="tick-item tick-sub"><i class="fas fa-closed-captioning mr-1"></i>4</div>
        <span class="dot"></span> <span class="item">OVA</span>
        <div class="clearfix"></div> </div> </div>
    <div class="film-buttons"><a class="btn btn-play">Watch now</a></div>
</div>
<div class="flw-item"><div class="tick-item tick-rate">18+</div><div class="tick-item tick-pg">PG-13</div></div>"#;

/// The same heading as a sparse live page writes it (an ONA part,
/// 2026-10-28): the stats carry the quality, the count and the format,
/// and no rating mark — and another show's card further down does.
const UNRATED_HEADING: &str = r#"<div class="anisc-detail">
    <h2 class="film-name dynamic-name" data-jname="Show Part 3"> Show Part 3 </h2>
    <div class="film-stats"> <div class="tick">
        <div class="tick-item tick-quality">HD</div>
        <div class="tick-item tick-sub"><i class="fas fa-closed-captioning mr-1"></i>12</div>
        <span class="dot"></span> <span class="item">ONA</span>
        <div class="clearfix"></div> </div> </div>
    <div class="film-buttons"><a class="btn btn-play">Watch now</a></div>
</div>
<div class="flw-item"><div class="tick-item tick-rate">18+</div><div class="tick-item tick-pg">Rx</div></div>"#;

/// The rating is the mark in the stats under the show's own heading,
/// and nothing else on the page: another show's card's mark, or its
/// "18+", is never the show's.
#[test]
fn the_entry_page_rating_is_its_own_heading_s_mark() {
    assert_eq!(parse_detail_rating(RATED_HEADING).as_deref(), Some("Rx"));
    assert_eq!(parse_detail_rating(UNRATED_HEADING), None);
    assert_eq!(parse_detail_rating("<div>no heading</div>"), None);
    let empty = RATED_HEADING.replace(">Rx<", "> <");
    assert_eq!(
        parse_detail_rating(&empty),
        None,
        "a blank mark is no rating"
    );
    // Without the buttons that end the show's stats, nothing says where
    // its own block stops: another show's card further down is not read
    // for it, and the page carries no rating the parser can vouch for.
    let unbounded = UNRATED_HEADING.replace("class=\"film-buttons\"", "class=\"film-actions\"");
    assert_eq!(parse_detail_rating(&unbounded), None);
    // The show's own stats sit between its heading and its buttons: with
    // the buttons above the stats, what follows them is no longer the
    // show's own block, whatever later buttons a card carries.
    let reordered = r#"<h2 class="film-name dynamic-name">Show</h2>
        <div class="film-buttons"></div>
        <div class="film-stats"><div class="tick"><span class="item">ONA</span></div></div>
        <div class="flw-item"><div class="tick-item tick-pg">PG-13</div></div>
        <div class="film-buttons"></div>"#;
    assert_eq!(parse_detail_rating(reordered), None);
}

#[test]
fn the_entry_page_year_is_the_aired_start() {
    let page = r#"<div class="item item-title">
        <span class="item-head">Aired:</span>
        <span class="name">Apr 3, 1998 to Apr 24, 1999</span>
    </div>
    <div class="item item-title"><span class="item-head">Duration:</span><span class="name">24m</span></div>"#;
    assert_eq!(parse_detail_year(page), Some(1998));
    assert_eq!(parse_detail_year("<div>Duration: 24m</div>"), None);
    assert_eq!(
        parse_detail_year(r#"<span class="item-head">Aired:</span><span class="name">?</span>"#),
        None,
        "an unannounced date is no hint, not a parse failure"
    );
}

/// The value is read inside the Aired row alone: a row whose value
/// span lost its class names no year, rather than the first `name`
/// element further down the page — a studio or a genre carrying a
/// four-digit number would otherwise become the premiere year and
/// filter the right entry out.
#[test]
fn a_year_is_never_read_from_outside_the_aired_row() {
    let malformed_row_then_decoy = r#"<div class="item item-title">
        <span class="item-head">Aired:</span>
        <span>Apr 3, 1998 to Apr 24, 1999</span>
    </div>
    <div class="item item-list"><span class="item-head">Studios:</span><a class="name">Studio 2019</a></div>"#;
    assert_eq!(parse_detail_year(malformed_row_then_decoy), None);
    let bare_row_then_decoy = r#"<span class="item-head">Aired:</span><span>?</span><span class="item-head">Genres:</span><a class="name">2019</a>"#;
    assert_eq!(parse_detail_year(bare_row_then_decoy), None);
    let intact_row_then_decoy = r#"<div class="item item-title"><span class="item-head">Aired:</span><span class="name">Apr 3, 1998</span></div>
    <div class="item item-list"><span class="item-head">Studios:</span><a class="name">Studio 2019</a></div>"#;
    assert_eq!(parse_detail_year(intact_row_then_decoy), Some(1998));
}

// ── episode listing ─────────────────────────────────────────────────

const EPISODE_LIST: &str = r#"{"status":true,"totalItems":1,"html":"<div class=\"ss-list\">\n<a title=\"Episode 1\"\n   class=\"ssl-item ep-item\"\n   data-number=\"1\"\n   data-id=\"21418\"\n   href=\"https://hianime.at/watch/cowboy-bebop-1281?ep=21418\"><div class=\"ssli-order\">1</div></a>\n<a title=\"Episode 2\" class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"21419\" href=\"https://hianime.at/watch/cowboy-bebop-1281?ep=21419\"></a>\n</div>"}"#;

#[test]
fn an_episode_listing_reads_number_and_id_off_each_ep_item() {
    let eps = parse_episode_list(EPISODE_LIST).expect("parsed");
    assert_eq!(
        eps,
        vec![
            EpisodeRef {
                id: 21418,
                number: 1,
                number2: None,
                former_tag: None,
                title: Some("Episode 1".into()),
            },
            EpisodeRef {
                id: 21419,
                number: 2,
                number2: None,
                former_tag: None,
                title: Some("Episode 2".into()),
            },
        ]
    );
}

/// The recorded Noragami listing: twelve episodes, then the two OADs
/// hianime appends as rows 13 and 14. Every row carries the title the
/// site gives it, entities decoded — the evidence that tells the OADs
/// from episodes of the show.
#[test]
fn an_episode_row_carries_the_title_the_site_lists_it_under() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .join("tests/fixtures/hianime/appended/episode-list-916.json");
    let body = std::fs::read_to_string(path).expect("recorded listing");
    let eps = parse_episode_list(&body).expect("listing");
    let titles: Vec<Option<&str>> = eps.iter().map(|e| e.title.as_deref()).collect();
    assert_eq!(eps.len(), 14);
    assert_eq!(titles[0], Some("A Housecat, a Stray God, and a Tail"));
    assert_eq!(titles[6], Some("Uncertainty & Destiny"));
    assert_eq!(titles[11], Some("Scrap of a Memory"));
    assert_eq!(titles[12], Some("OAD 01: God's Possession, God's Curse"));
    assert_eq!(titles[13], Some("OAD 02: A Promise in Spring"));
    assert!(eps.iter().all(|e| e.number2.is_none()), "{eps:?}");
}

/// A row whose title attribute is missing or blank carries none.
#[test]
fn a_row_without_a_title_carries_none() {
    let listing = r#"{"status":true,"html":"<div class=\"ss-list\"><a title=\"  \" class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"7\"></a><a class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"8\"></a></div>"}"#;
    let eps = parse_episode_list(listing).expect("listing");
    assert_eq!(
        eps.iter().map(|e| e.title.clone()).collect::<Vec<_>>(),
        vec![None, None]
    );
}

#[test]
fn a_listing_envelope_answering_false_is_the_provider_saying_not_found() {
    // A stale or foreign id: the provider answered, and what it said
    // is "no such entry" — the same not-found shape a dead slug's
    // 404 carries elsewhere, so the picker drops the candidate rather
    // than the walk.
    let err = parse_episode_list(r#"{"status":false}"#).expect_err("refused");
    assert!(matches!(err, AniError::Upstream { status: 404 }), "{err:?}");
}

#[test]
fn a_listing_that_is_not_the_envelope_is_a_parse_failure() {
    let err = parse_episode_list("<html>Just a page</html>").expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

// ── servers ─────────────────────────────────────────────────────────

const SERVERS: &str = r#"{"status":true,"html":"<div class=\"ps_-block ps_-block-sub servers-sub\">\n<div class=\"item server-item\" data-type=\"sub\"\n     data-server-name=\"HD-1\"\n     data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"><a href=\"javascript:;\" class=\"btn\">HD-1</a></div>\n<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9tYWwvMS8xL3N1Yg==\"></div>\n</div>\n<div class=\"ps_-block servers-dub\"><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div></div>"}"#;

#[test]
fn servers_decode_their_embed_urls_and_keep_type_and_name() {
    let servers = parse_servers(SERVERS).expect("parsed");
    assert_eq!(
        servers,
        vec![
            ServerEmbed {
                mode: "sub".into(),
                name: "HD-1".into(),
                embed_url: "https://zokoanime.video/stream/mal/1/1/sub".into(),
            },
            ServerEmbed {
                mode: "sub".into(),
                name: "HD-2".into(),
                embed_url: "https://megaplay.buzz/stream/mal/1/1/sub".into(),
            },
            ServerEmbed {
                mode: "dub".into(),
                name: "HD-1".into(),
                embed_url: "https://zokoanime.video/stream/mal/1/1/dub".into(),
            },
        ]
    );
}

#[test]
fn a_server_whose_hash_is_not_an_embed_url_is_skipped_beside_one_that_is() {
    let json = r#"{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"!!!\"></div><div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9tYWwvMS8xL3N1Yg==\"></div>"}"#;
    let servers = parse_servers(json).expect("parsed");
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].name, "HD-2");
}

/// A listing can be readable for one mode and not the other: a dub
/// row that decodes beside sub rows whose hashes no longer do. Read as
/// "no sub", the mode probe would persist an absence over the sub
/// playback the site still lists, so the listing keeps, per mode,
/// whether a row was present but unreadable, and a mode with no
/// readable server answers a parse failure when one was.
#[test]
fn a_mode_whose_rows_were_all_unreadable_is_uncertain_not_absent() {
    let json = r#"{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"!!!\"></div><div class=\"server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(json).expect("the dub row is readable");
    assert_eq!(listing.servers.len(), 1);
    assert_eq!(listing.servers[0].mode, "dub");
    assert_eq!(listing.unreadable_modes, vec!["sub".to_string()]);
    assert!(
        matches!(
            listing.mode_readable("sub"),
            Err(AniError::ParseFailed { .. })
        ),
        "a mode with rows the client could not read is not absent"
    );
    assert!(listing.mode_readable("dub").expect("read"));
    assert!(parse_server_listing(SERVERS)
        .expect("parsed")
        .mode_readable("dub")
        .expect("read"));
    let sub_only = parse_server_listing(
        r#"{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
    )
    .expect("parsed");
    assert!(
        !sub_only.mode_readable("dub").expect("read"),
        "a mode the listing carries no row of is absent"
    );
}

#[test]
fn a_listing_whose_rows_all_fail_to_parse_is_a_parse_failure() {
    // The marker survived a redesign but the attributes did not: zero
    // rows out of a nonempty listing is the site having changed shape,
    // and read as "none" it hides a playable show exactly as a missing
    // marker did.
    let servers = r#"{"status":true,"html":"<div class=\"server-item\" data-kind=\"sub\" data-name=\"HD-1\" data-ref=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let err = parse_servers(servers).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let hashes = r#"{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"!!!\"></div><div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"bm90IGEgdXJs\"></div>"}"#;
    let err = parse_servers(hashes).expect_err("refused");
    assert!(
        matches!(err, AniError::ParseFailed { .. }),
        "hashes that all fail to decode are a changed format: {err:?}"
    );
    let episodes = r#"{"status":true,"html":"<a class=\"ssl-item ep-item\" data-num=\"1\" data-ref=\"21418\"></a>"}"#;
    let err = parse_episode_list(episodes).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

/// The site's row marker is a class on the row's tag, and the tag's
/// other attributes may come before it as well as after: the same
/// row written `<a data-number="1" data-id="…" class="ep-item">` is
/// the same episode. A reader that took the text after the marker as
/// the row would find that row's attributes in the chunk before it —
/// and, with rows written both ways, read each row's attributes as
/// the next row's, dropping the first episode of the listing.
#[test]
fn an_episode_row_reads_the_same_whatever_order_its_attributes_come_in() {
    let reversed = r#"{"status":true,"html":"<div class=\"ss-list\"><a data-number=\"1\" data-id=\"21418\" class=\"ssl-item ep-item\" href=\"/watch/x?ep=21418\"><div class=\"ssli-order\">1</div></a><a data-number=\"2\" data-id=\"21419\" class=\"ssl-item ep-item\" href=\"/watch/x?ep=21419\"></a></div>"}"#;
    let expected = vec![
        EpisodeRef {
            id: 21418,
            number: 1,
            number2: None,
            former_tag: None,
            title: None,
        },
        EpisodeRef {
            id: 21419,
            number: 2,
            number2: None,
            former_tag: None,
            title: None,
        },
    ];
    assert_eq!(parse_episode_list(reversed).expect("listing"), expected);
    let mixed = r#"{"status":true,"html":"<div class=\"ss-list\"><a data-number=\"1\" data-id=\"21418\" class=\"ssl-item ep-item\"></a><a class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"21419\"></a><a href=\"/watch/x?ep=21420\" data-id=\"21420\" class=\"ssl-item ep-item\" data-number=\"3\"></a></div>"}"#;
    let mut expected = expected;
    expected.push(EpisodeRef {
        id: 21420,
        number: 3,
        number2: None,
        former_tag: None,
        title: None,
    });
    assert_eq!(parse_episode_list(mixed).expect("listing"), expected);
}

/// A listing of episodes 1 to 7, a recap the site numbers `7.5`,
/// then episode 8 — the recap at the eighth position, episode 8 at
/// the ninth — with ids the stub site serves for 7, 7.5 and 8.
fn listing_with_a_recap() -> String {
    let rows: Vec<String> = (1..=6)
        .map(|n| {
            format!(
                r#"<a class=\"ssl-item ep-item\" data-number=\"{n}\" data-id=\"2143{n}\"></a>"#
            )
        })
        .chain([
            r#"<a class=\"ssl-item ep-item\" data-number=\"7\" data-id=\"21419\"></a>"#.to_string(),
            r#"<a class=\"ssl-item ep-item\" data-number=\"7.5\" data-id=\"21418\"><div class=\"ssli-order\">8</div></a>"#.to_string(),
            r#"<a class=\"ssl-item ep-item\" data-number=\"8\" data-id=\"21420\"></a>"#.to_string(),
        ])
        .collect();
    format!(
        r#"{{"status":true,"html":"<div class=\"ss-list\">{}</div>"}}"#,
        rows.join("")
    )
}

/// A row the site numbers `7.5` is a recap or a special: it keeps
/// its position in the listing as its slot and carries the site's
/// number as its display tag, exactly as anidb.app's rows do, so the
/// tag can be advertised as an extra and a click on it resolves. The
/// rows after it keep their own numbers as tags too, since their
/// position no longer says their number. A row whose number is not
/// a number at all is kept the same way — the tag is the site's,
/// and only a row without a number or an id is unreadable, which
/// refuses the listing ([`a_listing_with_an_unreadable_row_is_refused_not_shortened`]).
#[test]
fn a_fractional_row_keeps_its_position_as_slot_and_its_number_as_tag() {
    use crate::commands::play_native_numbering::{
        extra_episode_tags, kitsu_episode_cap, numbering_offset,
    };
    let eps = parse_episode_list(&listing_with_a_recap()).expect("listing");
    assert_eq!(eps.len(), 9, "no row dropped: {eps:?}");
    assert_eq!(
        eps[7],
        EpisodeRef {
            id: 21418,
            number: 8,
            number2: Some("7.5".into()),
            former_tag: None,
            title: None,
        }
    );
    assert_eq!(
        eps[8],
        EpisodeRef {
            id: 21420,
            number: 9,
            number2: Some("8".into()),
            former_tag: None,
            title: None,
        }
    );
    assert_eq!(
        eps[6],
        EpisodeRef {
            id: 21419,
            number: 7,
            number2: None,
            former_tag: None,
            title: None,
        }
    );
    assert_eq!(numbering_offset(&eps), 0);
    assert_eq!(kitsu_episode_cap(&eps), Some(8));
    assert_eq!(extra_episode_tags(&eps), vec!["7.5".to_string()]);

    let odd = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item ep-item\" data-number=\"OVA\" data-id=\"21419\"></a></div>"}"#;
    assert_eq!(
        parse_episode_list(odd).expect("listing"),
        vec![
            EpisodeRef {
                id: 21418,
                number: 1,
                number2: None,
                former_tag: None,
                title: None,
            },
            EpisodeRef {
                id: 21419,
                number: 2,
                number2: Some("OVA".into()),
                former_tag: None,
                title: None,
            },
        ],
        "a nonnumeric number is a tag"
    );
}

/// The listing is the show's count — what picks a candidate by its
/// episodes and what a click is looked up in — so a row the reader
/// cannot read is not a row to leave out: a listing shortened by one
/// undercounts the show, and the dropped episode answers "no such
/// episode" while its link may play. A listing with an unreadable
/// marked row is refused as the site having changed shape, whether
/// the row's id is missing, not a number, or its number is blank.
#[test]
fn a_listing_with_an_unreadable_row_is_refused_not_shortened() {
    let readable = r#"<a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a>"#;
    let no_id = format!(
        r#"{{"status":true,"html":"<div class=\"ss-list\">{readable}<a class=\"ssl-item ep-item\" data-number=\"2\"></a></div>"}}"#
    );
    let err = parse_episode_list(&no_id).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let bad_id = format!(
        r#"{{"status":true,"html":"<div class=\"ss-list\">{readable}<a class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"x21419\"></a></div>"}}"#
    );
    let err = parse_episode_list(&bad_id).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let blank_number = format!(
        r#"{{"status":true,"html":"<div class=\"ss-list\">{readable}<a class=\"ssl-item ep-item\" data-number=\"\" data-id=\"21420\"></a></div>"}}"#
    );
    let err = parse_episode_list(&blank_number).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    assert_eq!(
        parse_episode_list(&format!(
            r#"{{"status":true,"html":"<div class=\"ss-list\">{readable}</div>"}}"#
        ))
        .expect("listing")
        .len(),
        1,
        "the readable row alone is a listing"
    );
}

/// The whole chain for the recap: the client lists the show, the
/// resolver finds the `7.5` row by its tag, and the stream comes
/// from that row's id — the recap's, not episode 7's or 8's.
#[tokio::test]
async fn a_fractional_episode_resolves_through_the_client_by_its_tag() {
    let c = client();
    let episodes = c.episodes("show-1282").await.expect("listing");
    let picked = crate::commands::play_native::PickedShow {
        hit: BrowseHit {
            slug: "show-1282".into(),
            title: "Show".into(),
            kind: None,
            jname: None,
        },
        episodes,
        stitched: false,
        parts: Vec::new(),
        versions: Vec::new(),
        unread_past: None,
    };
    let resolved = crate::commands::play_native_episode::resolve_episode(
        &c,
        &picked,
        "7.5",
        "sub",
        "720",
        crate::scraper::track_preference::Wanted::locale("en"),
    )
    .await
    .expect("the recap resolves");
    assert_eq!(resolved.master_url, "https://hls.example/v/720/index.m3u8");
    assert_eq!(resolved.slot, 8);
    assert_eq!(resolved.tag.as_deref(), Some("7.5"));
    let asked: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.to_string())
        .filter(|u| u.contains("servers?episodeId="))
        .collect();
    assert_eq!(
        asked,
        vec![format!("{BASE}/api/theme/episode/servers?episodeId=21418")],
        "the recap's own id, and only it"
    );
}

/// The server row has the same shape — its marker is a class on the
/// row's tag — and reads the same way whatever order the attributes
/// come in, so a listing written marker-last still names every
/// server of every mode.
#[test]
fn a_server_row_reads_the_same_whatever_order_its_attributes_come_in() {
    let rows = r#"{"status":true,"html":"<div data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\" class=\"item server-item\"><a class=\"btn\">HD-1</a></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(rows).expect("listing");
    assert_eq!(
        listing.servers,
        vec![
            ServerEmbed {
                mode: "sub".into(),
                name: "HD-1".into(),
                embed_url: "https://zokoanime.video/stream/mal/1/1/sub".into(),
            },
            ServerEmbed {
                mode: "dub".into(),
                name: "HD-2".into(),
                embed_url: "https://zokoanime.video/stream/mal/1/1/dub".into(),
            },
        ]
    );
    assert!(listing.unreadable_modes.is_empty(), "{listing:?}");
    assert!(!listing.unknown_modes, "{listing:?}");
}

#[test]
fn an_empty_server_list_is_the_provider_answering_no_servers() {
    assert_eq!(
        parse_servers(r#"{"status":true,"html":""}"#).expect("answered"),
        Vec::<ServerEmbed>::new()
    );
}

#[test]
fn a_nonempty_server_list_with_no_recognizable_rows_is_a_parse_failure() {
    // The site changed shape: read as "no servers", has_mode says
    // false and the mode probe persists an absence that hides a
    // playable show for the negative TTL. Weather, not a verdict.
    let json = r#"{"status":true,"html":"<div class=\"ps_-block\"><div class=\"item srv\" data-kind=\"sub\" data-ref=\"x\"></div></div>"}"#;
    let err = parse_servers(json).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn a_server_row_with_a_blank_mode_is_not_a_usable_row() {
    // A row that keeps its type attribute but empties it would pass
    // as parsed, has_mode would find no sub or dub, and the probe
    // would persist an absence over a listing it did not understand.
    let blank_only = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"  \" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9tYWwvMS8xL3N1Yg==\"></div>"}"#;
    let err = parse_servers(blank_only).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let mixed = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\" \" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9tYWwvMS8xL3N1Yg==\"></div>"}"#;
    let servers = parse_servers(mixed).expect("the usable row");
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].mode, "sub");
    assert_eq!(servers[0].name, "HD-2");
}

/// A row typed with a mode the client does not know beside a readable
/// row of a known one: the site may have renamed `sub` to `softsub`
/// while `dub` stayed. Read as "no sub", the mode probe would persist
/// an absence over the sub playback the site still lists, so the
/// listing keeps that an unknown row was seen, and a known mode with
/// no row of its own answers a parse failure while one was.
#[test]
fn a_known_mode_with_no_row_is_uncertain_when_a_row_of_an_unknown_mode_was_seen() {
    let renamed = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"softsub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(renamed).expect("the dub row is readable");
    assert_eq!(listing.servers.len(), 1);
    assert_eq!(listing.servers[0].mode, "dub");
    assert!(listing.mode_readable("dub").expect("read"));
    assert!(
        matches!(
            listing.mode_readable("sub"),
            Err(AniError::ParseFailed { .. })
        ),
        "a mode with no row of its own is not absent while a row the client could not type was seen"
    );
    let dub_only = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(dub_only).expect("parsed");
    assert!(
        !listing.mode_readable("sub").expect("read"),
        "a mode the listing carries no row of, with every row typed, is absent"
    );
}

/// A row that carries the site's row marker but no mode attribute at
/// all is a row whose mode the client cannot tell — the attribute
/// renamed under a row that may be the sub server — and beside a
/// readable dub row it leaves sub in doubt, not absent: read as "no
/// sub", the mode probe would persist an absence over a playback the
/// site still lists. A listing of nothing but such rows is refused.
#[test]
fn a_server_row_without_a_mode_attribute_leaves_a_known_mode_with_no_row_uncertain() {
    let untyped_beside_dub = r#"{"status":true,"html":"<div class=\"item server-item\" data-kind=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(untyped_beside_dub).expect("the dub row is readable");
    assert_eq!(listing.servers.len(), 1);
    assert_eq!(listing.servers[0].mode, "dub");
    assert!(listing.mode_readable("dub").expect("read"));
    assert!(
        matches!(
            listing.mode_readable("sub"),
            Err(AniError::ParseFailed { .. })
        ),
        "a mode with no row of its own is not absent while a row without a mode was seen"
    );
    let untyped_only = r#"{"status":true,"html":"<div class=\"item server-item\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let err = parse_server_listing(untyped_only).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn a_server_row_with_a_mode_the_client_does_not_know_is_not_a_usable_row() {
    // The site types its servers sub or dub, and the mode probe asks
    // for exactly those. A row typed some other way — the values
    // renamed — would pass as parsed while has_mode found neither,
    // and the probe would persist an absence over a listing it did
    // not understand. Such a row is not usable; a listing of nothing
    // else is a changed shape.
    let unsupported_only = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"softsub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"raw\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let err = parse_servers(unsupported_only).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let mixed = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"softsub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let servers = parse_servers(mixed).expect("the usable row");
    assert_eq!(servers.len(), 1);
    assert_eq!(servers[0].mode, "sub");
    assert_eq!(servers[0].name, "HD-2");
}

#[test]
fn a_nonempty_episode_list_with_no_recognizable_rows_is_a_parse_failure() {
    let json = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"item\" data-num=\"1\" data-ref=\"9\"></a></div>"}"#;
    let err = parse_episode_list(json).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    assert_eq!(
        parse_episode_list(r#"{"status":true,"html":""}"#).expect("answered"),
        Vec::<EpisodeRef>::new(),
        "an empty listing is the provider answering no episodes"
    );
}

/// The listing as the site renders it for an entry it has announced
/// but not started serving, captured on 2026-09-09 for
/// `demon-slayer-kimetsu-no-yaiba-infinity-castle-part-2-7215`: the
/// listing's chrome and its container, with nothing inside.
const BLANK_EPISODE_LIST: &str = r#"{"status":true,"totalItems":0,"html":"<div class=\"seasons-block \">\n    <div id=\"detail-ss-list\" class=\"detail-seasons\">\n        <div class=\"detail-infor-content\">\n            <div class=\"ss-choice\">\n                <div class=\"ssc-list\">\n                    <div id=\"ssc-list\" class=\"ssc-button\">\n                        <div class=\"ssc-label\">List of episodes:</div>\n                    </div>\n                </div>\n                <div class=\"ssc-quick\">\n                    <input id=\"search-ep\" class=\"form-control\" type=\"text\" placeholder=\"Number of Ep\" autocomplete=\"off\">\n                </div>\n            </div>\n            <div class=\"ss-list\">\n            </div>\n        </div>\n    </div>\n</div>"}"#;

#[test]
fn a_listing_whose_container_holds_nothing_is_the_provider_answering_no_episodes() {
    // Refusing this shape made the probe weather, and weather made
    // the whole hianime attempt fail over — so the play surfaced the
    // other provider's outage instead of this show's own verdict.
    assert_eq!(
        parse_episode_list(BLANK_EPISODE_LIST).expect("answered"),
        Vec::<EpisodeRef>::new()
    );
}

/// A listing of `rows` episode rows under an envelope declaring
/// `pages` page tabs, each row written the way the site writes one.
/// Generated rather than captured: the counts that matter here run
/// into the hundreds, and a capture of them would be megabytes of
/// fixture for one number.
fn listing_of(rows: usize, pages: u64) -> String {
    let html: String = (1..=rows)
        .map(|n| {
            let id = 21_000 + n;
            format!(
                r#"<a class="ssl-item ep-item" data-number="{n}" data-id="{id}" href="/watch/x?ep={id}"></a>"#
            )
        })
        .collect();
    serde_json::json!({ "status": true, "totalItems": pages, "html": html }).to_string()
}

/// The envelope's count is the number of page tabs the site draws
/// over the listing, one per hundred rows — the live listing of 366
/// episodes declares four, one of 23 declares one — so rows that
/// fill the last page the count names are the listing whole.
#[test]
fn rows_filling_the_last_page_the_envelope_declares_are_read_as_the_listing() {
    for (rows, pages) in [(23_usize, 1_u64), (100, 1), (101, 2), (366, 4)] {
        match parse_episode_list(&listing_of(rows, pages)) {
            Ok(listing) => assert_eq!(listing.len(), rows, "{rows} rows, {pages} declared"),
            Err(e) => panic!("{rows} rows, {pages} declared: {e:?}"),
        }
    }
}

/// Rows that stop short of the page declared, or spill past it, are
/// not the show's listing: the HTML cut off a page or more early, or
/// a row changed past everything the reader recognises as a row.
/// Read as complete it would undercount the show for the picker and
/// lose the missing rows' links. What the count cannot catch is a
/// listing cut short inside its own last page — the site declares
/// the same four tabs for 301 rows as for 400.
#[test]
fn rows_that_do_not_fill_the_page_the_envelope_declares_are_refused() {
    for (rows, pages) in [(101_usize, 1_u64), (99, 2), (0, 1)] {
        assert!(
            matches!(
                parse_episode_list(&listing_of(rows, pages)),
                Err(AniError::ParseFailed { .. })
            ),
            "{rows} rows, {pages} declared"
        );
    }
}

/// The refusal names what each number is: the rows the reader read,
/// and the pages the envelope declared. The captured envelope's two
/// rows are one page; three declared is two pages of rows gone.
#[test]
fn a_listing_declaring_pages_its_rows_do_not_reach_is_refused_naming_both() {
    let two_rows_declared_three = EPISODE_LIST.replacen("\"totalItems\":1", "\"totalItems\":3", 1);
    assert!(
        two_rows_declared_three.contains("\"totalItems\":3"),
        "fixture rewritten"
    );
    let err = parse_episode_list(&two_rows_declared_three).expect_err("refused");
    match err {
        AniError::ParseFailed { detail } => {
            assert!(
                detail.contains('3') && detail.contains('2') && detail.contains("pages"),
                "names the rows read and the pages declared: {detail}"
            );
        }
        other => panic!("{other:?}"),
    }
}

/// A count the rows fill, or no count at all, changes nothing about
/// a readable listing. The blank listing declares no page and reads
/// no row; the same blank container under a declared page is refused,
/// since a page of rows is then missing rather than absent.
#[test]
fn a_declared_count_the_rows_fill_or_that_is_absent_leaves_the_listing_as_read() {
    let agreeing = parse_episode_list(EPISODE_LIST).expect("listing");
    assert_eq!(
        agreeing.len(),
        2,
        "the captured envelope's rows are its one declared page"
    );
    let without_count = EPISODE_LIST.replacen("\"totalItems\":1,", "", 1);
    assert!(!without_count.contains("totalItems"), "fixture rewritten");
    assert_eq!(
        parse_episode_list(&without_count).expect("listing"),
        agreeing,
        "no count declared: the rows as read"
    );
    assert!(
        BLANK_EPISODE_LIST.contains("\"totalItems\":0"),
        "the blank capture declares none"
    );
    assert_eq!(
        parse_episode_list(BLANK_EPISODE_LIST).expect("answered"),
        Vec::<EpisodeRef>::new()
    );
    let blank_declaring_a_page =
        BLANK_EPISODE_LIST.replacen("\"totalItems\":0", "\"totalItems\":1", 1);
    assert!(
        matches!(
            parse_episode_list(&blank_declaring_a_page),
            Err(AniError::ParseFailed { .. })
        ),
        "an empty container under a page of rows declared"
    );
}

/// The site's server list as captured on 2026-09-08, two days after
/// the first capture: `HD-1` and `HD-2` are megaplay.buzz now, and
/// the zokoanime server — the one whose page carries the payload —
/// is listed under its own name. The names rotate; the page shape
/// is what the client can read.
const SERVERS_RENAMED: &str = r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz10Y2Ru\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz1iY2Ru\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xNzM1LzM5MS9zdWI=\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9kdWI/cz10Y2Ru\"></div>"}"#;

/// megaplay's embed page as captured on 2026-09-12: no payload in the
/// markup, the player element naming the media.
const MEGAPLAY_PAGE: &str = r#"<!DOCTYPE html><html><head><title>File 179411 - MegaPlay</title></head><body><div class="mg3-player"><div class="fix-area" id="megaplay-player" data-id="179411" data-realid="734292" data-mediaid="8879" data-fileversion="0"><div class="content-center"></div></div></div></body></html>"#;

/// megaplay's sources response in the shape the site answers now:
/// the tracks in the clear, the stream as ciphertext under the
/// constants the site's player script carries. Encrypted here for a
/// stub host, so the walk reads a real answer's shape.
const MEGAPLAY_ENCRYPTED_SOURCES: &str = r#"{"tracks":[{"file":"https://mp.example/v/subs/track_0_eng.vtt","label":"English","kind":"captions","default":true}],"t":1,"intro":{"start":0,"end":0},"outro":{"start":0,"end":0},"server":4,"enc":"wdeBruh3qqn_i5wUNnyaPWrcRay_7M0FpHUIQh86p3DvI3iXrN-0pvCfjftR5L8q"}"#;

/// megaplay's sources response as captured on 2026-09-12, the master
/// and the tracks pointed at stub hosts.
const MEGAPLAY_SOURCES: &str = r#"{"sources":{"file":"https://mp.example/v/master.m3u8"},"tracks":[{"file":"https://mp.example/v/subs/track_0_eng.vtt","label":"English","kind":"captions","default":true},{"file":"https://mp.example/v/subs/track_2_Latin_American_spa.vtt","label":"Spanish (Latin American)","kind":"captions"}],"t":1,"intro":{"start":0,"end":0},"outro":{"start":0,"end":0},"server":4}"#;

/// The servers to try for a mode, in order: the ones on a host whose
/// embed page the client can read first — megaplay's ahead of
/// zokoanime's, since megaplay's network has delivered the top
/// rendition at real time where zokoanime's has crawled or been
/// down — then the site's own order within each group; and one
/// attempt per request, since the site lists a megaplay row per
/// delivery network while the client asks every megaplay page for
/// the one network it plays, so megaplay rows that differ only in
/// their query are the same request twice. A name is not a shape —
/// `HD-1` moved hosts between two captures.
#[test]
fn megaplays_servers_come_first_then_zokoanimes_then_the_sites_order() {
    let servers = parse_servers(SERVERS).expect("parsed");
    assert_eq!(
        servers_for(&servers, "sub")
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        vec!["HD-2", "HD-1"],
        "megaplay first, though the site lists zokoanime ahead of it"
    );
    let mirror_after_zoko = vec![
        ServerEmbed {
            mode: "sub".into(),
            name: "ZokoAnime".into(),
            embed_url: "https://zokoanime.video/stream/mal/1/1/sub".into(),
        },
        ServerEmbed {
            mode: "sub".into(),
            name: "MegaPlay".into(),
            embed_url: "https://megaplay-1.buzz/stream/s-2/1/sub".into(),
        },
    ];
    assert_eq!(
        servers_for(&mirror_after_zoko, "sub")
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        vec!["MegaPlay", "ZokoAnime"],
        "a megaplay mirror is megaplay's too"
    );
    let renamed = parse_servers(SERVERS_RENAMED).expect("parsed");
    assert_eq!(
        renamed.len(),
        4,
        "the captured list parses whole: {renamed:?}"
    );
    assert_eq!(
        servers_for(&renamed, "sub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec![
            "https://megaplay.buzz/stream/s-2/8272/sub?s=tcdn",
            "https://zokoanime.video/stream/mal/1735/391/sub",
        ],
        "the site's two megaplay rows are one attempt: the same page asked for the same network"
    );
    assert_eq!(
        servers_for(&renamed, "dub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec!["https://megaplay.buzz/stream/s-2/8272/dub?s=tcdn"],
        "a mode's only server is listed whatever its host"
    );
    let unread_first = parse_servers(
        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-3\" data-hash=\"aHR0cHM6Ly92aWR0dWJlLnNpdGUvc3RyZWFtL2FiYy9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz1iY2Ru\"></div>"}"#,
    )
    .expect("parsed");
    assert_eq!(
        servers_for(&unread_first, "sub")
            .iter()
            .map(|s| s.name.as_str())
            .collect::<Vec<_>>(),
        vec!["HD-2", "HD-3"],
        "a host the client reads comes before one it does not, though the site lists it after"
    );
    assert!(servers_for(&renamed, "raw").is_empty());
}

/// Two rows are one attempt when they make the same request. On
/// megaplay's hosts that is the same page — origin and path,
/// whatever the query — since the client asks a megaplay page for
/// one network whatever the listing named it for, and the page
/// itself is fetched by origin and path, the listing's query going
/// nowhere. On every other host the embed request carries the
/// query as listed, and a query can name a different server, so
/// there two rows are one attempt only when the whole URL is the
/// same. The first in the site's order is kept. Rows on different
/// pages, mirrors included, are distinct attempts, and so are rows
/// for different modes.
#[test]
fn rows_that_make_the_same_request_are_one_attempt() {
    let row = |mode: &str, url: &str| ServerEmbed {
        mode: mode.into(),
        name: "HD".into(),
        embed_url: url.into(),
    };
    let servers = vec![
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub?s=tcdn"),
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub?s=bcdn"),
        row("sub", "https://megaplay.buzz/stream/s-2/1/sub"),
        row("sub", "https://megaplay-1.buzz/stream/s-2/1/sub?s=bcdn"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub"),
        row("sub", "https://zokoanime.video/stream/mal/1/1/sub?k=second"),
        row("sub", "https://vidtube.site/embed/1/sub?t=one"),
        row("sub", "https://vidtube.site/embed/1/sub?t=two"),
        row("sub", "https://vidtube.site/embed/1/sub?t=one"),
        row("dub", "https://megaplay.buzz/stream/s-2/1/dub?s=tcdn"),
        row("dub", "https://megaplay.buzz/stream/s-2/1/dub?s=bcdn"),
    ];
    assert_eq!(
        servers_for(&servers, "sub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec![
            "https://megaplay.buzz/stream/s-2/1/sub?s=tcdn",
            "https://megaplay-1.buzz/stream/s-2/1/sub?s=bcdn",
            "https://zokoanime.video/stream/mal/1/1/sub",
            "https://zokoanime.video/stream/mal/1/1/sub?k=second",
            "https://vidtube.site/embed/1/sub?t=one",
            "https://vidtube.site/embed/1/sub?t=two",
        ],
        "megaplay's rows by page; every other host's by the whole URL"
    );
    assert_eq!(
        servers_for(&servers, "dub")
            .iter()
            .map(|s| s.embed_url.as_str())
            .collect::<Vec<_>>(),
        vec!["https://megaplay.buzz/stream/s-2/1/dub?s=tcdn"]
    );
}

/// The page the client fetches for a megaplay row is the row's
/// request — origin and path, without the network the listing named
/// — so the row kept for a page is asked at the same URL whichever
/// listed row it was, and the site's query cannot make one listed
/// row's page fail where another's would answer.
#[tokio::test]
async fn a_megaplay_page_is_asked_by_origin_and_path_whatever_network_the_listing_named() {
    let c = client();
    // The listing names the same megaplay page under two networks,
    // then a zokoanime page; the megaplay page here carries no
    // player, so the resolve ends on zokoanime's.
    let _ = c.master_playlist_url(21420, "sub").await;
    let asked: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.to_string())
        .filter(|u| u.contains("megaplay") && u.contains("/stream/s-2/"))
        .collect();
    assert_eq!(
        asked,
        vec!["https://megaplay.buzz/stream/s-2/8272/sub".to_string()],
        "one page request, by origin and path, whatever the listing's query"
    );
}

// ── embed page ──────────────────────────────────────────────────────

/// `{"src":"https://hls.example/v/master.m3u8","subtitles":[{"lang":"en",
/// "label":"English","default":true,"src":"https://hls.example/v/subs/en.vtt"}],
/// "skip":null}` under the page's XOR key, base64'd — computed once,
/// outside this crate, so the test pins the scheme instead of
/// restating it.
const EMBED_BLOB: &str = "FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbDAoGWQAfTAhXWE4TQ1YSHhdZDBkOABcPTGoUVg0KG0pHV0AACg9aEwMVAw4ZD19PJwsDQR9CB1ZNSRFIAwwXCRAPTEUdAQRHV14XDkBfRkUCRR8HW0RaRQkeTAAcTBtBAxFOHVpeEA8RSgFDWEcbAEMWKAFHHgkMFA9MXxoYDRY=";

#[test]
fn the_embed_payload_decodes_from_the_page_blob() {
    let page = format!(
        r#"<!doctype html><html><body><div id="player"></div><script>window.__P="{EMBED_BLOB}"</script><script type="module" src="/player.js?v=13"></script></body></html>"#
    );
    let payload = decode_embed(&page).expect("decoded");
    assert_eq!(payload.src, "https://hls.example/v/master.m3u8");
    assert_eq!(
        payload.subtitles,
        vec![SubtitleTrack {
            lang: "en".into(),
            label: "English".into(),
            default: true,
            url: "https://hls.example/v/subs/en.vtt".into(),
        }]
    );
}

#[test]
fn an_embed_page_without_the_blob_carries_no_playlist() {
    let err = decode_embed("<html><body>Player</body></html>").expect_err("no marker");
    assert!(matches!(err, AniError::NoResults), "{err:?}");
}

#[test]
fn a_payload_assignment_in_another_form_is_a_parse_failure() {
    // The marker is there; the assignment is not the one the parser
    // extracts. That is the site having reformatted its page, and it
    // must not read as an episode without a playlist.
    for page in [
        r#"<script>window.__P = "AAAA"</script>"#,
        r#"<script>window.__P='AAAA'</script>"#,
        r#"<script>window.__P=BLOB</script>"#,
    ] {
        let err = decode_embed(page).expect_err("refused");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{page}: {err:?}"
        );
    }
}

#[test]
fn a_blob_that_no_longer_decodes_is_a_parse_failure() {
    // The marker is there and the bytes are not what the key opens:
    // the versioned key rotated, or the payload changed shape. That
    // is the site having changed, never "this episode has no stream".
    for page in [
        r#"<script>window.__P="not base64 at all!"</script>"#,
        r#"<script>window.__P="AAAA"</script>"#,
    ] {
        let err = decode_embed(page).expect_err("refused");
        assert!(
            matches!(err, AniError::ParseFailed { .. }),
            "{page}: {err:?}"
        );
    }
}

/// The page's payload as the site ships it: the player JSON XOR'd
/// under the versioned key, then base64'd — for payloads a table
/// writes in the clear.
fn embed_page(json: &str) -> String {
    use base64::Engine as _;
    const KEY: &[u8] = b"otaku-embed-v1";
    let xored: Vec<u8> = json
        .bytes()
        .zip(KEY.iter().cycle())
        .map(|(b, k)| b ^ k)
        .collect();
    let blob = base64::engine::general_purpose::STANDARD.encode(xored);
    format!(r#"<html><body><script>window.__P="{blob}"</script></body></html>"#)
}

/// The tracks are optional, and the stream is not: a payload whose
/// source is usable decodes whatever its subtitle list looks like —
/// `null`, absent, not a list, or holding rows the client cannot
/// read — because skipping a host over its subtitle list would fail
/// an episode whose stream is right there. The rows the client can
/// read are kept, in order; the rest are dropped.
#[test]
fn a_payload_decodes_to_its_stream_whatever_its_subtitle_list_looks_like() {
    let src = "https://hls.example/v/master.m3u8";
    let good = |lang: &str| serde_json::json!({"lang": lang, "label": lang.to_uppercase(), "default": false, "src": format!("https://hls.example/v/subs/{lang}.vtt")});
    let cases: Vec<(&str, serde_json::Value, Vec<&str>)> = vec![
        (
            "null tracks",
            serde_json::json!({"src": src, "subtitles": null}),
            vec![],
        ),
        ("no tracks field", serde_json::json!({"src": src}), vec![]),
        (
            "tracks not a list",
            serde_json::json!({"src": src, "subtitles": "en"}),
            vec![],
        ),
        (
            "a row without its source",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German"}]}),
            vec!["en"],
        ),
        (
            "a row without its language",
            serde_json::json!({"src": src, "subtitles": [{"label": "English", "src": "https://hls.example/v/subs/x.vtt"}, good("fr")]}),
            vec!["fr"],
        ),
        (
            "a row that is not an object",
            serde_json::json!({"src": src, "subtitles": ["en", good("es"), 7]}),
            vec!["es"],
        ),
        // A row whose source the transport cannot fetch — relative
        // to a page the client does not carry, or under another
        // scheme — would ride into the proxy, the handoffs and the
        // cache row as a track that never loads, and a cached row
        // with one is refused whole on every replay.
        (
            "a row whose source is relative",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German", "src": "/subs/de.vtt"}, good("fr")]}),
            vec!["en", "fr"],
        ),
        (
            "a row whose source is under another scheme",
            serde_json::json!({"src": src, "subtitles": [{"lang": "it", "label": "Italian", "src": "ftp://hls.example/v/subs/it.vtt"}, good("pt")]}),
            vec!["pt"],
        ),
        // A row whose source is absolute and fetchable but far longer
        // than any track URL a CDN signs: the hand-offs put every
        // track URL on the player's command line, whose budget the
        // packaged platforms set differently and Windows sets
        // smallest, so one such row would fail Open External and
        // Watch Together for the whole episode.
        (
            "a row whose source is overlong",
            serde_json::json!({"src": src, "subtitles": [good("en"), {"lang": "de", "label": "German", "src": format!("https://hls.example/v/subs/{}.vtt", "a".repeat(4096))}, good("fr")]}),
            vec!["en", "fr"],
        ),
    ];
    for (what, json, expected) in cases {
        let payload = decode_embed(&embed_page(&json.to_string()))
            .unwrap_or_else(|e| panic!("{what}: refused a usable stream: {e:?}"));
        assert_eq!(payload.src, src, "{what}");
        let langs: Vec<&str> = payload.subtitles.iter().map(|t| t.lang.as_str()).collect();
        assert_eq!(langs, expected, "{what}");
    }
}

/// The stream stays required: a payload with tracks and no source
/// is still the site having changed.
#[test]
fn a_payload_without_its_source_is_a_parse_failure_whatever_its_tracks() {
    let json = serde_json::json!({"subtitles": [{"lang": "en", "label": "English", "src": "https://hls.example/v/subs/en.vtt"}]});
    let err = decode_embed(&embed_page(&json.to_string())).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

#[test]
fn the_embed_origin_is_the_referer_the_cdn_wants() {
    assert_eq!(
        embed_origin("https://zokoanime.video/stream/mal/1/1/sub").as_deref(),
        Some("https://zokoanime.video/")
    );
    assert_eq!(embed_origin("not a url"), None);
}

// ── the client over the seam ────────────────────────────────────────

use crate::scraper::fetch::{Fetch, FetchRequest, FetchResponse};
use crate::scraper::provider::{Provider, ProviderId, StreamSource};
use std::sync::Mutex;

const BASE: &str = "http://stub";

/// The site as the client sees it — every endpoint of the 2026-09-06
/// capture, refusing what the real site refuses: the AJAX listings
/// without `X-Requested-With`, the embed without the site's origin as
/// `Referer`, the playlists without the embed host's.
struct Site {
    log: Mutex<Vec<FetchRequest>>,
}

/// How long the stub's slow hosts hold a master before answering —
/// past the budget the stalled-host tests give a server, well under
/// the ceiling they allow a whole walk.
const SLOW_HOST: std::time::Duration = std::time::Duration::from_millis(250);
/// A wait a bounded server clears inside the test's per-server budget.
const BRIEF_HOST: std::time::Duration = std::time::Duration::from_millis(40);
/// What each request of the stub's paced chain waits before it
/// answers. A chain of four outlasts the per-server budget the
/// stalled-host tests give a server, while no single request comes
/// near it — a healthy host under load, not one that has stopped
/// answering. Four of them come to most of a reserve: more than two
/// stalled servers leave behind when the floor under their windows
/// is worked out afresh for each of them, and less than the reserve
/// the attempt held back, so a chain of this pace is what tells the
/// two rules apart.
const CHAIN_STEP: std::time::Duration = std::time::Duration::from_millis(40);

impl Site {
    fn new() -> Self {
        Self {
            log: Mutex::new(Vec::new()),
        }
    }
    fn requests(&self) -> Vec<FetchRequest> {
        self.log.lock().expect("log").clone()
    }
}

fn header<'a>(req: &'a FetchRequest, name: &str) -> Option<&'a str> {
    req.headers
        .iter()
        .find(|(n, _)| n.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

/// Whether the CDN answers this request for the payload's master or
/// its renditions: it checks the origin of the page the payload came
/// from, and the stub serves that page either from the host the
/// listing names or, for an embed URL the site has moved, from the
/// origin the request lands on.
fn from_an_origin_that_served_the_page(req: &FetchRequest) -> bool {
    matches!(
        header(req, "Referer"),
        Some("https://zokoanime.video/" | "https://cdn2.zokoanime.video/")
    )
}

/// A recorded embed page under `tests/fixtures/hianime/embed/`, as
/// the host served it.
fn embed_fixture(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .expect("repo root")
        .join("tests/fixtures/hianime/embed")
        .join(name);
    std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

fn ok(body: impl Into<String>) -> crate::error::Result<FetchResponse> {
    Ok(FetchResponse {
        status: 200,
        body: body.into(),
        // Filled in by `Site::fetch`, the only place that knows
        // where the transfer ended.
        url: String::new(),
    })
}

fn refused(status: u16) -> crate::error::Result<FetchResponse> {
    Ok(FetchResponse {
        status,
        body: "<html>Forbidden</html>".into(),
        url: String::new(),
    })
}

/// Embed URLs the site answers with a redirect, and where each one
/// lands. The transport follows redirects, so what reaches the client
/// is the page at the destination and the destination's own URL; the
/// listing's URL never serves a page of its own.
const REDIRECTS: &[(&str, &str)] = &[
    // A host the client never reads, moved onto one it does.
    (
        "https://megaplay.buzz/stream/s-2/8273/sub",
        "https://zokoanime.video/stream/mal/9/nopayload/sub",
    ),
    // A readable host that hands its page to another origin.
    (
        "https://zokoanime.video/stream/mal/9/moved/sub",
        "https://cdn2.zokoanime.video/stream/mal/9/landed/sub",
    ),
    // megaplay's player, served from one of the site's numbered
    // mirrors: the page arrives from the mirror, and so does the
    // sources endpoint its player asks.
    (
        "https://megaplay.buzz/stream/s-2/734302/sub",
        "https://megaplay-2.buzz/stream/s-2/734302/sub",
    ),
    // A zokoanime URL the site has moved onto megaplay's loaded
    // host: the listing names a three-request host and the page
    // that arrives runs the four-request chain.
    (
        "https://zokoanime.video/stream/mal/9/onto-megaplay/sub",
        "https://megaplay.buzz/stream/s-2/734301/sub",
    ),
    // A master playlist the CDN has moved to another directory: the
    // manifest that answers names its rendition beside the new one.
    (
        "https://hls.example/v/old/master.m3u8",
        "https://hls.example/v/new/master.m3u8",
    ),
    // A master the CDN has moved to another host altogether, which
    // answers a page rather than a playlist.
    (
        "https://hls.example/v/elsewhere/master.m3u8",
        "https://cdn3.example/v/master.m3u8",
    ),
    // megaplay's sources request sent to another host, which answers
    // something the client cannot read.
    (
        "https://megaplay.buzz/stream/getSourcesNew?id=20&s=bcdn",
        "https://api.elsewhere.example/sources?id=20",
    ),
];

/// Where a request for `url` actually ends.
fn lands_on(url: &str) -> &str {
    REDIRECTS
        .iter()
        .find(|(from, _)| *from == url)
        .map_or(url, |(_, to)| *to)
}

#[async_trait::async_trait]
impl Fetch for Site {
    async fn fetch(&self, req: &FetchRequest) -> crate::error::Result<FetchResponse> {
        self.log.lock().expect("log").push(req.clone());
        // The routes below are pages, keyed by the URL that serves
        // each; a redirected request is answered by its destination,
        // and the response reports that URL as where it ended.
        let url = lands_on(req.url.as_str());
        let ajax = header(req, "X-Requested-With") == Some("XMLHttpRequest");
        let mut resp = match url {
            u if u == format!("{BASE}/search?keyword=cowboy+bebop") => ok(SEARCH_PAGE),
            u if u == format!("{BASE}/search?keyword=zqxjvwkpltmb") => ok(
                r#"<html><body><div class="film_list film_list-grid"><p>No animes found.</p></div><div id="main-sidebar"></div></body></html>"#,
            ),
            u if u == format!("{BASE}/api/theme/episode/list/1281") => {
                if ajax {
                    ok(EPISODE_LIST)
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/api/theme/episode/list/1282") => {
                if ajax {
                    ok(listing_with_a_recap())
                } else {
                    refused(403)
                }
            }
            // A lone zokoanime server whose payload names a master the
            // CDN has moved.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21476") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L21vdmVkLW1hc3Rlci9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21418") => {
                if ajax {
                    ok(SERVERS)
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21419") => {
                if ajax {
                    ok(r#"{"status":true,"html":""}"#)
                } else {
                    refused(403)
                }
            }
            // A dub server the client reads beside a sub row whose hash
            // no longer decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21429") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"!!!\"></div><div class=\"server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A sub server whose page carries no payload beside a sub
            // row whose hash no longer decodes: the mode is uncertain
            // and no server serves a stream.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21434") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz10Y2Ru\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"!!!\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone sub row on a host the client never reads, whose
            // embed URL the site has moved onto a host it does — the
            // page that arrives carries no payload.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21443") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3My9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone sub row on a readable host whose embed URL the
            // site has moved to another origin; the page that arrives
            // decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21444") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L21vdmVkL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21420") => {
                if ajax {
                    ok(SERVERS_RENAMED)
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21421") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly92aWR0dWJlLnNpdGUvZW1iZWQvODI3Mi9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A readable host whose payload the key does not open,
            // then a host without a payload at all.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21422") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85Lzkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz1iY2Ru\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Two readable hosts whose pages carry no payload marker
            // at all: the host the client reads has changed shape.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21435") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L25vcGF5bG9hZC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L25vcGF5bG9hZDIvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A readable host without the marker, then a readable host
            // whose page decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21436") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L25vcGF5bG9hZC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A readable host without the marker beside a host the
            // client never read.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21437") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L25vcGF5bG9hZC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvODI3Mi9zdWI/cz10Y2Ru\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host that answers not-found for its page, then one
            // whose connection times out.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21438") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwNC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3RpbWVvdXQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host that refuses, slowly, then a host whose
            // connection drops at once: the block is the louder
            // failure, and it was the earlier attempt.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21441") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3Nsb3ctNDAzL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3RpbWVvdXQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host whose connection drops, slowly, then a host that
            // refuses at once: the block is the louder failure, and
            // it was the later attempt.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21442") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3Nsb3ctdGltZW91dC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwMy9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/slow-403/sub" => {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                refused(403)
            }
            "https://zokoanime.video/stream/mal/9/slow-timeout/sub" => {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                Err(AniError::Timeout)
            }
            // A listing that answers slowly, with a sub row the client
            // reads beside one whose hash no longer decodes; the
            // readable host then answers not-found. The doubt is the
            // listing's, and the listing's attempt came first.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21460") => {
                if ajax {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2xhdGUtNDA0L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"!!!\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The same slow listing with every row read: the
            // not-found is the verdict, and it is the host's attempt.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21461") => {
                if ajax {
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2xhdGUtNDA0L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/late-404/sub" => refused(404),
            "https://zokoanime.video/stream/mal/9/timeout/sub" => Err(AniError::Timeout),
            // A host that answers not-found, then a fetch the gate
            // refuses, then a host whose page decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21439") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwNC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2dhdGUvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-3\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/gate/sub" => Err(AniError::GateRefused),
            // The site's own listing of an episode's servers does not
            // answer: the connection to it dies.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21481") => {
                Err(AniError::Network)
            }
            // A lone server whose payload names a master that answers
            // a page, not a playlist.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21482") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2h0bWxtYXN0ZXIvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The one server of a show whose embed host has nothing
            // for it: the host answers HTTP 200 with its own not-found
            // card and no payload — the recorded page.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21480") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC81NDE5Ni8xL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The same page first, then a server whose page decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21483") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC81NDE5Ni8xL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/54196/1/sub" => {
                ok(embed_fixture("zokoanime-not-found.html"))
            }
            "https://zokoanime.video/stream/mal/9/htmlmaster/sub" => ok(embed_page(
                r#"{"src":"https://hls.example/v/html/master.m3u8","subtitles":[]}"#,
            )),
            "https://hls.example/v/html/master.m3u8" => {
                ok("<html><body>the player page, not a playlist</body></html>")
            }
            // A lone server whose payload names a master the CDN has
            // moved to another host (see REDIRECTS), where a page
            // answers instead of a playlist.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21484") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2Vsc2V3aGVyZS9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/elsewhere/sub" => ok(embed_page(
                r#"{"src":"https://hls.example/v/elsewhere/master.m3u8","subtitles":[]}"#,
            )),
            "https://cdn3.example/v/master.m3u8" => {
                ok("<html><body>moved: the CDN's own page</body></html>")
            }
            // A lone server whose master answers, naming its rendition
            // on another CDN whose connection dies.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21485") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3JlbW90ZS9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/remote/sub" => ok(embed_page(
                r#"{"src":"https://hls.example/v/remote/master.m3u8","subtitles":[]}"#,
            )),
            "https://hls.example/v/remote/master.m3u8" => ok(
                "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhttps://cdn4.example/v/720/index.m3u8\n",
            ),
            "https://cdn4.example/v/720/index.m3u8" => Err(AniError::Network),
            // A lone megaplay server whose sources request is sent to
            // another host (see REDIRECTS) that answers no JSON.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21486") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzEwL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://megaplay.buzz/stream/s-2/734310/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "20"))
            }
            "https://api.elsewhere.example/sources?id=20" => {
                ok("<html>not the sources, nor any JSON</html>")
            }
            // Two servers for a walk the gate paces: a megaplay server
            // the walk prefers and bounds, held at the gate past its
            // window, then a zokoanime server — the remainder's — that
            // answers its own not-found card.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21487") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzIwL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC81NDE5Ni8xL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The same held server, then a zokoanime server whose
            // connection drops.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21488") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzIwL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2Ryb3BwZWQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/dropped/sub" => Err(AniError::Network),
            // The same held server, then a zokoanime server whose host
            // name does not resolve.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21489") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzIwL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3VucmVzb2x2ZWQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // That zokoanime server alone.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21490") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3VucmVzb2x2ZWQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/unresolved/sub" => Err(AniError::DnsFailed {
                host: "zokoanime.video".into(),
            }),
            // The same undecodable page first, then a host whose page
            // decodes.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21423") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85Lzkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host that answers not-found for its page, then one
            // that refuses outright.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21424") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwNC9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwMy9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server alone: its page carries no payload and
            // names its media; the sources come from the site.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21430") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The site's own pairing: one megaplay server per
            // network, the one whose segments arrive wrapped as
            // images listed first.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21471") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA0L3N1Yj9zPXRjZG4=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone megaplay server the site named with no network
            // at all — the listing shape a play was lost on.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21472") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"Vidstream-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA1L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose sources answer carries the
            // stream as the site's own ciphertext.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21470") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzAzL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose ciphertext does not open under
            // the site's constants.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21431") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkzL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose sources name a master on a dead
            // host, then a megaplay server that serves.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21432") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk0L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Every server's stream on a dead host: zokoanime's, then
            // megaplay's.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21433") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2RlYWQvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk0L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose master answers but whose 720
            // rendition refuses, then a megaplay server whose whole
            // chain answers.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21455") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk1L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Both servers' masters answer; both 720 renditions refuse.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21445") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3N0YWxsZWQvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk1L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose master never answers, then a
            // megaplay server whose chain answers.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21446") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone zokoanime server whose master answers, slowly.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21448") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3Nsb3cvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose master never answers, then a
            // megaplay server whose master answers, slowly.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21449") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk3L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A zokoanime server whose master answers, slowly, then a
            // host the client does not read: the readable server is
            // the last the walk can use, whatever trails it.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21450") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3Nsb3cvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"VidTube\" data-hash=\"aHR0cHM6Ly92aWR0dWJlLnNpdGUvZW1iZWQvODI3Mi9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose master never answers, a
            // megaplay server whose master answers slowly, then a
            // host the client does not read.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21451") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"MegaPlay\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk3L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"VidTube\" data-hash=\"aHR0cHM6Ly92aWR0dWJlLnNpdGUvZW1iZWQvODI3Mi9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone megaplay mirror server whose chain answers, slowly.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21452") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"MegaPlay\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS0xLmJ1enovc3RyZWFtL3MtMi83MzQyOTkvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone megaplay server whose embed URL the site has
            // moved onto one of its numbered mirrors.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21456") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"MegaPlay\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzAyL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone server on a host the client never named, whose
            // page carries the payload shape and whose master answers,
            // slowly.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21453") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"Moved\" data-hash=\"aHR0cHM6Ly9uZXdlbWJlZC5leGFtcGxlL2UvbW92ZWQvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The same unnamed host, then a host the client never read:
            // no host the client names is listed.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21454") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"Moved\" data-hash=\"aHR0cHM6Ly9uZXdlbWJlZC5leGFtcGxlL2UvbW92ZWQvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"VidTube\" data-hash=\"aHR0cHM6Ly92aWR0dWJlLnNpdGUvZW1iZWQvODI3Mi9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Two megaplay servers whose masters hold the connection,
            // then a megaplay server whose whole chain answers at once:
            // the shape in which stalled servers spend an attempt's
            // remainder before a healthy last server is reached.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21467") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA3L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MjkyL3N1Yj9zPWJjZG4=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A zokoanime server whose master answers inside the bound,
            // then one whose master never answers — the remainder's
            // server. A stale deadline caps the first at nothing and the
            // walk ends on the second's silence.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21468") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2JyaWVmL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3N0YWxsaW5nL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Two distinct megaplay servers — the loaded chain on the
            // site's own host, then a healthy mirror — ahead of a
            // zokoanime server whose chain answers at once.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21475") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzAxL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS0xLmJ1enovc3RyZWFtL3MtMi83MzQyOTkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A zokoanime URL that lands on megaplay's loaded page —
            // four requests, each a slice — ahead of a zokoanime
            // server whose chain answers at once.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21474") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L29udG8tbWVnYXBsYXkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A megaplay server whose whole chain answers, every
            // request of it taking a slice — the loaded shape — ahead
            // of a zokoanime server whose chain answers at once.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21473") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzAxL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"ZokoAnime\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Two megaplay servers whose masters hold the connection,
            // then a megaplay server whose whole chain answers, every
            // request of it taking a slice: the healthy-but-loaded
            // shape, whose four sequential fetches together outlast a
            // per-server bound while each sits far inside the
            // transport's own wait.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21469") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA3L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzAxL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // Both servers' masters hold the connection: the first
            // for as long as it is waited for, the second until the
            // transport's own deadline reports it.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21447") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0MzA2L3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly9tZWdhcGxheS5idXp6L3N0cmVhbS9zLTIvNzM0Mjk2L3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The payload decodes to a master whose host holds the
            // connection open and never answers — the outage as the
            // transport sees it before its own deadline.
            "https://zokoanime.video/stream/mal/9/stalling/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbEh8UQQkEDAJLQBdCGxETRRgeEFVASUZeA1MbHRUHEF5HVzk4GQ=="</script></body></html>"#,
            ),
            "https://hls.example/v/stalling/master.m3u8" => std::future::pending().await,
            "https://megaplay.buzz/stream/s-2/734296/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "8"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=8&s=bcdn" => ok(
                r#"{"sources":{"file":"https://mp.example/v/stalling/master.m3u8"},"tracks":[]}"#,
            ),
            "https://mp.example/v/stalling/master.m3u8" => Err(AniError::Network),
            // A megaplay server whose master holds the connection: its
            // sources name the stalling host above.
            "https://megaplay.buzz/stream/s-2/734306/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "16"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=16&s=bcdn" => ok(
                r#"{"sources":{"file":"https://hls.example/v/stalling/master.m3u8"},"tracks":[]}"#,
            ),
            // A second such server, its own page: two listed rows that
            // name one page are one attempt, so a pair of stalled
            // servers needs two pages.
            "https://megaplay.buzz/stream/s-2/734307/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "17"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=17&s=bcdn" => ok(
                r#"{"sources":{"file":"https://hls.example/v/stalling/master.m3u8"},"tracks":[]}"#,
            ),
            // The payload decodes to a master that answers but whose
            // 720 rendition the host refuses.
            "https://zokoanime.video/stream/mal/9/stalled/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbEh8UQQkIBkoJTAVFCgZPBkZYXU9ORxdYFEUGAA0OBg9fNj8Y"</script></body></html>"#,
            ),
            "https://hls.example/v/stalled/master.m3u8" => {
                if header(req, "Referer") == Some("https://zokoanime.video/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/stalled/720/index.m3u8" => refused(503),
            // The payload decodes to a master that answers after a
            // wait longer than the test's per-server budget.
            "https://zokoanime.video/stream/mal/9/slow/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbEgcaWkoAAxYQSAQfAkcUU1cBRx4XBxBEAl0KB0NRLnAY"</script></body></html>"#,
            ),
            "https://hls.example/v/slow/master.m3u8" => {
                tokio::time::sleep(SLOW_HOST).await;
                if header(req, "Referer") == Some("https://zokoanime.video/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/slow/720/index.m3u8" => ok("#EXTM3U\n"),
            // The payload decodes to a master that answers after a
            // wait inside the test's per-server budget.
            "https://zokoanime.video/stream/mal/9/brief/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbAxkcSANCDwQXWRNDQRlSHk0PGA=="</script></body></html>"#,
            ),
            "https://hls.example/v/brief/master.m3u8" => {
                tokio::time::sleep(BRIEF_HOST).await;
                if header(req, "Referer") == Some("https://zokoanime.video/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/brief/720/index.m3u8" => ok("#EXTM3U\n"),
            // The payload shape on a host the client never named: the
            // page reads, and its master answers after the same wait.
            "https://newembed.example/e/moved/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbDAQDSAFCDwQXWRNDQRlSHk0PSU8REAZZH0UDERJJT3Y4EA=="</script></body></html>"#,
            ),
            "https://hls.example/v/moved/master.m3u8" => {
                tokio::time::sleep(SLOW_HOST).await;
                if header(req, "Referer") == Some("https://newembed.example/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/moved/720/index.m3u8" => ok("#EXTM3U\n"),
            "https://megaplay.buzz/stream/s-2/734297/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "10"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=10&s=bcdn" => {
                ok(r#"{"sources":{"file":"https://mp.example/v/slow/master.m3u8"},"tracks":[]}"#)
            }
            "https://mp.example/v/slow/master.m3u8" => {
                tokio::time::sleep(SLOW_HOST).await;
                if header(req, "Referer") == Some("https://megaplay.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,NAME=\"720p\"\nindex-f2.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/slow/index-f2.m3u8" => ok("#EXTM3U\n"),
            // A megaplay chain whose every request answers after a
            // wait: the embed page, the sources answer, the master and
            // the chosen rendition, four of them in sequence. Nothing
            // here has stopped answering — the host is loaded, and the
            // chain's total is what a server given only one request's
            // worth of time never reaches.
            "https://megaplay.buzz/stream/s-2/734301/sub" => {
                tokio::time::sleep(CHAIN_STEP).await;
                ok(MEGAPLAY_PAGE.replace("179411", "14"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=14&s=bcdn" => {
                tokio::time::sleep(CHAIN_STEP).await;
                ok(r#"{"sources":{"file":"https://mp.example/v/paced/master.m3u8"},"tracks":[]}"#)
            }
            "https://mp.example/v/paced/master.m3u8" => {
                tokio::time::sleep(CHAIN_STEP).await;
                if header(req, "Referer") == Some("https://megaplay.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,NAME=\"720p\"\nindex-f2.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/paced/index-f2.m3u8" => {
                tokio::time::sleep(CHAIN_STEP).await;
                ok("#EXTM3U\n")
            }
            "https://megaplay-1.buzz/stream/s-2/734299/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "12"))
            }
            "https://megaplay-1.buzz/stream/getSourcesNew?id=12&s=bcdn" => {
                ok(r#"{"sources":{"file":"https://mp.example/v/mirror/master.m3u8"},"tracks":[]}"#)
            }
            "https://mp.example/v/mirror/master.m3u8" => {
                tokio::time::sleep(SLOW_HOST).await;
                if header(req, "Referer") == Some("https://megaplay-1.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,NAME=\"720p\"\nindex-f2.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/mirror/index-f2.m3u8" => ok("#EXTM3U\n"),
            // Where a moved megaplay embed URL lands: the mirror
            // serves the player page, and its sources endpoint
            // answers for the pages it served — the referer its own
            // player sends, and no other.
            "https://megaplay-2.buzz/stream/s-2/734302/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(MEGAPLAY_PAGE.replace("179411", "15"))
                } else {
                    refused(403)
                }
            }
            "https://megaplay-2.buzz/stream/getSourcesNew?id=15&s=bcdn" => {
                if header(req, "Referer") == Some("https://megaplay-2.buzz/")
                    && header(req, "X-Requested-With") == Some("XMLHttpRequest")
                {
                    ok(
                        r#"{"sources":{"file":"https://mp.example/v/moved/master.m3u8"},"tracks":[]}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The host the listing named knows nothing of a media it
            // never served a page for.
            "https://megaplay.buzz/stream/getSourcesNew?id=15&s=bcdn" => refused(404),
            "https://mp.example/v/moved/master.m3u8" => {
                if header(req, "Referer") == Some("https://megaplay-2.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,NAME=\"720p\"\nindex-f2.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/moved/index-f2.m3u8" => ok("#EXTM3U\n"),
            "https://megaplay.buzz/stream/s-2/734295/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "7"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=7&s=bcdn" => {
                ok(r#"{"sources":{"file":"https://mp.example/v/stalled/master.m3u8"},"tracks":[]}"#)
            }
            "https://mp.example/v/stalled/master.m3u8" => {
                if header(req, "Referer") == Some("https://megaplay.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/stalled/720/index.m3u8" => refused(503),
            // The payload decodes to a master on a host that is down.
            "https://zokoanime.video/stream/mal/9/dead/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwUOFElLCBoECV0aVEACTgYUXhEIEEsJHgMJTVhDGABPEQQWCQFeVAs0KRw="</script></body></html>"#,
            ),
            "https://dead.example/v/master.m3u8" => refused(503),
            // megaplay's pages as captured: no payload, the player
            // element naming the media. The sources endpoint wants the
            // page's own origin as the referer, like its player sends.
            "https://megaplay.buzz/stream/s-2/734292/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(MEGAPLAY_PAGE)
                } else {
                    refused(403)
                }
            }
            "https://megaplay.buzz/stream/s-2/734303/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "179412"))
            }
            // A page the site made for the network whose segments
            // arrive wrapped as images, and one it made for no
            // network at all. Both read like any other megaplay
            // page, and the stub answers either page's media only
            // for the network the client plays: a request naming any
            // other falls through to the 404 the site gives an
            // endpoint it does not serve.
            "https://megaplay.buzz/stream/s-2/734304/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "179413"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=179413&s=bcdn" => ok(MEGAPLAY_SOURCES),
            "https://megaplay.buzz/stream/s-2/734305/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "179414"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=179414&s=bcdn" => ok(MEGAPLAY_SOURCES),
            "https://megaplay.buzz/stream/s-2/734293/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "5"))
            }
            "https://megaplay.buzz/stream/s-2/734294/sub" => {
                ok(MEGAPLAY_PAGE.replace("179411", "6"))
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=179411&s=bcdn" => {
                if header(req, "Referer") == Some("https://megaplay.buzz/")
                    && header(req, "X-Requested-With") == Some("XMLHttpRequest")
                {
                    ok(MEGAPLAY_SOURCES)
                } else {
                    refused(403)
                }
            }
            // The answer as the site gives it now: the tracks in the
            // clear, the stream behind the site's own cipher.
            "https://megaplay.buzz/stream/getSourcesNew?id=179412&s=bcdn" => {
                if header(req, "Referer") == Some("https://megaplay.buzz/")
                    && header(req, "X-Requested-With") == Some("XMLHttpRequest")
                {
                    ok(MEGAPLAY_ENCRYPTED_SOURCES)
                } else {
                    refused(403)
                }
            }
            "https://megaplay.buzz/stream/getSourcesNew?id=5&s=bcdn" => ok(
                r#"{"tracks":[],"t":1,"intro":{"start":0,"end":0},"outro":{"start":0,"end":0},"server":4,"enc":"wdeBruh3qqn"}"#,
            ),
            "https://megaplay.buzz/stream/getSourcesNew?id=6&s=bcdn" => {
                ok(r#"{"sources":{"file":"https://dead.example/v/master.m3u8"},"tracks":[]}"#)
            }
            "https://mp.example/v/master.m3u8" => {
                if header(req, "Referer") == Some("https://megaplay.buzz/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080,NAME=\"1080p\"\nindex-f1.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,NAME=\"720p\"\nindex-f2.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://mp.example/v/index-f2.m3u8" => {
                if header(req, "Referer") == Some("https://megaplay.buzz/") {
                    ok("#EXTM3U\n")
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/403/sub" => refused(403),
            // A host that refuses outright, then one that rate-limits.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21425") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwMy9zdWI=\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQyOS9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/9/429/sub" => refused(429),
            // A host whose payload decodes to a source the client
            // cannot fetch — a relative path — then one whose page
            // decodes to a stream.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21426") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L3JlbGF0aXZlL3N1Yg==\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host whose payload the key does not open, then one
            // that rate-limits.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21428") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85Lzkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQyOS9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A host whose payload the key does not open, then one
            // that refuses outright.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21440") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85Lzkvc3Vi\"></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-2\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85LzQwMy9zdWI=\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // A lone host whose payload decodes to a blank source.
            u if u == format!("{BASE}/api/theme/episode/servers?episodeId=21427") => {
                if ajax {
                    ok(
                        r#"{"status":true,"html":"<div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC85L2JsYW5rL3N1Yg==\"></div>"}"#,
                    )
                } else {
                    refused(403)
                }
            }
            // The payload decodes; its source is a relative path, or
            // nothing at all.
            "https://zokoanime.video/stream/mal/9/relative/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX09NFwFBF0UGAgREGEwWGQcXSkBFRFdWTUkGWAcZCxEISAUTVS88Fg=="</script></body></html>"#,
            ),
            "https://zokoanime.video/stream/mal/9/blank/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX09ASUZeA1MbHRUHEF5HVzk4GQ=="</script></body></html>"#,
            ),
            // A readable host's page shipped without the payload
            // marker: the player is there, the blob is not.
            "https://zokoanime.video/stream/mal/9/nopayload/sub"
            | "https://zokoanime.video/stream/mal/9/nopayload2/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(
                        r#"<html><body><div id="player"></div><script type="module" src="/player.js?v=14"></script></body></html>"#,
                    )
                } else {
                    refused(403)
                }
            }
            // megaplay's player page: no payload in the markup, the
            // sources come from a call its script makes.
            "https://vidtube.site/embed/8272/sub" => ok(
                r#"<html><head><title>VidTube</title></head><body><div id="player"></div><script src="/assets/vt.js"></script></body></html>"#,
            ),
            "https://megaplay.buzz/stream/s-2/8272/sub" => ok(
                r#"<html><head><title>File 143764 - MegaPlay</title></head><body><div id="player"></div><script src="/assets/player.js"></script></body></html>"#,
            ),
            // The payload marker is there; the blob is not one the
            // key opens.
            "https://zokoanime.video/stream/mal/9/9/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(r#"<html><body><script>window.__P="AAAA"</script></body></html>"#)
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/1735/391/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(format!(
                        r#"<html><body><script>window.__P="{EMBED_BLOB}"</script></body></html>"#
                    ))
                } else {
                    refused(403)
                }
            }
            // Where a moved embed URL lands: another origin, serving
            // the payload the origin it was asked for used to.
            "https://cdn2.zokoanime.video/stream/mal/9/landed/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(format!(
                        r#"<html><body><script>window.__P="{EMBED_BLOB}"</script></body></html>"#
                    ))
                } else {
                    refused(403)
                }
            }
            "https://zokoanime.video/stream/mal/1/1/sub" => {
                if header(req, "Referer") == Some(&format!("{BASE}/")) {
                    ok(format!(
                        r#"<html><body><script>window.__P="{EMBED_BLOB}"</script></body></html>"#
                    ))
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/master.m3u8" => {
                if from_an_origin_that_served_the_page(req) {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            // The payload names a master the CDN has since moved; the
            // manifest arrives from where it landed and names its
            // rendition relatively.
            "https://zokoanime.video/stream/mal/9/moved-master/sub" => ok(
                r#"<html><body><script>window.__P="FFYSGRYPX08KERBdBQtAWwkHBgMAFQMIFEETHhlbDgcRAggMEREBX1hcXAFZSVkPFhgAEQ1ZGlQcVlswKAFHHgkMFA9MXxoYDRY="</script></body></html>"#,
            ),
            "https://hls.example/v/new/master.m3u8" => {
                if header(req, "Referer") == Some("https://zokoanime.video/") {
                    ok("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\n720/index.m3u8\n")
                } else {
                    refused(403)
                }
            }
            "https://hls.example/v/new/720/index.m3u8" => ok("#EXTM3U\n"),
            "https://hls.example/v/720/index.m3u8" => {
                if from_an_origin_that_served_the_page(req) {
                    ok("#EXTM3U\n")
                } else {
                    refused(403)
                }
            }
            u if u == format!("{BASE}/cowboy-bebop-1281") => ok(
                r#"<div class="item item-title"><span class="item-head">Aired:</span><span class="name">Apr 3, 1998 to Apr 24, 1999</span></div>"#,
            ),
            u if u == format!("{BASE}/search?keyword=blocked") => Ok(FetchResponse {
                status: 403,
                body: "<title>Just a moment...</title>".into(),
                url: String::new(),
            }),
            _ => refused(404),
        }?;
        resp.url = url.to_string();
        Ok(resp)
    }
}

fn client() -> HianimeClient<Site> {
    HianimeClient::with_base(Site::new(), BASE)
}

#[test]
fn the_client_names_itself() {
    let c = client();
    assert_eq!(c.id(), ProviderId::Hianime);
    assert_eq!(c.label(), "hianime");
    assert_eq!(HIANIME_BASE, "https://hianime.fm");
}

#[tokio::test]
async fn search_asks_the_search_page_with_the_encoded_query() {
    let c = client();
    let hits = c.search("cowboy bebop").await.expect("hits");
    assert_eq!(hits.len(), 2);
    assert_eq!(hits[0].slug, "cowboy-bebop-1281");
    assert_eq!(
        c.transport().requests()[0].url,
        format!("{BASE}/search?keyword=cowboy+bebop")
    );
    assert_eq!(
        c.search("zqxjvwkpltmb").await.expect("answered"),
        Vec::new(),
        "the no-results page is the provider answering absence"
    );
}

#[tokio::test]
async fn an_interstitial_is_an_upstream_refusal() {
    let err = client().search("blocked").await.expect_err("refused");
    assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
}

#[tokio::test]
async fn episodes_are_keyed_on_the_slugs_id_and_asked_as_ajax() {
    let c = client();
    let eps = c.episodes("cowboy-bebop-1281").await.expect("listing");
    assert_eq!(eps.iter().map(|e| e.id).collect::<Vec<_>>(), [21418, 21419]);
    let err = c.episodes("cowboy-bebop").await.expect_err("no id");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
}

/// The client answers a mode from its listing: a readable server is
/// the mode present, no row of it is the mode absent, and rows the
/// client could not read are a parse failure — never an absence the
/// mode probe would persist.
#[tokio::test]
async fn a_mode_with_only_unreadable_rows_is_a_parse_failure_to_the_client() {
    let c = client();
    let err = c.has_mode(21429, "sub").await.expect_err("uncertain");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    assert!(c.has_mode(21429, "dub").await.expect("read"));
    // Asked for the stream, the same doubt is the stream server not
    // serving, named for the listing it arose in.
    let err = c
        .master_playlist_url(21429, "sub")
        .await
        .expect_err("no stream can be read");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "servers", host: Some(h) } if h == "stub"),
        "{err:?}"
    );
}

#[tokio::test]
async fn has_mode_reads_the_episodes_server_list() {
    let c = client();
    assert!(c.has_mode(21418, "sub").await.expect("answered"));
    assert!(c.has_mode(21418, "dub").await.expect("answered"));
    assert!(
        !c.has_mode(21419, "dub").await.expect("answered"),
        "an episode with no servers has no mode"
    );
}

#[tokio::test]
async fn the_master_is_the_decoded_embed_src_with_the_embed_origin_as_referer() {
    let c = client();
    let source = c.master_playlist_url(21418, "sub").await.expect("resolved");
    assert_eq!(
        source,
        StreamSource {
            master_url: "https://hls.example/v/master.m3u8".into(),
            referer: Some("https://zokoanime.video/".into()),
            subtitles: vec![SubtitleTrack {
                lang: "en".into(),
                label: "English".into(),
                default: true,
                url: "https://hls.example/v/subs/en.vtt".into(),
            }],
        },
        "the embed's sidecar tracks ride out with the master — a sub stream is raw video without them"
    );
    let err = c
        .master_playlist_url(21419, "sub")
        .await
        .expect_err("no servers");
    assert!(matches!(err, AniError::NoResults), "{err:?}");
}

#[tokio::test]
async fn quality_selection_fetches_playlists_with_the_embed_referer() {
    let c = client();
    let source = c.master_playlist_url(21418, "sub").await.expect("resolved");
    let chosen = c
        .quality_stream_url(&source, "720")
        .await
        .expect("selected");
    assert_eq!(chosen, "https://hls.example/v/720/index.m3u8");
}

/// The transport follows redirects, so a master the CDN has moved
/// answers from where it landed, and the manifest there names its
/// rendition relative to that place. Picking a quality joins the
/// chosen rendition to the URL the manifest was served from — not
/// the one the payload named — so the rendition validated and
/// handed to the player is the one that exists. The adaptive pick
/// hands back the served master too, so the session starts where
/// the stream is rather than one redirect behind it; and the walk,
/// which validates the master inside its chain, carries the served
/// master in the source it hands back.
#[tokio::test]
async fn a_quality_is_picked_beside_the_master_that_answered_after_a_redirect() {
    let c = client();
    let source = c.master_playlist_url(21476, "sub").await.expect("resolved");
    assert_eq!(
        source.master_url,
        "https://hls.example/v/new/master.m3u8",
        "the walk validates the master inside its chain, so the source carries the master that answered"
    );
    let chosen = c
        .quality_stream_url(&source, "720")
        .await
        .expect("selected");
    assert_eq!(chosen, "https://hls.example/v/new/720/index.m3u8");
    let moved = StreamSource {
        master_url: "https://hls.example/v/old/master.m3u8".into(),
        referer: Some("https://zokoanime.video/".into()),
        subtitles: Vec::new(),
    };
    assert_eq!(
        c.quality_stream_url(&moved, "720").await.expect("selected"),
        "https://hls.example/v/new/720/index.m3u8",
        "a source naming the old master still resolves its rendition where the master landed"
    );
    assert_eq!(
        c.quality_stream_url(&moved, "best")
            .await
            .expect("selected"),
        "https://hls.example/v/new/master.m3u8",
        "the adaptive pick is the master that answered"
    );
}

#[tokio::test]
async fn detail_year_reads_the_entry_page_and_soft_misses() {
    let c = client();
    assert_eq!(
        c.detail_year("cowboy-bebop-1281").await.expect("year"),
        Some(1998)
    );
    assert_eq!(
        c.detail_year("no-such-entry-9").await.expect("soft"),
        None,
        "a missing page is no hint, not a failure"
    );
}

/// The site lists several servers per episode and names them by
/// slot, and the slots move between hosts; only one host's page
/// carries the payload the client reads. The master comes from the
/// first server whose page it can read, whatever the site calls it.
#[tokio::test]
async fn the_master_comes_from_the_first_server_whose_page_the_client_reads() {
    let c = client();
    let source = c.master_playlist_url(21420, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
    assert_eq!(
        source.referer.as_deref(),
        Some("https://zokoanime.video/"),
        "the referer is the host that served the payload"
    );
    assert!(c.has_mode(21420, "sub").await.expect("asked"));
}

/// A mode the listing left uncertain — a row the client could not
/// read beside one it could — stays uncertain when the readable
/// server's page carries no payload: the unreadable row may have
/// been the playable server, so the walk ends in the stream server
/// not serving, never in the answered absence the resolver would
/// treat as an episode's dead end. The host that served the page is
/// the one named: of the two readings of one rank — the page without
/// its payload and the row the client could not read — the first stays.
#[tokio::test]
async fn an_uncertain_mode_whose_readable_pages_carry_no_payload_is_the_stream_servers_failure() {
    let c = client();
    assert!(c.has_mode(21434, "sub").await.expect("a readable server"));
    let err = c
        .master_playlist_url(21434, "sub")
        .await
        .expect_err("no stream can be read");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "megaplay.buzz"),
        "{err:?}"
    );
}

/// A lone host the client never read, serving a page without the
/// payload, says nothing about the client: it is stepped over, and
/// an episode with only such hosts has no stream.
#[tokio::test]
async fn an_episode_whose_servers_all_serve_unreadable_pages_has_no_stream() {
    let c = client();
    let err = c
        .master_playlist_url(21421, "sub")
        .await
        .expect_err("nothing readable");
    assert!(matches!(err, AniError::NoResults), "{err:?}");
}

/// A host the client reads, serving its page without the payload
/// marker, is the site having changed shape under the client — the
/// same event as a blob the key no longer opens — and when every
/// readable server's page is like that, the walk's end is the stream
/// server not serving, named for the host and the page, never the
/// answered absence the resolver would persist as the episode's dead
/// end and the breaker as health — and never the parse failure under
/// its own name, whose copy says the app could not read the provider
/// it read all the way to this host.
#[tokio::test]
async fn a_readable_host_whose_page_lost_the_payload_is_the_stream_servers_failure_once_every_server_is_tried(
) {
    let c = client();
    let err = c
        .master_playlist_url(21435, "sub")
        .await
        .expect_err("no page decoded");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "zokoanime.video"),
        "{err:?}"
    );
}

/// The same page beside a readable host whose page decodes: the
/// stream, as for any stepped-over server.
#[tokio::test]
async fn a_readable_host_whose_page_lost_the_payload_is_stepped_over_when_a_later_server_decodes() {
    let c = client();
    let source = c
        .master_playlist_url(21436, "sub")
        .await
        .expect("the second server decodes");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
}

/// The readable host's missing marker outranks the silence of a host
/// the client never read: the mixed listing ends in the stream server
/// not serving. Both hosts here are ones the client reads, and
/// megaplay's servers are tried first ([`servers_for`]), so of two
/// pages without their payload — one rank — the first tried names the
/// verdict.
#[tokio::test]
async fn a_readable_host_without_the_payload_beside_an_unreadable_host_is_the_stream_servers_failure(
) {
    let c = client();
    let err = c
        .master_playlist_url(21437, "sub")
        .await
        .expect_err("no page decoded");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "megaplay.buzz"),
        "{err:?}"
    );
}

/// A page is judged by the host that served it. An embed URL on a
/// host the client never reads, redirected onto a host it does,
/// arrives from the readable host: a page without the payload marker
/// is then that host having changed shape — the stream server not
/// serving, named for the host that served the page — and not the
/// silence of an unread host the walk steps over. Keying the verdict
/// on the listing's URL would read the redirect as an episode with no
/// stream, which the resolver persists and the breaker counts as
/// health.
#[tokio::test]
async fn a_redirected_embed_is_judged_by_the_host_that_served_the_page() {
    let c = client();
    let err = c
        .master_playlist_url(21443, "sub")
        .await
        .expect_err("the page that arrived carries no payload");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "zokoanime.video"),
        "{err:?}"
    );
}

/// The CDN checks the origin of the page the payload came from, so
/// the referer is that page's origin — where the embed URL landed,
/// not where the listing pointed. Sending the origin the listing
/// named is what the CDN answers 403 to, for a playlist the client
/// decoded perfectly well.
#[tokio::test]
async fn the_referer_is_the_origin_the_embed_page_came_from() {
    let c = client();
    let source = c.master_playlist_url(21444, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
    assert_eq!(
        source.referer.as_deref(),
        Some("https://cdn2.zokoanime.video/"),
        "the origin that served the page, not the one the listing named"
    );
}

#[tokio::test]
async fn a_payload_the_client_cannot_decode_is_the_stream_servers_failure_once_every_server_is_tried(
) {
    // The marker is on the page and the blob does not open: the key
    // rotated or the shape moved. Read as "no stream" that is an
    // answered verdict — health to the breaker, an absence the mode
    // probe may persist — for what is the client no longer reading
    // the site. The verdict is the stream server not serving, named
    // for a host whose page the client could not read: the megaplay
    // server is tried first, its page reads nothing, and the
    // undecodable blob after it ranks the same, so the first stays.
    let c = client();
    let err = c
        .master_playlist_url(21422, "sub")
        .await
        .expect_err("nothing decoded");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "megaplay.buzz"),
        "{err:?}"
    );
}

#[tokio::test]
async fn the_weather_kept_across_servers_is_the_block_not_the_first_miss() {
    // The first host answers not-found for its page and the next
    // refuses. Surfacing the first — an answered status — reads as a
    // dead end, and the breaker records health on a provider that
    // just blocked the client; the refusal is what the walk needs.
    let c = client();
    let err = c
        .master_playlist_url(21424, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
    assert!(err.is_provider_block());
}

#[tokio::test]
async fn the_weather_kept_across_servers_is_the_rate_limit_over_a_generic_block() {
    // The first host refuses and the next rate-limits. Both are
    // provider blocks, but only the rate limit opens the breaker's
    // advertised pause at once; keeping the refusal lets background
    // traffic go on hitting a provider that is rate-limiting.
    let c = client();
    let err = c
        .master_playlist_url(21425, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(matches!(err, AniError::Upstream { status: 429 }), "{err:?}");
}

/// The first host answers not-found for its page and the next one's
/// connection times out. Both are quiet next to a block, but they
/// are not of a kind: the answered status is that host's own dead
/// end, while the timeout says a server that may carry the stream
/// was never heard from. Surfacing the status makes the episode an
/// answered dead end — recorded as the provider's health, never
/// failed over — when a possible server was unreachable; the
/// transport failure is what the walk needs, since it alone moves
/// the walk on — surfaced as the stream server not serving, named for
/// the host that was never heard from.
#[tokio::test]
async fn the_weather_kept_across_servers_is_the_transport_failure_over_an_answered_status() {
    let c = client();
    let err = c
        .master_playlist_url(21438, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "zokoanime.video"),
        "{err:?}"
    );
}

/// A fetch the gate refuses is the gate speaking, not the host: the
/// breaker opened, or a pause began, between two embed fetches of a
/// background walk. Ranked with the hosts' own failures it lost to
/// an earlier answered status, the episode became an answered dead
/// end, and the walk went on asking hosts the gate would refuse
/// too. The refusal ends the walk at once, as it is, and no later
/// server is asked.
#[tokio::test]
async fn a_gate_refusal_ends_the_server_walk_at_once() {
    let c = client();
    let err = c
        .master_playlist_url(21439, "sub")
        .await
        .expect_err("the gate refused");
    assert!(matches!(err, AniError::GateRefused), "{err:?}");
    let asked: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.to_string())
        .collect();
    assert!(
        asked.iter().any(|u| u.ends_with("/mal/9/gate/sub")),
        "the refused fetch was made: {asked:?}"
    );
    assert!(
        !asked.iter().any(|u| u.ends_with("/mal/1/1/sub")),
        "no server is asked after the gate refused: {asked:?}"
    );
}

#[tokio::test]
async fn a_payload_whose_source_the_client_cannot_fetch_is_stepped_over_for_a_later_server() {
    // The payload decoded, but its source is a relative path: nothing
    // the transport can fetch. Taking it ends the walk on an operand
    // that fails, while the next server had the stream.
    let c = client();
    let source = c.master_playlist_url(21426, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
}

#[tokio::test]
async fn a_payload_whose_source_is_blank_is_the_stream_servers_failure_when_no_server_serves_a_stream(
) {
    // Decoded, and not the shape the client can use: the site changed
    // what it puts in the payload, which is the stream server not
    // serving and never an episode without a stream.
    let c = client();
    let err = c
        .master_playlist_url(21427, "sub")
        .await
        .expect_err("no usable source");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "zokoanime.video"),
        "{err:?}"
    );
}

#[tokio::test]
async fn a_rate_limit_from_a_later_server_outranks_an_earlier_parse_failure() {
    // One host's payload the key does not open; the next host
    // rate-limits. The parse failure says the client no longer reads
    // the site, but the rate limit is the one verdict the breaker
    // acts on at once — the advertised pause — and surfacing the
    // parse failure instead lets background traffic go on hitting a
    // provider that is throttling.
    let c = client();
    let err = c
        .master_playlist_url(21428, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(matches!(err, AniError::Upstream { status: 429 }), "{err:?}");
}

#[tokio::test]
async fn a_block_from_a_later_server_outranks_an_earlier_parse_failure() {
    // One host's payload the key does not open; the next host
    // refuses outright. The parse failure says the client no longer
    // reads the site, but it is transient to the shared walk, which
    // would go on through the show's other candidates against a
    // provider that has just blocked it; the block is the verdict
    // that stops the walk, so it is the one kept.
    let c = client();
    let err = c
        .master_playlist_url(21440, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(matches!(err, AniError::Upstream { status: 403 }), "{err:?}");
    assert!(
        err.is_provider_block(),
        "the verdict is the block the shared walk stops on"
    );
}

#[tokio::test]
async fn a_payload_the_client_cannot_decode_is_stepped_over_when_a_later_server_decodes() {
    let c = client();
    let source = c.master_playlist_url(21423, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
}

// ── rows that lost the marker ───────────────────────────────────────

/// A row is a row by its own attributes; the site's row class only
/// names it. A row that lost the class while its neighbours kept it
/// would otherwise be passed over as chrome, and the listing read as
/// complete one row short — renumbered, since the position is the
/// slot, with the dropped episode's link lost. Such a listing is
/// refused, naming the row's position among the rows.
#[test]
fn an_episode_listing_with_a_row_that_lost_its_marker_is_refused_not_shortened() {
    let lost = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item\" data-number=\"2\" data-id=\"21419\"></a><a class=\"ssl-item ep-item\" data-number=\"3\" data-id=\"21420\"></a></div>"}"#;
    let err = parse_episode_list(lost).expect_err("refused");
    match err {
        AniError::ParseFailed { detail } => assert!(detail.contains("row 2"), "{detail}"),
        other => panic!("expected a parse failure, got {other:?}"),
    }
    let kept = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"21419\"></a></div>"}"#;
    assert_eq!(
        parse_episode_list(kept).expect("listing").len(),
        2,
        "rows that keep their marker read as before"
    );
}

/// A server row that lost its marker beside one that kept it is a
/// row whose mode the client cannot tell — exactly as a marked row
/// without its mode attribute is — so a mode with no marked row is
/// uncertain, not absent: read as absent, the lost sub row would let
/// the mode probe persist a "no sub" over a playback the site lists.
#[test]
fn a_server_row_that_lost_its_marker_leaves_its_mode_uncertain() {
    let lost_beside_dub = r#"{"status":true,"html":"<div class=\"item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(lost_beside_dub).expect("the dub row is readable");
    assert_eq!(
        listing.servers.len(),
        1,
        "the row without the marker is no server"
    );
    assert_eq!(listing.servers[0].mode, "dub");
    assert!(
        listing.unknown_modes,
        "a row that lost its marker is a row of a mode the client cannot tell"
    );
    assert!(
        matches!(
            listing.mode_readable("sub"),
            Err(AniError::ParseFailed { .. })
        ),
        "sub is uncertain, not absent"
    );
    assert!(listing.mode_readable("dub").expect("read"));
    let lost_only = r#"{"status":true,"html":"<div class=\"item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let err = parse_server_listing(lost_only).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let all_marked = parse_server_listing(SERVERS).expect("parsed");
    assert!(
        !all_marked.unknown_modes,
        "rows that keep their marker leave nothing in doubt"
    );
}

/// A server row is known by its signature — the server's name and
/// the hash of its embed, which every captured row carries and no
/// other tag on the page does — not by any one data attribute. A
/// tab or control beside the rows with a generic `data-id` is
/// chrome: it leaves nothing in doubt, so a mode with no row is
/// absent, which the mode probe may persist. A tag carrying the
/// signature without the marker is still a row the class left.
#[test]
fn chrome_with_a_generic_data_attribute_is_not_a_server_row() {
    let chrome_beside_sub = r#"{"status":true,"html":"<div class=\"ps_-tabs\"><div class=\"ps_-tab\" data-id=\"tab-1\">Sub</div><div class=\"ps_-tab\" data-type=\"dub\">Dub</div></div><div class=\"item server-item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div>"}"#;
    let listing = parse_server_listing(chrome_beside_sub).expect("the sub row is readable");
    assert_eq!(listing.servers.len(), 1);
    assert!(
        !listing.unknown_modes,
        "chrome with one generic attribute is not a row that lost its marker"
    );
    assert!(
        !listing.mode_readable("dub").expect("dub is decided"),
        "with no dub row and nothing in doubt, dub is absent"
    );
    let signed_without_marker = r#"{"status":true,"html":"<div class=\"item\" data-type=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(signed_without_marker).expect("the dub row is readable");
    assert!(
        listing.unknown_modes,
        "a tag carrying the row's signature without the marker is a row the class left"
    );
}

/// A row can lose its marker and one attribute of its signature in
/// the same change of shape — a sub row keeping its mode and its
/// server's name while the hash attribute is renamed — and it is
/// still a row, not chrome: chrome beside the rows carries at most
/// one of the row's attributes, a row two or more. Such a row leaves
/// its mode uncertain, as a row that lost the marker alone does;
/// read as chrome, a readable dub row beside it would let the mode
/// probe persist a "no sub" the site lists.
#[test]
fn a_server_row_that_lost_its_marker_and_one_attribute_is_still_a_row() {
    let hash_renamed = r#"{"status":true,"html":"<div class=\"item\" data-type=\"sub\" data-server-name=\"HD-1\" data-embed=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(hash_renamed).expect("the dub row is readable");
    assert_eq!(listing.servers.len(), 1);
    assert_eq!(listing.servers[0].mode, "dub");
    assert!(
        listing.unknown_modes,
        "a row keeping two of its three attributes is a row the class left"
    );
    assert!(
        matches!(
            listing.mode_readable("sub"),
            Err(AniError::ParseFailed { .. })
        ),
        "sub is uncertain, not absent"
    );
    assert!(listing.mode_readable("dub").expect("read"));
    let mode_renamed = r#"{"status":true,"html":"<div class=\"item\" data-kind=\"sub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvc3Vi\"></div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(mode_renamed).expect("the dub row is readable");
    assert!(
        listing.unknown_modes,
        "the name and the hash without the mode are still a row"
    );
    let one_attribute_only = r#"{"status":true,"html":"<div class=\"ps_-tab\" data-type=\"sub\">Sub</div><div class=\"item server-item\" data-type=\"dub\" data-server-name=\"HD-1\" data-hash=\"aHR0cHM6Ly96b2tvYW5pbWUudmlkZW8vc3RyZWFtL21hbC8xLzEvZHVi\"></div>"}"#;
    let listing = parse_server_listing(one_attribute_only).expect("the dub row is readable");
    assert!(
        !listing.unknown_modes,
        "one attribute alone is chrome, as before"
    );
    assert!(
        !listing.mode_readable("sub").expect("sub is decided"),
        "with no sub row and nothing in doubt, sub is absent"
    );
}

/// An episode row is known by its number: every captured row is an
/// anchor carrying `data-number`, and no control anchor in the
/// listing's chrome does — a control carries a generic `data-id`
/// alone. So an anchor with the number and no marker is a row the
/// class left even when its id attribute was renamed in the same
/// change, and the listing is refused rather than read one row
/// short; an anchor with an id alone is chrome, as before.
#[test]
fn an_episode_row_that_lost_its_marker_and_its_id_attribute_is_still_a_row() {
    let id_renamed = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item\" data-number=\"2\" data-ep=\"21419\"></a><a class=\"ssl-item ep-item\" data-number=\"3\" data-id=\"21420\"></a></div>"}"#;
    let err = parse_episode_list(id_renamed).expect_err("refused");
    match err {
        AniError::ParseFailed { detail } => assert!(detail.contains("row 2"), "{detail}"),
        other => panic!("expected a parse failure, got {other:?}"),
    }
    let number_alone = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item\" data-number=\"2\"></a></div>"}"#;
    let err = parse_episode_list(number_alone).expect_err("refused");
    assert!(matches!(err, AniError::ParseFailed { .. }), "{err:?}");
    let control = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssc-btn\" data-id=\"search\" href=\"/search\">Search</a><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a></div>"}"#;
    assert_eq!(
        parse_episode_list(control)
            .expect("a control is chrome")
            .len(),
        1
    );
}

/// An episode row is an anchor carrying both its number and its id,
/// as every captured row does; an anchor beside the rows with only
/// a generic `data-id` — a control in the listing's chrome — is not
/// a row that lost its marker, and the listing reads as its marked
/// rows. An anchor with both and no marker is still refused.
#[test]
fn chrome_with_a_generic_data_attribute_is_not_an_episode_row() {
    let chrome_beside_rows = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssc-btn\" data-id=\"search\" href=\"/search\">Search</a><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item ep-item\" data-number=\"2\" data-id=\"21419\"></a></div>"}"#;
    assert_eq!(
        parse_episode_list(chrome_beside_rows)
            .expect("chrome beside the rows is not a lost row")
            .len(),
        2
    );
    let signed_without_marker = r#"{"status":true,"html":"<div class=\"ss-list\"><a class=\"ssl-item ep-item\" data-number=\"1\" data-id=\"21418\"></a><a class=\"ssl-item\" data-number=\"2\" data-id=\"21419\"></a></div>"}"#;
    let err = parse_episode_list(signed_without_marker).expect_err("refused");
    match err {
        AniError::ParseFailed { detail } => assert!(detail.contains("row 2"), "{detail}"),
        other => panic!("expected a parse failure, got {other:?}"),
    }
}

// ── the kept failure carries the instant of its own attempt ────────

/// A client over the transport that stamps each attempt, as the
/// production one does.
fn stamping_client() -> HianimeClient<crate::scraper::gated::GatedFetch<'static, Site>> {
    HianimeClient::with_base(
        crate::scraper::gated::GatedFetch::new(
            Site::new(),
            None,
            crate::scraper::gate::ScrapePriority::Interactive,
        ),
        BASE,
    )
}

/// The walk keeps the louder of two hosts' failures, and the gate is
/// told when that failure was observed: an outcome stamped by the
/// LATER attempt would be read as evidence gathered after a recovery
/// a concurrent resolve recorded between the two, and reopen the
/// breaker on a failure that predates it. The kept failure carries
/// the instant of the attempt that produced it.
#[tokio::test(start_paused = true)]
async fn the_kept_failure_carries_the_instant_of_the_attempt_that_produced_it() {
    let c = stamping_client();
    let began = tokio::time::Instant::now();
    let err = c
        .master_playlist_url(21441, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(err, AniError::Upstream { status: 403 }),
        "the block is kept over the later dropped connection: {err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        Some(began),
        "the block's own attempt, before the slow host answered, not the timeout's after it"
    );
}

/// The control: when the later attempt produced the louder failure,
/// the later instant is the right one.
#[tokio::test(start_paused = true)]
async fn a_louder_later_failure_carries_its_own_instant() {
    let c = stamping_client();
    let began = tokio::time::Instant::now();
    let err = c
        .master_playlist_url(21442, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(err, AniError::Upstream { status: 403 }),
        "the block is kept over the earlier dropped connection: {err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        Some(began + std::time::Duration::from_millis(10)),
        "the block's own attempt, which began once the slow host had answered"
    );
}

/// The listing's doubt — a row of the mode the client could not read
/// — is the verdict when the readable hosts end in something quieter,
/// and it is the listing attempt's finding, not the last host's: the
/// gate is told when the doubt was observed, so a recovery recorded
/// between the listing and a later host's attempt does not read the
/// doubt as evidence gathered after it.
#[tokio::test(start_paused = true)]
async fn the_listings_doubt_carries_the_listing_attempts_instant() {
    let c = stamping_client();
    let began = tokio::time::Instant::now();
    let err = c
        .master_playlist_url(21460, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "servers", host: Some(h) } if h == "stub"),
        "the doubt outranks the host's not-found, and is the listing's: {err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        Some(began),
        "the listing's own attempt, before the slow listing answered and the host was asked"
    );
}

/// The control: with every row read, the host's not-found is the
/// verdict and carries the host's own attempt, after the listing.
#[tokio::test(start_paused = true)]
async fn a_hosts_failure_after_a_slow_listing_carries_the_hosts_instant() {
    let c = stamping_client();
    let began = tokio::time::Instant::now();
    let err = c
        .master_playlist_url(21461, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(err, AniError::Upstream { status: 404 }),
        "the host's own dead end: {err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        Some(began + std::time::Duration::from_millis(10)),
        "the host's attempt, which began once the slow listing had answered"
    );
}

/// The site lists megaplay servers beside zokoanime's, and their
/// pages carry no payload: the player names its media, and asks the
/// site for the sources. The client reads that shape too, so an
/// episode plays from whichever server the site lists.
#[tokio::test]
async fn a_megaplay_server_is_read_through_the_sites_sources_endpoint() {
    let c = client();
    let source = c.master_playlist_url(21430, "sub").await.expect("resolved");
    assert_eq!(
        source,
        StreamSource {
            master_url: "https://mp.example/v/master.m3u8".into(),
            referer: Some("https://megaplay.buzz/".into()),
            subtitles: vec![
                SubtitleTrack {
                    lang: "en".into(),
                    label: "English".into(),
                    default: true,
                    url: "https://mp.example/v/subs/track_0_eng.vtt".into(),
                },
                SubtitleTrack {
                    lang: "es-419".into(),
                    label: "Spanish (Latin American)".into(),
                    default: false,
                    url: "https://mp.example/v/subs/track_2_Latin_American_spa.vtt".into(),
                },
            ],
        },
        "the referer is the embed host's origin, which the CDN and the sources endpoint both check"
    );
    let requests = c.transport().requests();
    let sources: Vec<&str> = requests
        .iter()
        .map(|r| r.url.as_str())
        .filter(|u| u.contains("getSourcesNew"))
        .collect();
    assert_eq!(
        sources,
        vec!["https://megaplay.buzz/stream/getSourcesNew?id=179411&s=bcdn"],
        "the family the site served the page for is the family the sources are asked of"
    );
}

/// The site hands the stream back as ciphertext, under two constants
/// its own player script carries, with only the tracks left in the
/// clear. The walk opens it and takes the stream, so an episode plays
/// from a megaplay server in the shape the site answers now.
#[tokio::test]
async fn a_megaplay_servers_encrypted_sources_carry_the_stream_the_walk_takes() {
    let c = client();
    let source = c.master_playlist_url(21470, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://mp.example/v/master.m3u8");
    assert_eq!(
        source.referer.as_deref(),
        Some("https://megaplay.buzz/"),
        "the referer is the embed host's origin, as it is for an answer in the clear"
    );
    assert_eq!(
        source.subtitles.len(),
        1,
        "the tracks ride in the clear beside the ciphertext"
    );
}

#[tokio::test]
async fn a_megaplay_server_whose_ciphertext_does_not_open_is_the_stream_servers_failure() {
    // Nothing in the clear and a blob the site's constants do not
    // open: the site changed what it hands the client, which is
    // never an episode without a stream — the stream server did not
    // serve, and the sources it hands the client belong to its page.
    let c = client();
    let err = c
        .master_playlist_url(21431, "sub")
        .await
        .expect_err("no usable source");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "megaplay.buzz"),
        "{err:?}"
    );
}

/// The site streams an episode from more than one content delivery
/// network, hands the listing a server per network, and picks between
/// them with the `s` of the sources request — which the endpoint
/// honours for any media id, the id naming the episode and the
/// selector naming where it streams from. Its own player asks for the
/// network the page it runs in was made for. This client is not that
/// player, and of those networks exactly one serves it a stream it
/// can play: the site's default refuses a playlist fetch that did not
/// come from its player, and another wraps every segment as an image
/// the proxy does not unwrap.
///
/// So the client asks for that one whatever the page named, and a
/// server is a server: the site's order stands, the first is read,
/// and its own page's selector is the site player's business.
#[tokio::test]
async fn a_megaplay_server_is_asked_for_the_family_the_client_plays() {
    let c = client();
    let source = c.master_playlist_url(21471, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://mp.example/v/master.m3u8");
    let requests = c.transport().requests();
    let sources: Vec<&str> = requests
        .iter()
        .map(|r| r.url.as_str())
        .filter(|u| u.contains("getSourcesNew"))
        .collect();
    assert_eq!(
        sources,
        vec!["https://megaplay.buzz/stream/getSourcesNew?id=179413&s=bcdn"],
        "the first server serves, and its media is asked for the played network though its page named another"
    );
}

/// The listing shape a play was lost on: a lone megaplay server the
/// site named with no network at all. Asked as the page was named, it
/// answers the default network, whose host refuses every playlist —
/// and the episode had nothing else listed that served. Asked for the
/// network the client plays, the same media answers a stream.
#[tokio::test]
async fn a_lone_megaplay_server_the_site_named_no_family_for_still_plays() {
    let c = client();
    let source = c.master_playlist_url(21472, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://mp.example/v/master.m3u8");
    let requests = c.transport().requests();
    let sources: Vec<&str> = requests
        .iter()
        .map(|r| r.url.as_str())
        .filter(|u| u.contains("getSourcesNew"))
        .collect();
    assert_eq!(
        sources,
        vec!["https://megaplay.buzz/stream/getSourcesNew?id=179414&s=bcdn"],
        "a page that named no network is asked for the one the client plays"
    );
}

/// A server's page can decode to a stream on a host that is down.
/// Taking it ends the walk on a master that never answers — the
/// episode step's fetch times out and the resolver moves to the next
/// alias, never the next server — while the site listed another
/// server whose stream is up.
#[tokio::test]
async fn a_server_whose_stream_host_is_dead_is_stepped_over_for_the_next_server() {
    let c = client();
    let source = c.master_playlist_url(21432, "sub").await.expect("resolved");
    assert_eq!(source.master_url, "https://mp.example/v/master.m3u8");
    assert_eq!(source.referer.as_deref(), Some("https://megaplay.buzz/"));
    let urls: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.clone())
        .collect();
    assert!(
        urls.contains(&"https://dead.example/v/master.m3u8".to_string()),
        "the dead master was asked before the next server: {urls:?}"
    );
}

#[tokio::test]
async fn every_servers_stream_host_dead_surfaces_the_loudest_failure() {
    let c = client();
    let err = c
        .master_playlist_url(21433, "sub")
        .await
        .expect_err("no server served a stream");
    assert!(matches!(err, AniError::Upstream { status: 503 }), "{err:?}");
}

/// The episode step selects a quality and fetches the rendition;
/// that is the validation a play rides on. A server whose master
/// answers but whose rendition refuses is a server that does not
/// serve the play, and the walk steps to the next one — the
/// validation the caller uses happens inside the walk of the
/// servers, or a dead rendition ends the walk after it returned and
/// the resolver moves to the next alias, never the next server.
#[tokio::test]
async fn a_server_whose_rendition_refuses_is_stepped_over_for_one_whose_chain_answers() {
    let c = client();
    let stream = c.stream_for(21455, "sub", "720").await.expect("resolved");
    assert_eq!(stream.url, "https://mp.example/v/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    let urls: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.clone())
        .collect();
    assert!(
        urls.contains(&"https://mp.example/v/stalled/720/index.m3u8".to_string()),
        "the first server's rendition was asked before the next server: {urls:?}"
    );
}

#[tokio::test]
async fn every_servers_rendition_dead_surfaces_the_loudest_failure() {
    let c = client();
    let err = c
        .stream_for(21445, "sub", "720")
        .await
        .expect_err("no server served the rendition");
    assert!(matches!(err, AniError::Upstream { status: 503 }), "{err:?}");
}

/// A client whose per-server budget is short enough for a test to
/// wait out: the production bound is sized for real hosts.
fn client_with_server_budget(ms: u64) -> HianimeClient<Site> {
    client().with_server_budget(std::time::Duration::from_millis(ms))
}

/// The reserve is sized against the attempt it is carved out of. A
/// provider's attempt has twenty seconds for the search, the
/// candidate, the listings and every server together; the reserve
/// holds ten of them for the server that runs on the remainder,
/// which is a whole chain at a pace a loaded CDN keeps and still
/// leaves the attempt room for the work ahead of the walk and for a
/// bounded server besides.
#[test]
fn the_reserve_is_one_chain_of_the_attempts_budget() {
    let reserve = chain_reserve(SERVER_ATTEMPT_BUDGET);
    assert_eq!(reserve, std::time::Duration::from_secs(10), "{reserve:?}");
    assert!(
        reserve + SERVER_ATTEMPT_BUDGET < crate::commands::providers::PRIMARY_ATTEMPT_BUDGET,
        "the reserve left the attempt no room for a bounded server ahead of it: {reserve:?}"
    );
}

/// A bounded server's share is carved out of what the attempt has
/// left, and what it has left is not always more than the reserve:
/// the search, the candidate and the listings are spent before the
/// first server is asked, and a slow site can leave the walk the
/// reserve and nothing over. Held back whole there, the reserve
/// would cap every server ahead of the remainder's at nothing, and
/// each would be stepped over without a request window while the
/// attempt still ran — a stream the walk had and did not take,
/// should the remainder's server be the dead one. The reserve gives
/// way instead: what remains is split among the servers ahead and
/// the remainder's server alike, so each of them has a window, and
/// the remainder's server is left no less than any one of them.
#[test]
fn a_server_ahead_of_the_remainder_keeps_a_window_when_only_the_reserve_is_left() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    for ahead in 1..4usize {
        for remaining in [std::time::Duration::from_millis(1), reserve / 2, reserve] {
            let cap = ServerCaps::for_walk(reserve, Some(remaining), ahead).cap(
                bound,
                Some(remaining),
                ahead,
            );
            assert!(
                !cap.is_zero(),
                "a healthy server was capped at nothing with {remaining:?} of the \
                 attempt left and {ahead} server(s) ahead of the remainder's"
            );
            assert!(cap <= bound, "{cap:?} past the per-server bound");
            assert!(
                cap <= remaining,
                "{cap:?} past the {remaining:?} the attempt has left"
            );
            let spent = cap * u32::try_from(ahead).expect("servers ahead");
            assert!(
                spent <= remaining - cap,
                "the servers ahead spent {spent:?} of {remaining:?} and left the \
                 remainder's server less than one of their shares"
            );
        }
    }
}

/// What remains does not stop at the reserve and then jump. A slow
/// site can leave the walk the reserve and a millisecond, and the
/// reserve held back whole from the first millisecond over it caps
/// every server ahead of the remainder's at that millisecond — a
/// narrower window than the same server had with *less* of the
/// attempt left, and far too narrow for a chain of four sequential
/// requests. A healthy server cut off there is a stream the walk
/// had and did not take, the more so when the server that runs on
/// the remainder is the dead one. The share is monotone in what
/// remains instead: from the reserve upward a server ahead keeps no
/// less than the share it had at the reserve itself. Each of these
/// is a walk of its own, asked at its first server, where what the
/// attempt has left is what it set out with.
#[test]
fn a_bounded_servers_share_does_not_collapse_just_above_the_reserve() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    let at_reserve = ServerCaps::for_walk(reserve, Some(reserve), 1).cap(bound, Some(reserve), 1);
    assert_eq!(
        at_reserve,
        reserve / 2,
        "with only the reserve left, the server ahead and the remainder's split it evenly"
    );
    let sliver = std::time::Duration::from_millis(1);
    let just_over = ServerCaps::for_walk(reserve, Some(reserve + sliver), 1).cap(
        bound,
        Some(reserve + sliver),
        1,
    );
    assert!(
        just_over >= at_reserve,
        "a millisecond more of the attempt cut the server ahead from {at_reserve:?} \
         down to {just_over:?}"
    );
}

/// Above the band the reserve is whole again. The share of what is
/// over the reserve grows with what remains, and once it reaches
/// the window the server had at the reserve boundary — from
/// reserve·(2·ahead+1)/(ahead+1) upward — it governs alone: the
/// servers ahead take their shares of what is over, and the server
/// that runs on the remainder finds the reserve untouched. The
/// reserve is what gives way in the band, and only there.
#[test]
fn the_reserve_is_whole_again_once_the_share_after_it_reaches_the_boundary_share() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    let ahead = 1u32;
    let whole_from = reserve * (2 * ahead + 1) / (ahead + 1);
    let cap = ServerCaps::for_walk(reserve, Some(whole_from), ahead as usize).cap(
        bound,
        Some(whole_from),
        ahead as usize,
    );
    assert_eq!(
        cap,
        (whole_from - reserve) / ahead,
        "the share is what is over the reserve, split among the servers ahead"
    );
    let left = whole_from - cap * ahead;
    assert!(
        left >= reserve,
        "the servers ahead reached into the reserve: {left:?} left of {reserve:?}"
    );
}

/// The floor under those windows belongs to the walk, not to the
/// server being asked. It is the window a server ahead has where
/// what remains is the reserve exactly — the reserve split among
/// the servers ahead and the remainder's server alike — and the
/// walk works it out once, before it asks anything, out of what the
/// attempt had left and how many servers ran ahead of the
/// remainder's there.
///
/// Worked out again for each server it climbs as the servers ahead
/// run out: the same reserve over one server and the remainder's is
/// half of it where over two and the remainder's it was a third. A
/// second stalled server is then handed a wider window than the
/// first had, out of an attempt with less left in it, and the pair
/// spend between them the reserve the attempt had set aside and
/// could afford. Held to the walk's floor, the second server keeps
/// what its own remainder affords — no wider than the first — and
/// the chain behind them finds the reserve whole.
#[test]
fn the_floor_under_a_bounded_servers_share_is_the_one_the_walk_set_out_with() {
    let bound = SERVER_ATTEMPT_BUDGET;
    let reserve = chain_reserve(bound);
    // The attempt has the reserve and a share for each of the two
    // servers ahead: wider than the walk's floor, the reserve over
    // three; narrower than the reserve over two, which is the floor
    // the second server meets when the floor is worked out again.
    let share = reserve * 2 / 5;
    let start = reserve + share * 2;
    let caps = ServerCaps::for_walk(reserve, Some(start), 2);
    let first = caps.cap(bound, Some(start), 2);
    assert_eq!(
        first, share,
        "the first server's share of what the attempt has over the reserve"
    );
    // The first server stalls out its whole window; the walk reads
    // what is left afresh for the second, one fewer server ahead.
    let left = start - first;
    let second = caps.cap(bound, Some(left), 1);
    assert!(
        second <= first,
        "the second server was handed {second:?} where the first had {first:?}, \
         out of an attempt with less left in it"
    );
    assert!(
        left - second >= reserve,
        "the two servers ahead reached {:?} into the {reserve:?} the attempt had funded",
        reserve.saturating_sub(left - second)
    );
}

/// A stream host can hold a connection open without answering; the
/// transport gives such a fetch ten seconds, and the walk of one
/// provider has twenty in all, part of them spent on the search and
/// the listings before any server is asked. Unbounded, one such
/// server spends what the later servers needed and the whole
/// attempt times out with a healthy server unasked. Each server's
/// chain has its own bound, and a server that stalls past it is
/// stepped over like one that refused.
#[tokio::test(start_paused = true)]
async fn a_server_that_stalls_past_its_budget_is_stepped_over_for_the_next_server() {
    let c = client_with_server_budget(100);
    let started = tokio::time::Instant::now();
    let stream = c.stream_for(21446, "sub", "720").await.expect("resolved");
    assert_eq!(stream.url, "https://mp.example/v/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "the stalled server was cut off at its budget, not waited out: {:?}",
        started.elapsed()
    );
    let urls: Vec<String> = c
        .transport()
        .requests()
        .iter()
        .map(|r| r.url.clone())
        .collect();
    assert!(
        urls.contains(&"https://hls.example/v/stalling/master.m3u8".to_string()),
        "the stalling master was asked before the next server: {urls:?}"
    );
}

/// The per-server bound holds time back for the servers still to
/// come; the last server has nobody to hold time back for, so it
/// runs on the walk's own remainder — the provider attempt's
/// deadline above the client, and the transport's per-request wait
/// below it — and a healthy chain slower than the bound is served.
#[tokio::test]
async fn a_lone_server_slower_than_the_per_server_budget_is_still_served() {
    let c = client_with_server_budget(100);
    let stream = c.stream_for(21448, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://hls.example/v/slow/720/index.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
}

#[tokio::test]
async fn the_last_server_runs_on_the_remainder_after_an_earlier_one_was_cut_off() {
    let c = client_with_server_budget(100);
    let stream = c.stream_for(21449, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://mp.example/v/slow/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// The site serves megaplay's player from numbered mirrors as well
/// as its own host — `megaplay-1.buzz` beside `megaplay.buzz` — and
/// the client reads a mirror's page by its shape like the host's.
/// A mirror is a host the client reads, so a lone mirror server
/// runs on the walk's remainder like any last readable server,
/// rather than being cut off at the bound while nothing trails it.
#[tokio::test]
async fn a_lone_mirror_server_slower_than_the_per_server_budget_is_still_served() {
    let c = client_with_server_budget(100);
    let stream = c.stream_for(21452, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://mp.example/v/mirror/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay-1.buzz/"));
}

/// megaplay's player asks the site for the sources under the origin
/// of the page it runs in, and the site moves its player between its
/// host and its numbered mirrors with a redirect. So the endpoint
/// asked, and the referer sent with the ask, are the served page's
/// own — the URL the walk judges the page by — and a moved embed URL
/// is read where it landed. Keyed on the listing's URL instead, the
/// sources are asked of a host that served no such page, which
/// answers nothing, and a server whose page the client read perfectly
/// well is stepped over for want of its stream.
#[tokio::test]
async fn a_moved_megaplay_embed_asks_the_sources_of_the_host_that_served_it() {
    let c = client();
    let stream = c.stream_for(21456, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://mp.example/v/moved/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay-2.buzz/"));
    let requests = c.transport().requests();
    let sources: Vec<&FetchRequest> = requests
        .iter()
        .filter(|r| r.url.contains("getSourcesNew"))
        .collect();
    assert_eq!(
        sources.iter().map(|r| r.url.as_str()).collect::<Vec<_>>(),
        vec!["https://megaplay-2.buzz/stream/getSourcesNew?id=15&s=bcdn"],
        "the sources endpoint is the one on the host that served the page"
    );
    assert_eq!(
        header(sources[0], "Referer"),
        Some("https://megaplay-2.buzz/"),
        "the referer is the origin that served the page"
    );
}

/// A mirror sorts with the hosts the client reads, ahead of the
/// hosts it never read, whatever order the site listed them in.
#[test]
fn a_megaplay_mirror_sorts_with_the_readable_hosts() {
    let servers = vec![
        ServerEmbed {
            mode: "sub".into(),
            name: "VidTube".into(),
            embed_url: "https://vidtube.site/embed/1/sub".into(),
        },
        ServerEmbed {
            mode: "sub".into(),
            name: "MegaPlay".into(),
            embed_url: "https://megaplay-1.buzz/stream/s-2/1/sub".into(),
        },
    ];
    let ordered: Vec<&str> = servers_for(&servers, "sub")
        .into_iter()
        .map(|s| s.embed_url.as_str())
        .collect();
    assert_eq!(
        ordered,
        vec![
            "https://megaplay-1.buzz/stream/s-2/1/sub",
            "https://vidtube.site/embed/1/sub"
        ],
        "the mirror is a host the client reads"
    );
}

/// The site lists the hosts the client reads first and the rest
/// after them, so a listing can end with a host the client never
/// read. The remainder belongs to the last server the walk can use,
/// not to the last entry: a readable server whose chain is slower
/// than the bound is still served when only unread hosts trail it,
/// which would otherwise be cut off while the trailing page took the
/// remainder and answered nothing.
#[tokio::test]
async fn the_last_readable_server_runs_on_the_remainder_when_unread_hosts_trail_it() {
    let c = client_with_server_budget(100);
    let stream = c.stream_for(21450, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://hls.example/v/slow/720/index.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
}

#[tokio::test(start_paused = true)]
async fn an_earlier_readable_server_is_still_cut_off_when_unread_hosts_trail_the_last() {
    let c = client_with_server_budget(100);
    let started = tokio::time::Instant::now();
    let stream = c.stream_for(21451, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://mp.example/v/slow/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "the stalling server was cut off at its bound: {:?}",
        started.elapsed()
    );
}

/// A page's shape says whether the client reads it, whatever its
/// host, so a listing with no host the client names may still hold
/// a readable server, and which one cannot be known before its page
/// is fetched. The remainder then belongs to the listing's last
/// server: a lone server on an unnamed host whose page carries the
/// payload shape is served, slow chain and all.
#[tokio::test]
async fn a_lone_server_on_an_unnamed_host_runs_on_the_remainder() {
    let c = client_with_server_budget(100);
    let stream = c.stream_for(21453, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://hls.example/v/moved/720/index.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://newembed.example/"));
}

/// The attempt above the walk has one budget for the search, the
/// candidate, the listings and the servers together, and part of it
/// is spent before the first server is asked. A fixed bound per
/// server then lets two stalled servers spend most of what is left,
/// and the last server — the one that runs on the remainder — gets a
/// remainder too small for a healthy chain. Told the attempt's
/// deadline, the walk gives each bounded server its share of what
/// remains after one chain's worth is held back for the last, so the
/// stalled ones are cut short enough for the healthy one to be
/// served inside the attempt.
#[tokio::test(start_paused = true)]
async fn stalled_servers_share_the_attempts_remainder_so_the_last_server_is_still_served() {
    let c = client_with_server_budget(100);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(180);
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21467, "sub", "720"))
        .await
        .expect("the attempt's deadline was not spent on the stalled servers")
        .expect("served");
    assert_eq!(stream.url, "https://mp.example/v/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// What is held back for the server that runs on the remainder has
/// to be a whole chain's worth, and a chain is four sequential
/// requests: megaplay's embed page, its sources answer, the master
/// playlist and the chosen rendition. A reserve of one per-server
/// bound is one request's worth of patience spread over four, so a
/// healthy chain on a loaded host — every request far inside the
/// transport's own wait — outlasts it, and the attempt cancels the
/// last server the walk had left. The reserve is held back whole
/// once the attempt can fund it and the window each server ahead
/// keeps besides — with the two stalled servers here, the reserve
/// and two thirds of it — and the deadline is twice the reserve,
/// comfortably past that. Given it, the stalled pair spend their
/// shares of what is over and the chain — slower than one bound and
/// well inside the reserve — is served. Below it the reserve is
/// what gives way, and the two ahead keep their windows out of it.
#[tokio::test(start_paused = true)]
async fn the_reserve_covers_a_whole_chain_so_a_loaded_last_server_is_served() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    let deadline = tokio::time::Instant::now() + reserve * 2;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21469, "sub", "720"))
        .await
        .expect("the stalled servers left the last one its chain's worth of the attempt")
        .expect("served");
    assert_eq!(stream.url, "https://mp.example/v/paced/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// The server the walk prefers runs first, and first is bounded:
/// the remainder goes to the last server the walk can read. A
/// bounded server's window has to be a whole chain's worth, then,
/// not one request's spread over four — a loaded megaplay host
/// answering each of its four requests inside the allowance outlasts
/// a flat bound while the attempt could have funded it. Here the
/// attempt has exactly two chains' worth when the walk begins, and
/// the loaded megaplay chain — four slices, inside a chain's worth
/// and past one bound — is served rather than cut off for a healthy
/// zokoanime server behind it.
#[tokio::test(start_paused = true)]
async fn a_preferred_servers_chain_is_given_a_chains_worth_ahead_of_the_last() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    let deadline = tokio::time::Instant::now() + reserve * 2;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21473, "sub", "720"))
        .await
        .expect("the attempt funded both chains")
        .expect("served");
    assert_eq!(
        stream.url, "https://mp.example/v/paced/index-f2.m3u8",
        "the preferred server's loaded chain was served within a chain's worth"
    );
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// The window is decided before the page is fetched, from the
/// listing's URL, and the listing's URL does not say which chain
/// will run: the site moves its pages between hosts with a
/// redirect, and a zokoanime URL can land on a megaplay page whose
/// chain is four requests, not three. A window sized by the listed
/// host's chain would cut that redirected chain off a request short
/// while the attempt could fund it. So every bounded server is
/// given the longest chain's worth, whatever host the listing names,
/// and the same loaded chain is served behind a zokoanime URL.
#[tokio::test(start_paused = true)]
async fn a_redirected_servers_chain_is_given_the_longest_chains_worth() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    let deadline = tokio::time::Instant::now() + reserve * 2;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21474, "sub", "720"))
        .await
        .expect("the attempt funded both chains")
        .expect("served");
    assert_eq!(
        stream.url, "https://mp.example/v/paced/index-f2.m3u8",
        "the redirected chain was served within the longest chain's worth"
    );
    assert_eq!(
        stream.referer.as_deref(),
        Some("https://megaplay.buzz/"),
        "judged by the host that served the page"
    );
}

/// The first server the walk tries is the one it prefers, and its
/// window is not a share split evenly with the servers after it.
/// Two distinct megaplay servers ahead of the remainder's — the
/// site's own host and a mirror are two pages, so two attempts —
/// split what the attempt holds over the reserve between them, and
/// a loaded chain on the first was cut off at half a window while
/// the attempt could fund it whole; only later would the mirror,
/// and then zokoanime, be asked. The first bounded server is now
/// given what is over the reserve less the floor owed to each
/// server after it, up to its bound — the floors stay funded, so
/// the reserve is never touched for them — and the servers after
/// it share what it leaves. Here the attempt holds the reserve, a
/// chain's worth for the first server and a floor for the mirror,
/// and the loaded chain on the preferred server is served.
#[tokio::test(start_paused = true)]
async fn the_first_bounded_servers_window_is_not_a_share_split_with_the_servers_after_it() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    // Two servers ahead of the remainder's: the floor the walk sets
    // out with is the reserve over three.
    let floor = reserve / 3;
    let deadline = tokio::time::Instant::now() + reserve + reserve + floor;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21475, "sub", "720"))
        .await
        .expect("the attempt funded the first chain, the mirror's floor and the reserve")
        .expect("served");
    assert_eq!(
        stream.url, "https://mp.example/v/paced/index-f2.m3u8",
        "the preferred server's loaded chain was served within a whole window"
    );
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// A bounded server's window is a whole chain's worth — the longest
/// chain, four requests, at the allowance — whatever host the
/// listing names, since the page's shape, and so its chain, is known
/// only once fetched. The reserve is that same worth.
#[test]
fn every_bounded_servers_window_is_the_longest_chains_worth() {
    use super::ajax::{chain_reserve, chain_worth, CHAIN_REQUESTS};
    let budget = std::time::Duration::from_millis(1200);
    assert_eq!(CHAIN_REQUESTS, 4);
    assert_eq!(chain_worth(budget, CHAIN_REQUESTS), chain_reserve(budget));
    assert_eq!(
        chain_worth(budget, 4),
        std::time::Duration::from_millis(2000)
    );
    assert_eq!(
        chain_worth(budget, 3),
        std::time::Duration::from_millis(1500)
    );
}

/// The same listing under an attempt that can fund the reserve and
/// a window for each of the two servers ahead of it. The walk works
/// out the floor under those windows where it begins — the reserve
/// split among the two servers ahead and the remainder's server
/// alike — and reads what the attempt has left afresh before each
/// server, so the first spends its share of what is over the
/// reserve and the second, with less left and one fewer server
/// ahead, spends the same again. The loaded chain behind them wants
/// the whole reserve and finds it.
///
/// Worked out again for the second server, that floor is the
/// reserve split two ways where it was split three: a wider window
/// than the first server had, out of an attempt with less left in
/// it, and the pair between them spend enough of the reserve to
/// cancel a chain with nothing wrong with it. What is held back is
/// held back for the walk, not re-promised to every server that
/// asks.
#[tokio::test(start_paused = true)]
async fn a_second_stalled_server_keeps_the_reserve_the_attempt_had_funded() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    // A share wider than the floor the walk sets out with (the
    // reserve over three) and narrower than the one a second server
    // is handed when it is worked out again (the reserve over two).
    let share = reserve * 2 / 5;
    let deadline = tokio::time::Instant::now() + reserve + share * 2;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21469, "sub", "720"))
        .await
        .expect("the second stalled server spent what was held back for the chain behind it")
        .expect("served");
    assert_eq!(stream.url, "https://mp.example/v/paced/index-f2.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://megaplay.buzz/"));
}

/// Without an attempt deadline — the client driven outside the walk
/// — every bounded server keeps the fixed bound: the two stalled
/// servers each spend it before the last is served.
#[tokio::test(start_paused = true)]
async fn without_an_attempt_deadline_each_stalled_server_spends_the_fixed_bound() {
    let c = client_with_server_budget(100);
    let started = tokio::time::Instant::now();
    let stream = c.stream_for(21467, "sub", "720").await.expect("served");
    assert_eq!(stream.url, "https://mp.example/v/index-f2.m3u8");
    let elapsed = started.elapsed();
    assert!(
        elapsed >= std::time::Duration::from_millis(190)
            && elapsed < std::time::Duration::from_secs(5),
        "two stalled servers, each cut off at the fixed bound: {elapsed:?}"
    );
}

/// A client outside an attempt carries no deadline. The walk above
/// tells the client the attempt's deadline and clears it before
/// handing the client back, and a range download resolves every
/// later episode against that client: a deadline that outlived the
/// attempt would cap each bounded server at nothing once the window
/// had passed, and a later episode would fail with a healthy server
/// unasked. Told a deadline already past and then none, the client
/// serves a bounded server that answers inside the fixed bound.
///
/// On a paused clock, like the other walks here that time a bound:
/// every wait in it is a timer of the stand-in's or the client's, so
/// the brief server is served or cut off by what the client does,
/// never by how long a loaded machine takes to get round to it.
#[tokio::test(start_paused = true)]
async fn a_client_told_no_deadline_keeps_the_fixed_bound_for_a_later_resolve() {
    let c = client_with_server_budget(100);
    c.bound_attempt(Some(
        tokio::time::Instant::now() - std::time::Duration::from_secs(1),
    ));
    c.bound_attempt(None);
    let stream = tokio::time::timeout(
        std::time::Duration::from_secs(2),
        c.stream_for(21468, "sub", "720"),
    )
    .await
    .expect("the bounded server was served inside its bound")
    .expect("served");
    assert_eq!(stream.url, "https://hls.example/v/brief/720/index.m3u8");
}

/// The attempt's remainder can come down to the reserve itself —
/// the search, the candidate and the listings are spent before the
/// first server is asked — and the servers ahead of the remainder's
/// still have to be asked. Here the first server is healthy and
/// answers well inside what is left, and the server that runs on the
/// remainder is the one whose master never answers: capped at
/// nothing, the healthy server would be stepped over unasked and the
/// attempt spent waiting on the silent one.
#[tokio::test(start_paused = true)]
async fn a_healthy_server_is_still_asked_when_the_attempt_has_only_the_reserve_left() {
    let c = client_with_server_budget(100);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(150);
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21468, "sub", "720"))
        .await
        .expect("the healthy server was skipped and the attempt waited on the stalling one")
        .expect("served");
    assert_eq!(stream.url, "https://hls.example/v/brief/720/index.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
}

/// The same walk with a few milliseconds more of the attempt left.
/// What the search, the candidate and the listings leave behind
/// does not come to rest on the reserve exactly; it can as easily
/// be the reserve and a sliver. Held to its share of that sliver, a
/// healthy server ahead of the remainder's is cut off a few
/// milliseconds into a chain it would have finished — cut off
/// sooner, on a better attempt, than the same server is when only
/// the reserve is left — and the silent server behind it takes
/// everything over. The window the server had at the reserve
/// boundary is the floor, and the reserve is what gives way to keep
/// it.
#[tokio::test(start_paused = true)]
async fn a_healthy_server_is_still_asked_when_the_attempt_has_the_reserve_and_a_sliver() {
    const BUDGET_MS: u64 = 100;
    let c = client_with_server_budget(BUDGET_MS);
    let reserve = chain_reserve(std::time::Duration::from_millis(BUDGET_MS));
    let sliver = std::time::Duration::from_millis(5);
    let deadline = tokio::time::Instant::now() + reserve + sliver;
    c.bound_attempt(Some(deadline));
    let stream = tokio::time::timeout_at(deadline, c.stream_for(21468, "sub", "720"))
        .await
        .expect(
            "the healthy server was cut off at the sliver and the attempt spent on the silent one",
        )
        .expect("served");
    assert_eq!(stream.url, "https://hls.example/v/brief/720/index.m3u8");
    assert_eq!(stream.referer.as_deref(), Some("https://zokoanime.video/"));
}

/// The control: a deadline already past, never cleared, caps the
/// bounded server at nothing, and the walk moves to the remainder's
/// server, whose master never answers.
#[tokio::test(start_paused = true)]
async fn a_stale_deadline_caps_a_healthy_bounded_server_at_nothing() {
    let c = client_with_server_budget(100);
    c.bound_attempt(Some(
        tokio::time::Instant::now() - std::time::Duration::from_secs(1),
    ));
    let outcome = tokio::time::timeout(
        std::time::Duration::from_secs(1),
        c.stream_for(21468, "sub", "720"),
    )
    .await;
    assert!(
        outcome.is_err(),
        "the bounded server was cut off at nothing and the walk waits on the stalling one: {outcome:?}"
    );
}

/// The limit that rule accepts: with no host the client names, the
/// remainder goes to the last listed server, and an earlier server
/// on an unnamed host is held to the bound even when its page would
/// have read — the walk cannot tell before the fetch, and a trailing
/// host must not take the remainder from a named one when there is
/// one. Here the last is a host the client never read, so the walk
/// ends on the earlier server's cut-off.
#[tokio::test(start_paused = true)]
async fn an_unnamed_host_ahead_of_the_last_listed_server_keeps_the_bound() {
    let c = client_with_server_budget(100);
    let started = tokio::time::Instant::now();
    let err = c
        .stream_for(21454, "sub", "720")
        .await
        .expect_err("the readable page's chain was cut off, the last page read nothing");
    assert!(
        matches!(err, AniError::StreamServerFailed { .. }),
        "the cut-off is the stream server not serving: {err:?}"
    );
    assert!(
        started.elapsed() < std::time::Duration::from_secs(5),
        "the earlier server was cut off at its bound: {:?}",
        started.elapsed()
    );
}

/// When every server stalls, the earlier ones are cut off at the
/// per-server bound and the last is the transport's to bound; the
/// walk surfaces the first cut-off, the two verdicts ranking the
/// same — as the stream server not serving, named for the master's
/// host and the playlist step the first chain was cut off in.
#[tokio::test]
async fn every_server_stalling_is_the_stream_servers_failure() {
    let c = client_with_server_budget(100);
    let err = c
        .stream_for(21447, "sub", "720")
        .await
        .expect_err("no server answered in time");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "playlist", host: Some(h) } if h == "hls.example"),
        "{err:?}"
    );
}

/// A host the client reads can answer HTTP 200 with its own not-found
/// card — zokoanime's page for an episode it has nothing for, as
/// recorded — and no payload. That is the host answering that the
/// episode is not there, as a 404 status would have: the server's own
/// dead end, which the episode step reads as the episode's absence
/// and the breaker as the provider answering. Read as a page the
/// client cannot read, the user was told the stream server failed —
/// and, before that verdict existed, to check their connection.
#[tokio::test]
async fn a_stream_servers_own_not_found_page_is_the_hosts_absence_not_a_failure_to_read_it() {
    let c = client();
    let err = c
        .master_playlist_url(21480, "sub")
        .await
        .expect_err("the host has nothing for the episode");
    assert!(
        matches!(err, AniError::Upstream { status: 404 }),
        "the host answered absence: {err:?}"
    );
    assert!(err.is_not_found_shaped());
}

/// Like any answered status, the not-found page is that host's own
/// dead end and the next server is tried.
#[tokio::test]
async fn a_stream_servers_own_not_found_page_is_stepped_over_when_a_later_server_decodes() {
    let c = client();
    let source = c
        .master_playlist_url(21483, "sub")
        .await
        .expect("the second server decodes");
    assert_eq!(source.master_url, "https://hls.example/v/master.m3u8");
}

/// The payload named a master the CDN has moved: the transport follows
/// the redirect, and the page that answers — not a playlist — comes
/// from the host it landed on. The verdict names that host, the one
/// that failed, not the one the payload named.
#[tokio::test]
async fn a_master_the_cdn_sends_elsewhere_is_named_for_the_host_that_answered() {
    let c = client();
    let err = c
        .master_playlist_url(21484, "sub")
        .await
        .expect_err("the landed page is not a playlist");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "playlist", host: Some(h) } if h == "cdn3.example"),
        "{err:?}"
    );
}

/// The master answers and names its rendition on another CDN, whose
/// connection dies: the rendition's host is the one that failed, and
/// the one named.
#[tokio::test]
async fn a_rendition_on_another_cdn_that_does_not_answer_is_named_for_that_cdn() {
    let c = client();
    let err = c
        .stream_for(21485, "sub", "720")
        .await
        .expect_err("the rendition's host died");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "playlist", host: Some(h) } if h == "cdn4.example"),
        "{err:?}"
    );
}

/// megaplay's page has the client ask its host for the sources, and
/// that request is sent to another host, which answers something the
/// client cannot read: the embed stage names the host that answered.
#[tokio::test]
async fn a_sources_request_sent_elsewhere_is_named_for_the_host_that_answered() {
    let c = client();
    let err = c
        .master_playlist_url(21486, "sub")
        .await
        .expect_err("the sources could not be read");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "api.elsewhere.example"),
        "{err:?}"
    );
}

/// A client whose every request takes a paced slot at a fresh gate,
/// as a background resolve's does.
fn paced_client(
    gate: &crate::scraper::gate::ScraperGate,
) -> HianimeClient<crate::scraper::gated::GatedFetch<'_, Site>> {
    HianimeClient::with_base(
        crate::scraper::gated::GatedFetch::new(
            Site::new(),
            Some(gate),
            crate::scraper::gate::ScrapePriority::Background,
        ),
        BASE,
    )
    .with_server_budget(std::time::Duration::from_millis(100))
}

/// A background walk's requests each wait for the gate's paced slot,
/// and a page warm's dozen chains can hold one past the window the
/// walk gives its server. Cut off there, the request the window cut
/// off had reached no host: no host failed, and the chain stood at
/// the gate. The walk steps
/// on, and when the servers it did ask answered nothing louder than
/// a status — here the remainder's own not-found card — the verdict
/// is neither that answered absence, since the held server may carry
/// the stream, nor a stream server failing, since none was asked: it
/// is the attempt's time running out, under its own name and stamped
/// with no attempt — the deadline's shape, which the breaker reads as
/// ambiguous for a paced background resolve and records nothing on.
#[tokio::test(start_paused = true)]
async fn a_server_the_gate_holds_past_its_window_is_no_hosts_failure_and_no_absence() {
    let gate = crate::scraper::gate::ScraperGate::new();
    let c = paced_client(&gate);
    let err = c
        .master_playlist_url(21487, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(err, AniError::Timeout),
        "the walk's time ran out at the gate, not at a host: {err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        None,
        "no attempt produced the verdict: the gate held the request"
    );
}

/// The control: a host that did fail outranks a server the gate held.
/// The remainder's connection drops, and that is the verdict — named
/// for the host and stamped with its attempt, admitted one paced slot
/// after the listing's — since it is evidence about the provider and
/// the held server is not.
#[tokio::test(start_paused = true)]
async fn a_host_that_failed_outranks_a_server_the_gate_held() {
    let gate = crate::scraper::gate::ScraperGate::new();
    let began = tokio::time::Instant::now();
    let c = paced_client(&gate);
    let err = c
        .master_playlist_url(21488, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "embed", host: Some(h) } if h == "zokoanime.video"),
        "{err:?}"
    );
    assert_eq!(
        c.last_attempt_at(),
        Some(began + crate::scraper::gate::BACKGROUND_INTERVAL),
        "the remainder's attempt, the one that failed"
    );
}

/// The site's own listing of an episode's servers does not answer:
/// the chain failed before any host was asked, and the verdict names
/// the listing and the site.
#[tokio::test]
async fn a_servers_listing_that_does_not_answer_is_the_stream_servers_failure_at_the_listing() {
    let c = client();
    let err = c
        .master_playlist_url(21481, "sub")
        .await
        .expect_err("the listing did not answer");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "servers", host: Some(h) } if h == "stub"),
        "{err:?}"
    );
}

/// The page decoded and its master answered with a page instead of a
/// playlist: the stream server did not serve, at the playlist step,
/// and the host named is the master's.
#[tokio::test]
async fn a_master_that_is_not_a_playlist_is_the_stream_servers_failure_at_the_playlist() {
    let c = client();
    let err = c
        .master_playlist_url(21482, "sub")
        .await
        .expect_err("the master is not a playlist");
    assert!(
        matches!(&err, AniError::StreamServerFailed { stage: "playlist", host: Some(h) } if h == "hls.example"),
        "{err:?}"
    );
}

/// Exactly the requests built from the client's origin are held to
/// it: the search, the show page, the episode list and the servers
/// listing. The embed host, its sources endpoint and the CDN's
/// playlists are other origins, reached by design, and follow their
/// redirects as before.
#[tokio::test]
async fn only_the_requests_built_from_the_origin_are_held_to_it() {
    let c = client();
    c.search("cowboy bebop").await.expect("hits");
    c.episodes("cowboy-bebop-1281").await.expect("listing");
    c.detail_year("cowboy-bebop-1281").await.expect("year");
    c.master_playlist_url(21418, "sub").await.expect("resolved");
    let requests = c.transport().requests();
    let (held, free): (Vec<_>, Vec<_>) = requests.iter().partition(|r| r.held_to_origin);
    assert!(
        held.iter().all(|r| r.url.starts_with(BASE)),
        "held off the origin: {held:?}"
    );
    assert!(
        free.iter().all(|r| !r.url.starts_with(BASE)),
        "an origin request went out unheld: {free:?}"
    );
    for asked in [
        "/search?keyword=",
        "/api/theme/episode/list/",
        "/cowboy-bebop-1281",
        "/api/theme/episode/servers?episodeId=21418",
    ] {
        assert!(
            held.iter()
                .any(|r| r.url.starts_with(&format!("{BASE}{asked}"))),
            "{asked} was not held"
        );
    }
    assert!(
        free.iter().any(|r| r.url.contains("zokoanime.video")),
        "the embed page is asked unheld"
    );
    assert!(
        free.iter().any(|r| r.url.contains("hls.example")),
        "the CDN's playlists are asked unheld"
    );
}

/// A stream host whose name did not resolve is that lookup, under its
/// own name and host: the user's DNS or VPN refusing the host is what
/// the play screen has to name, where the stream server's sentence
/// would send them to try another episode on a host they cannot reach.
#[tokio::test]
async fn a_stream_host_that_did_not_resolve_is_named_for_its_lookup() {
    let c = client();
    let err = c
        .master_playlist_url(21490, "sub")
        .await
        .expect_err("the host did not resolve");
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "zokoanime.video"),
        "{err:?}"
    );
}

/// A host whose lookup failed is evidence about the chain, and
/// outranks a server the gate held past its window, as a dropped
/// connection does.
#[tokio::test(start_paused = true)]
async fn a_host_that_did_not_resolve_outranks_a_server_the_gate_held() {
    let gate = crate::scraper::gate::ScraperGate::new();
    let c = paced_client(&gate);
    let err = c
        .master_playlist_url(21489, "sub")
        .await
        .expect_err("nobody served it");
    assert!(
        matches!(&err, AniError::DnsFailed { host } if host == "zokoanime.video"),
        "{err:?}"
    );
}
