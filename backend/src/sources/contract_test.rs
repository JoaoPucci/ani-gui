//! The contract's own words: the audio a show is asked in, the number
//! an ask names, the languages a served stream lists, and which
//! failure says anything about a source's health.

use super::*;
use crate::scraper::provider::SubtitleTrack;

#[test]
fn an_audio_is_the_mode_the_site_clients_take() {
    assert_eq!(Audio::Sub.mode(), "sub");
    assert_eq!(Audio::Dub.mode(), "dub");
    assert_eq!(Audio::for_mode("sub"), Some(Audio::Sub));
    assert_eq!(Audio::for_mode("dub"), Some(Audio::Dub));
    for other in ["", "raw", "SUB", "Dub", " sub", "sub ", "subbed"] {
        assert_eq!(Audio::for_mode(other), None, "{other:?}");
    }
}

fn ask(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.to_string(),
        audio: Audio::Sub,
        quality: "best".to_string(),
        version: None,
        captions: crate::sources::contract::Captions::default(),
        budget: crate::sources::contract::Budget::default(),
    }
}

#[test]
fn an_ask_names_a_number_only_for_a_numbered_episode() {
    for (episode, number) in [("1", 1), ("7", 7), ("1180", 1180), ("007", 7)] {
        assert_eq!(ask(episode).number(), Some(number), "{episode:?}");
    }
    for episode in [
        "",
        "0",
        "00",
        "12.5",
        "-1",
        "+1",
        " 7",
        "7 ",
        "7a",
        "٧",
        "4294967296",
    ] {
        assert_eq!(ask(episode).number(), None, "{episode:?}");
    }
}

fn track(lang: &str) -> SubtitleTrack {
    SubtitleTrack {
        lang: lang.to_string(),
        label: lang.to_uppercase(),
        default: false,
        url: format!("https://cdn.example/subs/{lang}.vtt"),
    }
}

fn served(languages: &[&str]) -> Served {
    Served {
        stream: ResolvedStream {
            url: "https://cdn.example/master.m3u8".to_string(),
            referer: None,
            subtitles: languages.iter().map(|l| track(l)).collect(),
            read_from: Default::default(),
            separate_audio: false,
        },
        length_secs: Some(1420.5),
        audio_languages: Vec::new(),
        listed: None,
    }
}

#[test]
fn a_served_streams_subtitle_languages_are_its_tracks_languages_once_each_in_order() {
    assert_eq!(
        served(&["en", "pt", "en", "es", "pt"]).subtitle_languages(),
        ["en", "pt", "es"]
    );
    assert!(served(&[]).subtitle_languages().is_empty());
}

#[test]
fn only_a_source_that_could_not_be_reached_counts_against_its_health() {
    assert!(SourceError::Unreachable(AniError::Timeout).feeds_health());
    assert!(SourceError::Unreachable(AniError::Upstream { status: 503 }).feeds_health());
    for answered in [
        SourceError::NotCarried,
        SourceError::NoSuchEpisode,
        SourceError::Inconclusive,
    ] {
        assert!(!answered.feeds_health(), "{answered:?}");
    }
}

#[test]
fn a_failure_to_reach_a_source_keeps_what_went_wrong() {
    let failure = SourceError::Unreachable(AniError::Upstream { status: 503 });
    let cause = std::error::Error::source(&failure).expect("the cause is kept");
    assert_eq!(
        cause.to_string(),
        AniError::Upstream { status: 503 }.to_string()
    );
    assert!(std::error::Error::source(&SourceError::NotCarried).is_none());
}

// A source is asked through the trait alone, from any task: the
// contract holds no generic method and no borrowed state that would
// keep it from being boxed or sent.
const _: fn(&dyn Source) = |_| {};
const _: fn() = || {
    fn sent_and_shared<T: ?Sized + Send + Sync>() {}
    sent_and_shared::<dyn Source>();
    sent_and_shared::<Box<dyn Source>>();
};

fn survey(reach: Option<u32>, extras: &[&str]) -> Survey {
    Survey {
        reach,
        extras: extras.iter().map(ToString::to_string).collect(),
        versions: Vec::new(),
    }
}

#[test]
fn a_survey_holds_something_when_it_reaches_an_episode_or_lists_an_extra() {
    assert!(survey(Some(12), &[]).holds_anything());
    assert!(survey(Some(0), &["0.5"]).holds_anything());
    assert!(!survey(Some(0), &[]).holds_anything());
}

#[test]
fn a_survey_whose_reach_was_not_read_still_holds_the_show() {
    // The source found the show and could not say how far it goes:
    // the show is there, and its count is nobody's to state.
    assert!(survey(None, &[]).holds_anything());
}

#[test]
fn a_copy_of_a_show_says_its_label_its_address_and_whether_it_has_the_audio() {
    let copy = Version {
        label: "uncensored".to_string(),
        key: "a-show-uncensored-18543".to_string(),
        in_audio: Some(false),
    };
    let listed = Survey {
        versions: vec![copy.clone()],
        ..survey(Some(12), &[])
    };
    assert_eq!(listed.versions, [copy]);
}

#[test]
fn a_list_that_names_nothing_for_the_show_denies_it_as_not_carrying_it_does() {
    // Both say the show is not on the source. They are told apart
    // because one is read off the source's answer and the other is
    // inferred from the names its list holds, which the source does
    // not keep and is asked again on the next look.
    assert!(SourceError::NotCarried.denies_the_show());
    assert!(SourceError::NothingNamed.denies_the_show());
    for other in [
        SourceError::Unreachable(AniError::Timeout),
        SourceError::NoSuchEpisode,
        SourceError::Inconclusive,
    ] {
        assert!(!other.denies_the_show(), "{other:?}");
    }
    // The list answered: nothing here counts against its health.
    assert!(!SourceError::NothingNamed.feeds_health());
}

#[test]
fn a_check_again_viewers_or_quiet_is_the_only_request_kept_facts_do_not_answer() {
    // The released check takes a viewer's as a flag on the show page's
    // request: the viewer pressed an episode the count says is not
    // there, and replaying the count back confirms it without anyone
    // having looked. The quiet check beside a guessed card's play asks
    // what the site says now in the same way.
    assert!(!RequestClass::Recheck.kept_answers());
    assert!(!RequestClass::QuietRecheck.kept_answers());
    for class in [
        RequestClass::ViewerPlay,
        RequestClass::Preparing,
        RequestClass::ShowPage,
        RequestClass::CardCheck,
    ] {
        assert!(class.kept_answers(), "{class:?}");
    }
}

/// A source that answers only what every source must: the contract's
/// defaults answer the rest.
struct Plain;

#[async_trait::async_trait]
impl Source for Plain {
    fn descriptor(&self) -> &'static Descriptor {
        crate::sources::registry::ORDER[0].descriptor()
    }

    async fn carries(&self, _: &Cx, _: &ShowQuery, _: Audio) -> Result<bool, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn survey(
        &self,
        _: &Cx,
        _: &ShowQuery,
        _: Audio,
        _: Ceiling,
    ) -> Result<Survey, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn resolve(&self, _: &Cx, _: &ShowQuery, _: &EpisodeAsk) -> Result<Served, SourceError> {
        Err(SourceError::Inconclusive)
    }
}

#[tokio::test]
async fn a_source_that_says_nothing_of_its_streams_reads_none_of_them() {
    let cx = Cx {
        class: RequestClass::ViewerPlay,
        site: SiteAccess::Open,
    };
    assert_eq!(
        Plain.measure(&cx, &served(&[])).await,
        Some(1420.5),
        "the length it served with, asking nothing"
    );
    let mut unmeasured = served(&[]);
    unmeasured.length_secs = None;
    assert_eq!(Plain.measure(&cx, &unmeasured).await, None);
    assert!(
        Plain.files().is_none(),
        "no reader: a silent dub from it plays unjudged"
    );
}

#[tokio::test]
async fn a_source_with_no_list_of_its_own_names_no_pages_and_cannot_say_a_file() {
    let cx = Cx {
        class: RequestClass::ViewerPlay,
        site: SiteAccess::Open,
    };
    let show = crate::offer::run::fake::show();
    assert_eq!(
        Plain.embeds(&cx, &show, Audio::Sub, 1).await,
        None,
        "no rows to read: a check finds no page its yes stands on"
    );
    let passed: &Passed = &|_| false;
    assert_eq!(
        Plain.captioned(&cx, &show, &ask("1"), passed).await,
        Captioned::Unknown,
        "the play asks it the ordinary way instead"
    );
}
