//! The fixed list of shows the re-measure reads, as the example's
//! `shows.tsv` writes it: one show a line, four fields separated by
//! tabs. Blank lines and lines starting with `#` are comments.
//!
//! 1. the show's MyAnimeList number, the address both sources asked
//!    by number take;
//! 2. `control` for a show whose dub the control source is read for
//!    as well, `-` otherwise;
//! 3. the show's title, for the report;
//! 4. why the show is on the list.

/// One show of the list.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Show {
    /// The show's MyAnimeList number.
    pub mal: u32,
    /// Whether the control source's dub of it is read too.
    pub control: bool,
    /// The show's title.
    pub title: String,
    /// Why it is on the list.
    pub why: String,
}

/// The shows `text` lists, in its order.
///
/// # Errors
/// What is wrong with the list, naming the line: a line without four
/// fields, a number that is no MyAnimeList number, a role that is
/// neither `control` nor `-`, an empty title or reason, a show listed
/// twice; and a list with no control show, an empty one included.
pub fn parse(text: &str) -> Result<Vec<Show>, String> {
    todo!()
}

/// The show one line of the list names.
fn row(line: &str) -> Result<Show, String> {
    todo!()
}

#[cfg(test)]
#[path = "list_test.rs"]
mod tests;
