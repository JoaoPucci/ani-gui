//! Who is asked what, from sources built here: each records every
//! question it was put, says what the test tells it to, and keeps
//! what it said as a real source would.

use std::sync::Mutex;

use async_trait::async_trait;

use super::*;
use crate::commands::availability::AvailabilityArgs;
use crate::commands::held_fill::{collect, wait_any};
use crate::error::AniError;
use crate::offer::merge::{Reason, Standing, Unsettled, Withheld};
use crate::offer::testing::{state_switched, NOWHERE};
use crate::sources::{
    registry, Addressing, Cx, Descriptor, EpisodeAsk, Filing, Served, ShowQuery, SiteAccess,
    Source, SourceError, Survey,
};

/// What a source built here says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Says {
    /// It reaches this episode.
    Reach(u32),
    /// It has the show and did not read how far.
    Unread,
    NotCarried,
    NothingNamed,
    /// Its site did not answer.
    Down,
    /// Nothing that settles anything.
    Nothing,
}

impl Says {
    fn answer(self) -> Result<Survey, SourceError> {
        let survey = |reach| Survey {
            reach,
            extras: Vec::new(),
            versions: Vec::new(),
        };
        match self {
            Self::Reach(reach) => Ok(survey(Some(reach))),
            Self::Unread => Ok(survey(None)),
            Self::NotCarried => Err(SourceError::NotCarried),
            Self::NothingNamed => Err(SourceError::NothingNamed),
            Self::Down => Err(SourceError::Unreachable(AniError::Network)),
            Self::Nothing => Err(SourceError::Inconclusive),
        }
    }

    /// Whether a source keeps this once its site has said it.
    const fn is_kept(self) -> bool {
        matches!(self, Self::Reach(_) | Self::Unread | Self::NotCarried)
    }
}

/// How many answers a site gives at once, which a test takes all of
/// to hold its answers back.
const OPEN_WIDE: u32 = 64;

/// One question a source was put.
type Put = (RequestClass, SiteAccess, Audio);

pub(crate) struct Fake {
    descriptor: &'static Descriptor,
    /// What its site says, in each audio.
    site: [Says; 2],
    /// What it has kept, in each audio.
    kept: Mutex<[Option<Says>; 2]>,
    put: Mutex<Vec<Put>>,
    shown: Mutex<Option<ShowQuery>>,
    /// Held shut while a test wants the site's answer to stay out.
    gate: tokio::sync::Semaphore,
}

const fn slot(audio: Audio) -> usize {
    match audio {
        Audio::Sub => 0,
        Audio::Dub => 1,
    }
}

impl Fake {
    fn new(descriptor: &'static Descriptor, sub: Says) -> Arc<Self> {
        Arc::new(Self {
            descriptor,
            site: [sub, Says::NotCarried],
            kept: Mutex::new([None, None]),
            put: Mutex::new(Vec::new()),
            shown: Mutex::new(None),
            gate: tokio::sync::Semaphore::new(OPEN_WIDE as usize),
        })
    }

    /// Asked by tracker number: the first such source, or the second.
    pub(crate) fn numbered(nth: usize, sub: Says) -> Arc<Self> {
        let descriptor = registry::descriptors()
            .filter(|d| d.addressing == Addressing::ByTrackerNumber)
            .nth(nth)
            .expect("two sources are asked by number");
        Self::new(descriptor, sub)
    }

    /// With a list of its own.
    pub(crate) fn listing(sub: Says) -> Arc<Self> {
        let descriptor = registry::descriptors()
            .find(|d| d.addressing == Addressing::ByOwnListing)
            .expect("a source has a list of its own");
        Self::new(descriptor, sub)
    }

    /// Hold the site's answers back until what this returns is
    /// dropped.
    pub(crate) async fn hold_back(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.gate.acquire_many(OPEN_WIDE).await.expect("the gate")
    }

    fn keeping(self: Arc<Self>, audio: Audio, says: Says) -> Arc<Self> {
        self.kept.lock().expect("kept")[slot(audio)] = Some(says);
        self
    }

    fn put(&self) -> Vec<Put> {
        self.put.lock().expect("put").clone()
    }

    /// The sites asked, in the audio the test's questions are in.
    fn sites(&self) -> Vec<SiteAccess> {
        self.put()
            .into_iter()
            .filter(|(_, _, audio)| *audio == Audio::Sub)
            .map(|(_, site, _)| site)
            .collect()
    }
}

#[async_trait]
impl Source for Fake {
    fn descriptor(&self) -> &'static Descriptor {
        self.descriptor
    }

    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError> {
        self.survey(cx, show, audio, Ceiling::Unknown)
            .await
            .map(|survey| survey.holds_anything())
    }

    async fn survey(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        _ceiling: Ceiling,
    ) -> Result<Survey, SourceError> {
        self.put
            .lock()
            .expect("put")
            .push((cx.class, cx.site, audio));
        *self.shown.lock().expect("shown") = Some(show.clone());
        if cx.site == SiteAccess::Closed {
            let kept = self.kept.lock().expect("kept")[slot(audio)];
            return kept.unwrap_or(Says::Nothing).answer();
        }
        let _through = self.gate.acquire().await.expect("the gate");
        let says = self.site[slot(audio)];
        if says.is_kept() {
            self.kept.lock().expect("kept")[slot(audio)] = Some(says);
        }
        says.answer()
    }

    async fn resolve(
        &self,
        _cx: &Cx,
        _show: &ShowQuery,
        _ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        Err(SourceError::Inconclusive)
    }
}

pub(crate) fn seat(source: &Arc<Fake>) -> Seated {
    Seated {
        source: Arc::clone(source) as Arc<dyn Source>,
        standing: Standing::Usable,
    }
}

fn down(source: &Arc<Fake>) -> Seated {
    Seated {
        standing: Standing::Unusable,
        ..seat(source)
    }
}

/// A show alone on MyAnimeList entry 1, as far as `ceiling`.
pub(crate) fn show(ceiling: Ceiling) -> Show {
    let ask = Ask {
        kitsu_id: "7",
        title: "A Show",
        aliases: &[],
        episode: None,
    };
    Show {
        query: ShowQuery {
            mal_id: Some(1),
            filing: Filing::Alone,
            episode_count: Some(12),
            ..Show::unread(&ask).query
        },
        ceiling,
    }
}

const FINISHED: Ceiling = Ceiling::Count(12);

/// The show page's question.
pub(crate) fn page() -> Question {
    Question {
        released: AvailabilityArgs {
            title: "A Show".to_string(),
            mode: "sub".to_string(),
            alt_titles: Vec::new(),
            episode_count: Some(12),
            year: Some(1998),
            subtype: Some("TV".to_string()),
            kitsu_id: Some("7".to_string()),
            status: None,
            background: false,
            bypass_cache: false,
        },
        viewer: Viewer::default(),
    }
}

fn card() -> Question {
    let mut asked = page();
    asked.released.background = true;
    asked
}

fn again() -> Question {
    let mut asked = page();
    asked.released.bypass_cache = true;
    asked
}

use SiteAccess::{Closed, Open};

#[tokio::test]
async fn the_first_source_reaching_the_ceiling_leaves_the_second_unasked() {
    let state = state_switched(NOWHERE, true);
    let (first, second) = (
        Fake::numbered(0, Says::Reach(12)),
        Fake::numbered(1, Says::Reach(12)),
    );
    let offer = answer(
        &state,
        &page(),
        &show(FINISHED),
        &[seat(&first), seat(&second)],
    )
    .await;
    assert_eq!(offer.episode_count, Some(12));
    assert_eq!(first.sites(), [Open]);
    // Read for what it has kept, and its site left alone.
    assert_eq!(second.sites(), [Closed]);
}

#[tokio::test]
async fn a_first_source_that_falls_short_of_the_ceiling_has_the_second_asked() {
    let state = state_switched(NOWHERE, true);
    let (first, second) = (
        Fake::numbered(0, Says::Reach(8)),
        Fake::numbered(1, Says::Reach(12)),
    );
    let offer = answer(
        &state,
        &page(),
        &show(FINISHED),
        &[seat(&first), seat(&second)],
    )
    .await;
    assert_eq!(second.sites(), [Open]);
    // The count is the largest among them.
    assert_eq!(offer.episode_count, Some(12));
    assert_eq!(offer.withheld, []);
}

#[tokio::test]
async fn a_hint_of_how_far_the_show_has_got_is_as_far_as_the_first_must_reach() {
    let state = state_switched(NOWHERE, true);
    for (hint, second_asked) in [(8, Closed), (9, Open)] {
        let (first, second) = (
            Fake::numbered(0, Says::Reach(8)),
            Fake::numbered(1, Says::Reach(12)),
        );
        let on_air = show(Ceiling::Hint(hint));
        answer(&state, &page(), &on_air, &[seat(&first), seat(&second)]).await;
        assert_eq!(second.sites(), [second_asked], "hint {hint}");
    }
}

#[tokio::test]
async fn with_no_ceiling_the_second_is_asked_only_when_the_first_has_nothing() {
    let state = state_switched(NOWHERE, true);
    let on_air = show(Ceiling::Unknown);
    let (first, second) = (
        Fake::numbered(0, Says::Reach(3)),
        Fake::numbered(1, Says::Reach(4)),
    );
    answer(&state, &page(), &on_air, &[seat(&first), seat(&second)]).await;
    assert_eq!(second.sites(), [Closed]);

    for nothing in [Says::NotCarried, Says::Down, Says::Reach(0)] {
        let (first, second) = (
            Fake::numbered(0, nothing),
            Fake::numbered(1, Says::Reach(4)),
        );
        let offer = answer(&state, &page(), &on_air, &[seat(&first), seat(&second)]).await;
        assert_eq!(second.sites(), [Open], "{nothing:?}");
        assert_eq!(offer.episode_count, Some(4));
    }
}

#[tokio::test]
async fn a_source_that_cannot_be_asked_is_read_for_what_it_kept_and_the_next_is_asked() {
    let state = state_switched(NOWHERE, true);
    let first = Fake::numbered(0, Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    let second = Fake::numbered(1, Says::Reach(5));
    let offer = answer(
        &state,
        &page(),
        &show(FINISHED),
        &[down(&first), seat(&second)],
    )
    .await;
    assert_eq!(first.sites(), [Closed]);
    assert_eq!(second.sites(), [Open]);
    assert_eq!(offer.episode_count, Some(5));
    // What the first holds exists, and cannot be played now.
    assert_eq!(
        offer.withheld,
        [Withheld {
            from: 6,
            to: 12,
            reason: Reason::SourceUnreachable
        }]
    );
}

#[tokio::test]
async fn a_check_nobody_waits_on_asks_no_site() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(12));
    let listed = Fake::listing(Says::Reach(12));
    let seated = [seat(&numbered), seat(&listed)];
    let offer = answer(&state, &card(), &show(FINISHED), &seated).await;
    assert!(!offer.available);
    assert_eq!(offer.unsettled, Some(Unsettled::Unanswered));
    assert!(!offer.pending);
    for source in [&numbered, &listed] {
        assert!(
            source.put().iter().all(|(_, site, _)| *site == Closed),
            "{:?}",
            source.put()
        );
        assert!(source
            .put()
            .iter()
            .all(|(class, ..)| *class == RequestClass::CardCheck));
    }

    // What is kept answers it.
    let kept = Fake::listing(Says::Down).keeping(Audio::Sub, Says::Reach(9));
    let offer = answer(&state, &card(), &show(FINISHED), &[seat(&kept)]).await;
    assert_eq!(offer.episode_count, Some(9));
}

#[tokio::test]
async fn a_listing_whose_kept_facts_settle_it_is_not_asked_again() {
    let state = state_switched(NOWHERE, true);
    for kept in [Says::Reach(12), Says::NotCarried] {
        let listed = Fake::listing(Says::Reach(13)).keeping(Audio::Sub, kept);
        answer(&state, &page(), &show(FINISHED), &[seat(&listed)]).await;
        assert_eq!(listed.sites(), [Closed], "{kept:?}");
    }
    // A show held with its extent unread is asked how far it goes.
    let listed = Fake::listing(Says::Reach(13)).keeping(Audio::Sub, Says::Unread);
    let offer = answer(&state, &page(), &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(listed.sites(), [Closed, Open]);
    assert_eq!(offer.episode_count, Some(13));
}

#[tokio::test]
async fn with_nothing_to_play_yet_a_listing_is_waited_for() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::NotCarried);
    let listed = Fake::listing(Says::Reach(12));
    let (offer, tickets) = collect(answer(
        &state,
        &page(),
        &show(FINISHED),
        &[seat(&numbered), seat(&listed)],
    ))
    .await;
    assert_eq!(offer.episode_count, Some(12));
    assert!(!offer.pending);
    assert_eq!(tickets, Vec::<u64>::new());
    assert_eq!(listed.sites(), [Closed, Open]);
}

#[tokio::test]
async fn with_something_to_play_a_listing_is_read_behind_the_answer_under_a_ticket() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(8));
    let listed = Fake::listing(Says::Reach(12));
    let seated = [seat(&numbered), seat(&listed)];
    let on_air = show(Ceiling::Unknown);

    // The listing's site is slow: its answer is held back.
    let shut = listed.hold_back().await;
    let (first, tickets) = collect(answer(&state, &page(), &on_air, &seated)).await;
    assert_eq!(first.episode_count, Some(8));
    assert!(first.pending);
    assert_eq!(tickets.len(), 1, "the answer carries one ticket");
    assert_eq!(
        wait_any(&tickets, std::time::Duration::from_millis(40)).await,
        []
    );

    // A second page asking meanwhile joins the reading and its ticket.
    let (_, joined) = collect(answer(&state, &page(), &on_air, &seated)).await;
    assert_eq!(joined, tickets);

    drop(shut);
    let ended = wait_any(&tickets, std::time::Duration::from_secs(20)).await;
    assert_eq!(ended, [(tickets[0], true)]);
    assert_eq!(
        listed
            .put()
            .iter()
            .filter(|(_, site, _)| *site == Open)
            .count(),
        1,
        "one reading served both pages"
    );

    // The page reads once more, and is served what the reading kept.
    let (second, none) = collect(answer(&state, &page(), &on_air, &seated)).await;
    assert_eq!(second.episode_count, Some(12));
    assert!(!second.pending);
    assert_eq!(none, Vec::<u64>::new());
    assert_ne!(second.revision, first.revision);
}

#[tokio::test]
async fn with_no_ticket_to_be_had_a_listing_is_waited_for() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(8));
    let listed = Fake::listing(Says::Reach(12));
    let seated = [seat(&numbered), seat(&listed)];
    // As many tickets are out as there can be: no page could be told
    // of a reading behind the answer, so the answer waits for it.
    let full = crate::commands::held_fill::work::none_to_be_had();
    let (offer, tickets) = collect(answer(&state, &page(), &show(Ceiling::Unknown), &seated)).await;
    drop(full);
    assert_eq!(offer.episode_count, Some(12));
    assert!(!offer.pending);
    assert_eq!(tickets, Vec::<u64>::new());
    assert_eq!(listed.sites(), [Closed, Open]);
}

#[tokio::test]
async fn a_reading_behind_the_answer_that_settles_nothing_ends_its_ticket_unlanded() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(8));
    for unsettling in [Says::Down, Says::NothingNamed, Says::Nothing] {
        let listed = Fake::listing(unsettling);
        let seated = [seat(&numbered), seat(&listed)];
        let (offer, tickets) =
            collect(answer(&state, &page(), &show(Ceiling::Unknown), &seated)).await;
        assert!(offer.pending);
        let ended = wait_any(&tickets, std::time::Duration::from_secs(20)).await;
        assert_eq!(ended, [(tickets[0], false)], "{unsettling:?}");
    }
}

#[tokio::test]
async fn a_page_read_after_a_reading_that_settled_nothing_is_answered_at_once_ahead_of_one_more() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(8));
    let listed = Fake::listing(Says::Down);
    let seated = [seat(&numbered), seat(&listed)];
    for read in 1..=2 {
        // The page is answered with what can be played, ahead of the
        // listing: it waits on nothing, whatever became of the
        // reading the read before it started.
        let (offer, tickets) =
            collect(answer(&state, &page(), &show(Ceiling::Unknown), &seated)).await;
        assert_eq!(offer.episode_count, Some(8), "read {read}");
        assert!(offer.pending, "read {read}");
        let ended = wait_any(&tickets, std::time::Duration::from_secs(20)).await;
        assert_eq!(ended, [(tickets[0], false)], "read {read}");
    }
    // Each read asked the listing's site once, behind its answer, and
    // nothing asks it between reads: what restarts the reading is a
    // page being read, as the released check asked its site on each.
    assert_eq!(listed.sites(), [Closed, Open, Closed, Open]);
}

#[tokio::test]
async fn a_viewers_ask_to_check_again_asks_every_source_that_can_be_asked() {
    let state = state_switched(NOWHERE, true);
    let first = Fake::numbered(0, Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
    let second = Fake::numbered(1, Says::Reach(8));
    // What the listing kept is stale: its site holds more now.
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(8));
    let unusable = Fake::numbered(1, Says::Reach(12));
    let (offer, tickets) = collect(answer(
        &state,
        &again(),
        &show(FINISHED),
        &[seat(&first), seat(&second), down(&unusable), seat(&listed)],
    ))
    .await;
    for source in [&first, &second, &listed] {
        assert_eq!(source.sites(), [Open]);
        assert!(source
            .put()
            .iter()
            .filter(|(_, _, audio)| *audio == Audio::Sub)
            .all(|(class, ..)| *class == RequestClass::Recheck));
    }
    assert_eq!(unusable.sites(), [Closed]);
    // The viewer clicked and waits on exactly this: the listing's
    // site is asked before the answer goes out, though something
    // can already be played, and the answer is what it says now.
    assert_eq!(offer.episode_count, Some(12));
    assert!(!offer.pending);
    assert_eq!(tickets, Vec::<u64>::new());
}

#[tokio::test]
async fn a_check_again_no_site_answers_says_so_and_not_what_was_kept() {
    let state = state_switched(NOWHERE, true);
    // The viewer asked whether the catalogue has grown, and what is
    // kept is the claim being questioned. When no site answers, or
    // one answers and settles nothing, the answer is that nobody
    // did: the kept count handed back would read as the catalogue
    // having been heard, and the page would say the episode is still
    // not there where it could not check. What the sources kept is
    // read once their sites have failed, and is in the answer only
    // as what cannot be played now: it exists, and nobody answered
    // for it.
    let unreachable = |to| {
        vec![Withheld {
            from: 1,
            to,
            reason: Reason::SourceUnreachable,
        }]
    };
    for says in [Says::Down, Says::Nothing] {
        let numbered = Fake::numbered(0, says).keeping(Audio::Sub, Says::Reach(8));
        let listed = Fake::listing(says).keeping(Audio::Sub, Says::Reach(12));
        let offer = answer(
            &state,
            &again(),
            &show(FINISHED),
            &[seat(&numbered), seat(&listed)],
        )
        .await;
        for source in [&numbered, &listed] {
            // Its site first, and what it kept once the site failed.
            assert_eq!(source.sites(), [Open, Closed], "{says:?}");
        }
        assert!(!offer.available, "{says:?}");
        assert_eq!(offer.unsettled, Some(Unsettled::Unanswered), "{says:?}");
        assert_eq!(offer.episode_count, None, "{says:?}");
        assert_eq!(offer.withheld, unreachable(12), "{says:?}");
        // The site was waited for, and nothing is left running.
        assert!(!offer.pending, "{says:?}");
        // The source with a list of its own, alone.
        let alone = Fake::listing(says).keeping(Audio::Sub, Says::Reach(12));
        let offer = answer(&state, &again(), &show(Ceiling::Unknown), &[seat(&alone)]).await;
        assert_eq!(alone.sites(), [Open, Closed], "{says:?}");
        assert_eq!(offer.unsettled, Some(Unsettled::Unanswered), "{says:?}");
        assert_eq!(offer.withheld, unreachable(12), "{says:?}");
        assert!(!offer.pending, "{says:?}");
    }
}

#[tokio::test]
async fn a_check_again_one_site_answers_keeps_what_the_silent_one_kept_withheld() {
    let state = state_switched(NOWHERE, true);
    // One site answers the click and the other does not. What can be
    // played is the answering site's alone. What the silent one kept
    // from earlier checks still exists and cannot be played now, so
    // it is withheld as a source's not answering, as far as that
    // source was known to go, whether or not the catalogue counts
    // the show: the grid keeps those episodes, dimmed, and never
    // drops them. Past that, up to the catalogue's count, they are
    // held back the same way, since the silent one may hold them.
    let unreachable = |to| {
        vec![Withheld {
            from: 9,
            to,
            reason: Reason::SourceUnreachable,
        }]
    };
    let cases = [
        (FINISHED, Some(12), unreachable(12)),
        (Ceiling::Count(24), Some(24), unreachable(24)),
        (Ceiling::Count(10), Some(12), unreachable(12)),
        (Ceiling::Hint(10), Some(12), unreachable(12)),
        (Ceiling::Unknown, Some(12), unreachable(12)),
    ];
    for says in [Says::Down, Says::Nothing] {
        for (nth, (ceiling, known_upto, withheld)) in cases.iter().cloned().enumerate() {
            // The silent source is the one with a list of its own, then
            // one asked by number.
            let numbered = Fake::numbered(0, Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
            let listed = Fake::listing(says).keeping(Audio::Sub, Says::Reach(12));
            let silent_numbered = Fake::numbered(0, says).keeping(Audio::Sub, Says::Reach(12));
            let answering_listing =
                Fake::listing(Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
            let pairs = [(&numbered, &listed), (&answering_listing, &silent_numbered)];
            for (answering, silent) in pairs {
                let seated = [seat(answering), seat(silent)];
                let offer = answer(&state, &again(), &show(ceiling), &seated).await;
                let case = format!("{says:?} case {nth}");
                assert_eq!(answering.sites(), [Open], "{case}");
                assert_eq!(silent.sites(), [Open, Closed], "{case}");
                assert!(offer.available, "{case}");
                assert_eq!(offer.unsettled, None, "{case}");
                assert!(!offer.pending, "{case}");
                assert_eq!(offer.episode_count, Some(8), "{case}");
                assert_eq!(offer.known_upto, known_upto, "{case}");
                assert_eq!(offer.withheld, withheld, "{case}");
            }
        }
    }
}

#[tokio::test]
async fn a_listing_that_cannot_be_asked_is_read_for_what_it_kept_on_a_check_again() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(8));
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    let offer = answer(
        &state,
        &again(),
        &show(FINISHED),
        &[seat(&numbered), down(&listed)],
    )
    .await;
    // Its site is left alone, and what it kept still exists.
    assert_eq!(listed.sites(), [Closed]);
    assert_eq!(offer.episode_count, Some(8));
    assert_eq!(offer.known_upto, Some(12));
    assert_eq!(
        offer.withheld,
        [Withheld {
            from: 9,
            to: 12,
            reason: Reason::SourceUnreachable,
        }]
    );
}

#[tokio::test]
async fn a_source_that_cannot_be_asked_is_read_on_a_check_again_as_one_that_did_not_answer() {
    let state = state_switched(NOWHERE, true);
    // A source that cannot be asked is read on a click for what it
    // kept, however long ago, so it may hold more than that: like one
    // whose site failed the ask, what it kept is withheld as a
    // source's not answering, and past it, up to the catalogue's
    // count, the same way. Episodes past its kept reach are never
    // told apart from the rest as not hosted yet, and so never leave
    // the grid on the click.
    let withheld = |runs: &[(u32, u32, Reason)]| {
        runs.iter()
            .map(|&(from, to, reason)| Withheld { from, to, reason })
            .collect::<Vec<_>>()
    };
    let answering_numbered = Fake::numbered(0, Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
    let down_listing = Fake::listing(Says::Down).keeping(Audio::Sub, Says::Reach(20));
    let answering_listing = Fake::listing(Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
    let down_numbered = Fake::numbered(1, Says::Down).keeping(Audio::Sub, Says::Reach(20));
    let pairs = [
        (&answering_numbered, &down_listing),
        (&answering_listing, &down_numbered),
    ];
    for (nth, (answering, cannot)) in pairs.into_iter().enumerate() {
        let seated = [seat(answering), down(cannot)];
        let offer = answer(&state, &again(), &show(Ceiling::Count(24)), &seated).await;
        assert_eq!(cannot.sites(), [Closed], "pair {nth}");
        assert_eq!(offer.episode_count, Some(8), "pair {nth}");
        assert_eq!(offer.unsettled, None, "pair {nth}");
        assert_eq!(
            offer.withheld,
            withheld(&[(9, 24, Reason::SourceUnreachable)]),
            "pair {nth}"
        );
    }
    // A "no" it kept still stands: nothing it says holds the show.
    let answering = Fake::numbered(0, Says::Reach(8)).keeping(Audio::Sub, Says::Reach(8));
    let refusing = Fake::listing(Says::Down).keeping(Audio::Sub, Says::NotCarried);
    let offer = answer(
        &state,
        &again(),
        &show(Ceiling::Count(24)),
        &[seat(&answering), down(&refusing)],
    )
    .await;
    assert_eq!(offer.withheld, withheld(&[(9, 24, Reason::NotHostedYet)]));
    // So does one that holds nothing: when every source says the show
    // is not on it, that is the answer.
    for kept in [Says::NotCarried, Says::Reach(0)] {
        let refusing = Fake::numbered(0, Says::NotCarried);
        let empty = Fake::listing(Says::Down).keeping(Audio::Sub, kept);
        let offer = answer(
            &state,
            &again(),
            &show(Ceiling::Count(24)),
            &[seat(&refusing), down(&empty)],
        )
        .await;
        assert!(!offer.available, "{kept:?}");
        assert_eq!(offer.unsettled, None, "{kept:?}");
    }
}

#[tokio::test]
async fn a_source_that_cannot_address_the_show_is_not_among_those_read() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(12));
    let listed = Fake::listing(Says::NotCarried);
    let mut unnumbered = show(FINISHED);
    unnumbered.query.mal_id = None;
    unnumbered.query.filing = Filing::NoEntry;
    let offer = answer(
        &state,
        &page(),
        &unnumbered,
        &[seat(&numbered), seat(&listed)],
    )
    .await;
    assert_eq!(numbered.put(), []);
    // Every source that could be asked denied it: a verdict.
    assert!(!offer.available);
    assert_eq!(offer.unsettled, None);

    // A show whose number was not read is another matter: the source
    // is put the show, says nothing, and the answer is no verdict.
    let mut unread = show(FINISHED);
    unread.query.mal_id = None;
    unread.query.filing = Filing::Unread;
    let numbered = Fake::numbered(0, Says::Nothing);
    let offer = answer(&state, &page(), &unread, &[seat(&numbered), seat(&listed)]).await;
    assert_eq!(numbered.sites(), [Open]);
    assert_eq!(offer.unsettled, Some(Unsettled::Unanswered));
}

#[tokio::test]
async fn the_other_audio_is_read_from_what_is_kept_and_no_site_is_asked_for_it() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Dub, Says::Reach(3));
    let mut asked = page();
    asked.viewer.playing = Some("5".to_string());
    let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(offer.other_audio.show, Some(true));
    assert_eq!(offer.other_audio.episode, Some(false));
    let dub: Vec<Put> = listed
        .put()
        .into_iter()
        .filter(|(_, _, audio)| *audio == Audio::Dub)
        .collect();
    assert_eq!(dub, [(RequestClass::CardCheck, Closed, Audio::Dub)]);

    // Nothing kept of it: nothing is claimed.
    let listed = Fake::listing(Says::Reach(12));
    let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(offer.other_audio.show, None);
    assert_eq!(offer.other_audio.episode, None);
}

#[tokio::test]
async fn the_question_says_where_the_viewer_stands() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12));
    let mut asked = page();
    asked.viewer.last_watched = Some("5".to_string());
    asked.viewer.playing = Some("6".to_string());
    let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(offer.resume.episode, 6.0);
    let around = offer.around.expect("an episode is playing");
    assert_eq!((around.previous, around.next), (Some(5.0), Some(7.0)));
    assert_eq!(offer.download.to, 12);

    asked.viewer.left_part_way = true;
    let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(offer.resume.episode, 5.0);

    // A dub question is read in dub, and anything else in sub.
    let mut dub = page();
    dub.released.mode = "dub".to_string();
    answer(&state, &dub, &show(FINISHED), &[seat(&listed)]).await;
    assert!(listed
        .put()
        .contains(&(RequestClass::ShowPage, Open, Audio::Dub)));
    let mut odd = page();
    odd.released.mode = "raw".to_string();
    let before = listed.put().len();
    answer(&state, &odd, &show(FINISHED), &[seat(&listed)]).await;
    assert!(listed.put()[before..]
        .iter()
        .all(|(_, site, audio)| *audio == Audio::Sub || *site == Closed));
}

#[tokio::test]
async fn the_episode_playing_is_read_whole_as_the_page_reads_its_own_address() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12));
    // The page reads the episode off its address only when all of it
    // is a number past zero, and plays none otherwise. The answer
    // reads it the same way, so it never offers steps around an
    // episode the page is not playing.
    for (written, plays) in [
        ("6", true),
        (" 6 ", true),
        ("7.5", true),
        ("12abc", false),
        ("1-12", false),
        ("", false),
        ("0", false),
    ] {
        let mut asked = page();
        asked.viewer.playing = Some(written.to_string());
        let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
        assert_eq!(offer.around.is_some(), plays, "{written:?}");
    }
    // A history row is still read by the number it starts with.
    let mut asked = page();
    asked.viewer.last_watched = Some("3-12".to_string());
    asked.viewer.left_part_way = true;
    let offer = answer(&state, &asked, &show(FINISHED), &[seat(&listed)]).await;
    assert_eq!(offer.resume.episode, 3.0);
}

#[tokio::test]
async fn a_show_the_catalogue_did_not_read_is_found_by_what_the_page_was_handed() {
    // Kitsu does not answer, so nothing is read of the show.
    let state = state_switched(NOWHERE, true);
    let on = crate::offer::mode::on_in(&state).await;
    let show = show_asked(&state, on, &page()).await;
    assert_eq!(show.query.kitsu_id, "7");
    assert_eq!(show.query.title, "A Show");
    assert_eq!(show.query.year, Some(1998));
    assert_eq!(show.query.subtype.as_deref(), Some("TV"));
    assert_eq!(show.query.episode_count, Some(12));
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(show.ceiling, Ceiling::Unknown);

    // The page's word on whether the show is airing stands in the
    // same way.
    assert_eq!(show.query.status, None);
    let mut upcoming = page();
    upcoming.released.status = Some("upcoming".to_string());
    let show = show_asked(&state, on, &upcoming).await;
    assert_eq!(show.query.status.as_deref(), Some("upcoming"));

    // A question naming no Kitsu entry reads no catalogue, and only
    // a source with a list of its own can be asked about it.
    let mut unnamed = page();
    unnamed.released.kitsu_id = None;
    let show = show_asked(&state, on, &unnamed).await;
    assert_eq!(show.query.kitsu_id, "");
    assert_eq!(show.query.filing, Filing::NoEntry);
    let numbered = Fake::numbered(0, Says::Reach(12));
    let listed = Fake::listing(Says::Reach(12));
    let offer = answer(&state, &unnamed, &show, &[seat(&numbered), seat(&listed)]).await;
    assert_eq!(numbered.put(), []);
    assert_eq!(offer.episode_count, Some(12));
    let shown = listed.shown.lock().expect("shown").clone().expect("asked");
    assert_eq!(shown.year, Some(1998));
}

#[tokio::test]
async fn a_check_nobody_waits_on_reads_no_catalogue() {
    // Kitsu is there to be asked, and a card's check leaves it alone:
    // the show is found by what the card was handed.
    let kitsu = wiremock::MockServer::start().await;
    let state = state_switched(&kitsu.uri(), true);
    let on = crate::offer::mode::on_in(&state).await;
    let show = show_asked(&state, on, &card()).await;
    assert_eq!(
        kitsu.received_requests().await.expect("requests").len(),
        0,
        "a card's check asked Kitsu"
    );
    assert_eq!(show.query.kitsu_id, "7");
    assert_eq!(show.query.year, Some(1998));
    assert_eq!(show.query.subtype.as_deref(), Some("TV"));
    assert_eq!(show.query.episode_count, Some(12));
    assert_eq!(show.query.filing, Filing::Unread);
    assert_eq!(show.ceiling, Ceiling::Unknown);

    // A check a viewer waits on does read it.
    show_asked(&state, on, &page()).await;
    assert_ne!(kitsu.received_requests().await.expect("requests").len(), 0);
}

fn batch(ids: &[&str]) -> AvailabilityBatchArgs {
    AvailabilityBatchArgs {
        kitsu_ids: ids.iter().map(ToString::to_string).collect(),
        mode: "sub".to_string(),
    }
}

#[tokio::test]
async fn the_batch_lists_what_is_kept_and_asks_no_site() {
    let state = state_switched(NOWHERE, true);
    let listed = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Reach(9));
    let got = kept_verdicts_of(&state, &batch(&["7", "", "8"]), &[seat(&listed)]).await;
    // Every show reads the same kept answer here: the source built
    // for the test keeps one per audio, whatever the show.
    assert_eq!(got.cached.get("7"), Some(&true));
    assert_eq!(got.playable_episode_counts.get("7"), Some(&9));
    assert_eq!(got.cached.len(), 2, "an empty id was read");
    assert!(listed
        .put()
        .iter()
        .all(|(class, site, _)| { *site == Closed && *class == RequestClass::CardCheck }));

    let unread = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::Unread);
    let got = kept_verdicts_of(&state, &batch(&["7"]), &[seat(&unread)]).await;
    assert_eq!(got.cached.get("7"), Some(&true));
    assert_eq!(got.playable_episode_counts.get("7"), None);

    let denied = Fake::listing(Says::Reach(12)).keeping(Audio::Sub, Says::NotCarried);
    let got = kept_verdicts_of(&state, &batch(&["7"]), &[seat(&denied)]).await;
    assert_eq!(got.cached.get("7"), Some(&false));

    let nothing = Fake::listing(Says::Reach(12));
    let got = kept_verdicts_of(&state, &batch(&["7"]), &[seat(&nothing)]).await;
    assert!(got.cached.is_empty());
    assert_eq!(nothing.sites(), [Closed]);
}

#[tokio::test]
async fn the_batch_never_says_no_while_a_source_asked_by_number_is_unread() {
    let state = state_switched(NOWHERE, true);
    let numbered = Fake::numbered(0, Says::Reach(12)).keeping(Audio::Sub, Says::Reach(12));
    let denied = Fake::listing(Says::NotCarried).keeping(Audio::Sub, Says::NotCarried);
    let got = kept_verdicts_of(&state, &batch(&["7"]), &[seat(&numbered), seat(&denied)]).await;
    // The source built here answers from what it kept whatever it is
    // shown. A real one asked by number is shown no number by the
    // batch and answers nothing, which is the case below.
    assert_eq!(got.cached.get("7"), Some(&true));

    let numbered = Fake::numbered(0, Says::Reach(12));
    let got = kept_verdicts_of(&state, &batch(&["7"]), &[seat(&numbered), seat(&denied)]).await;
    assert_eq!(got.cached.get("7"), None);
    let shown = numbered.shown.lock().expect("shown").clone().expect("put");
    assert_eq!((shown.mal_id, shown.filing), (None, Filing::Unread));
}
