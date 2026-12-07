//! The default log keeps every line a log call writes under a target
//! it names.
//!
//! A log call that names no target gets its module's path, which the
//! default filter keeps. One that names its own is kept only when the
//! filter says so, and a line under any other target is dropped
//! without a word: the code runs, the line is written, and no log
//! ever shows it.
//!
//! The check here is a constraint on the source's text, decided by the
//! subscriber: every string that directly follows `target:` or
//! `target =` on a line of a file under `backend/src` is put to the
//! default log as the target of an `info` line, and the line has to
//! arrive.
//!
//! It does not parse Rust, so it does not know what that text is, and
//! it holds the one rule wherever such a string stands: in a log call
//! at any level (the level is not read, so the target of a `debug!`
//! line is held to it too, though the default log drops that line
//! whatever its target), in a span or an `#[instrument]` attribute, in
//! a comment, and in code that has nothing to do with logging, such as
//! a variable or a field named `target` that is given a string on that
//! line. Only for an event's target does a failure mean a dropped
//! line. A span's target the filter does not keep costs the span, and
//! with it the context its lines would carry, not the lines; a comment
//! writes no line; and for a variable or a field the name is what
//! tripped the check, and another name passes.
//!
//! What it does not see:
//!
//! - a target that is not a plain string on the same line as its
//!   `target` (a constant, an expression, a raw string, a string on
//!   the next line), and what an escape in one stands for: a string
//!   is read as written, up to its first quote;
//! - the files named `*_test.rs`, which hold no production log call
//!   and where this file's own examples live;
//! - what other crates log, and whether a call is ever reached.

use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use proptest::prelude::*;
use tracing::callsite::{Callsite, Identifier};
use tracing::field::{FieldSet, Value};
use tracing::metadata::Kind;
use tracing::subscriber::Interest;
use tracing::{Event, Level, Metadata};

use super::subscriber;
use crate::default_log::Captured;

/// A log call's place, made at run time so its target can be any
/// string.
struct Probe(OnceLock<Metadata<'static>>);

impl Callsite for Probe {
    fn set_interest(&self, _: Interest) {}
    fn metadata(&self) -> &Metadata<'_> {
        self.0.get().expect("set before it is used")
    }
}

const PROBE_WORDS: &str = "a line under a probed target";

/// Whether an `info` line under `target` reaches what the default log
/// writes.
fn kept(target: &str) -> bool {
    let captured = Captured::default();
    let dispatch = tracing::Dispatch::new(subscriber(crate::DEFAULT_LOG_FILTER, captured.clone()));
    // Leaked: a callsite and its metadata live as long as the program.
    let site: &'static Probe = Box::leak(Box::new(Probe(OnceLock::new())));
    let target: &'static str = Box::leak(target.to_owned().into_boxed_str());
    let meta = site.0.get_or_init(|| {
        Metadata::new(
            "probe",
            target,
            Level::INFO,
            Some(file!()),
            Some(line!()),
            Some(module_path!()),
            FieldSet::new(&["message"], Identifier(site)),
            Kind::EVENT,
        )
    });
    tracing::dispatcher::with_default(&dispatch, || {
        // What a log call does: ask, then write.
        if dispatch.enabled(meta) {
            let fields = meta.fields();
            let message = fields.field("message").expect("declared above");
            Event::dispatch(
                meta,
                &fields
                    .value_set(&[(&message, Some(&format_args!("{PROBE_WORDS}") as &dyn Value))]),
            );
        }
    });
    captured.text().contains(PROBE_WORDS)
}

/// The strings that follow `target:` or `target =` on `line`.
fn targets_named(line: &str) -> Vec<String> {
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = line[from..].find("target").map(|i| from + i) {
        // Read from the whole line, so a `target` that ends a longer
        // name is seen as that name wherever the search resumed.
        let before = line[..at].chars().next_back();
        from = at + "target".len();
        if before.is_some_and(|c| c.is_alphanumeric() || c == '_') {
            continue;
        }
        let after = line[from..].trim_start();
        let Some(after) = after.strip_prefix(':').or_else(|| after.strip_prefix('=')) else {
            continue;
        };
        let Some(after) = after.trim_start().strip_prefix('"') else {
            continue;
        };
        let Some(end) = after.find('"') else {
            continue;
        };
        found.push(after[..end].to_owned());
        // On from the string's end: what it holds is not read again.
        from = line.len() - after.len() + end + 1;
    }
    found
}

/// Every `.rs` file under `dir` that is not a `*_test.rs`.
fn sources(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).expect("a source folder").flatten() {
        let path = entry.path();
        if path.is_dir() {
            found.extend(sources(&path));
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.ends_with(".rs") && !n.ends_with("_test.rs"))
        {
            found.push(path);
        }
    }
    found.sort();
    found
}

#[test]
fn the_default_log_keeps_the_crates_own_targets_and_no_other() {
    assert!(kept("ani_gui"));
    assert!(kept("ani_gui::retired_provider"));
    assert!(kept("ani_gui_backend"), "the binary's own lines");
    assert!(!kept("retired_provider"));
    assert!(!kept("onboarding"));
    assert!(!kept("reqwest::connect"));
}

#[test]
fn a_target_is_read_where_a_log_call_names_one() {
    assert_eq!(
        targets_named(r#"tracing::warn!(target: "onboarding", error = %e, "words");"#),
        ["onboarding"]
    );
    assert_eq!(
        targets_named(r#"    target: "legacy_script","#),
        ["legacy_script"]
    );
    assert_eq!(
        targets_named(r#"#[tracing::instrument(target = "a::b", skip(x))]"#),
        ["a::b"]
    );
    assert_eq!(
        targets_named(r#"a!(target: "one", "x"); b!(target : "two", "y");"#),
        ["one", "two"]
    );
}

#[test]
fn a_target_that_is_no_string_is_not_read() {
    for line in [
        "fn remove_if_present(target: &Path) -> bool {",
        "    target: path.to_path_buf(),",
        r#"    my_target: "words","#,
        r#"    "not a target: {seen}""#,
        "tracing::info!(target: NAME, \"words\");",
        r#"tracing::info!(target: r"raw", "words");"#,
        r##"tracing::info!(target: r#"raw"#, "words");"##,
        "    target:",
        r#"    targettarget: "words","#,
        r#"    a_target_target: "words","#,
    ] {
        assert_eq!(targets_named(line), Vec::<String>::new(), "{line}");
    }
}

proptest! {
    #[test]
    fn any_target_a_line_names_is_read_back(
        target in "[a-z_:]{0,24}",
        lead in "[ a-z!:(]{0,16}",
        gap in " {0,2}",
        mark in "[:=]",
        tail in "[ a-z,%=)]{0,16}",
    ) {
        // A lead that ends in a name's character would make `target`
        // the tail of a longer name.
        let lead = format!("{lead}(");
        let line = format!("{lead}target{gap}{mark}{gap}\"{target}\"{tail}");
        prop_assert_eq!(targets_named(&line), vec![target]);
    }

    #[test]
    fn a_name_that_only_ends_in_target_names_none(
        name in "[a-z_0-9]{1,8}",
        again in 0usize..3,
        gap in " {0,2}",
        mark in "[:=]",
    ) {
        // A longer name, and `target` run on after itself: neither is
        // the word standing alone.
        let line = format!("{name}{}target{gap}{mark}{gap}\"words\"", "target".repeat(again));
        prop_assert_eq!(targets_named(&line), Vec::<String>::new());
        let line = format!("target{}{gap}{mark}{gap}\"words\"", "target".repeat(again + 1));
        prop_assert_eq!(targets_named(&line), Vec::<String>::new());
    }

    #[test]
    fn a_line_with_no_quote_names_no_target(line in "[ a-z_:=!(),&]{0,60}") {
        prop_assert_eq!(targets_named(&line), Vec::<String>::new());
    }
}

/// Each target named in the sources under `src` that the default log
/// drops, as `file:line: target "name"`.
fn dropped_under(src: &Path) -> Vec<String> {
    let mut dropped = Vec::new();
    for file in sources(src) {
        let text = std::fs::read_to_string(&file).expect("a source file");
        for (n, line) in text.lines().enumerate() {
            for target in targets_named(line) {
                if !kept(&target) {
                    dropped.push(format!(
                        "{}:{}: target \"{target}\"",
                        file.strip_prefix(src).unwrap_or(&file).display(),
                        n + 1
                    ));
                }
            }
        }
    }
    dropped
}

#[test]
fn a_dropped_target_is_found_in_a_source_tree_and_a_kept_one_is_not() {
    // The crate's own sources name no target, so the walk below would
    // pass as well if it read nothing. This is the walk over a tree
    // that does name some.
    let td = tempfile::tempdir().expect("tempdir");
    let nested = td.path().join("nested");
    std::fs::create_dir(&nested).expect("mkdir");
    std::fs::write(
        td.path().join("a.rs"),
        "fn f() {\n    tracing::info!(target: \"onboarding\", \"dropped\");\n    tracing::info!(target: \"ani_gui::named\", \"kept\");\n}\n",
    )
    .expect("written");
    std::fs::write(
        nested.join("b.rs"),
        "#[tracing::instrument(target = \"legacy_script\")]\nfn g() {}\n",
    )
    .expect("written");
    std::fs::write(
        td.path().join("a_test.rs"),
        "const EXAMPLE: &str = r#\"x!(target: \"retired_provider\", \"y\")\"#;\n",
    )
    .expect("written");

    assert_eq!(
        dropped_under(td.path()),
        [
            "a.rs:2: target \"onboarding\"".to_owned(),
            format!(
                "{}:1: target \"legacy_script\"",
                Path::new("nested").join("b.rs").display()
            ),
        ]
    );
}

#[test]
fn a_string_is_read_once_whatever_it_holds() {
    assert_eq!(
        targets_named(r#"a!(target: "target:", "words");"#),
        ["target:"]
    );
    assert_eq!(
        targets_named(r#"a!(target: "one", target = "two");"#),
        ["one", "two"]
    );
}

#[test]
fn every_target_a_log_call_names_is_one_the_default_log_keeps() {
    let src = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    assert!(
        sources(&src).iter().any(|f| f.ends_with("logging.rs")),
        "the walk reads this crate's sources: {}",
        src.display()
    );
    let dropped = dropped_under(&src);
    assert!(
        dropped.is_empty(),
        "the default log ({}) keeps nothing under these targets: a line a log call \
         writes under one is dropped, and a span under one is not entered. A log call \
         that names no target gets its module's path, which the log keeps. The check \
         reads text, not Rust: if one of these is a comment's example, reword it, and \
         if it is a variable or a field named `target`, another name passes it.\n{}",
        crate::DEFAULT_LOG_FILTER,
        dropped.join("\n")
    );
}
