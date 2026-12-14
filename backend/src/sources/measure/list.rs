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
    let mut shows: Vec<Show> = Vec::new();
    for (at, line) in text.lines().enumerate() {
        if line.trim().is_empty() || line.starts_with('#') {
            continue;
        }
        let show = row(line).map_err(|why| format!("line {}: {why}", at + 1))?;
        if shows.iter().any(|listed| listed.mal == show.mal) {
            return Err(format!(
                "line {}: MyAnimeList {} is listed twice",
                at + 1,
                show.mal
            ));
        }
        shows.push(show);
    }
    if !shows.iter().any(|show| show.control) {
        return Err("the list names no control show".into());
    }
    Ok(shows)
}

/// The show one line of the list names.
fn row(line: &str) -> Result<Show, String> {
    let fields: Vec<&str> = line.split('\t').collect();
    let [mal, role, title, why] = fields[..] else {
        return Err(format!("{} fields, not four", fields.len()));
    };
    let number = mal
        .parse::<u32>()
        .ok()
        .filter(|n| *n > 0 && mal.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(|| format!("\"{mal}\" is not a MyAnimeList number"))?;
    let control = match role {
        "control" => true,
        "-" => false,
        other => return Err(format!("the role is \"{other}\", neither control nor -")),
    };
    if title.trim().is_empty() || why.trim().is_empty() {
        return Err("a show needs a title and a reason".into());
    }
    Ok(Show {
        mal: number,
        control,
        title: title.to_string(),
        why: why.to_string(),
    })
}

#[cfg(test)]
#[path = "list_test.rs"]
mod tests;
