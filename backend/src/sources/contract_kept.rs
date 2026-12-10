//! What a source can play of a show from what it remembers, with no
//! request to its site.

use super::Version;

/// What a source that cannot be asked now can still play of a show,
/// from what it remembers: the extras and the copies. Empty for a
/// source that remembers nothing it can play without its site.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct KeptPlayable {
    /// The labels of the extras it can play, numbered as the show is.
    pub extras: Vec<String>,
    /// The show's copies, when it can play one other than the
    /// numbered one: every copy it lists, as a survey names them.
    pub versions: Vec<Version>,
}
