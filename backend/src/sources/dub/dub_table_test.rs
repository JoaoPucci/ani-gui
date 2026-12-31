//! The dub check held to a written table, over every combination of
//! these: the verdict kept of the file before (none, a dub, the sub,
//! played unchecked), what the file's master declares of its audio (or
//! that it could not be read), whether the source's dub is trusted by
//! its descriptor, checked by it, or trusted by it and handed in as
//! checked (as a play hands in a source the self-check caught on this
//! install, [`super::install`]), whether the same source serves its
//! sub, in the copy the dub is in or another, how the two are cut,
//! whether their segments a third and two thirds in are the same,
//! different or unreadable, and whether the reads finish within the
//! check's time.
//!
//! For each it holds what the play does with the file, whether it
//! plays unchecked, what verdict is kept of it, and whether it is
//! noted as no dub where the plan reads it.
//!
//! Every case's source hands out its files, and its masters share a
//! height. A source that hands out none, masters that share no height
//! or set a master beside a media playlist, and segments too small to
//! say anything are each held in the tests beside this one.
//!
//! The check runs only in the video sources' mode; with the switch off
//! a play never judges a file.

use super::*;

/// What the file's master declares of its audio.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Declares {
    /// A track a dub play can start on.
    Track,
    /// Every track Japanese.
    JapaneseOnly,
    /// Tracks naming no language beside none in another.
    Unclear,
    /// Nothing of its audio.
    Silent,
    /// The master could not be read.
    Unread,
}

/// How the check treats the source's dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Trust {
    /// Trusted by its descriptor.
    Trusted,
    /// Checked by its descriptor.
    Checked,
    /// Trusted by its descriptor, and handed in as checked.
    Caught,
}

/// Whether, and in what copy, the source serves its sub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Sub {
    /// In the copy the dub is in.
    Served,
    /// Not at all.
    NotServed,
    /// In another copy.
    AnotherCopy,
}

/// What a pair of segments at one place reads as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Segments {
    Same,
    Different,
    /// The dub's segment could not be read.
    Unreadable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Case {
    /// The verdict kept of the file before it is judged.
    before: Option<Kept>,
    declares: Declares,
    trust: Trust,
    sub: Sub,
    /// Whether the sub is cut as the dub is.
    same_layout: bool,
    third: Segments,
    two_thirds: Segments,
    /// Whether the sub's playlist answers within the check's time.
    in_time: bool,
}

/// What judging a case's file came to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Came {
    judged: Judged,
    unchecked: bool,
    kept: Option<Kept>,
    /// The mark noted beside the known-bad note: whether the sub was
    /// seen, when it is noted as no dub.
    no_dub: Option<bool>,
}

const ALL_JAPANESE: &str = "#EXTM3U\n\
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",URI=\"ja.m3u8\"\n\
    #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";

const UNCLEAR: &str = "#EXTM3U\n\
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",LANGUAGE=\"ja\",DEFAULT=YES,URI=\"ja.m3u8\"\n\
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Track 2\",URI=\"t2.m3u8\"\n\
    #EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=640x360,AUDIO=\"a\"\nv.m3u8\n";

const ONE_SEGMENT: &str = "#EXTM3U\n#EXTINF:9.5,\na.ts\n#EXT-X-ENDLIST\n";

/// The sub's and the dub's segment at segment `i`, as `read` says.
fn segments_at(host: Host, i: usize, read: Segments) -> Host {
    let host = host.with(&segment_url("sub", i), Reply::Bytes(segment(b"", 7)));
    match read {
        Segments::Same => host.with(&segment_url("dub", i), Reply::Bytes(segment(b"GIF89a", 7))),
        Segments::Different => {
            host.with(&segment_url("dub", i), Reply::Bytes(segment(b"GIF89a", 8)))
        }
        Segments::Unreadable => host.with(&segment_url("dub", i), Reply::Fail),
    }
}

impl Case {
    fn host(self) -> Host {
        let master = match self.declares {
            Declares::Track => THREE_TRACKS,
            Declares::JapaneseOnly => ALL_JAPANESE,
            Declares::Unclear => UNCLEAR,
            Declares::Silent | Declares::Unread => COPIED_SUB,
        };
        let sub_media = match (self.in_time, self.same_layout) {
            (false, _) => Reply::Hang,
            (true, true) => Reply::Text(media("")),
            (true, false) => Reply::Text(ONE_SEGMENT.into()),
        };
        let dub_master = if self.declares == Declares::Unread {
            Reply::Fail
        } else {
            Reply::Text(master.into())
        };
        let host = Host::default()
            .with(DUB_MASTER, dub_master)
            .with(SUB_MASTER, Reply::Text(COPIED_SUB.into()))
            .with(DUB_MEDIA, Reply::Text(media("")))
            .with(SUB_MEDIA, sub_media);
        let host = segments_at(host, 3, self.third);
        segments_at(host, 6, self.two_thirds)
    }

    /// Whether the source is trusted by its descriptor, and whether the
    /// check trusts it.
    const fn trusts(self) -> (bool, bool) {
        match self.trust {
            Trust::Trusted => (true, true),
            Trust::Checked => (false, false),
            Trust::Caught => (true, false),
        }
    }

    /// The written table.
    fn decided(self) -> Came {
        let (_, trusted) = self.trusts();
        let kept = |kept: Kept| Came {
            kept: Some(kept),
            ..Came {
                judged: Judged::Plays,
                unchecked: false,
                kept: None,
                no_dub: None,
            }
        };
        // A verdict kept before answers with nothing read.
        match self.before {
            Some(Kept::Real) => return kept(Kept::Real),
            Some(Kept::SameAsSub) => {
                return Came {
                    judged: Judged::NotADub { sub_served: true },
                    ..kept(Kept::SameAsSub)
                }
            }
            Some(Kept::Unchecked) if trusted => {
                return Came {
                    unchecked: true,
                    ..kept(Kept::Unchecked)
                }
            }
            Some(Kept::Unchecked) | None => {}
        }
        // What is read now: a verdict written replaces the one kept.
        let plays = Came {
            judged: Judged::Plays,
            unchecked: false,
            kept: self.before,
            no_dub: None,
        };
        let real = Came {
            kept: Some(Kept::Real),
            ..plays
        };
        match self.declares {
            Declares::Track => return real,
            Declares::Unclear | Declares::Unread => return plays,
            Declares::JapaneseOnly => {
                return Came {
                    judged: Judged::NotADub { sub_served: false },
                    no_dub: Some(false),
                    ..plays
                }
            }
            Declares::Silent => {}
        }
        if self.trust == Trust::Trusted {
            return Came {
                unchecked: true,
                kept: Some(Kept::Unchecked),
                ..plays
            };
        }
        if self.sub != Sub::Served || !self.in_time {
            return plays;
        }
        if !self.same_layout {
            return real;
        }
        match (self.third, self.two_thirds) {
            (Segments::Different, _) => real,
            (Segments::Same, Segments::Same) => Came {
                judged: Judged::NotADub { sub_served: true },
                kept: Some(Kept::SameAsSub),
                no_dub: Some(true),
                ..plays
            },
            _ => plays,
        }
    }

    async fn judged(self) -> Came {
        let pool = pool();
        let host = Arc::new(self.host());
        let (by_descriptor, trusted) = self.trusts();
        let mut source = Teller::new(by_descriptor, &host);
        match self.sub {
            Sub::Served => {}
            Sub::NotServed => source.sub = Err(SourceError::NoSuchEpisode),
            Sub::AnotherCopy => {
                source.by_copy = Some(|_| {
                    Served::stood_in(SUB_MASTER.into(), None, Vec::new()).in_copy("uncensored")
                });
            }
        }
        if let Some(before) = self.before {
            kept::keep(&pool, &file_key(source.id), before);
        }
        let show = show();
        let ask = dub_ask();
        let spot = spot(source.id);
        let judging = Judging {
            pool: &pool,
            source: &source,
            cx: cx(),
            show: &show,
            ask: &ask,
            spot: Some(&spot),
            now: NOW,
            reads: READS,
        };
        let served = Served::stood_in(DUB_MASTER.into(), None, Vec::new());
        // Under paused time a read that hangs past the check's cut
        // would hang the test: bounded, it fails instead.
        let judgment = tokio::time::timeout(READS * 3, judge_trusting(&judging, &served, trusted))
            .await
            .expect("the check ends within its time");
        let no_dub = noted_no_dub(&pool, source.id)
            .then(|| kept::no_dub(&pool, &spot))
            .flatten();
        Came {
            judged: judgment.judged,
            unchecked: judgment.unchecked,
            kept: kept_of(&pool, source.id),
            no_dub,
        }
    }
}

fn every_case() -> Vec<Case> {
    let befores = [
        None,
        Some(Kept::Real),
        Some(Kept::SameAsSub),
        Some(Kept::Unchecked),
    ];
    let declares = [
        Declares::Track,
        Declares::JapaneseOnly,
        Declares::Unclear,
        Declares::Silent,
        Declares::Unread,
    ];
    let subs = [Sub::Served, Sub::NotServed, Sub::AnotherCopy];
    let trusts = [Trust::Trusted, Trust::Checked, Trust::Caught];
    let reads = [Segments::Same, Segments::Different, Segments::Unreadable];
    let mut cases = Vec::new();
    for before in befores {
        for declares in declares {
            for trust in trusts {
                for sub in subs {
                    for same_layout in [true, false] {
                        for third in reads {
                            for two_thirds in reads {
                                for in_time in [true, false] {
                                    cases.push(Case {
                                        before,
                                        declares,
                                        trust,
                                        sub,
                                        same_layout,
                                        third,
                                        two_thirds,
                                        in_time,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }
    }
    cases
}

#[tokio::test(start_paused = true)]
async fn every_combination_of_the_axes_comes_to_what_the_table_says() {
    let cases = every_case();
    let mut differing = Vec::new();
    for case in &cases {
        let came = case.judged().await;
        let want = case.decided();
        if came != want {
            differing.push(format!("{case:?}:\n  came    {came:?}\n  decided {want:?}"));
        }
    }
    assert_eq!(cases.len(), 4 * 5 * 3 * 3 * 2 * 3 * 3 * 2);
    assert!(
        differing.is_empty(),
        "{} of {} cases differ from the table, the first:\n{}",
        differing.len(),
        cases.len(),
        differing
            .iter()
            .take(10)
            .cloned()
            .collect::<Vec<_>>()
            .join("\n")
    );
}

#[tokio::test(start_paused = true)]
async fn a_check_out_of_time_ends_within_its_time() {
    let case = Case {
        before: None,
        declares: Declares::Silent,
        trust: Trust::Checked,
        sub: Sub::Served,
        same_layout: true,
        third: Segments::Same,
        two_thirds: Segments::Same,
        in_time: false,
    };
    let started = tokio::time::Instant::now();
    assert_eq!(case.judged().await, case.decided());
    assert!(
        started.elapsed() <= READS + std::time::Duration::from_secs(1),
        "{:?}",
        started.elapsed()
    );
}
