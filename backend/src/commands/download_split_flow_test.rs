//! Whole yt-dlp downloads of a master whose audio sits in renditions of
//! its own: the two parts, the join, and what the download folder holds
//! however the download ends.
//!
//! The tools are stubs staged as shell scripts, so the module is
//! unix-only; the real tools run in `download_audio_real_tools_test.rs`,
//! on Linux and Windows.

use super::super::parts::parts_dir;
use super::super::*;
use crate::commands::download_pacing::Pacing;
use crate::scraper::audio_track::AudioHint;
use crate::scraper::table_provider::TableProvider;
use crate::stub_file::sh_quote;
use wiremock::matchers::{method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// A master whose variants list no `CODECS`, English the default.
const ENGLISH_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_english_default.m3u8");
/// A master whose variants list no `CODECS`, fifteen renditions.
const FIFTEEN_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/fifteen_tracks.m3u8");
/// A master whose variants list their `CODECS`, Japanese the default.
const JAPANESE_DEFAULT: &str =
    include_str!("../../../tests/fixtures/hls/dual_audio_japanese_default.m3u8");

fn stage_tool(dir: &std::path::Path, name: &str, script: &str) {
    use std::os::unix::fs::PermissionsExt;
    let p = dir.join(name);
    std::fs::write(&p, format!("#!/bin/sh\n{script}\n")).expect("write stub");
    let mut perms = std::fs::metadata(&p).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&p, perms).expect("chmod");
}

/// What one run of the stub yt-dlp does, in shell, with `$p1` and `$p2`
/// the paths of its two parts, read from its `-o` template as yt-dlp
/// fills it.
#[derive(Clone)]
enum Yt {
    /// Writes both parts whole and exits cleanly.
    Both,
    /// Writes the video part whole and nothing of the audio, and exits
    /// cleanly: no rendition carries the language.
    VideoOnly,
    /// Writes a partial of the video, marks `stage`, and waits for
    /// `release`, then exits with `exit`.
    MidVideo { exit: i32 },
    /// Writes the video whole and a partial of the audio, marks `stage`,
    /// waits for `release`, then exits with `exit`.
    MidAudio { exit: i32 },
    /// Writes both parts whole, marks `stage`, and waits for `release`
    /// — as in its repair of the second — then exits cleanly.
    BothThenWait,
    /// Writes neither part and exits cleanly.
    Neither,
}

/// The files a stub reports through and waits on.
struct Signals {
    stage: std::path::PathBuf,
    release: std::path::PathBuf,
}

impl Signals {
    fn in_dir(dir: &std::path::Path) -> Self {
        Self {
            stage: dir.join("stage"),
            release: dir.join("release"),
        }
    }
}

fn yt_body(step: &Yt, s: &Signals) -> String {
    let stage = sh_quote(&s.stage);
    let release = sh_quote(&s.release);
    let wait = format!("touch {stage}\nwhile [ ! -e {release} ]; do sleep 0.02; done\n");
    match step {
        Yt::Both => "printf video > \"$p1\"\nprintf audio > \"$p2\"\nexit 0\n".into(),
        Yt::VideoOnly => "printf video > \"$p1\"\nexit 0\n".into(),
        Yt::MidVideo { exit } => format!("printf vid > \"$p1.part\"\n{wait}exit {exit}\n"),
        Yt::MidAudio { exit } => {
            format!("printf video > \"$p1\"\nprintf au > \"$p2.part\"\n{wait}exit {exit}\n")
        }
        Yt::BothThenWait => {
            format!("printf video > \"$p1\"\nprintf audio > \"$p2\"\n{wait}exit 0\n")
        }
        Yt::Neither => "exit 0\n".into(),
    }
}

/// A stub yt-dlp that appends each run's arguments to `log`, one per
/// line and [`END`] after, and whether its video partial was there
/// as it started to `log.partial`, then does the run's step: the first
/// run `steps[0]`, the next `steps[1]`, and so on.
fn ytdlp(log: &std::path::Path, signals: &Signals, steps: &[Yt]) -> String {
    let count = sh_quote(log.with_extension("count"));
    let partial = sh_quote(log.with_extension("partial"));
    let mut cases = String::new();
    for (i, step) in steps.iter().enumerate() {
        cases.push_str(&format!("{}) {};;\n", i + 1, yt_body(step, signals)));
    }
    format!(
        "printf '%s\\n' \"$@\" {END} >> {log}\n\
         prev=\"\"\ntmpl=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then tmpl=\"$a\"; fi; prev=\"$a\"; done\n\
         p1=$(printf '%s' \"$tmpl\" | sed -e 's/%(autonumber)d/1/' -e 's/%%/%/g')\n\
         p2=$(printf '%s' \"$tmpl\" | sed -e 's/%(autonumber)d/2/' -e 's/%%/%/g')\n\
         if [ -e \"$p1.part\" ]; then echo yes >> {partial}; else echo no >> {partial}; fi\n\
         n=$(cat {count} 2>/dev/null || echo 0)\nn=$((n + 1))\necho \"$n\" > {count}\n\
         case \"$n\" in\n{cases}esac\nexit 0",
        log = sh_quote(log),
    )
}

/// What the stub ffmpeg does with a join (a run given `-map`), and with
/// a whole-stream fallback (any other run).
#[derive(Clone, Copy)]
enum Ff {
    /// Writes its output and exits cleanly.
    Writes,
    /// Writes part of its output and exits non-zero, as on a full
    /// disk.
    Fails,
    /// Writes part of its output, marks `stage`, and waits for
    /// `release`.
    Waits,
    /// Writes nothing and exits cleanly.
    WritesNothing,
}

fn ff_body(step: Ff, what: &str, s: &Signals) -> String {
    match step {
        Ff::Writes => format!("printf {what} > \"$last\"\nexit 0"),
        Ff::Fails => "printf partial > \"$last\"\nexit 1".into(),
        Ff::WritesNothing => "exit 0".into(),
        Ff::Waits => format!(
            "printf {what} > \"$last\"\ntouch {stage}\nwhile [ ! -e {release} ]; do sleep 0.02; done\nexit 0",
            stage = sh_quote(&s.stage),
            release = sh_quote(&s.release),
        ),
    }
}

/// A stub ffmpeg that appends each run's arguments to `log`, and for a
/// fallback what the working folder of `dest` held as it started to
/// `log.seen`.
fn ffmpeg(
    log: &std::path::Path,
    dest: &std::path::Path,
    join: Ff,
    fallback: Ff,
    s: &Signals,
) -> String {
    format!(
        "printf '%s\\n' \"$@\" {END} >> {log}\n\
         last=\"\"\njoin=no\nfor a in \"$@\"; do if [ \"$a\" = \"-map\" ]; then join=yes; fi; last=\"$a\"; done\n\
         if [ \"$join\" = yes ]; then\n{join}\nfi\n\
         ls -a {parts} >> {seen} 2>/dev/null\necho -- >> {seen}\n{fallback}",
        log = sh_quote(log),
        parts = sh_quote(parts_dir(dest)),
        seen = sh_quote(log.with_extension("seen")),
        join = ff_body(join, "joined", s),
        fallback = ff_body(fallback, "whole", s),
    )
}

/// The line the stubs log after each run's arguments. Not a blank
/// line: a relayed run passes an empty argument.
const END: &str = "::end::";

/// Each run's arguments, from a log the stubs append to.
fn runs(log: &std::path::Path) -> Vec<Vec<String>> {
    let mut runs = Vec::new();
    let mut run = Vec::new();
    for line in std::fs::read_to_string(log).unwrap_or_default().lines() {
        if line == END {
            runs.push(std::mem::take(&mut run));
        } else {
            run.push(line.to_string());
        }
    }
    runs
}

fn after<'a>(run: &'a [String], flag: &str) -> Option<&'a str> {
    let at = run.iter().position(|a| a == flag)?;
    run.get(at + 1).map(String::as_str)
}

/// The names a download leaves in `dir`, other than the lock folder,
/// which the cross-instance lock keeps by its own rules.
fn visible(dir: &std::path::Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .filter_map(Result::ok)
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|n| n != ".ani-gui-locks")
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

fn english() -> AudioHint {
    AudioHint {
        language: "en".into(),
        others: vec!["ja".into()],
        covers_all: true,
    }
}

/// A source whose master, as the resolve read it, has audio renditions
/// of their own.
fn source() -> StreamSource {
    StreamSource {
        master_url: "https://cdn.example/x/master.m3u8".into(),
        referer: None,
        subtitles: Vec::new(),
        separate_audio: true,
    }
}

fn split_selection() -> super::super::super::download_audio::ToolSelection {
    selection_for(english())
}

fn selection_for(audio: AudioHint) -> super::super::super::download_audio::ToolSelection {
    super::super::super::download_audio::ToolSelection {
        audio: Some(audio),
        video_discards: Vec::new(),
    }
}

const STEM: &str = "Show Episode 2";

/// A split transfer of [`source`] into `dest` with the tools in `bin`,
/// under `pacing`.
async fn transfer(
    bin: &std::path::Path,
    dest: &std::path::Path,
    pacing: &super::super::super::download_pacing::Pacing<'_>,
) -> Result<Transferred> {
    transfer_with(bin, dest, pacing, &split_selection()).await
}

/// [`transfer`] with the tools told `selection`.
async fn transfer_with(
    bin: &std::path::Path,
    dest: &std::path::Path,
    pacing: &super::super::super::download_pacing::Pacing<'_>,
    selection: &super::super::super::download_audio::ToolSelection,
) -> Result<Transferred> {
    spawn_download_tool_for(
        &source(),
        dest,
        STEM,
        None,
        &bin.display().to_string(),
        std::time::Duration::from_secs(20),
        &mut |_| {},
        pacing,
        selection,
        None,
    )
    .await
}

async fn until_exists(path: &std::path::Path) {
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(10);
    while !path.exists() {
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for {}",
            path.display()
        );
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
}

/// The tools, their logs and the signals of one case.
struct Case {
    bin: tempfile::TempDir,
    dest: tempfile::TempDir,
    logs: tempfile::TempDir,
    signals: Signals,
}

impl Case {
    fn new(yt: &[Yt], join: Ff, fallback: Ff) -> Self {
        let logs = tempfile::tempdir().expect("logs");
        let signals = Signals::in_dir(logs.path());
        let case = Self {
            bin: tempfile::tempdir().expect("bin"),
            dest: tempfile::tempdir().expect("dest"),
            logs,
            signals,
        };
        stage_tool(
            case.bin.path(),
            "yt-dlp",
            &ytdlp(&case.yt_log(), &case.signals, yt),
        );
        stage_tool(
            case.bin.path(),
            "ffmpeg",
            &ffmpeg(
                &case.ff_log(),
                case.dest.path(),
                join,
                fallback,
                &case.signals,
            ),
        );
        case
    }

    fn yt_log(&self) -> std::path::PathBuf {
        self.logs.path().join("yt.log")
    }

    fn ff_log(&self) -> std::path::PathBuf {
        self.logs.path().join("ff.log")
    }

    fn target(&self) -> std::path::PathBuf {
        self.dest.path().join(format!("{STEM}.mp4"))
    }

    /// The ffmpeg runs that were joins.
    fn joins(&self) -> Vec<Vec<String>> {
        runs(&self.ff_log())
            .into_iter()
            .filter(|r| r.iter().any(|a| a == "-map"))
            .collect()
    }

    /// The ffmpeg runs that were whole-stream fallbacks.
    fn fallbacks(&self) -> Vec<Vec<String>> {
        runs(&self.ff_log())
            .into_iter()
            .filter(|r| !r.iter().any(|a| a == "-map"))
            .collect()
    }

    /// What the working folder held as each fallback started.
    fn seen_at_fallback(&self) -> String {
        std::fs::read_to_string(self.ff_log().with_extension("seen")).unwrap_or_default()
    }
}

#[tokio::test]
async fn the_video_and_the_chosen_audio_are_fetched_apart_and_joined() {
    let case = Case::new(&[Yt::Both], Ff::Writes, Ff::Writes);
    let got = transfer(case.bin.path(), case.dest.path(), &Pacing::never())
        .await
        .expect("the transfer runs");
    assert_eq!(got, Transferred::Episode);
    let yt = runs(&case.yt_log());
    assert_eq!(yt.len(), 1, "{yt:?}");
    assert_eq!(after(&yt[0], "-f"), Some("bv*,ba[language=en]"), "{yt:?}");
    let template = after(&yt[0], "-o").expect("an output");
    assert!(template.ends_with(".%(autonumber)d.mp4"), "{template}");
    let joins = case.joins();
    assert_eq!(joins.len(), 1, "{joins:?}");
    let join = &joins[0];
    let inputs: Vec<&str> = join
        .windows(2)
        .filter(|w| w[0] == "-i")
        .map(|w| w[1].as_str())
        .collect();
    // yt-dlp is given the scratch's own name, in its folder; the join
    // reads the parts and writes the scratch by their whole paths.
    let scratch = join.last().expect("the join writes the scratch").clone();
    let name = std::path::Path::new(&scratch)
        .file_name()
        .expect("a name")
        .to_string_lossy()
        .into_owned();
    assert_eq!(template, format!("{name}.%(autonumber)d.mp4"), "{yt:?}");
    assert_eq!(
        inputs,
        vec![format!("{scratch}.1.mp4"), format!("{scratch}.2.mp4")],
        "{join:?}"
    );
    assert!(
        join.windows(4)
            .any(|w| w == ["-map", "0:v:0", "-map", "1:a:0"]),
        "{join:?}"
    );
    assert_eq!(after(join, "-metadata:s:a:0"), Some("language=eng"));
    assert_eq!(join.last(), Some(&scratch));
    assert!(case.fallbacks().is_empty());
    assert_eq!(std::fs::read(case.target()).expect("published"), b"joined");
    // The parts and the working folder go with the download.
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

#[tokio::test]
async fn a_missing_language_fails_unavailable_and_never_takes_another() {
    let case = Case::new(&[Yt::VideoOnly], Ff::Writes, Ff::Writes);
    let got = transfer(case.bin.path(), case.dest.path(), &Pacing::never()).await;
    assert!(matches!(got, Err(AniError::EpisodeUnavailable)), "{got:?}");
    // No join, and no fallback, which would keep whatever audio the
    // master has.
    assert!(
        runs(&case.ff_log()).is_empty(),
        "{:?}",
        runs(&case.ff_log())
    );
    assert!(!case.target().exists());
    assert_eq!(visible(case.dest.path()), Vec::<String>::new());
}

#[tokio::test]
async fn a_language_that_may_ride_in_the_variants_falls_back_when_its_part_is_missing() {
    // A master can carry one language in its variants, with no
    // rendition playlist of its own, beside renditions that have one.
    // yt-dlp lists only the latter as audio, so asked for the former
    // it fetches the video alone — whose segments do hold that audio.
    // The hint says so (`covers_all` false), and the ffmpeg fallback,
    // which reads the variants' audio too, takes the download over.
    let case = Case::new(&[Yt::VideoOnly], Ff::Writes, Ff::Writes);
    let japanese = AudioHint {
        language: "ja".into(),
        others: vec!["en".into()],
        covers_all: false,
    };
    let got = transfer_with(
        case.bin.path(),
        case.dest.path(),
        &Pacing::never(),
        &selection_for(japanese),
    )
    .await;
    assert!(matches!(got, Ok(Transferred::Episode)), "{got:?}");
    assert!(case.joins().is_empty(), "nothing to join");
    assert_eq!(case.fallbacks().len(), 1);
    let seen = case.seen_at_fallback();
    assert!(!holds_a_part(&seen), "the video part went first: {seen}");
    assert_eq!(std::fs::read(case.target()).expect("published"), b"whole");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

#[tokio::test]
async fn a_split_download_without_ffmpeg_is_ffmpeg_missing_before_yt_dlp_runs() {
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    let logs = tempfile::tempdir().expect("logs");
    let log = logs.path().join("yt.log");
    let signals = Signals::in_dir(logs.path());
    stage_tool(bin.path(), "yt-dlp", &ytdlp(&log, &signals, &[Yt::Both]));
    let got = transfer(bin.path(), dest.path(), &Pacing::never()).await;
    assert!(matches!(got, Err(AniError::FfmpegMissing)), "{got:?}");
    assert!(runs(&log).is_empty());
    assert_eq!(visible(dest.path()), Vec::<String>::new());
}

/// A transfer that is cancelled once the stubs mark `signals.stage`:
/// the task is aborted and awaited, so every guard it held has run.
async fn cancelled_at_stage(case: &Case) {
    let bin = case.bin.path().to_path_buf();
    let dest = case.dest.path().to_path_buf();
    let running = tokio::spawn(async move { transfer(&bin, &dest, &Pacing::never()).await });
    until_exists(&case.signals.stage).await;
    running.abort();
    let _ = running.await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_during_the_video_part_leaves_nothing() {
    let case = Case::new(&[Yt::MidVideo { exit: 0 }], Ff::Writes, Ff::Writes);
    cancelled_at_stage(&case).await;
    assert_eq!(visible(case.dest.path()), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_during_the_audio_part_leaves_nothing() {
    let case = Case::new(&[Yt::MidAudio { exit: 0 }], Ff::Writes, Ff::Writes);
    cancelled_at_stage(&case).await;
    assert_eq!(visible(case.dest.path()), Vec::<String>::new());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_cancel_during_the_join_leaves_nothing() {
    let case = Case::new(&[Yt::Both], Ff::Waits, Ff::Writes);
    cancelled_at_stage(&case).await;
    assert_eq!(visible(case.dest.path()), Vec::<String>::new());
    assert!(!case.target().exists());
}

/// The split's names in a listing of the working folder: anything
/// carrying a part's number after the scratch's name.
fn holds_a_part(listing: &str) -> bool {
    listing
        .lines()
        .any(|name| name.contains(".part.mp4.1.mp4") || name.contains(".part.mp4.2.mp4"))
}

/// A run that fails with `yt` falls back to ffmpeg, which starts with
/// no part of the split left behind, and the fallback's file is the
/// episode.
async fn falls_back_clean(yt: Yt) {
    let case = Case::new(&[yt], Ff::Writes, Ff::Writes);
    let release = case.signals.release.clone();
    std::fs::write(&release, b"").expect("released from the start");
    let got = transfer(case.bin.path(), case.dest.path(), &Pacing::never())
        .await
        .expect("the fallback delivers");
    assert_eq!(got, Transferred::Episode);
    assert!(case.joins().is_empty(), "nothing to join");
    assert_eq!(case.fallbacks().len(), 1);
    let seen = case.seen_at_fallback();
    assert!(!holds_a_part(&seen), "the parts went first: {seen}");
    assert_eq!(std::fs::read(case.target()).expect("published"), b"whole");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

#[tokio::test]
async fn a_failure_during_the_video_part_falls_back_with_no_part_left() {
    falls_back_clean(Yt::MidVideo { exit: 1 }).await;
}

#[tokio::test]
async fn a_failure_during_the_audio_part_falls_back_with_no_part_left() {
    falls_back_clean(Yt::MidAudio { exit: 1 }).await;
}

#[tokio::test]
async fn a_join_that_fails_falls_back_with_the_parts_removed_first() {
    // A join refused for want of room leaves the parts and its own
    // partial output: all of it goes before the fallback writes the
    // stream in one file, which needs the room the parts held.
    let case = Case::new(&[Yt::Both], Ff::Fails, Ff::Writes);
    let got = transfer(case.bin.path(), case.dest.path(), &Pacing::never())
        .await
        .expect("the fallback delivers");
    assert_eq!(got, Transferred::Episode);
    assert_eq!(case.joins().len(), 1);
    assert_eq!(case.fallbacks().len(), 1);
    let seen = case.seen_at_fallback();
    assert!(!holds_a_part(&seen), "the parts went first: {seen}");
    assert!(
        !seen.lines().any(|name| name.ends_with(".part.mp4")),
        "the join's partial output went first: {seen}"
    );
    assert_eq!(std::fs::read(case.target()).expect("published"), b"whole");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

#[tokio::test]
async fn a_full_disk_fails_with_the_tools_error_and_leaves_nothing() {
    // The join cannot write, and neither can the fallback after it.
    let case = Case::new(&[Yt::Both], Ff::Fails, Ff::Fails);
    let got = transfer(case.bin.path(), case.dest.path(), &Pacing::never()).await;
    assert!(
        matches!(
            got,
            Err(AniError::Scraper {
                failure: DownloadToolFailure::Exited
            })
        ),
        "{got:?}"
    );
    assert!(!case.target().exists());
    assert_eq!(visible(case.dest.path()), Vec::<String>::new());
}

/// The relay the relayed cases hand their pacing.
const RELAY: &str = "http://127.0.0.1:9/s/relay/master.m3u8";

/// The one whole-stream fallback of a split transfer run with playback
/// live and a relay, which ends with the fallback's file published.
async fn relayed_fallback(case: &Case) -> Vec<String> {
    let is_live = || true;
    let relay = || Some(RELAY.to_string());
    let lane = tokio::sync::Semaphore::new(1);
    let pacing =
        Pacing::new(&is_live, std::time::Duration::from_millis(50), &lane).with_relay(&relay);
    let got = transfer(case.bin.path(), case.dest.path(), &pacing)
        .await
        .expect("the fallback delivers");
    assert_eq!(got, Transferred::Episode);
    assert_eq!(std::fs::read(case.target()).expect("published"), b"whole");
    let mut fallbacks = case.fallbacks();
    assert_eq!(fallbacks.len(), 1, "{fallbacks:?}");
    fallbacks.remove(0)
}

#[tokio::test]
async fn a_relayed_split_run_that_wrote_neither_part_falls_back_to_the_host() {
    // A clean exit that left no part is a failed run, and the relay may
    // be why, as after a run that exited non-zero: the fallback reads
    // from the host directly.
    let case = Case::new(&[Yt::Neither], Ff::Writes, Ff::Writes);
    let run = relayed_fallback(&case).await;
    assert!(case.joins().is_empty(), "nothing to join");
    assert!(!run.iter().any(|a| a == RELAY), "not the relay: {run:?}");
    assert!(
        run.iter().any(|a| a == "https://cdn.example/x/master.m3u8"),
        "{run:?}"
    );
}

#[tokio::test]
async fn a_join_that_fails_after_a_relayed_run_falls_back_through_the_relay() {
    // The run fetched both parts; what failed was the join, which is not
    // the relay's doing, so the fallback reads through it.
    let case = Case::new(&[Yt::Both], Ff::Fails, Ff::Writes);
    let run = relayed_fallback(&case).await;
    assert_eq!(case.joins().len(), 1);
    assert!(run.iter().any(|a| a == RELAY), "through the relay: {run:?}");
}

#[tokio::test]
async fn a_join_that_writes_nothing_after_a_relayed_run_falls_back_through_the_relay() {
    // A join that exits cleanly having written nothing failed as one
    // that exited non-zero did: the fallback takes the download over,
    // with the parts gone first, and reads through the relay, since the
    // run it followed fetched both parts.
    let case = Case::new(&[Yt::Both], Ff::WritesNothing, Ff::Writes);
    let run = relayed_fallback(&case).await;
    assert_eq!(case.joins().len(), 1);
    let seen = case.seen_at_fallback();
    assert!(!holds_a_part(&seen), "the parts went first: {seen}");
    assert!(run.iter().any(|a| a == RELAY), "through the relay: {run:?}");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

/// A pacing whose playback flag the case flips, polled often.
struct Flip {
    live: std::sync::atomic::AtomicBool,
    lane: tokio::sync::Semaphore,
}

impl Flip {
    fn new() -> Self {
        Self {
            live: std::sync::atomic::AtomicBool::new(false),
            lane: tokio::sync::Semaphore::new(1),
        }
    }
}

/// Run a split transfer under a pacing that turns live once the stubs
/// mark `signals.stage`. The first run is never released: it ends only
/// by being taken down.
async fn interrupted_once(case: &Case) -> Result<Transferred> {
    let flip = Flip::new();
    let is_live = || flip.live.load(std::sync::atomic::Ordering::Relaxed);
    let pacing = Pacing::new(&is_live, std::time::Duration::from_millis(30), &flip.lane);
    let drive = async {
        until_exists(&case.signals.stage).await;
        flip.live.store(true, std::sync::atomic::Ordering::Relaxed);
    };
    let (got, ()) = tokio::join!(transfer(case.bin.path(), case.dest.path(), &pacing), drive);
    got
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_download_taken_down_mid_part_resumes_that_part() {
    let case = Case::new(
        &[Yt::MidVideo { exit: 0 }, Yt::Both],
        Ff::Writes,
        Ff::Writes,
    );
    let got = interrupted_once(&case)
        .await
        .expect("the transfer completes");
    assert_eq!(got, Transferred::Episode);
    let yt = runs(&case.yt_log());
    assert_eq!(yt.len(), 2, "taken down once, run again: {yt:?}");
    assert_eq!(after(&yt[0], "-o"), after(&yt[1], "-o"), "the same parts");
    let partial = std::fs::read_to_string(case.yt_log().with_extension("partial")).expect("seen");
    assert_eq!(
        partial.lines().collect::<Vec<_>>(),
        vec!["no", "yes"],
        "the second run starts on the first's partial"
    );
    assert_eq!(case.joins().len(), 1);
    assert_eq!(std::fs::read(case.target()).expect("published"), b"joined");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_download_taken_down_after_both_parts_runs_only_the_join() {
    let case = Case::new(&[Yt::BothThenWait, Yt::Both], Ff::Writes, Ff::Writes);
    let got = interrupted_once(&case)
        .await
        .expect("the transfer completes");
    assert_eq!(got, Transferred::Episode);
    let yt = runs(&case.yt_log());
    assert_eq!(yt.len(), 1, "nothing left to fetch: {yt:?}");
    assert_eq!(case.joins().len(), 1);
    assert!(case.fallbacks().is_empty());
    assert_eq!(std::fs::read(case.target()).expect("published"), b"joined");
    assert_eq!(visible(case.dest.path()), vec![format!("{STEM}.mp4")]);
}

/// Serve `master` at `/x/master.m3u8` on a fresh server.
async fn serving(master: &str) -> MockServer {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/x/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(master.to_string()))
        .mount(&mock)
        .await;
    mock
}

fn state_for(td: &tempfile::TempDir, provider: &std::sync::Arc<TableProvider>) -> AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: crate::provider_set::ProviderSet::for_tests()
            .with_stub(std::sync::Arc::clone(provider)),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem cache pool"),
        kitsu: KitsuClient::with_base(reqwest::Client::new(), "http://127.0.0.1:1"),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        ids_reads: crate::commands::IdsReads::new(),
        detail_reads: crate::commands::DetailReads::new(),
        fill_lookups: crate::commands::FillLookups::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

/// Download episode 1 of a show streaming `master` in `mode` at
/// `quality` with the stubs, and check the split ran in `language`
/// with the file tagged `code`.
async fn downloads_split(master: &str, which: &str, mode: &str, quality: &str) {
    let (language, code) = if mode == "dub" {
        ("en", "eng")
    } else {
        ("ja", "jpn")
    };
    let case_name = format!("{which}, {mode}, {quality}");
    let mock = serving(master).await;
    let url = format!("{}/x/master.m3u8", mock.uri());
    // The resolve validates the master, and a variant, through the
    // provider; the tools fetch from the server.
    let mut table = TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
        .stream(3101, mode, &url)
        .playlist(&url, master.to_string());
    let parsed = m3u8_rs::parse_master_playlist_res(master.as_bytes()).expect("a master");
    for variant in &parsed.variants {
        let at = format!("{}/x/{}", mock.uri(), variant.uri);
        table = table.playlist(&at, "#EXTM3U\n".to_string());
    }
    let provider = std::sync::Arc::new(table);
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let case = Case::new(&[Yt::Both], Ff::Writes, Ff::Writes);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": mode,
        "quality": quality,
        "download_dir": case.dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(
        &state,
        &args,
        &case.bin.path().display().to_string(),
        |_| {},
    )
    .await
    .unwrap_or_else(|e| panic!("{case_name}: the download runs: {e:?}"));
    let yt = runs(&case.yt_log());
    assert_eq!(yt.len(), 1, "{case_name}: {yt:?}");
    let run = &yt[0];
    assert!(run.contains(&url), "{case_name}: the master: {run:?}");
    assert_eq!(
        after(run, "-f").map(str::to_string),
        Some(format!("bv*,ba[language={language}]")),
        "{case_name}: {run:?}"
    );
    let sorted = run.windows(2).any(|w| w[0] == "-S" && w[1] == "res:720");
    assert_eq!(sorted, quality == "720", "{case_name}: {run:?}");
    let joins = case.joins();
    assert_eq!(joins.len(), 1, "{case_name}: {joins:?}");
    assert_eq!(
        after(&joins[0], "-metadata:s:a:0").map(str::to_string),
        Some(format!("language={code}")),
        "{case_name}: {joins:?}"
    );
    let show = case.dest.path().join("Dub Show");
    assert_eq!(
        std::fs::read(show.join("Dub Show Episode 1.mp4")).expect("published"),
        b"joined",
        "{case_name}"
    );
    assert_eq!(
        visible(&show),
        vec!["Dub Show Episode 1.mp4".to_string()],
        "{case_name}"
    );
}

#[tokio::test]
async fn a_master_without_codecs_downloads_split_in_either_audio_at_any_quality() {
    for (master, which) in [
        (ENGLISH_DEFAULT, "English default"),
        (FIFTEEN_TRACKS, "fifteen tracks"),
    ] {
        for mode in ["sub", "dub"] {
            for quality in ["720", "best"] {
                downloads_split(master, which, mode, quality).await;
            }
        }
    }
}

#[tokio::test]
async fn a_master_with_codecs_downloads_split_too() {
    for mode in ["sub", "dub"] {
        for quality in ["720", "best"] {
            downloads_split(JAPANESE_DEFAULT, "Japanese default", mode, quality).await;
        }
    }
}

/// The tools' own read of the master, before they start, fails: the
/// resolve, which read the master already, said its audio sits in
/// renditions of their own, so the download still goes through the
/// split, taking the audio yt-dlp chooses when no language is known.
#[tokio::test]
async fn a_failed_read_of_the_master_before_the_tools_still_splits() {
    let mock = MockServer::start().await;
    Mock::given(method("GET"))
        .and(path("/x/master.m3u8"))
        .respond_with(ResponseTemplate::new(500))
        .mount(&mock)
        .await;
    let url = format!("{}/x/master.m3u8", mock.uri());
    let mut table = TableProvider::one_show("", ("dub-show-31", "Dub Show"), &[(3101, 1)], &[], "")
        .stream(3101, "dub", &url)
        .playlist(&url, ENGLISH_DEFAULT.to_string());
    let parsed = m3u8_rs::parse_master_playlist_res(ENGLISH_DEFAULT.as_bytes()).expect("a master");
    for variant in &parsed.variants {
        let at = format!("{}/x/{}", mock.uri(), variant.uri);
        table = table.playlist(&at, "#EXTM3U\n".to_string());
    }
    let provider = std::sync::Arc::new(table);
    let td = tempfile::tempdir().expect("td");
    let state = state_for(&td, &provider);
    let case = Case::new(&[Yt::Both], Ff::Writes, Ff::Writes);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Dub Show",
        "episode": "1",
        "mode": "dub",
        "quality": "720",
        "download_dir": case.dest.path().to_string_lossy(),
    }))
    .expect("args");
    download_with_tools(
        &state,
        &args,
        &case.bin.path().display().to_string(),
        |_| {},
    )
    .await
    .expect("the download runs");
    let yt = runs(&case.yt_log());
    assert_eq!(yt.len(), 1, "{yt:?}");
    assert_eq!(after(&yt[0], "-f"), Some("bv*,ba"), "{yt:?}");
    let joins = case.joins();
    assert_eq!(joins.len(), 1, "{joins:?}");
    // No language is known, so none is tagged.
    assert_eq!(after(&joins[0], "-metadata:s:a:0"), None, "{joins:?}");
    let show = case.dest.path().join("Dub Show");
    assert_eq!(
        std::fs::read(show.join("Dub Show Episode 1.mp4")).expect("published"),
        b"joined"
    );
}
