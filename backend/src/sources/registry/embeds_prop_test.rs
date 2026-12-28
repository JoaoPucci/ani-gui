//! The rule over any rows and any lacks: a yes stands on a lack only
//! where every row is covered, whatever their order, and hearing more
//! lacks never takes such a verdict back.

use proptest::prelude::*;

use super::*;

fn site() -> impl Strategy<Value = SourceId> {
    prop_oneof![Just(SourceId::Megaplay), Just(SourceId::Zokoanime)]
}

fn audio() -> impl Strategy<Value = Audio> {
    prop_oneof![Just(Audio::Sub), Just(Audio::Dub)]
}

fn page(source: SourceId, entry: u32, episode: u32, audio: Audio, backup: bool) -> String {
    let tail = if backup { "?s=backup" } else { "" };
    let site = direct_site(source).expect("asked by number");
    format!(
        "{}/stream/mal/{entry}/{episode}/{}{tail}",
        site.base(),
        audio.mode()
    )
}

/// A row by number, as (site, entry, episode, backup).
fn numbered() -> impl Strategy<Value = (SourceId, u32, u32, bool)> {
    (site(), 1u32..50, 1u32..30, any::<bool>())
}

/// A row in some other form: a site's own numbering, another host, or
/// no page at all.
fn other() -> impl Strategy<Value = String> {
    prop_oneof![
        (1u32..200_000).prop_map(|id| format!("https://megaplay.buzz/stream/s-2/{id}/sub")),
        (1u32..50, 1u32..30)
            .prop_map(|(e, n)| format!("https://elsewhere.invalid/stream/mal/{e}/{n}/sub")),
        Just("not a page".to_string()),
    ]
}

proptest! {
    /// Rows each covered by the lack heard of their own site and
    /// entry, whole or for their episode, stand on it.
    #[test]
    fn rows_each_covered_stand_on_the_lack(
        rows in prop::collection::vec((numbered(), any::<bool>()), 1..6),
        audio in audio(),
    ) {
        let pages: Vec<String> = rows
            .iter()
            .map(|((s, e, n, b), _)| page(*s, *e, *n, audio, *b))
            .collect();
        let lacking: Vec<Lacking> = rows
            .iter()
            .map(|((s, e, n, _), whole)| Lacking {
                source: *s,
                entry: *e,
                episode: (!whole).then_some(*n),
            })
            .collect();
        prop_assert!(stands_on_lack(&pages, audio, &lacking));
    }

    /// One row in another form beside them leaves the yes, wherever
    /// it sits.
    #[test]
    fn one_row_in_another_form_leaves_the_yes(
        rows in prop::collection::vec(numbered(), 0..6),
        odd in other(),
        at in any::<prop::sample::Index>(),
        audio in audio(),
    ) {
        let mut pages: Vec<String> = rows
            .iter()
            .map(|(s, e, n, b)| page(*s, *e, *n, audio, *b))
            .collect();
        let lacking: Vec<Lacking> = rows
            .iter()
            .map(|(s, e, _, _)| Lacking { source: *s, entry: *e, episode: None })
            .collect();
        pages.insert(at.index(pages.len() + 1), odd);
        prop_assert!(!stands_on_lack(&pages, audio, &lacking));
    }

    /// The verdict does not depend on the rows' order, nor on the
    /// lacks', and more lacks heard never take a yes on a lack back.
    #[test]
    fn order_does_not_matter_and_more_lacks_only_add(
        rows in prop::collection::vec(numbered(), 0..6),
        heard in prop::collection::vec((site(), 1u32..50, prop::option::of(1u32..30)), 0..6),
        more in prop::collection::vec((site(), 1u32..50, prop::option::of(1u32..30)), 0..4),
        audio in audio(),
    ) {
        let lack = |(site, entry, episode): &(SourceId, u32, Option<u32>)| Lacking {
            source: *site,
            entry: *entry,
            episode: *episode,
        };
        let pages: Vec<String> = rows
            .iter()
            .map(|(s, e, n, b)| page(*s, *e, *n, audio, *b))
            .collect();
        let lacking: Vec<Lacking> = heard.iter().map(lack).collect();
        let said = stands_on_lack(&pages, audio, &lacking);
        let (mut turned, mut swapped) = (pages.clone(), lacking.clone());
        turned.reverse();
        swapped.reverse();
        prop_assert_eq!(stands_on_lack(&turned, audio, &swapped), said);
        let wider: Vec<Lacking> = lacking.iter().copied().chain(more.iter().map(lack)).collect();
        prop_assert!(!said || stands_on_lack(&pages, audio, &wider));
    }

    /// A page in the other audio is never covered by a lack heard in
    /// this one.
    #[test]
    fn a_page_in_the_other_audio_is_never_covered(
        rows in prop::collection::vec(numbered(), 1..6),
        audio in audio(),
    ) {
        let other = match audio {
            Audio::Sub => Audio::Dub,
            Audio::Dub => Audio::Sub,
        };
        let pages: Vec<String> = rows
            .iter()
            .map(|(s, e, n, b)| page(*s, *e, *n, other, *b))
            .collect();
        let lacking: Vec<Lacking> = rows
            .iter()
            .map(|(s, e, _, _)| Lacking { source: *s, entry: *e, episode: None })
            .collect();
        prop_assert!(!stands_on_lack(&pages, audio, &lacking));
    }
}

proptest! {
    /// A page by number is passed over exactly when its site is named
    /// and it is the episode asked, in the audio asked, with no server
    /// of its own named; a page in any other form never is.
    #[test]
    fn a_page_is_passed_over_only_as_the_named_sites_page_for_the_episode(
        (source, entry, episode, backup) in numbered(),
        elsewhere in prop::option::of((1u32..50, 1u32..30)),
        named in prop::collection::vec(site(), 0..3),
        audio in audio(),
        other_page in other(),
    ) {
        // The episode asked: the page's own, or another drawn.
        let at = elsewhere.unwrap_or((entry, episode));
        let page = page(source, entry, episode, audio, backup);
        // A backup server of the page is another server, and is tried.
        let expected = named.contains(&source) && (entry, episode) == at && !backup;
        prop_assert_eq!(passed_over(&page, audio, at, &named), expected);
        let other_audio = match audio {
            Audio::Sub => Audio::Dub,
            Audio::Dub => Audio::Sub,
        };
        prop_assert!(!passed_over(&page, other_audio, at, &named));
        prop_assert!(!passed_over(&other_page, audio, at, &[SourceId::Megaplay, SourceId::Zokoanime]));
    }
}
