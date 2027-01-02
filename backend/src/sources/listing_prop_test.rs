//! Property coverage for the reading of the released check's answer
//! as one source's word.

use proptest::prelude::*;

use super::*;
use crate::commands::availability::{AvailabilityResponse, UnsettledReason};
use crate::sources::RequestClass;

fn provider() -> impl Strategy<Value = Option<ProviderId>> {
    prop_oneof![
        Just(None),
        Just(Some(ProviderId::TestA)),
        Just(Some(ProviderId::TestB)),
    ]
}

fn unsettled() -> impl Strategy<Value = Option<UnsettledReason>> {
    prop_oneof![
        4 => Just(None),
        1 => Just(Some(UnsettledReason::Refused)),
        1 => Just(Some(UnsettledReason::Unanswered)),
        1 => Just(Some(UnsettledReason::PastAffinity)),
        1 => Just(Some(UnsettledReason::Superseded)),
    ]
}

fn answer() -> impl Strategy<Value = AvailabilityResponse> {
    (
        any::<bool>(),
        proptest::option::of(0u32..2000),
        proptest::collection::vec("[0-9]{1,4}\\.5", 0..3),
        any::<bool>(),
        unsettled(),
        provider(),
    )
        .prop_map(
            |(available, episode_count, extra_episodes, approximate, unsettled, provider)| {
                AvailabilityResponse {
                    available,
                    episode_count,
                    extra_episodes,
                    episode_count_approximate: approximate,
                    gate_refused: false,
                    unsettled,
                    provider,
                    versions: Vec::new(),
                }
            },
        )
}

proptest! {
    /// A survey is read only off a settled "yes" that is this
    /// provider's word, and carries that answer's own count and
    /// extras, the count unless it was never read off the listing.
    #[test]
    fn a_survey_is_only_ever_this_providers_settled_yes(answer in answer()) {
        let mine = ProviderId::TestA;
        let said = read(&answer, mine);
        let yes = answer.unsettled.is_none() && answer.provider == Some(mine) && answer.available;
        prop_assert_eq!(said.is_ok(), yes);
        if let Ok(survey) = &said {
            prop_assert_eq!(&survey.extras, &answer.extra_episodes);
            if answer.episode_count_approximate {
                prop_assert_eq!(survey.reach, None);
            } else {
                prop_assert_eq!(survey.reach, answer.episode_count);
            }
        }
    }

    /// The show is denied only by a settled answer: a "no" that is
    /// this provider's word, or a refusal by name. No other answer
    /// says anything of the show, and none speaks to the source's
    /// health, since each is an answer.
    #[test]
    fn a_denial_is_a_settled_no_or_a_refusal_by_name(answer in answer()) {
        let mine = ProviderId::TestA;
        let Err(failed) = read(&answer, mine) else { return Ok(()); };
        prop_assert!(!failed.feeds_health());
        let refused = answer.unsettled == Some(UnsettledReason::Refused);
        let no = answer.unsettled.is_none() && answer.provider == Some(mine) && !answer.available;
        prop_assert_eq!(failed.denies_the_show(), refused || no);
        prop_assert_eq!(matches!(failed, SourceError::NothingNamed), refused);
    }
}

fn class() -> impl Strategy<Value = RequestClass> {
    prop_oneof![
        Just(RequestClass::ViewerPlay),
        Just(RequestClass::Preparing),
        Just(RequestClass::ShowPage),
        Just(RequestClass::CardCheck),
        Just(RequestClass::Recheck),
        Just(RequestClass::QuietRecheck),
    ]
}

fn ceiling() -> impl Strategy<Value = Ceiling> {
    prop_oneof![
        Just(Ceiling::Unknown),
        (1u32..2000).prop_map(Ceiling::Count),
        (1u32..2000).prop_map(Ceiling::Hint),
    ]
}

fn shown() -> impl Strategy<Value = ShowQuery> {
    (
        prop_oneof![Just(String::new()), "[0-9]{1,6}"],
        "[A-Za-z ]{1,20}",
        proptest::collection::vec("[A-Za-z ]{1,12}", 0..3),
        proptest::option::of(1u32..2000),
        proptest::option::of(1960u32..2030),
        proptest::option::of(prop_oneof![Just("TV"), Just("movie"), Just("OVA")]),
        proptest::option::of(prop_oneof![
            Just("finished"),
            Just("current"),
            Just("upcoming"),
            Just("unreleased"),
            Just("tba"),
        ]),
    )
        .prop_map(
            |(kitsu_id, title, aliases, episode_count, year, subtype, status)| ShowQuery {
                kitsu_id,
                title,
                aliases,
                mal_id: None,
                episode_count,
                year,
                subtype: subtype.map(str::to_string),
                status: status.map(str::to_string),
                filing: crate::sources::Filing::Unread,
                episodes: Vec::new(),
            },
        )
}

fn failed() -> impl Strategy<Value = crate::commands::play_native_resolve::NativeError> {
    use crate::error::AniError;
    (
        prop_oneof![
            Just(AniError::NoResults),
            Just(AniError::EpisodeUnavailable),
            Just(AniError::Network),
            Just(AniError::Timeout),
            prop_oneof![Just(403u16), Just(429), 500u16..600, 400u16..500]
                .prop_map(|status| AniError::Upstream { status }),
            Just(AniError::TransferTimeout),
            Just(AniError::StreamServerFailed {
                stage: "servers",
                host: None
            }),
            Just(AniError::DnsFailed {
                host: "a.host".to_string()
            }),
            Just(AniError::RateLimited {
                retry_after_secs: None,
                refused_by: None
            }),
            Just(AniError::ParseFailed {
                detail: "not the list".to_string()
            }),
            Just(AniError::GateRefused),
            Just(AniError::Cache),
            Just(AniError::Io),
            Just(AniError::Config),
            Just(AniError::Metadata),
            Just(AniError::InvalidKitsuId),
        ],
        any::<bool>(),
        any::<bool>(),
    )
        .prop_map(|(error, clean_miss, refused_by_name)| {
            crate::commands::play_native_resolve::NativeError {
                error,
                clean_miss,
                failed_at: None,
                refused_by_name,
            }
        })
}

proptest! {
    /// The question put to the released check is the show's own,
    /// field for field. Only a card's check and a play the app prepares
    /// are paced in the background, only a check again, a viewer's or
    /// the quiet one, passes the kept row by, and a show that names no
    /// Kitsu entry is asked as one the check keeps nothing for.
    #[test]
    fn the_question_put_to_the_check_is_the_shows_own(
        show in shown(),
        class in class(),
        dub in any::<bool>(),
        ceiling in ceiling(),
    ) {
        let audio = if dub { Audio::Dub } else { Audio::Sub };
        let cx = Cx { class, site: crate::sources::SiteAccess::Open };
        let asked = question(&cx, &show, audio, ceiling);
        prop_assert_eq!(&asked.title, &show.title);
        prop_assert_eq!(&asked.alt_titles, &show.aliases);
        prop_assert_eq!(asked.mode.as_str(), audio.mode());
        prop_assert_eq!(asked.episode_count, show.episode_count);
        prop_assert_eq!(asked.year, show.year);
        prop_assert_eq!(&asked.subtype, &show.subtype);
        prop_assert_eq!(asked.background, class.paced());
        prop_assert_eq!(
            asked.bypass_cache,
            matches!(class, RequestClass::Recheck | RequestClass::QuietRecheck)
        );
        prop_assert_eq!(asked.kitsu_id.is_none(), show.kitsu_id.is_empty());
        prop_assert!(asked.kitsu_id.is_none() || asked.kitsu_id.as_deref() == Some(show.kitsu_id.as_str()));
        // Kitsu's word on the show stands whenever it came with one.
        if show.status.is_some() {
            prop_assert_eq!(&asked.status, &show.status);
        } else {
            let by_ceiling = match ceiling {
                Ceiling::Count(_) => Some("finished"),
                Ceiling::Hint(_) => Some("current"),
                Ceiling::Unknown => None,
            };
            prop_assert_eq!(asked.status.as_deref(), by_ceiling);
        }
    }

    /// A failed resolve denies the show only on a refusal by name or
    /// a clean miss, counts against the source's health only when its
    /// site was heard failing, and a refusal by name outranks every
    /// other reading of the same failure.
    #[test]
    fn a_failed_resolve_denies_and_blames_only_on_the_sites_own_word(failed in failed()) {
        use crate::error::AniError;
        let (error, clean_miss, refused) = (failed.error.clone(), failed.clean_miss, failed.refused_by_name);
        let read = failure(failed);
        if refused {
            prop_assert!(matches!(read, SourceError::NothingNamed));
        }
        let denies = refused || (matches!(error, AniError::NoResults) && clean_miss);
        prop_assert_eq!(read.denies_the_show(), denies);
        // An error status is the site's failure when it refuses the
        // client (403, 429, any 5xx), and its answer otherwise.
        let refusing =
            matches!(error, AniError::Upstream { status } if status == 403 || status == 429 || status >= 500);
        let site_failed = refusing
            || matches!(
                error,
                AniError::Network
                    | AniError::Timeout
                    | AniError::DnsFailed { .. }
                    | AniError::RateLimited { .. }
                    | AniError::ParseFailed { .. }
                    | AniError::StreamServerFailed { .. }
            );
        prop_assert_eq!(read.feeds_health(), site_failed && !refused);
    }
}

proptest! {
    /// The app's language from the ask, the configured one when the ask
    /// names none; the remembered choice as it came, `off` aside.
    #[test]
    fn a_listings_wanted_language_is_the_asks_else_the_configured(
        remembered in prop::option::of("(en|pt-BR|off|ja)"),
        locale in "(en|ru|es-419|)",
        configured in "(en|fr|)",
    ) {
        let captions = crate::sources::Captions { remembered: remembered.clone(), locale: locale.clone() };
        let read = wanted(&captions, &configured);
        prop_assert_eq!(read.locale, if locale.is_empty() { configured.as_str() } else { locale.as_str() });
        prop_assert_eq!(read.remembered, remembered.as_deref().filter(|c| *c != "off"));
    }
}

proptest! {
    /// A row past a count of the show no reading reached is served as
    /// unverified: an appended extra or a whole episode, unknown which.
    #[test]
    fn a_row_past_a_count_no_reading_reached_is_served_unverified(
        unread_past in proptest::option::of(0u32..50),
        slot in 0u32..60,
    ) {
        let native = crate::commands::play_native_resolve::NativeResolved {
            slug: "show-1".into(),
            title: "Show 1".into(),
            master_url: "https://cdn.invalid/master.m3u8".into(),
            episode_cap: None,
            numbering_offset: 0,
            extra_tags: Vec::new(),
            resolved_slot: slot,
            resolved_tag: None,
            referer: None,
            subtitles: Vec::new(),
            provider: ProviderId::TestA,
            versions: Vec::new(),
            version: None,
            former_tags: Vec::new(),
            other_copies: Vec::new(),
            listing: Vec::new(),
            unread_past,
            heard: None,
            read_from: Default::default(),
            separate_audio: false,
        };
        let filed = super::answer::listed_row(&native, &slot.to_string());
        prop_assert_eq!(filed.unverified, unread_past.is_some_and(|count| slot > count));
        prop_assert_eq!(filed.episode, slot.to_string());
    }
}

fn site_error() -> impl Strategy<Value = crate::error::AniError> {
    use crate::error::AniError;
    prop_oneof![
        Just(AniError::Network),
        Just(AniError::Timeout),
        Just(AniError::GateRefused),
        Just(AniError::NoResults),
        (400u16..600).prop_map(|status| AniError::Upstream { status }),
        Just(AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None,
        }),
    ]
}

/// What a survey can come to: the released check's answer read as the
/// source's word, or its failure.
fn survey_said() -> impl Strategy<Value = Result<Survey, SourceError>> {
    prop_oneof![
        answer().prop_map(|answer| read(&answer, ProviderId::TestA)),
        site_error().prop_map(|error| Err(unanswered(error))),
    ]
}

proptest! {
    /// A survey's answer tells the source's health what a play's
    /// would: an answer that settles nothing says nothing, a failure
    /// of the site's is read as a play's whether or not anything was
    /// heard, and any other answer is the site's only when it was
    /// heard.
    #[test]
    fn a_survey_tells_the_sources_health_what_a_play_would(
        said in survey_said(),
        class in class(),
        heard in any::<bool>(),
    ) {
        let cx = Cx { class, site: crate::sources::SiteAccess::Open };
        let told = answer::surveyed(&cx, &said, heard);
        match &said {
            Err(SourceError::Inconclusive) => prop_assert_eq!(told, None),
            Err(failed @ SourceError::Unreachable(_)) => {
                prop_assert_eq!(told, answer::told(&cx, failed));
            }
            _ => prop_assert_eq!(told, heard.then_some(None)),
        }
    }
}

proptest! {
    /// What is left after the memory's time is the budget less that
    /// time, never more: the whole ask ends within its budget, and the
    /// first answer is due no later than the whole.
    #[test]
    fn what_is_left_for_the_site_is_the_budget_less_the_memorys_time(
        total in 0u64..120_000,
        first in proptest::option::of(0u64..120_000),
        spent in 0u64..200_000,
    ) {
        use std::time::Duration;
        let ask = crate::sources::EpisodeAsk {
            episode: "1".to_string(),
            audio: crate::sources::Audio::Sub,
            quality: "best".to_string(),
            version: None,
            captions: crate::sources::Captions::default(),
            budget: crate::sources::Budget {
                first_answer: first.map(Duration::from_millis),
                total: Duration::from_millis(total),
            },
        };
        let left = own::left_after(&ask, Duration::from_millis(spent));
        prop_assert_eq!(left.budget.total, Duration::from_millis(total.saturating_sub(spent)));
        prop_assert!(left.budget.total + Duration::from_millis(spent.min(total)) == ask.budget.total);
        prop_assert_eq!(left.budget.first_answer.is_some(), first.is_some());
        if let Some(first_left) = left.budget.first_answer {
            prop_assert!(first_left <= left.budget.total);
            prop_assert!(first_left <= ask.budget.first_answer.expect("given"));
        }
        prop_assert_eq!(left.episode, ask.episode);
    }
}

proptest! {
    /// Asked within what the memory left, the site's running out of
    /// time says nothing; every other failure, and any failure with
    /// the whole budget, is read as a play's.
    #[test]
    fn running_out_of_what_the_memory_left_says_nothing(
        error in site_error(),
        class in class(),
        shortened in any::<bool>(),
    ) {
        let cx = Cx { class, site: crate::sources::SiteAccess::Open };
        let failed = SourceError::Unreachable(error);
        let timed_out = matches!(failed, SourceError::Unreachable(crate::error::AniError::Timeout));
        let told = answer::told_after(&cx, &failed, shortened);
        if shortened && timed_out {
            prop_assert_eq!(told, None);
        } else {
            prop_assert_eq!(told, answer::told(&cx, &failed));
        }
        prop_assert_eq!(answer::told_after(&cx, &failed, false), answer::told(&cx, &failed));
    }
}

proptest! {
    /// The memory costs the site its answer only when it took a second
    /// or more and the site then ran out all of what was left: a site
    /// failing before then, or after a memory that took less, fails by
    /// itself.
    #[test]
    fn the_memory_costs_the_site_only_a_budget_it_ran_out(
        spent in 0u64..30_000,
        walked in 0u64..30_000,
        left in 0u64..30_000,
    ) {
        use std::time::Duration;
        let cost = own::memory_cost_the_site(
            Duration::from_millis(spent),
            Duration::from_millis(walked),
            Duration::from_millis(left),
        );
        prop_assert_eq!(cost, spent >= 1_000 && walked >= left);
        if walked < left {
            prop_assert!(!cost, "failed before its budget ran out");
        }
    }
}
