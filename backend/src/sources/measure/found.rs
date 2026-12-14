//! What each answer of the re-measure comes to, show by show. Pure.

use crate::offer::length_check::Second;
use crate::scraper::audio_track::Declared;
use crate::sources::dub::kept::Kept;
use crate::sources::dub::{Examined, Judged};

/// What the dub check found of a source's dub of episode 1.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Dub {
    /// The source has no dub page at the address.
    NoPage,
    /// The source did not answer.
    Unread,
    /// The file is the source's own sub, served as a dub.
    Fake,
    /// The master declares tracks, every one of them Japanese.
    DeclaresNone,
    /// The master declares a track a dub play starts on.
    DeclaresDub,
    /// The master declares tracks, none known to be in a language
    /// other than Japanese and not every one of them Japanese: the
    /// check plays it, and nothing settles it on any run.
    Unclear,
    /// The file says nothing of its audio, and the comparison with the
    /// source's sub found its audio is not the sub's.
    Real,
    /// The check could not finish.
    Unsettled,
}

/// What the length check found of one file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Length {
    /// The source has no file at the address.
    NoFile,
    /// The file, or its length, could not be read.
    NotRead,
    /// Kitsu gives the episode no length: nothing to hold it to.
    NoKitsuLength,
    /// Near Kitsu's length.
    Near,
    /// Far, and the other source's file is the same length.
    FarConfirmed,
    /// Far, and the other source's file is near Kitsu's length: this
    /// one is the wrong file.
    FarLost,
    /// Far, and the other source's file settles nothing.
    FarAlone,
}

/// What became of one show of the positive control.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Control {
    /// The dub check caught the fake again.
    Caught,
    /// The control source has no dub page for it any more.
    Removed,
    /// Its master now declares its tracks, a language for them or
    /// not: the comparison does not decide it.
    Declares,
    /// The dub is real now, and the check, run on the source's sub
    /// against itself, convicts it: the check works and the file was
    /// replaced.
    Fixed,
    /// The dub passed, and so did the sub against itself: the check no
    /// longer convicts even a copy.
    Broke,
    /// The dub passed, and the sub against itself settled nothing.
    Undecided,
    /// The control source did not answer, or the check could not
    /// finish.
    NotRun,
}

/// What the re-measure found of one show.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Measured {
    /// The show's MyAnimeList number.
    pub mal: u32,
    /// The show's title, as the list gives it.
    pub title: String,
    /// Whether Kitsu answered for the show.
    pub kitsu_read: bool,
    /// The subject's sub of episode 1, against Kitsu's length.
    pub sub_length: Length,
    /// The subject's dub of episode 1, against Kitsu's length.
    pub dub_length: Length,
    /// The subject's dub of episode 1, judged.
    pub dub: Dub,
    /// The control source's dub, for a show of the positive control.
    pub control: Option<Control>,
}

impl Measured {
    /// The show when Kitsu could not be read for it: nothing else is
    /// asked.
    #[must_use]
    pub fn unread(mal: u32, title: &str, control: bool) -> Self {
        Self {
            mal,
            title: title.to_string(),
            kitsu_read: false,
            sub_length: Length::NotRead,
            dub_length: Length::NotRead,
            dub: Dub::Unread,
            control: control.then_some(Control::NotRun),
        }
    }

    /// Whether everything asked of the subject for the show was
    /// answered: Kitsu, both lengths, and the dub check. A dub whose
    /// master is [`Dub::Unclear`] is answered: asking again would find
    /// the same.
    #[must_use]
    pub const fn complete(&self) -> bool {
        self.kitsu_read
            && self.sub_length.read()
            && self.dub_length.read()
            && !matches!(self.dub, Dub::Unread | Dub::Unsettled)
    }
}

impl Length {
    /// Whether the file's answer was had: anything but
    /// [`Self::NotRead`].
    #[must_use]
    pub const fn read(self) -> bool {
        !matches!(self, Self::NotRead)
    }

    /// Whether the file was held to Kitsu's length.
    #[must_use]
    pub const fn compared(self) -> bool {
        matches!(
            self,
            Self::Near | Self::FarConfirmed | Self::FarLost | Self::FarAlone
        )
    }
}

impl Dub {
    /// Whether the source answered a dub page whose file the check
    /// settled, by its master's declaration or by the comparison.
    #[must_use]
    pub const fn page(self) -> bool {
        matches!(
            self,
            Self::Fake | Self::DeclaresNone | Self::DeclaresDub | Self::Real
        )
    }
}

/// What an examination of a dub file, and the verdict it kept of the
/// file, come to. A file that plays is [`Dub::Real`] only when its
/// master said nothing of its audio and the comparison kept it as a
/// dub; one that plays for any other reason settled nothing.
#[must_use]
pub fn dub(examined: &Examined, kept: Option<Kept>) -> Dub {
    match (examined.judgment.judged, examined.declared, kept) {
        (Judged::NotADub { sub_served: true }, ..) => Dub::Fake,
        (Judged::NotADub { sub_served: false }, ..) => Dub::DeclaresNone,
        (Judged::Plays, Some(Declared::Yes), _) => Dub::DeclaresDub,
        (Judged::Plays, Some(Declared::Silent), Some(Kept::Real)) => Dub::Real,
        (Judged::Plays, Some(Declared::Unclear), _) => Dub::Unclear,
        (Judged::Plays, ..) => Dub::Unsettled,
    }
}

/// What one show of the positive control comes to, from what the check
/// found of the control source's dub and, when that was real, of the
/// source's sub judged against itself (`itself`).
///
/// The sub against itself is the case the check exists for, built on
/// today's files: the same file on both sides. Convicting it shows the
/// check still works on what the source serves, so a dub it passed was
/// replaced; passing it shows the check broke.
#[must_use]
pub const fn control(dub: Dub, itself: Option<Dub>) -> Control {
    match (dub, itself) {
        (Dub::Fake, _) => Control::Caught,
        (Dub::NoPage, _) => Control::Removed,
        (Dub::DeclaresDub | Dub::DeclaresNone | Dub::Unclear, _) => Control::Declares,
        (Dub::Real, Some(Dub::Fake)) => Control::Fixed,
        (Dub::Real, Some(Dub::Real)) => Control::Broke,
        (Dub::Real, _) => Control::Undecided,
        (Dub::Unread | Dub::Unsettled, _) => Control::NotRun,
    }
}

/// The length of a file of `mine` seconds against Kitsu's `kitsu`
/// minutes, when that settles it: `None` for a file far from Kitsu's
/// length, which the other source's file has to settle ([`after`]).
#[must_use]
pub fn settled(kitsu: Option<u32>, mine: Option<f64>) -> Option<Length> {
    let Some(kitsu) = kitsu else {
        return Some(Length::NoKitsuLength);
    };
    let Some(mine) = mine else {
        return Some(Length::NotRead);
    };
    (!crate::offer::length_check::far(mine, kitsu)).then_some(Length::Near)
}

/// The length of a far file, once the other source's file said
/// `second` of it ([`crate::offer::length_check::second`]).
#[must_use]
pub const fn after(second: Second) -> Length {
    match second {
        Second::Confirms => Length::FarConfirmed,
        Second::Replaces => Length::FarLost,
        Second::SaysNothing => Length::FarAlone,
    }
}

#[cfg(test)]
#[path = "found_test.rs"]
mod tests;
