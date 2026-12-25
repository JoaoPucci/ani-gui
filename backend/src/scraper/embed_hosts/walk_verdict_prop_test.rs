//! Property coverage for the verdict a walk of an episode's servers
//! ends on: which of two failures is kept, what an unreadable row
//! leaves standing, what a page without the payload says by its host,
//! and which ends are the stream server not serving.

use super::*;
use proptest::prelude::*;

/// The label the walk under test is named by. The verdicts carry
/// whichever label their caller gives them.
const LABEL: &str = "a catalogue";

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

proptest! {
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
        if readable(&embed_url) {
            match verdict {
                Some(AniError::ParseFailed { detail }) => prop_assert!(detail.contains(&host), "{detail}"),
                other => prop_assert!(false, "expected a parse failure, got {other:?}"),
            }
        } else {
            prop_assert!(verdict.is_none(), "{verdict:?}");
        }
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
        let verdict = stream_server_verdict(LABEL, weather, site.clone());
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
}
