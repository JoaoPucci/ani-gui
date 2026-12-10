//! A dub play's walk on an install whose self-check keeps a record
//! (section 5.4): which plays it counts, which it samples, and a source
//! it caught judged as checked.

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use super::fake::{log, pool, show, url_of, Answer, Fake, Log, PLAY};
use super::*;
use crate::error::AniError;
use crate::sources::dub::install::{self, Record, Watched};
use crate::sources::dub::StreamFiles;
use crate::sources::{Audio, EpisodeAsk};

const COPIED_SUB: &str = include_str!("../../../tests/fixtures/hls/dub/copied_sub_dub.m3u8");
const THREE_TRACKS: &str = include_str!("../../../tests/fixtures/hls/dub/three_tracks.m3u8");

/// The first source in the registry's order, whose dub is trusted; the
/// one after it is checked.
fn trusted() -> SourceId {
    crate::sources::registry::ORDER[0]
}
fn checked() -> SourceId {
    crate::sources::registry::ORDER[1]
}

/// Stream files by address, the same file for a source's sub and dub.
#[derive(Default)]
struct Files {
    text: HashMap<String, String>,
    bytes: HashMap<String, Vec<u8>>,
}

impl Files {
    /// `id`'s file for episode 1, served as `master` for its sub and its
    /// dub alike: three segments of a 360 rendition.
    fn copied(mut self, id: SourceId, master: &str) -> Self {
        let base = format!("https://{}.test/360/", id.label());
        self.text.insert(url_of(id, "1"), master.into());
        self.text.insert(
            format!("{base}index.m3u8"),
            "#EXTM3U\n#EXTINF:10.0,\na.ts\n#EXTINF:10.0,\nb.ts\n#EXTINF:10.0,\nc.ts\n#EXT-X-ENDLIST\n"
                .into(),
        );
        for (name, fill) in [("a", 1u8), ("b", 2), ("c", 3)] {
            let mut packet = vec![0x47];
            packet.extend(std::iter::repeat_n(fill, 187));
            self.bytes.insert(format!("{base}{name}.ts"), packet);
        }
        self
    }

    fn master(mut self, id: SourceId, master: &str) -> Self {
        self.text.insert(url_of(id, "1"), master.into());
        self
    }
}

#[async_trait::async_trait]
impl StreamFiles for Files {
    async fn text(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<(String, String), AniError> {
        self.text
            .get(url)
            .map(|body| (body.clone(), url.to_string()))
            .ok_or(AniError::Upstream { status: 404 })
    }

    async fn bytes(&self, _: &Cx, url: &str, _: Option<&str>) -> Result<Vec<u8>, AniError> {
        self.bytes.get(url).cloned().ok_or(AniError::Network)
    }
}

fn seats(log: &Arc<Mutex<Log>>, files: Files, answers: [Answer; 3]) -> Vec<Seat> {
    let files = Arc::new(files) as Arc<dyn StreamFiles>;
    crate::sources::registry::ORDER
        .iter()
        .zip(answers)
        .map(|(id, answer)| Fake::new(*id, answer, log).files(Arc::clone(&files)).seat())
        .collect()
}

fn serves() -> Answer {
    super::fake::serve(None)
}

fn none() -> Answer {
    Answer::Fail(SourceError::NoSuchEpisode)
}

fn dub_ask() -> EpisodeAsk {
    EpisodeAsk {
        audio: Audio::Dub,
        ..super::fake::ask("1")
    }
}

async fn play(
    pool: &SqlitePool,
    seats: &[Seat],
    ask: &EpisodeAsk,
    install: &Path,
) -> Result<(Played, Option<crate::sources::dub::Sample>), Unserved> {
    let show = show();
    let asked = Asked {
        show: &show,
        ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    run_sampling(pool, seats, &asked, Since::now(), &mut |_| {}, install).await
}

/// An install whose record gives `id` the offset `offset` and, when
/// `caught`, a hit that put it under the full check.
fn install_with(dir: &Path, id: SourceId, offset: u64, caught: bool) {
    let mut record = Record::default();
    record.sources.insert(
        id.label().to_string(),
        Watched {
            offset: Some(offset),
            full_check_since: caught.then_some(1),
            ..Watched::default()
        },
    );
    std::fs::write(
        install::path_in(dir),
        serde_json::to_vec(&record).expect("record"),
    )
    .expect("seed the record");
}

fn watched(dir: &Path, id: SourceId) -> Watched {
    install::read(dir)
        .sources
        .get(id.label())
        .cloned()
        .unwrap_or_default()
}

fn audios(log: &Arc<Mutex<Log>>) -> Vec<(SourceId, Audio)> {
    log.lock()
        .expect("the log")
        .asked
        .iter()
        .map(|(id, ask)| (*id, ask.audio))
        .collect()
}

#[tokio::test]
async fn a_first_silent_dub_from_a_trusted_source_is_counted_and_sampled_on_its_turn() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, false);
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, trusted());
    let sample = sample.expect("offset 0 samples the first play");
    assert_eq!(sample.source.descriptor().id, trusted());
    assert_eq!(sample.served, played.served);
    assert_eq!(sample.ask.audio, Audio::Dub);
    assert_eq!(sample.ask.episode, "1");
    assert_eq!(sample.show.kitsu_id, "7");
    assert!(sample.spot.is_some(), "where the source keeps its notes");
    assert!(
        audios(&log).iter().all(|(_, audio)| *audio == Audio::Dub),
        "nothing checked during the play"
    );
    let kept = watched(dir.path(), trusted());
    assert_eq!((kept.seen, kept.sampled), (1, 1));
}

#[tokio::test]
async fn a_first_play_off_its_turn_is_counted_and_not_sampled_and_a_second_not_counted() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 19, false);
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none(), "offset 19 samples the second play");
    assert_eq!(watched(dir.path(), trusted()).seen, 1);
    // The same file again: kept unchecked, no first play.
    let (_, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none());
    assert_eq!(watched(dir.path(), trusted()).seen, 1, "not counted again");
}

#[tokio::test]
async fn a_first_play_counted_with_no_record_draws_an_offset_and_keeps_it() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    let kept = watched(dir.path(), trusted());
    assert_eq!(kept.seen, 1);
    assert!(kept.offset.is_some_and(|o| o < 20), "{kept:?}");
}

#[tokio::test]
async fn a_sub_play_a_declared_dub_and_a_checked_sources_dub_are_never_counted() {
    let dir = tempfile::tempdir().expect("dir");
    install_with(dir.path(), trusted(), 0, false);
    // A sub play.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let seats_sub = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &seats_sub, &super::fake::ask("1"), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none());
    // A dub declaring its tracks.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let declared = seats(
        &log,
        Files::default().master(trusted(), THREE_TRACKS),
        [serves(), none(), none()],
    );
    let (_, sample) = play(&pool, &declared, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert!(sample.is_none());
    // A checked source's silent dub, real by its layout: the trusted
    // source has nothing.
    let (pool, log) = (super::fake::pool(), super::fake::log());
    let real = seats(
        &log,
        Files::default().master(checked(), COPIED_SUB),
        [none(), serves(), none()],
    );
    let (played, sample) = play(&pool, &real, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, checked());
    assert!(sample.is_none());
    assert_eq!(watched(dir.path(), trusted()).seen, 0);
    assert_eq!(watched(dir.path(), checked()).seen, 0);
}

#[tokio::test]
async fn a_first_unchecked_file_the_length_check_passes_over_is_not_counted() {
    // The trusted source's silent dub is far from Kitsu's length; the
    // checked source's, declaring its tracks, is near it and plays.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, false);
    let far = super::fake::serve(Some(85.0 * 60.0));
    let near = super::fake::serve(Some(24.5 * 60.0));
    let seats = seats(
        &log,
        Files::default()
            .copied(trusted(), COPIED_SUB)
            .master(checked(), THREE_TRACKS),
        [far, near, none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(played.source, checked());
    assert!(sample.is_none());
    assert_eq!(watched(dir.path(), trusted()).seen, 0);
}

#[tokio::test]
async fn a_trusted_source_the_self_check_caught_has_its_silent_dubs_checked_in_the_play() {
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    install_with(dir.path(), trusted(), 0, true);
    let seats = seats(
        &log,
        Files::default()
            .copied(trusted(), COPIED_SUB)
            .master(checked(), THREE_TRACKS),
        [serves(), serves(), none()],
    );
    let (played, sample) = play(&pool, &seats, &dub_ask(), dir.path())
        .await
        .expect("served");
    assert_eq!(
        played.source,
        checked(),
        "the caught source's fake passed over"
    );
    assert!(sample.is_none());
    assert!(
        audios(&log).contains(&(trusted(), Audio::Sub)),
        "its sub asked to compare"
    );
    assert_eq!(watched(dir.path(), trusted()).seen, 0, "nothing counted");
}

#[tokio::test]
async fn a_play_with_no_install_counts_nothing_and_writes_no_record() {
    // A download and a hand-off resolve with no record: what the
    // sources answer is unchanged, and no record is written.
    let (pool, log, dir) = (pool(), log(), tempfile::tempdir().expect("dir"));
    let seats = seats(
        &log,
        Files::default().copied(trusted(), COPIED_SUB),
        [serves(), none(), none()],
    );
    let show = show();
    let ask = dub_ask();
    let asked = Asked {
        show: &show,
        ask: &ask,
        cx: PLAY,
        copies: Copies::FallBack,
    };
    let played = run(&pool, &seats, &asked, &mut |_| {})
        .await
        .expect("served");
    assert_eq!(played.source, trusted());
    assert!(!install::path_in(dir.path()).exists());
}
