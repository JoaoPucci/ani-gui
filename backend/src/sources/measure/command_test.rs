//! The example's command line, and the transport it insists on.

use proptest::prelude::*;

use super::*;

fn words(line: &str) -> Vec<String> {
    line.split_whitespace().map(String::from).collect()
}

#[test]
fn the_three_arguments_in_any_order() {
    let expected = Args {
        shows: "list.tsv".into(),
        transport: "bin".into(),
        day: "2027-02-20".into(),
    };
    for line in [
        "--shows list.tsv --transport bin --day 2027-02-20",
        "--day 2027-02-20 --shows list.tsv --transport bin",
    ] {
        assert_eq!(args(words(line)), Ok(expected.clone()), "{line}");
    }
}

#[test]
fn each_fault_is_named() {
    let cases = [
        (
            "--shows a --transport b --day 2027-02-20 --live",
            "unknown argument --live",
        ),
        ("--shows a --transport b --day", "--day needs a value"),
        (
            "--shows a --shows b --transport c --day 2027-02-20",
            "--shows is given twice",
        ),
        ("--transport b --day 2027-02-20", "--shows is needed"),
        ("--shows a --day 2027-02-20", "--transport is needed"),
        ("--shows a --transport b", "--day is needed"),
        (
            "--shows a --transport b --day 2027-2-20",
            "--day 2027-2-20 is not a YYYY-MM-DD date",
        ),
        (
            "--shows a --transport b --day 2027-13-01",
            "--day 2027-13-01 is not a YYYY-MM-DD date",
        ),
    ];
    for (line, said) in cases {
        assert_eq!(args(words(line)), Err(said.to_string()), "{line}");
    }
}

#[cfg(unix)]
#[test]
fn only_a_transport_staged_in_the_directory_is_taken() {
    use std::os::unix::fs::PermissionsExt;
    let staged = tempfile::tempdir().expect("dir");
    let elsewhere = tempfile::tempdir().expect("dir");
    let executable = |dir: &Path, name: &str| {
        let path = dir.join(name);
        std::fs::write(&path, "").expect("written");
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).expect("mode");
        path
    };
    // A curl on PATH, and nothing staged: refused.
    executable(elsewhere.path(), "curl");
    executable(elsewhere.path(), "curl-impersonate");
    let path_env = elsewhere.path().display().to_string();
    let refused = transport(staged.path(), &path_env).map(|_| ());
    assert_eq!(
        refused,
        Err(format!(
            "no impersonating transport in {}: run pnpm --dir electron run fetch:linux-deps first",
            staged.path().display()
        ))
    );
    // Staged: taken.
    let exe = executable(staged.path(), "curl-impersonate");
    let taken = transport(staged.path(), &path_env).expect("staged");
    assert_eq!(taken.exe(), exe);
}

/// On Windows the transport is staged from PowerShell, since under
/// Git Bash the fetcher finds Git's own tar, and the refusal says so.
#[cfg(windows)]
#[test]
fn on_windows_the_refusal_names_the_fetch_from_powershell() {
    let staged = tempfile::tempdir().expect("dir");
    let refused = transport(staged.path(), "").map(|_| ());
    assert_eq!(
        refused,
        Err(format!(
            "no impersonating transport in {}: run pnpm --dir electron run fetch:win-deps (from PowerShell) first",
            staged.path().display()
        ))
    );
}

proptest! {
    /// Any order of the three arguments, with any paths, reads back.
    #[test]
    fn written_arguments_read_back(
        shows in "[a-z/._-]{1,20}",
        bin in "[a-z/._-]{1,20}",
        (y, m, d) in (1000u32..9999, 1u32..=12, 1u32..=28),
        order in Just(vec![0usize, 1, 2]).prop_shuffle(),
    ) {
        let day = format!("{y}-{m:02}-{d:02}");
        let pairs = [
            ["--shows".to_string(), shows.clone()],
            ["--transport".to_string(), bin.clone()],
            ["--day".to_string(), day.clone()],
        ];
        let line: Vec<String> = order.iter().flat_map(|i| pairs[*i].clone()).collect();
        prop_assert_eq!(
            args(line),
            Ok(Args { shows: shows.into(), transport: bin.into(), day })
        );
    }
}
