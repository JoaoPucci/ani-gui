//! What a source with a list of its own answers when a play asks it
//! for the viewer's subtitle language ([`super::Source::captioned`]).

use super::Served;

/// The answer to [`super::Source::captioned`].
#[derive(Debug, Clone, PartialEq)]
#[allow(
    clippy::large_enum_variant,
    reason = "one answer per ask, at most one ask per play, moved once into the walk"
)]
pub enum Captioned {
    /// The source cannot say which server rows it has for the episode:
    /// nothing kept, and nothing it could ask. The play asks it the
    /// ordinary way instead.
    Unknown,
    /// No row it could play has a file in the language, rows passed
    /// over left out.
    NoneHas,
    /// The file of the first row in its order that has the language.
    Served(Served),
}

/// Which pages an ask for the viewer's subtitle language leaves out
/// ([`super::Source::captioned`]): `true` for a row's page the play
/// passes over.
pub type Passed = dyn for<'p> Fn(&'p str) -> bool + Send + Sync;
