//! The year a show began, read off Kitsu's start date.

use super::*;

#[test]
fn a_date_gives_the_year_it_opens_with() {
    assert_eq!(year("1998-04-03"), Some(1998));
    assert_eq!(year("2026-12-07"), Some(2026));
    // A year alone is still a year, as the pages read it.
    assert_eq!(year("1979"), Some(1979));
}

#[test]
fn a_date_that_opens_with_no_year_gives_none() {
    for start in [
        "",
        "199",
        "abcd-01-01",
        "-998-04-03",
        "19a8-04-03",
        " 1998",
        "+199-01-01",
    ] {
        assert_eq!(year(start), None, "{start:?}");
    }
    // Year zero is no year a show began in.
    assert_eq!(year("0000-01-01"), None);
}
