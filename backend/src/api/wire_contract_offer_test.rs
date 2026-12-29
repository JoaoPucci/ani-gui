//! The offer's share of the wire contract (`crate::offer`): what the
//! check answers in the video sources' mode and the names its answer
//! carries; and the two reads a page makes beside the check in
//! either mode, where its viewer goes and what is known of the other
//! audio; and what the dub self-check of a play tells its page.
//! Split from `wire_contract_test.rs` like the
//! routes are from `api/mod.rs`. The check's question is the released
//! one (`AvailabilityArgs`), held by its own entry in the main file.

use serde_json::{json, Map, Value};

use super::{request, response, some};
use crate::commands::play_sources_dub_check::{DubCheck, DubCheckState};
use crate::offer::joined::Joined;
use crate::offer::merge::{OfferedVersion, Reason, ShowOffer, Unsettled, Withheld};
use crate::offer::resume::{OtherAudio, Span};
use crate::offer::steps::{self, OtherAudioAsk, Resume as StepsResume, Step, Steps};
use crate::offer::steps_joined::{ShowAnswers, ShowAsk, ShowAsks, ShowSteps};
use crate::sources::registry::guess::{GuessSettle, GuessSettleAsk, SettleState};

/// A guessed card's settle: still reading, with its ticket, or not.
pub(super) fn guess_settle(full: bool) -> GuessSettle {
    GuessSettle {
        state: SettleState::Settling,
        ticket: some(full, 41),
    }
}

fn version(full: bool) -> OfferedVersion {
    OfferedVersion {
        kind: "uncut".into(),
        show_key: "a-show-uncut-18".into(),
        has_mode: some(full, true),
    }
}

const SPAN: Span = Span { from: 14, to: 15 };

const WITHHELD: Withheld = Withheld {
    from: 16,
    to: 24,
    reason: Reason::NotHostedYet,
};

fn other_audio(full: bool) -> OtherAudio {
    OtherAudio {
        show: some(full, true),
        episode: some(full, false),
    }
}

fn offer(full: bool) -> ShowOffer {
    let list = |v| if full { vec![v] } else { Vec::new() };
    ShowOffer {
        available: full,
        episode_count: some(full, 12),
        extra_episodes: if full {
            vec!["11.5".to_string()]
        } else {
            Vec::new()
        },
        unsettled: some(full, Unsettled::Unanswered),
        versions: if full {
            vec![version(true)]
        } else {
            Vec::new()
        },
        known_upto: some(full, 24),
        also_playable: list(SPAN),
        withheld: if full { vec![WITHHELD] } else { Vec::new() },
        joined: if full { vec![JOINED] } else { Vec::new() },
        pending: full,
        revision: "9f3c1a0d5b7e2468".into(),
    }
}

const JOINED: Joined = Joined {
    first: 1,
    last: 2,
    secs: 2_868,
};

const DUB_CHECK: DubCheck = DubCheck {
    state: DubCheckState::Caught,
};

const STEP: Step = Step {
    episode: 13.0,
    open: false,
};

fn steps_around() -> steps::Around {
    steps::Around {
        previous: Step {
            episode: 11.5,
            open: true,
        },
        next: STEP,
    }
}

fn steps_of(full: bool) -> ShowSteps {
    ShowSteps {
        steps: Steps {
            resume: StepsResume { episode: 12.5 },
            around: some(full, steps_around()),
            download: Span { from: 1, to: 12 },
        },
        resume_at: some(full, 1_440),
        recheck_in: some(full, 60),
        next_held: full,
    }
}

fn answers(full: bool) -> ShowAnswers {
    ShowAnswers {
        steps: if full {
            vec![steps_of(true)]
        } else {
            Vec::new()
        },
    }
}

pub(super) fn responses(out: &mut Map<String, Value>) {
    let mut put = |name: &str, v: Value| {
        out.insert(name.to_owned(), v);
    };
    put("StepsAnswers", response(&answers(true), &answers(false)));
    put("Steps", response(&steps_of(true), &steps_of(false)));
    put(
        "StepsResume",
        response(&steps_of(true).steps.resume, &steps_of(false).steps.resume),
    );
    put("StepsAround", response(&steps_around(), &steps_around()));
    put("Step", response(&STEP, &STEP));
    put(
        "OtherAudio",
        response(&other_audio(true), &other_audio(false)),
    );
    put("ShowOffer", response(&offer(true), &offer(false)));
    put("OfferVersion", response(&version(true), &version(false)));
    put("OfferSpan", response(&SPAN, &SPAN));
    put("OfferWithheld", response(&WITHHELD, &WITHHELD));
    put("OfferJoined", response(&JOINED, &JOINED));
    put("DubCheck", response(&DUB_CHECK, &DUB_CHECK));
    put(
        "GuessSettle",
        response(&guess_settle(true), &guess_settle(false)),
    );
}

pub(super) fn requests(out: &mut Map<String, Value>) {
    out.insert(
        "StepsAsks".into(),
        request::<ShowAsks>(&json!({ "asks": [] })),
    );
    out.insert("StepsAsk".into(), request::<ShowAsk>(&json!({})));
    out.insert(
        "OtherAudioAsk".into(),
        request::<OtherAudioAsk>(&json!({ "kitsu_id": "46474", "mode": "sub" })),
    );
    out.insert(
        "GuessSettleAsk".into(),
        request::<GuessSettleAsk>(&json!({
            "guess_row": "row:frieren-18542", "kitsu_id": "46474"
        })),
    );
}

pub(super) fn enums(out: &mut Map<String, Value>) {
    out.insert(
        "OfferWithheldReason".into(),
        super::names(&units!(Reason: NotHostedYet, SourceUnreachable)),
    );
    out.insert(
        "OfferUnsettled".into(),
        super::names(&units!(Unsettled: Refused, Unanswered, Unreachable)),
    );
    out.insert(
        "DubCheckState".into(),
        super::names(&units!(DubCheckState: Checking, Clean, Caught)),
    );
    out.insert(
        "GuessSettleState".into(),
        super::names(&units!(SettleState: Settling, Settled, Ask)),
    );
}
