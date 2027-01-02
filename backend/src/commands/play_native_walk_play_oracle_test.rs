//! Play over the oracle's pools with Japanese written straight after a
//! number: Play picks the listing the check's pick walk picks.
//!
//! The oracle runs the pick walk ([`pick_native_walk`]), the one the
//! show page's check and the search cards' checks take. Play does not
//! go through it: [`resolve_native`] walks the titles itself, calling
//! the same matcher, and then resolves the episode. So the oracle
//! proving the walk says nothing of Play unless the two are compared.
//! This runs both over the same pools and asks that Play resolves the
//! listing the walk picks, or refuses where the walk refuses.
//!
//! The pools are the hand-written ones under
//! `tests/picker-oracle/cases/` that [`glued_after_a_number`] selects:
//! a title of the pool, the entry's or a listing's, writes a Japanese
//! character straight after a number. Every episode a pool lists
//! serves ([`Recorded`]'s `stream_for`), so Play ends where its pick
//! does; no other test's recording serves one.
//!
//! [`resolve_native`]: crate::commands::play_native_resolve::resolve_native

use super::*;

/// The kanji the rule reads as writing a number: the picker's own
/// numerals (〇 to 九, 十, 百) and 零 and 千 besides, so the rule picks
/// a pool such as a listing's 第零期, which the picker's set would
/// leave out. A numeral inside a word (the 一 of 一騎当千) picks its
/// pool too. Either way it is a pool Play and the walk must agree on.
const KANJI_NUMERALS: &str = "〇零一二三四五六七八九十百千";

/// A character that writes a number: an ASCII or full-width digit, or
/// a kanji numeral.
fn numeral(c: char) -> bool {
    c.is_ascii_digit() || ('０'..='９').contains(&c) || KANJI_NUMERALS.contains(c)
}

/// A Japanese character: hiragana, katakana (full and half width) or a
/// CJK ideograph.
fn japanese(c: char) -> bool {
    matches!(c, '\u{3040}'..='\u{30FF}' | '\u{4E00}'..='\u{9FFF}' | '\u{FF66}'..='\u{FF9F}')
}

/// The selection rule: some character that writes a number is followed
/// straight away, with no space or mark between, by a Japanese
/// character that does not itself write one (`第十期`, `Part 100第1220部`,
/// `Show 100期`, `86第４部`).
fn glued_after_a_number(title: &str) -> bool {
    let chars: Vec<char> = title.chars().collect();
    chars
        .windows(2)
        .any(|w| numeral(w[0]) && japanese(w[1]) && !numeral(w[1]))
}

/// The hand-written pools the rule selects: one of the pool's titles,
/// the entry's or a listing's, is written that way.
fn selected() -> Vec<Case> {
    hand_written_cases()
        .into_iter()
        .filter(|case| {
            case.titles.iter().any(|t| glued_after_a_number(t))
                || case.rows.iter().any(|(_, t, _)| glued_after_a_number(t))
        })
        .collect()
}

/// What Play makes of `case`: episode 1 asked in subtitles, at the best
/// quality, with nothing remembered of the show.
async fn play(
    case: &Case,
) -> std::result::Result<
    crate::commands::play_native_resolve::NativeResolved,
    crate::commands::play_native_resolve::NativeError,
> {
    let mut site = site_of(case);
    site.serves_streams = true;
    let e = &site.doc.kitsu;
    let req = crate::commands::play_native_resolve::NativeResolveRequest {
        title: &e.canonical,
        alt_titles: &e.alt_titles,
        episode: "1",
        mode: "sub",
        quality: "best",
        wanted: crate::scraper::track_preference::Wanted::locale("en"),
        expected_count: e.episode_count,
        year: e.year,
        subtype: e.subtype.as_deref(),
        version: None,
        stamps_beside: None,
        tail: None,
        heard: None,
    };
    crate::commands::play_native_resolve::resolve_native(&site, req, &mut |_| {}).await
}

/// Where Play and the walk part on `case`, or `None` when they agree: a
/// pick by its show key, its regular count and its rows; a refusal by
/// its error and whether it is the clean miss. Whether a refusal was by
/// name is the walk's alone, and not compared.
async fn parting(case: &Case) -> Option<String> {
    let site = site_of(case);
    let provider = Provider::id(&site);
    let walked = walk_over(site).await;
    let played = play(case).await;
    let rows = |eps: &[EpisodeRef]| -> Vec<(u64, u32, Option<String>)> {
        eps.iter()
            .map(|e| (e.id, e.number, e.number2.clone()))
            .collect()
    };
    let count = crate::commands::play_native_numbering::regular_episode_count;
    match (walked, played) {
        (Ok(p), Ok(r)) => {
            let key = crate::scraper::provider::ShowKey::new(provider, p.hit.slug).to_string();
            let walk = (key, count(&p.episodes), rows(&p.episodes));
            let play = (r.slug, count(&r.listing), rows(&r.listing));
            (walk != play).then(|| format!("walk picks {walk:?}, Play resolves {play:?}"))
        }
        (Err(w), Err(r)) => {
            let walk = (format!("{:?}", w.error), w.clean_miss);
            let play = (format!("{:?}", r.error), r.clean_miss);
            (walk != play).then(|| format!("walk refuses {walk:?}, Play refuses {play:?}"))
        }
        (Ok(p), Err(r)) => Some(format!(
            "walk picks {} ({} episodes), Play refuses {:?} (clean miss: {})",
            p.hit.slug,
            count(&p.episodes),
            r.error,
            r.clean_miss
        )),
        (Err(w), Ok(r)) => Some(format!(
            "walk refuses {:?} (clean miss: {}), Play resolves {}",
            w.error, w.clean_miss, r.slug
        )),
    }
}

/// Every selected pool: Play resolves the listing the walk picks, or
/// refuses as the walk refuses.
#[tokio::test]
async fn play_picks_what_the_walk_picks_where_japanese_follows_a_number() {
    let cases = selected();
    assert!(
        !cases.is_empty(),
        "the rule selects no pool: the cases under tests/picker-oracle/cases/ have moved"
    );
    let mut parted = Vec::new();
    for case in &cases {
        if let Some(why) = parting(case).await {
            parted.push(format!(
                "{}: titles {:?}, rows {:?}: {why}",
                case.id, case.titles, case.rows
            ));
        }
    }
    assert!(
        parted.is_empty(),
        "Play and the walk part on {} of {} pools:\n{}",
        parted.len(),
        cases.len(),
        parted.join("\n")
    );
}

/// The rule reads a Japanese character straight after a number, and
/// nothing else.
#[test]
fn the_rule_selects_japanese_written_straight_after_a_number() {
    for glued in [
        "ショー 第十期",
        "Spy x Family Part 100第1220部",
        "Show Cour 100クール",
        "ショー Stage １００第3章",
        "Show 100期",
        "86第４部",
        "Show 2八号",
        "Show １０期",
        "Show 2ｼｰｽﾞﾝ",
    ] {
        assert!(glued_after_a_number(glued), "{glued}");
    }
    for apart in [
        "Show Season 10",
        "ショー Part 100",
        "推しの子 20 ［UNCENSORED］",
        "第十",
        "ショー 第十二",
        "ショー 10th",
    ] {
        assert!(!glued_after_a_number(apart), "{apart}");
    }
}
