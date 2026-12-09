//! Property coverage for the merged answer, against a reading of
//! the same views one episode at a time.

use proptest::prelude::*;

use super::*;

/// No generated source reaches past this, so every episode a source
/// can hold is among `1..=TOP`.
const TOP: u32 = 24;

fn holdings() -> impl Strategy<Value = Holdings> {
    (
        proptest::option::weighted(0.85, 0..=TOP),
        proptest::collection::vec(1..=TOP, 0..4),
        proptest::collection::vec((0..TOP, 1u32..10), 0..3),
    )
        .prop_map(|(reach, absent, extras)| Holdings {
            reach,
            absent,
            extras: extras
                .into_iter()
                .map(|(whole, tenth)| format!("{whole}.{tenth}"))
                .collect(),
            versions: Vec::new(),
        })
}

fn facts() -> impl Strategy<Value = Facts> {
    prop_oneof![
        1 => Just(Facts::Unknown),
        1 => Just(Facts::NotCarried),
        1 => Just(Facts::NothingNamed),
        5 => holdings().prop_map(Facts::Carried),
    ]
}

fn standing() -> impl Strategy<Value = Standing> {
    prop_oneof![
        Just(Standing::Usable),
        Just(Standing::Unusable),
        Just(Standing::Silent),
    ]
}

fn view() -> impl Strategy<Value = SourceView> {
    (standing(), facts(), proptest::bool::weighted(0.15)).prop_map(|(standing, facts, pending)| {
        SourceView {
            standing,
            facts,
            // A source that did not answer has no reading out.
            pending: pending && standing != Standing::Silent,
        }
    })
}

fn views() -> impl Strategy<Value = Vec<SourceView>> {
    proptest::collection::vec(view(), 0..4)
}

fn ceiling() -> impl Strategy<Value = Ceiling> {
    prop_oneof![
        Just(Ceiling::Unknown),
        (0..=TOP + 6).prop_map(Ceiling::Count),
        (0..=TOP + 6).prop_map(Ceiling::Hint),
    ]
}

fn episode() -> impl Strategy<Value = f64> {
    (1..=TOP + 6).prop_map(f64::from)
}

fn asked() -> impl Strategy<Value = Asked> {
    (
        proptest::option::of(episode()),
        any::<bool>(),
        proptest::option::of(episode()),
        proptest::option::of(0..=TOP + 6),
        ceiling(),
    )
        .prop_map(
            |(last_watched, left_part_way, playing, kitsu_count, ceiling)| Asked {
                place: Place {
                    last_watched,
                    left_part_way,
                    playing,
                },
                kitsu_count,
                ceiling,
                other_audio: None,
            },
        )
}

/// What a source holds, when it has anything of the show.
fn held(view: &SourceView) -> Option<&Holdings> {
    match &view.facts {
        Facts::Carried(held) if held.reach != Some(0) || !held.extras.is_empty() => Some(held),
        _ => None,
    }
}

fn holds(view: &SourceView, episode: u32) -> bool {
    held(view).is_some_and(|held| {
        held.reach.is_some_and(|reach| episode <= reach) && !held.absent.contains(&episode)
    })
}

/// Whether a source that cannot be asked now, or did not answer,
/// holds `episode`.
fn held_back(views: &[SourceView], episode: u32) -> bool {
    views
        .iter()
        .any(|view| view.standing != Standing::Usable && holds(view, episode))
}

/// Whether a source may hold more than it says and cannot be asked.
fn silent(view: &SourceView) -> bool {
    view.standing == Standing::Silent
        || view.facts == Facts::Unknown
        || (view.standing == Standing::Unusable && held(view).is_some_and(|h| h.reach.is_none()))
}

/// Whether a source that can be asked holds `episode`.
fn playable(views: &[SourceView], episode: u32) -> bool {
    views
        .iter()
        .any(|view| view.standing == Standing::Usable && holds(view, episode))
}

fn spanned(spans: impl IntoIterator<Item = (u32, u32)>) -> Vec<u32> {
    spans.into_iter().flat_map(|(from, to)| from..=to).collect()
}

/// The whole episodes the answer says can be played.
fn offered(offer: &ShowOffer) -> Vec<u32> {
    let run = offer.episode_count.map(|count| (1, count));
    spanned(
        run.into_iter()
            .chain(offer.also_playable.iter().map(|span| (span.from, span.to))),
    )
}

fn withheld(offer: &ShowOffer) -> Vec<(u32, Reason)> {
    offer
        .withheld
        .iter()
        .flat_map(|run| (run.from..=run.to).map(|episode| (episode, run.reason)))
        .collect()
}

proptest! {
    /// The episodes offered are exactly those a source that can be
    /// asked holds: the run from 1, then the rest in order.
    #[test]
    fn what_is_offered_is_what_a_usable_source_holds(asked in asked(), views in views()) {
        let offer = merge(&asked, &views);
        let expected: Vec<u32> = (1..=TOP).filter(|e| playable(&views, *e)).collect();
        prop_assert_eq!(offered(&offer), expected.clone());
        prop_assert_eq!(
            offer.available,
            views.iter().any(|v| v.standing == Standing::Usable && held(v).is_some())
        );
        // The count is the end of the unbroken run from 1.
        if let Some(count) = offer.episode_count {
            prop_assert!(!playable(&views, count + 1));
            prop_assert!(offer.also_playable.iter().all(|span| span.from > count + 1));
        }
        if offer.unsettled.is_some() {
            prop_assert!(!offer.available);
        }
    }

    /// Nothing is withheld that can be played, nothing past what a
    /// source reaches or the catalogue counts, and each reason is
    /// true of every episode it is given for.
    #[test]
    fn what_is_withheld_exists_cannot_be_played_and_is_given_its_reason(
        asked in asked(),
        views in views(),
    ) {
        let offer = merge(&asked, &views);
        let reached = views.iter().filter_map(|v| held(v)?.reach).max();
        let counted = match asked.ceiling {
            Ceiling::Count(n) | Ceiling::Hint(n) => Some(n),
            Ceiling::Unknown => None,
        };
        prop_assert_eq!(offer.known_upto, reached.max(counted));
        let mut last = 0;
        for (episode, reason) in withheld(&offer) {
            prop_assert!(episode > last, "runs are in order and apart");
            last = episode;
            prop_assert!(!playable(&views, episode));
            prop_assert!(Some(episode) <= offer.known_upto);
            let unreachable = held_back(&views, episode);
            let silent = views.iter().any(silent);
            match reason {
                Reason::SourceUnreachable => prop_assert!(unreachable || silent),
                Reason::NotHostedYet => prop_assert!(!unreachable && !silent),
            }
            // Nothing is said to be hosted nowhere while a reading
            // is out.
            if reason == Reason::NotHostedYet {
                prop_assert!(views.iter().all(|v| !v.pending));
            }
        }
        // An episode in reach that is neither offered nor withheld is
        // one a source may yet turn out to hold.
        let said: Vec<u32> = withheld(&offer).into_iter().map(|(e, _)| e).collect();
        let open = views.is_empty()
            || views.iter().any(|v| {
                v.pending
                    || (v.standing == Standing::Usable
                        && held(v).is_some_and(|h| h.reach.is_none()))
            });
        for episode in 1..=offer.known_upto.unwrap_or(0) {
            if playable(&views, episode) || said.contains(&episode) {
                continue;
            }
            prop_assert!(open && !held_back(&views, episode), "{} is unaccounted for", episode);
        }
    }

    /// With no hint of how far the show has got, nothing is withheld
    /// past the furthest any source reaches.
    #[test]
    fn with_no_hint_nothing_is_invented_past_the_sources(views in views(), place in asked()) {
        let asked = Asked { ceiling: Ceiling::Unknown, ..place };
        let offer = merge(&asked, &views);
        let reached = views.iter().filter_map(|v| held(v)?.reach).max().unwrap_or(0);
        prop_assert!(offer.withheld.iter().all(|run| run.to <= reached));
    }

    /// The order the sources are read in changes nothing: facts are
    /// united, and no source's saying outranks another's.
    #[test]
    fn the_order_of_the_sources_changes_nothing(asked in asked(), views in views()) {
        let mut turned = views.clone();
        turned.reverse();
        prop_assert_eq!(merge(&asked, &views), merge(&asked, &turned));
    }

    /// A source that cannot be asked adds nothing to what can be
    /// played, and losing every source leaves nothing to play.
    #[test]
    fn only_a_source_that_can_be_asked_makes_anything_playable(
        asked in asked(),
        views in views(),
        facts in facts(),
    ) {
        let offer = merge(&asked, &views);
        let mut more = views.clone();
        more.push(SourceView { standing: Standing::Unusable, facts, pending: false });
        let with = merge(&asked, &more);
        prop_assert_eq!(with.available, offer.available);
        prop_assert_eq!(with.episode_count, offer.episode_count);
        prop_assert_eq!(&with.also_playable, &offer.also_playable);
        prop_assert_eq!(&with.extra_episodes, &offer.extra_episodes);

        let none: Vec<SourceView> = views
            .iter()
            .cloned()
            .map(|view| SourceView { standing: Standing::Unusable, ..view })
            .collect();
        let lost = merge(&asked, &none);
        prop_assert!(!lost.available);
        prop_assert_eq!(lost.episode_count, None);
        prop_assert!(lost.also_playable.is_empty() && lost.extra_episodes.is_empty());
        prop_assert!(lost.unsettled.is_some() || views.iter().all(|v| held(v).is_none()));
    }

    /// A source asked that did not answer adds nothing that can be
    /// played and makes no verdict, whatever it kept: what it kept
    /// is withheld as a source's not answering wherever nobody that
    /// can be asked holds it, and is known to exist.
    #[test]
    fn a_source_that_did_not_answer_is_withheld_for_what_it_kept(
        asked in asked(),
        views in views(),
        kept in facts(),
    ) {
        let offer = merge(&asked, &views);
        let mut more = views.clone();
        let silent = SourceView { standing: Standing::Silent, facts: kept, pending: false };
        more.push(silent.clone());
        let with = merge(&asked, &more);
        prop_assert_eq!(with.available, offer.available);
        prop_assert_eq!(with.episode_count, offer.episode_count);
        prop_assert_eq!(&with.also_playable, &offer.also_playable);
        prop_assert_eq!(&with.extra_episodes, &offer.extra_episodes);
        prop_assert_eq!(&with.versions, &offer.versions);
        if !with.available {
            prop_assert_eq!(with.unsettled, Some(Unsettled::Unanswered));
        }
        let reached = held(&silent).and_then(|h| h.reach);
        prop_assert!(with.known_upto >= reached);
        let said = withheld(&with);
        for episode in 1..=reached.unwrap_or(0) {
            if holds(&silent, episode) && !playable(&more, episode) {
                prop_assert!(
                    said.contains(&(episode, Reason::SourceUnreachable)),
                    "{} is not withheld",
                    episode
                );
            }
        }
        // Nothing past what is known is said hosted nowhere while it
        // is silent.
        prop_assert!(said.iter().all(|(_, reason)| *reason == Reason::SourceUnreachable));
    }

    /// Continue's episode is the one history leads to under the cap
    /// of what is known to exist, whatever can be played: it is
    /// never moved because of what a source holds.
    #[test]
    fn continue_never_substitutes(asked in asked(), views in views()) {
        let offer = merge(&asked, &views);
        let cap = offer.known_upto.or(asked.kitsu_count);
        let led = resume::resume(asked.place.last_watched, cap, asked.place.left_part_way);
        prop_assert_eq!(offer.resume.episode, led);
        // And it is marked only when it cannot be played.
        if offer.resume.withheld.is_some() {
            prop_assert!(offered(&offer).iter().all(|e| f64::from(*e) != led));
        }
    }

    /// A step is offered only onto an episode that is not withheld.
    #[test]
    fn no_step_lands_on_a_withheld_episode(asked in asked(), views in views()) {
        let offer = merge(&asked, &views);
        prop_assert_eq!(offer.around.is_some(), asked.place.playing.is_some());
        let said: Vec<f64> = withheld(&offer).into_iter().map(|(e, _)| f64::from(e)).collect();
        if let Some(around) = offer.around {
            for step in [around.previous, around.next].into_iter().flatten() {
                prop_assert!(!said.contains(&step), "{}", step);
                prop_assert!(step >= 1.0);
            }
        }
    }

    /// The mark is the same for the same answer, and a reading still
    /// out is no part of it.
    #[test]
    fn the_revision_follows_the_answer(asked in asked(), views in views()) {
        let offer = merge(&asked, &views);
        prop_assert_eq!(&offer.revision, &merge(&asked, &views).revision);
        prop_assert_eq!(offer.pending, views.iter().any(|v| v.pending));
        let settled = ShowOffer { pending: !offer.pending, ..offer.clone() };
        prop_assert_eq!(revision(&settled), offer.revision);
    }
}

fn survey() -> impl Strategy<Value = crate::sources::Survey> {
    (
        proptest::option::of(0..=TOP),
        proptest::collection::vec("[0-9]{1,2}\\.5", 0..3),
    )
        .prop_map(|(reach, extras)| crate::sources::Survey {
            reach,
            extras,
            versions: Vec::new(),
        })
}

fn refusal() -> impl Strategy<Value = crate::sources::SourceError> {
    use crate::sources::SourceError;
    prop_oneof![
        Just(SourceError::NotCarried),
        Just(SourceError::NothingNamed),
        Just(SourceError::NoSuchEpisode),
        Just(SourceError::Inconclusive),
        Just(SourceError::Unreachable(crate::error::AniError::Network)),
    ]
}

proptest! {
    /// A survey is read as the show carried with exactly what the
    /// survey says, and a failure as a denial only when the failure
    /// itself denies the show. Nothing else is read as anything.
    #[test]
    fn what_a_source_answered_is_read_for_what_it_says(survey in survey(), refusal in refusal()) {
        let carried = Facts::of(&Ok(survey.clone()));
        prop_assert_eq!(
            carried,
            Facts::Carried(Holdings {
                reach: survey.reach,
                absent: Vec::new(),
                extras: survey.extras,
                versions: Vec::new(),
            })
        );
        let denies = refusal.denies_the_show();
        let read = Facts::of(&Err(refusal));
        prop_assert_eq!(read.denies(), denies);
        prop_assert_eq!(read == Facts::Unknown, !denies);
    }

    /// How far the sources reach together, and whether anything
    /// plays, are each the best of the sources that can be asked
    /// taken one at a time: the order they come in decides nothing,
    /// and a source that cannot be asked adds nothing.
    #[test]
    fn the_sources_reach_together_as_far_as_the_best_that_can_be_asked(views in views()) {
        let each = |view: &SourceView| std::slice::from_ref(view).to_vec();
        let best = views.iter().filter_map(|v| reach_together(&each(v))).max();
        prop_assert_eq!(reach_together(&views), best);
        let any = views.iter().any(|v| anything_playable(&each(v)));
        prop_assert_eq!(anything_playable(&views), any);

        let mut turned = views.clone();
        turned.reverse();
        prop_assert_eq!(reach_together(&turned), reach_together(&views));
        prop_assert_eq!(anything_playable(&turned), anything_playable(&views));

        for view in &views {
            let alone = each(view);
            if view.standing != Standing::Usable {
                prop_assert_eq!(reach_together(&alone), None);
                prop_assert!(!anything_playable(&alone));
            }
            // One source reaches as far as it says it holds, when it
            // can be asked and holds anything.
            if let (Standing::Usable, Facts::Carried(held)) = (view.standing, &view.facts) {
                let holds = held.reach != Some(0) || !held.extras.is_empty();
                prop_assert_eq!(anything_playable(&alone), holds);
                prop_assert_eq!(reach_together(&alone), held.reach.filter(|_| holds));
            }
        }
        // A reach read at all means something plays.
        prop_assert!(reach_together(&views).is_none() || anything_playable(&views));
    }
}
