//! The split's own words for yt-dlp and ffmpeg, its parts' names, and
//! what a run of it resumes from — none of which runs a tool, so these
//! cases run on every platform.

use super::*;
use crate::commands::download_progress::RateMeter;

fn hint(language: &str, covers_all: bool) -> AudioHint {
    AudioHint {
        language: language.into(),
        others: vec!["ja".into()],
        covers_all,
    }
}

fn strings(args: &[OsString]) -> Vec<String> {
    args.iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect()
}

#[test]
fn the_format_asks_for_the_video_and_the_hinted_audio_as_two_downloads() {
    assert_eq!(
        ytdlp_format(Some(&hint("en", true))),
        vec!["-f".to_string(), "bv*,ba[language=en]".to_string()]
    );
}

#[test]
fn without_a_hint_the_format_takes_the_audio_yt_dlp_chooses() {
    assert_eq!(
        ytdlp_format(None),
        vec!["-f".to_string(), "bv*,ba".to_string()]
    );
}

#[test]
fn a_master_with_its_audio_in_the_variants_keeps_the_one_file_format() {
    let en = hint("en", true);
    assert_eq!(
        format(None, Some(&en)),
        super::super::super::download_audio::ytdlp_format(Some(&en))
    );
    assert_eq!(format(None, None), Vec::<String>::new());
}

#[test]
fn the_output_template_numbers_the_parts_after_the_scratch() {
    let scratch = Path::new("/d/.ani-gui-parts/.ani-gui-7-0123456789abcdef-0.part.mp4");
    assert_eq!(
        output_template(scratch),
        PathBuf::from(
            "/d/.ani-gui-parts/.ani-gui-7-0123456789abcdef-0.part.mp4.%(autonumber)d.mp4"
        )
    );
}

#[test]
fn a_percent_in_the_folder_reaches_yt_dlp_doubled() {
    // A folder named `100% %(id)s` is a folder, not a template field.
    let scratch = Path::new("/d/100% %(id)s/.ani-gui-parts/s.part.mp4");
    assert_eq!(
        output_template(scratch),
        PathBuf::from("/d/100%% %%(id)s/.ani-gui-parts/s.part.mp4.%(autonumber)d.mp4")
    );
}

#[test]
fn the_one_file_path_writes_to_the_scratch_itself() {
    let scratch = Path::new("/d/s.part.mp4");
    assert_eq!(output(None, scratch), scratch.to_path_buf());
}

#[test]
fn a_percent_in_the_folder_reaches_yt_dlp_doubled_on_the_one_file_path_too() {
    // yt-dlp reads its output as a template whether or not the
    // download is split: `%(id)s` in the folder's name would be filled
    // in, and the file written somewhere other than the scratch.
    let scratch = Path::new("/d/100% %(id)s/.ani-gui-parts/s.part.mp4");
    assert_eq!(
        output(None, scratch),
        PathBuf::from("/d/100%% %%(id)s/.ani-gui-parts/s.part.mp4")
    );
}

#[test]
fn each_part_is_named_by_its_number() {
    let scratch = Path::new("/d/s.part.mp4");
    assert_eq!(part(scratch, VIDEO), PathBuf::from("/d/s.part.mp4.1.mp4"));
    assert_eq!(part(scratch, AUDIO), PathBuf::from("/d/s.part.mp4.2.mp4"));
}

/// The characters a name may hold on every platform the app packages:
/// none of Windows' reserved ones, and no separator.
fn portable(name: &str) -> bool {
    name.chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
}

#[test]
fn every_name_the_parts_take_is_a_valid_windows_name() {
    // Named by the app, never after a format id a host wrote, so a
    // download on Windows cannot fail on a name it cannot create.
    let dest = tempfile::tempdir().expect("dest");
    let hold = crate::commands::download::parts::Hold::take(dest.path(), false).expect("hold");
    let scratch = super::super::scratch::scratch_path(&hold);
    for n in [VIDEO, AUDIO] {
        let whole = part(&scratch, n);
        let name = whole.file_name().expect("a name").to_string_lossy();
        assert!(portable(&name), "{name}");
        // And what yt-dlp derives from it while fetching.
        for derived in [".part", ".part-Frag12.part", ".ytdl"] {
            let derived = format!("{name}{derived}");
            assert!(portable(&derived), "{derived}");
        }
    }
    let template = output_template(&scratch);
    let name = template.file_name().expect("a name").to_string_lossy();
    // The one field yt-dlp fills in, which it fills with digits.
    let filled = name.replace("%(autonumber)d", "1");
    assert!(portable(&filled), "{name}");
}

/// A path's length in UTF-16 code units, the unit Windows measures
/// paths in, and so its `MAX_PATH`.
fn units(path: &Path) -> usize {
    path.as_os_str().to_string_lossy().encode_utf16().count()
}

#[test]
fn the_split_lengthens_the_longest_path_yt_dlp_writes_by_the_part_number_alone() {
    // The app does not bound the download folder's own depth; the show
    // folder's bound is what keeps the bundled tools' paths short
    // (`download_folder_name`). The split must not spend more of what
    // is left under Windows' `MAX_PATH` than the six units of `.1.mp4`:
    // every name yt-dlp derives while fetching a part — its partial,
    // a fragment in flight, its resume state — is the one-file path's
    // own, with the part number before it.
    let dest = tempfile::tempdir().expect("dest");
    let hold = crate::commands::download::parts::Hold::take(dest.path(), false).expect("hold");
    let scratch = super::super::scratch::scratch_path(&hold);
    let added = ".1.mp4".encode_utf16().count();
    for derived in ["", ".part", ".part-Frag99999.part", ".ytdl"] {
        let one_file = named(&scratch, derived);
        for n in [VIDEO, AUDIO] {
            let split = named(&part(&scratch, n), derived);
            assert_eq!(
                units(&split),
                units(&one_file) + added,
                "{} against {}",
                split.display(),
                one_file.display()
            );
        }
    }
}

fn write(path: &Path, len: usize) {
    std::fs::write(path, vec![b'x'; len]).expect("write");
}

fn named(scratch: &Path, suffix: &str) -> PathBuf {
    let mut name = scratch.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

#[test]
fn a_run_resumes_from_the_part_in_flight() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    write(&named(&scratch, ".1.mp4.part"), 100);
    write(&named(&scratch, ".1.mp4.part-Frag3.part"), 20);
    // Resume state and a fragment yt-dlp has not started writing carry
    // no media bytes of their own.
    write(&named(&scratch, ".1.mp4.ytdl"), 5);
    write(&named(&scratch, ".1.mp4.part-Frag4"), 9);
    // Another download's partial is not this one's.
    write(&dir.path().join("other.part"), 7);
    assert_eq!(resumed(&scratch).whole, 120);
    assert!(resumed(&scratch).formats.is_empty());
}

#[test]
fn a_whole_video_part_is_not_resumed_from() {
    // yt-dlp reports no count for a part it finds whole, so the first
    // count of the run is the audio's, from the audio's partial.
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    write(&part(&scratch, VIDEO), 1000);
    write(&named(&scratch, ".2.mp4.part"), 30);
    assert_eq!(resumed(&scratch).whole, 30);
}

#[test]
fn nothing_written_resumes_from_nothing() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    assert_eq!(resumed(&scratch).whole, 0);
}

/// A split run's two formats, as the dock's speed reads them: one
/// transfer, the audio's bytes added to the video's, with no fall to
/// nothing when the second format starts its count again from zero.
#[test]
fn the_speed_runs_on_across_the_second_part() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    let t0 = tokio::time::Instant::now();
    let at = |s: u64| t0 + std::time::Duration::from_secs(s);
    let mut meter = RateMeter::starting_from_partials(resumed(&scratch), t0);
    meter.observe_format(Some("3000"), 1000, at(1));
    meter.observe_format(Some("3000"), 2000, at(2));
    assert_eq!(meter.rate_at(at(2)), 1000.0);
    meter.observe_format(Some("aud-English"), 500, at(3));
    // 2500 bytes in three seconds, not 500 in the second part's one.
    assert!((meter.rate_at(at(3)) - 2500.0 / 3.0).abs() < 1e-9);
    meter.observe_format(Some("aud-English"), 1000, at(4));
    assert_eq!(meter.rate_at(at(4)), 750.0);
}

/// Resumed mid-video, the partial's bytes are what the video's count
/// starts from: the run's first counts are resumed bytes arriving, not
/// speed.
#[test]
fn a_resumed_part_does_not_read_as_speed() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    write(&named(&scratch, ".1.mp4.part"), 4000);
    let t0 = tokio::time::Instant::now();
    let at = |s: u64| t0 + std::time::Duration::from_secs(s);
    let mut meter = RateMeter::starting_from_partials(resumed(&scratch), t0);
    meter.observe_format(Some("3000"), 4000, at(1));
    meter.observe_format(Some("3000"), 5000, at(2));
    assert_eq!(meter.rate_at(at(2)), 500.0);
}

fn plan_for_tests() -> Plan {
    Plan {
        ffmpeg: PathBuf::from("ffmpeg"),
        child_path: None,
        audio: None,
    }
}

#[test]
fn both_parts_whole_and_nothing_in_flight_is_fetched() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    let plan = plan_for_tests();
    write(&part(&scratch, VIDEO), 10);
    assert!(!fetched(Some(&plan), &scratch), "the audio is missing");
    write(&part(&scratch, AUDIO), 10);
    assert!(fetched(Some(&plan), &scratch));
    assert!(!fetched(None, &scratch), "only a split run has parts");
}

#[test]
fn a_part_still_being_repaired_or_fetched_is_not_fetched() {
    for leftover in [
        ".2.mp4.part",
        ".1.temp.mp4",
        ".2.mp4.ytdl",
        ".1.mp4.part-Frag2",
    ] {
        let dir = tempfile::tempdir().expect("dir");
        let scratch = dir.path().join("s.part.mp4");
        write(&part(&scratch, VIDEO), 10);
        write(&part(&scratch, AUDIO), 10);
        write(&named(&scratch, leftover), 3);
        assert!(!fetched(Some(&plan_for_tests()), &scratch), "{leftover}");
    }
}

#[test]
fn an_empty_part_is_not_fetched() {
    let dir = tempfile::tempdir().expect("dir");
    let scratch = dir.path().join("s.part.mp4");
    write(&part(&scratch, VIDEO), 10);
    write(&part(&scratch, AUDIO), 0);
    assert!(!fetched(Some(&plan_for_tests()), &scratch));
}

#[test]
fn the_join_takes_the_first_parts_video_and_the_seconds_audio() {
    let scratch = Path::new("/d/s.part.mp4");
    let args = strings(&join_args(scratch, Some(&hint("en", true))));
    assert_eq!(
        args,
        [
            "-y",
            "-loglevel",
            "error",
            "-nostats",
            "-i",
            "/d/s.part.mp4.1.mp4",
            "-i",
            "/d/s.part.mp4.2.mp4",
            "-map",
            "0:v:0",
            "-map",
            "1:a:0",
            "-c",
            "copy",
            "-metadata:s:a:0",
            "language=eng",
            "/d/s.part.mp4",
        ]
    );
}

#[test]
fn the_join_tags_nothing_it_is_not_certain_of() {
    let scratch = Path::new("/d/s.part.mp4");
    for audio in [None, Some(hint("en", false)), Some(hint("xx", true))] {
        let args = strings(&join_args(scratch, audio.as_ref()));
        assert!(
            !args.iter().any(|a| a.starts_with("-metadata")),
            "{audio:?}: {args:?}"
        );
        assert_eq!(args.last().map(String::as_str), Some("/d/s.part.mp4"));
    }
}

#[test]
fn the_join_reports_no_speed() {
    // Its bytes are this machine's disk, not the download's.
    let args = strings(&join_args(Path::new("/d/s.part.mp4"), None));
    assert!(!args.iter().any(|a| a == "-progress"), "{args:?}");
}

#[test]
fn a_master_with_its_audio_in_the_variants_has_no_plan() {
    let plan = plan(false, None, Some(Path::new("ffmpeg")), None).expect("a plan");
    assert!(plan.is_none());
}

#[test]
fn a_split_download_with_no_ffmpeg_is_refused_as_ffmpeg_missing() {
    let refused = plan(true, Some(&hint("en", true)), None, None);
    assert!(
        matches!(refused, Err(AniError::FfmpegMissing)),
        "{refused:?}"
    );
}

#[test]
fn a_split_plan_carries_the_join_and_its_audio() {
    let en = hint("en", true);
    let path = std::ffi::OsString::from("/bin");
    let plan = plan(true, Some(&en), Some(Path::new("/b/ffmpeg")), Some(&path))
        .expect("a plan")
        .expect("split");
    assert_eq!(plan.ffmpeg, PathBuf::from("/b/ffmpeg"));
    assert_eq!(plan.child_path, Some(path));
    assert_eq!(plan.audio, Some(en));
}
