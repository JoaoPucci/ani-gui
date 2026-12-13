//! The list of shows: the committed one, and what a list may not be.

use proptest::prelude::*;

use super::*;

const COMMITTED: &str = include_str!("../../../examples/measure_trusts/shows.tsv");

#[test]
fn the_committed_list_is_twenty_shows_six_of_them_controls() {
    let shows = parse(COMMITTED).expect("the committed list parses");
    assert_eq!(shows.len(), 20);
    assert_eq!(shows.iter().filter(|show| show.control).count(), 6);
}

#[test]
fn a_line_is_a_number_a_role_a_title_and_a_reason() {
    let shows = parse("# a comment\n\n14719\tcontrol\tJoJo\tits fake\n1\t-\tBebop\ttwo tracks\n")
        .expect("parses");
    assert_eq!(
        shows,
        vec![
            Show {
                mal: 14719,
                control: true,
                title: "JoJo".into(),
                why: "its fake".into(),
            },
            Show {
                mal: 1,
                control: false,
                title: "Bebop".into(),
                why: "two tracks".into(),
            },
        ]
    );
}

#[test]
fn each_fault_names_its_line() {
    let cases = [
        ("1\tcontrol\tA\n", "line 1: 3 fields, not four"),
        ("1\tcontrol\tA\tb\textra\n", "line 1: 5 fields, not four"),
        (
            "# x\n0\tcontrol\tA\tb\n",
            "line 2: \"0\" is not a MyAnimeList number",
        ),
        (
            "+5\tcontrol\tA\tb\n",
            "line 1: \"+5\" is not a MyAnimeList number",
        ),
        (
            "x\tcontrol\tA\tb\n",
            "line 1: \"x\" is not a MyAnimeList number",
        ),
        (
            "1\tyes\tA\tb\n",
            "line 1: the role is \"yes\", neither control nor -",
        ),
        (
            "1\tcontrol\t \tb\n",
            "line 1: a show needs a title and a reason",
        ),
        (
            "1\tcontrol\tA\t\n",
            "line 1: a show needs a title and a reason",
        ),
        (
            "1\tcontrol\tA\tb\n1\t-\tA\tb\n",
            "line 2: MyAnimeList 1 is listed twice",
        ),
    ];
    for (text, said) in cases {
        assert_eq!(parse(text), Err(said.to_string()), "{text:?}");
    }
}

#[test]
fn a_list_with_no_control_show_is_refused() {
    assert_eq!(
        parse("1\t-\tA\tb\n"),
        Err("the list names no control show".to_string())
    );
    assert_eq!(parse(""), Err("the list names no control show".to_string()));
    assert_eq!(
        parse("# only comments\n\n"),
        Err("the list names no control show".to_string())
    );
}

fn words() -> impl Strategy<Value = String> {
    "[A-Za-z0-9][A-Za-z0-9 ;:'.,()-]{0,30}"
}

proptest! {
    /// A list written in the format reads back as written.
    #[test]
    fn a_written_list_reads_back(
        shows in proptest::collection::vec((1u32..100_000, any::<bool>(), words(), words()), 1..20),
    ) {
        let mut seen = std::collections::HashSet::new();
        let mut expected: Vec<Show> = shows
            .into_iter()
            .filter(|(mal, ..)| seen.insert(*mal))
            .map(|(mal, control, title, why)| Show { mal, control, title, why })
            .collect();
        expected[0].control = true;
        let text: String = expected
            .iter()
            .map(|show| {
                let role = if show.control { "control" } else { "-" };
                format!("{}\t{role}\t{}\t{}\n", show.mal, show.title, show.why)
            })
            .collect();
        prop_assert_eq!(parse(&text), Ok(expected));
    }
}
