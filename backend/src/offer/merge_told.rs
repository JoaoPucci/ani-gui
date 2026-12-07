//! The answer's shape: what the pages are told of a show, field for
//! field as it is written.

use serde::Serialize;

use crate::offer::resume::{Around, Other, OtherAudio, Span};
use crate::sources::Version;

/// Why an episode that exists cannot be played now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// Every source answered, and none holds it.
    NotHostedYet,
    /// What holds it, or may hold it, cannot be asked now.
    SourceUnreachable,
}

/// A run of whole episodes that exist and cannot be played now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Withheld {
    /// The first episode of the run.
    pub from: u32,
    /// The last episode of the run.
    pub to: u32,
    /// Why none of them can be played.
    pub reason: Reason,
}

/// Why an answer that offers nothing is not a verdict. The released
/// answer's words for the same two things.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unsettled {
    /// Every source denied the show, and at least one inferred it
    /// from the names its list holds.
    Refused,
    /// Not known: something did not answer, cannot be asked, or
    /// there was nothing to ask.
    Unanswered,
}

/// One copy of a show, as the pages are told of it: the three
/// fields the released answer lists a version with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OfferedVersion {
    /// The label that tells the copy apart.
    pub kind: String,
    /// What a play names the copy by.
    pub show_key: String,
    /// Whether the copy has the audio asked for, when that was read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_mode: Option<bool>,
}

impl From<&Version> for OfferedVersion {
    fn from(version: &Version) -> Self {
        Self {
            kind: version.label.clone(),
            show_key: version.key.clone(),
            has_mode: version.in_audio,
        }
    }
}

/// The episode Continue plays, and whether it can be played now.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Resume {
    /// The episode the viewer's history leads to. Never moved to
    /// another because this one cannot be played.
    pub episode: f64,
    /// Why it cannot be played now, when it is known not to be.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub withheld: Option<Reason>,
}

/// What of a show can be played, and how far: the answer of the
/// check in the video sources' mode.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShowOffer {
    /// Whether anything of the show can be played now.
    pub available: bool,
    /// The last episode of the unbroken run from episode 1 that can
    /// be played now: zero when episode 1 cannot. `None` when
    /// nothing can be played, or no source read how far it goes.
    pub episode_count: Option<u32>,
    /// The labels of the extras that can be played now, in the order
    /// of their numbers.
    pub extra_episodes: Vec<String>,
    /// Present when the answer offers nothing and is no verdict.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsettled: Option<Unsettled>,
    /// The show's copies, when a source lists it in several.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<OfferedVersion>,
    /// The highest whole episode known to exist: held by any source,
    /// asked or not, or counted by the catalogue. `None` when
    /// neither says.
    pub known_upto: Option<u32>,
    /// Whole episodes that can be played now past the run from 1.
    pub also_playable: Vec<Span>,
    /// Whole episodes that exist and cannot be played now.
    pub withheld: Vec<Withheld>,
    /// The episode Continue plays.
    pub resume: Resume,
    /// The steps around the episode being played, when one is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub around: Option<Around>,
    /// The range a download opens on.
    pub download: Span,
    /// What is known of the other audio.
    pub other_audio: OtherAudio,
    /// Whether a source's reading is still out. The answer is then
    /// read once more when it lands.
    pub pending: bool,
    /// A mark that changes when anything else here but `pending`
    /// does.
    pub revision: String,
}

impl ShowOffer {
    /// What this answer is to the other audio's: whether the show
    /// can be played in this one, and how far. `None` unless it is a
    /// verdict, which a refusal by name is not: that one is asked
    /// again on the next look and never kept.
    #[must_use]
    pub fn as_other(&self) -> Option<Other> {
        match (self.available, self.unsettled) {
            (true, _) => Some(Other {
                available: true,
                count: self.episode_count,
            }),
            (false, None) => Some(Other {
                available: false,
                count: None,
            }),
            (false, Some(_)) => None,
        }
    }
}

/// A mark of `offer` that is the same for the same answer on any
/// launch: 64-bit FNV-1a over the answer as it is written, less its
/// `pending` and the mark itself.
pub(super) fn revision(offer: &ShowOffer) -> String {
    let unmarked = ShowOffer {
        pending: false,
        revision: String::new(),
        ..offer.clone()
    };
    let written = serde_json::to_vec(&unmarked).unwrap_or_default();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in written {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}
