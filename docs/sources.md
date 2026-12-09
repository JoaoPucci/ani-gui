# Video sources

A video source is one site the app can ask for an episode's stream. This page lists the sources the code declares, what each one brings, what each is trusted for, and the measurement behind each trust.

**The list is in use for one question, behind a switch that is off.** It lives in `backend/src/sources/`. With [the rollout switch](#the-rollout-switch) on, the check that tells a page what of a show can be played is answered through this list ([What the check answers](#what-the-check-answers)). A play is still resolved as [the architecture page describes](./architecture.md#providers-and-failover) whatever the switch says: the app searches hianime, and plays the video hianime's server list points at. With the switch off, which is how every build ships, nothing on this page changes what a user sees, and no setting reads it.

## The rollout switch

Asking the sources through this list ships behind a rollout switch, the flag `video_sources` ([Remote flags](./architecture.md#remote-flags)). It is off by default in every build, and a release turns it on only from a signed flags file.

One function reads it: `offer::mode::of` (`backend/src/offer/mode.rs`), which answers with the mode a request runs in. Off, and for every failure to read the flags, the mode is the released path: the play is resolved exactly as before the switch existed. On, the mode is the video sources. The mode is read from the flags the launch decided, which are decided once, so one launch never runs some requests one way and some the other. A request that arrives before the flags are decided waits for them, for the three seconds the flags themselves are waited on at most, and then runs the released path.

**Two entry points branch on the mode: the check and its batch.** `POST /api/availability` and `POST /api/availability/batch` read the mode once (`backend/src/api/availability.rs`). On the released path each is the released handler, handed the request as it arrived, and answers byte for byte what it answered before the switch existed. In the video sources' mode they answer [what the sources offer](#what-the-check-answers). Play, download, hand-off, episode switch and the warm of a list's cards do not branch: each runs the released path whatever the switch says, and gains its branch with the work that gives the new mode something to do there.

Home and search have no entry point of their own. Their cards are checked through these same two: the batch for what is already kept, and the check for the rest, which a Continue row makes in the background and a search result makes as a page does. So with the switch on they are answered in the video sources' mode too, by the rules below. The traversal the cards are meant to have (their own pacing, and a catalogue read from what is kept) is not built: until it is, a card's background check asks no site and no catalogue, so a show nothing is kept of stays unsettled on its card until its page is opened, and a search result's check costs what a show page's does.

`offer::catalogue::show` (`backend/src/offer/catalogue.rs`) also reads the mode. It is the way to [what the catalogue reads for every source](#what-the-catalogue-reads-for-every-source) from code that does not hold a mode yet. On the released path it answers nothing, having asked Kitsu nothing, asked no site and kept no row.

An entry point never tests the flag itself. Under `backend/src` shipped code names the switch in three places and nowhere else: `offer/mode.rs` with its tests beside it, the list of declared flags (`flags/mod.rs`) and the flag matrix (`flags/matrix.rs`). A test elsewhere may spell the name the flags file gives it, as the tests of the flags route have to, and nothing else of it. `tests/arch/rollout_switch.sh` holds that, so a second place cannot start deciding the mode and disagree with the first. The check reads fixed strings, and its header lists what gets past it.

## What the catalogue reads for every source

megaplay and zokoanime are asked for "episode 3 of MyAnimeList entry N". Which entry, and which episode of it, is not for either of them to work out. It is read once for the show, by code that belongs to no source (`backend/src/foundation/`), and handed to every source alike, so two sources cannot disagree about it. That read exists only in the video sources' mode: it takes a value only that mode can hand over, so nothing on the released path can call it.

**The show's MyAnimeList number.** Kitsu's own mapping first. Where Kitsu gives none, the number AniList records for the AniList entry Kitsu maps the show to. This is the same resolution a write to a MyAnimeList account makes. A show with no number is an answer, kept apart from a read that failed: a source asked by number says "not carried" for the first and "I do not know" for the second. So a show that was read and has no number is not put to those sources at all, and one that was not read still is.

**Where the show's episodes sit on that entry.** Most shows are alone on their entry and their episodes are the entry's, number for number. Some share one. MyAnimeList files Attack on Titan's Final Chapters as one entry of two episodes, and Kitsu lists two entries of one episode each, both mapped to it, so the second Kitsu entry's episode 1 is the MyAnimeList entry's episode 2. The rule is the one the tracker write-back uses ([Kitsu's episodes on a tracker's entries](./title-resolution.md#kitsus-episodes-on-a-trackers-entries)): the Kitsu entries filed on the MyAnimeList entry, in the order they aired, have to sum exactly to its total. Each is then placed after the ones before it. An episode past a show's own part is not asked for, since asking would play the next part: a source answers "no such episode" for it, and not "not carried", because the show is on the entry.

Who is filed on an entry is public: Kitsu's mappings, and the AniList entries that record the same MyAnimeList number. The entry's total is not public without an account, so it is asked of a site that serves the entry. The entry has exactly so many episodes when a site holds the last of them and not the one after. The sources asked by number are tried in their order. One that does not hold the entry that far says nothing and the next is asked, and the kept row records which source's answer settled it. A show alone on its entry asks no site at all: how far a source goes for it is that source's to find.

| What was read | Kept |
|---|---|
| Alone on its entry, or a shared entry the parts account for | 30 days |
| Kitsu did not list every mapping, the parts do not sum to the total, a site holds an episode past the sum, or every site answered and none holds the entry that far | 24 hours |
| A read that did not answer (Kitsu, AniList's list of the entries recording the number, or a site asked for the total that did not answer while no other site settled it) | not kept; the next read asks again. Who is filed on the entry, once Kitsu and AniList answered it, is kept a day by itself (`foundation:sharing:v1:`), so the next read asks only what did not answer |

The row is `foundation:filing:v1:<Kitsu id>:m<MyAnimeList number>` in the cache, which "Clear cache" empties. It is written only in the video sources' mode.

**Kitsu's length and air date for each episode.** Read from the pages of episodes the app already keeps, twenty to a page. For a play, the page holding the episode asked for is asked of Kitsu when it is not kept yet, and kept as the page the show's own page reads, so the length is at hand. The stills the show's page fills in from AniList are not looked up for it. An episode Kitsu gives no length for has no length, and neither has one Kitsu gives zero for. Nothing is checked against a length nobody measured.

**How far to look.** A finished show is asked up to Kitsu's count. A show on air has no count to trust, so a source is given a hint, from the first of these that is at hand:

1. Kitsu's own air dates: the newest episode dated today or earlier. The day is Japan's, and an episode dated today has aired, since the date carries no time.
2. AniList's count of episodes aired, as the show's page last kept it. AniList is not asked for it here, so its being down or limiting requests costs the hint and nothing else.
3. Nothing. The source is asked upward from what it is already known to hold.

A hint is where to start looking, not a limit. It is not held down to Kitsu's count. Kitsu's dates are used only when the pages at hand show where the aired run ends: the episode after the newest aired one is at hand and dated later than today, or the newest aired one is where Kitsu's list was seen to end (below), or it is Kitsu's count. An episode after it with no date is not known to be unaired, and is no such sign. With only the first page of a long show at hand, the twentieth episode is not the newest.

**Where Kitsu's list ends.** The pages the app keeps are not Kitsu's pages. A row Kitsu gives neither a title nor an air date is dropped before a page is kept, and that is what an episode about to air looks like. A kept page of nineteen rows is then either a page Kitsu served nineteen rows on, which ends its list, or a full page with one row dropped, which does not. So the end of the list is read off how many rows Kitsu served, and that is known only for a page this read fetched itself: it records the count beside the page, in a row `foundation:episode-page:v1:<Kitsu id>:p<page>`, written only in the video sources' mode and kept as long as the page. The count is of one writing of the page: it names the second the page was written and a digest of its rows, and it is read only while the kept page is still that one. Once the show's own page has asked Kitsu again and kept what it got, with other rows or at another second, the count is no longer read.

The list is seen to end only when all of this holds:

- the furthest page at hand that may hold rows has a count, and Kitsu served it short;
- that page was served whole, with no row dropped;
- the highest episode at hand is on that page.

It then ends at that episode. The end rests on the last page alone because one page is one moment of Kitsu's list. Each page is read when somebody needs it and kept for a day or more, so two pages at hand may be the list at two times, with episodes added or rows moved in between. The last page, served short, was where the list ended when it was read, and Kitsu serves rows in the order of their numbers, so the highest episode on it was the list's last. The other pages are asked one thing, whether they hold a higher episode, and where one does no end is said. Rows dropped on them, counts missing for them and pages not at hand take nothing away. An end said is the end as of that read: the list may have grown since, for as long as the page is kept. Only the end rests on that one read. An episode held on two pages keeps the record of the page nearer the front of the list, so the air date the hint reads for the last episode may come from a page read at another time.

Anything else is no end, and the hint falls through to the next sign. That includes a page the show's own page kept, which has no count, and every page kept before this was written. It includes a last page with a row dropped, since a kept page does not say where the row stood and it may be an episode past the last one kept. It includes a list that closes on a page of rows with no number, which holds no episode to end at. And it includes a page Kitsu served empty after a full one: the two were read at different times, and a list that grew in between is not told apart from one that did not. A show on air, whose upcoming episodes Kitsu lists with no title and no date, mostly has no end by this rule, and is hinted by the next episode's date, by AniList's kept count, or not at all.

The whole read is given ten seconds. A number and a filing not read by then are handed over as not read. A play's page of episodes not read by then costs what the page would have said: the episode's length, and for a show on air the dates the hint reads. The number and the filing stand.

Some of these reads can reach AniList. The number does, for a show Kitsu maps to an AniList entry and to no MyAnimeList number. Who is filed on an entry does: AniList is asked once per MyAnimeList number for its entries recording it, and each Kitsu entry found through them has its own number read as the show's is. Each answer is kept. With no kept answer and AniList down, the filing is not read, and megaplay and zokoanime answer "I do not know" for that show until it is. Kitsu's entry, the page of episodes a play reads, and the hint ask AniList nothing. The show's page fills a cover Kitsu lacks from AniList's banner, and this read does not ask for one. Where AniList's answer for such a show is already at hand (a banner the home page's trending row brought, or what the Continue row was told when it asked, a banner or that AniList has none), the read takes it and keeps the entry, as the page would. Where no answer is at hand, the entry is handed over and not kept as the page's, since the page's kept entry carries what AniList said and one kept without asking would show the page no banner until it expired. The read keeps a copy of its own for a day instead (`foundation:entry:v1:`), which only it reads, so a show with no cover that was never opened is asked of Kitsu once a day and not on every check. The page's entry is read first whenever there is one, and no copy is kept beside it. And while the page's entry is not kept the show is not known to have settled, which is to be finished and a week past its last day, so a page of its episodes read for a play is kept for a day, as an airing show's is, rather than the week a settled show's is.

A read that takes one of Kitsu's answers also fetches the images that answer names by an address that expires, as it does when the show's page makes it, and whether or not the answer is then kept. That happens apart from the read and does not hold it up. A kept row is the page's too, and its pictures would not load later otherwise.

**The check makes this read, and no play does yet.** In the video sources' mode a check of a show that names its Kitsu entry reads the show this way (`offer::answer`), with no episode asked for, so no page of episodes is fetched for it.

## The sources

There are three, and the order is fixed in code: megaplay, then zokoanime, then hianime. Nothing a user sets moves a source.

| | megaplay | zokoanime | hianime |
|---|---|---|---|
| Site | `megaplay.buzz` | `zokoanime.video` | `hianime.fm` |
| How a show is asked for | By its MyAnimeList number and an episode number | By its MyAnimeList number and an episode number | Through hianime's own list of shows, searched by title |
| Numbered episodes | Yes | Yes | Yes |
| Dub | Yes | Yes | Yes |
| Extras with a label of their own (a recap filed as 12.5) | No | No | Yes |
| Second copies of a show | No | No | Yes |
| Shows with no MyAnimeList number | No | No | Yes |
| Subtitles | Yes, with the file | Yes, with the file | Those of the file its list points at |
| Settling a guessed Continue Watching card without asking | No | No | Yes |

megaplay and zokoanime have no list of shows. A page there is named by a number, so they bring what a number reaches and nothing a list would carry. A show with no MyAnimeList number cannot be asked for on either. hianime has a list, and its rows for an episode point at files other sites hold, megaplay and zokoanime among them.

Each source declares these facts about itself in a descriptor, in a directory of its own under `backend/src/sources/`. The registry (`backend/src/sources/registry.rs`) holds the order, and is where the sources are named together. [Where a source may be named](#where-a-source-may-be-named) lists the other places.

## What every source answers

Every source will answer the same three questions, each about one show in one audio (subtitled or dubbed):

- whether it carries the show at all,
- how far it goes: the highest numbered episode, and whatever else it lists,
- what one episode resolves to: the stream, with the file's length when the source measured it, its audio tracks and its subtitle languages.

A source that cannot answer says which of five things happened: it could not be reached, it does not carry the show, its list names nothing for the show, it has the show and not that episode, or its answer settles nothing. Only the first counts against the source's health. The contract leaves it to each source to say which of its failures that is. The source with a list of its own names them: its site did not answer (the network, its name not resolving, a request running out of time), refused the client (a 403, a 429, any 5xx status, a limit), answered with a page that is not the one asked for, or a host its episode's chain asked did not serve the episode. Every other failure settles nothing about the source: the app's own (its gate refusing to send, its cache, its disk, its configuration) and a status that answers about the one thing asked for (a 404, a 410) or rejects the one request (a 400). The released breaker reads the statuses the same way. A kind of failure added later settles nothing until it is named as a site's. A source that answered "not here" answered. "Names nothing" is kept apart from "does not carry" because it is inferred from how the list's hits are named: it denies the show for the answer being given, and is never kept as a fact.

A request also says whether the source's site may be asked. When it may not, the source answers from what it has kept and makes no request, and with nothing kept its answer settles nothing. That is how a card's check, the batch and a source that is down are read.

**Every source implements the questions.** megaplay and zokoanime answer as [the sources asked by number](#the-sources-asked-by-number) do. hianime answers through one adapter for a source with a list of its own (`backend/src/sources/listing.rs`), which names no source. A survey is the released check of that list, and what the adapter keeps is the released check's own row, under the released key, so a row kept by 0.19.0 or earlier is read as hianime's fact as it stands. The show's status reaches the check with the show, so the row is kept for as long as the released check keeps it. A resolve is the released resolver asked of that one site, which keeps the order of the servers the list gives. A failure that is the app's own (its gate refusing to send, its cache or disk) is read as settling nothing, and only a site that failed counts against the source. The contract is `backend/src/sources/contract.rs`. The show a source is asked about carries what the catalogue read for it ([What the catalogue reads for every source](#what-the-catalogue-reads-for-every-source)): `backend/src/sources/numbering.rs` holds those words and the one function that turns a show's episode into an entry's.

## The sources asked by number

megaplay and zokoanime are each one instance of the same code (`backend/src/sources/by_number/`), over the pages of its own site. Each is asked for one episode of one MyAnimeList entry in one audio at a time, at the address the site serves it from, and each request names the entry, the episode and the audio and nothing else: no rating is read, and a show rated R18 is asked as any other. A show with no MyAnimeList number, or whose filing explains none of its episodes, is not carried, and no request is made. An episode that is not the show's on its entry is "no such episode", with no request. A filing nobody could read settles nothing.

**A "no" is read with the show's first episode.** Each site answers one page for everything it lacks. megaplay answered the same card, byte for byte, for a show it does not carry, an audio it lacks for an episode it has in the other, an id that names no entry and an episode a show lacks; zokoanime the same for the last two ([the fixtures](../tests/fixtures/MANIFEST.md)). So one "no" cannot say which. Whether a source carries a show is asked of the show's first episode, or known from any episode it was seen with, and kept: thirty days for a finished show, a day for one on air or of unknown state, a week for "not carried". A "no" for another episode is "no such episode" while "carried" is kept, and "not carried" while that is. With nothing kept that settles it, the first episode is asked to tell them apart, and its answer is kept; a source seen with episodes of the show is the exception, as below, and while it answers no for its first episode with "carried" lapsed, each such "no" asks the first episode again. Asking how far a source goes for a show it does not carry costs two requests, the ceiling and the first episode, or one when the catalogue gives no count or hint, or a count or hint of one. A check again of a show the source was seen with and has since dropped asks one more, the highest episode it was seen with, where that is above the first and below the count or hint, or there is none. The known costs: a show whose first episode alone a site lacks reads as not carried there until that answer expires, a week later. And the other way: a show a site has dropped, once it was seen there, is answered as not carried by a check again, and read at its kept reach by every other check until that reach expires, thirty days after it was last written; a show still walked at least once a month rewrites it.

**How far a source goes is walked.** With no list to read, the reach (the highest episode the source was seen with, in the show's numbering) is found by asking single episodes: the catalogue's count or hint first, which usually ends it in one request; then the first episode; then the one before the ceiling; then halving between the highest seen and the lowest missing. With no count or hint it walks upward from what it holds, one, two, four episodes past, until one is missing. A missing episode ends the run only when the one after it is missing too, except the first. Halving reads an audio as a run from episode 1 with at most single holes, so a source carrying 1 to 12 and 25 to 36 reads as reaching 12. One walk asks at most 32 episodes, then stops with what it confirmed. The reach is kept per source, show, audio and the show's place on its MyAnimeList entry (the entry, and the entry's episode that is the show's first) for thirty days, and only widens. Whether it carries the show is kept the same way, so a show Kitsu files at another place starts afresh. A walk that ran to its end answers for what it did not see for an hour, then a viewer's read asks again from the kept reach. A viewer's check again takes nothing kept on trust and is answered with what the site says now. Where the kept reach is below the count or hint, or there is none, it asks the site again for the episode the kept reach names, after the count or hint when there is one: when the site still has it, the walk goes on from it as a read from the kept reach would, and when not, it walks from nothing with that episode heard missing. So a walk its allowance cut short on a long run with holes is got past by the next check again while the site still has what was seen. What it heard still only widens what is kept: a source that briefly loses an episode does not take it away, so the next check that is not a check again reads the wider reach. That holds for the first episode too: a source seen with episodes of the show is not kept as not carrying it because a check again found nothing. A walk that fails keeps nothing. For a show sharing its entry, the walk stays within the show's part of it, and the kept reach is read no further than that part, so a part filed after the show takes away what is no longer the show's once the show's filing is read again (it is kept thirty days, as above). Whether a source carries a show, and how far, is changed one change at a time within the app, so two checks that run at once cannot leave a narrower reach, or a "not carried" over a show one of them saw.

**Episode notes.** What a source was seen doing with one episode is kept per source, show, audio and episode, written only by that source; a source asked by number keeps them at the show's place on its entry, as it keeps its reach and whether it carries the show, so a note of the old place is never read at a new one. One kind is written: that the source answered it has nothing for the episode, written by a walk and by a resolve. Only a resolve reads it, for an hour, so a second resolve of the episode within the hour does not ask again and an episode a site adds is seen the same day. A page's check reads the reach and not the notes. The other kinds the design names (a measured length, subtitle languages, a bad file, a dub verdict, an episode inside the previous one's file) have no writer yet, and none is declared until one does.

**A resolve asks for the episode** at the same address. No play reaches it yet: a play runs the released path whatever the switch says ([The rollout switch](#the-rollout-switch)), so this is what a source answers once a play asks it. An answer that the site has nothing there is noted and read as above. A failure of the site's own pages counts against the source. A failure of the stream its page named, the content network's and not the site's, settles nothing and does not count; the page that named it was an answer, and what it said of the episode is kept.

**What counts against a source** is its own site failing. One failure of the app's own counts too: the transport failing to start, or a reply it cannot read, comes back as the network failing, and the source cannot tell it from its site not answering. A not-found counts only when the site's own host served it (for megaplay, a numbered mirror too): a status from any other host, or a card a redirect brought from one, is a page the client cannot read. Nothing paces these sites yet beyond the walk's cap: no gate stands in front of them, and `backend/src/sources/by_number/site.rs` is where one goes. Once one does, a request it held and cut off settles nothing, for a check and for a resolve alike.

**Who is filed on a shared entry.** Where Kitsu files several entries on one MyAnimeList entry, which episodes of it are the show's is read by asking these sources whether they hold episodes past the parts ([What the catalogue reads for every source](#what-the-catalogue-reads-for-every-source)). The sources switched on that can be asked are asked, in their order, one due a trial included. With none to ask the filing stays unread and is not kept, and the show settles nothing on them. Who is filed on the entry, as Kitsu (and AniList) answered, is kept a day per entry (`foundation:sharing:v1:`), so asking again reads neither of them again. A show Kitsu files alone on its entry is never asked about.

## Switching a source off

The settings file keeps the sources a viewer switched off, as a list of their names: `sources_off = ["zokoanime"]` in `config.toml`. A source switched off is not asked, is read for nothing it kept, and is not asked about a shared entry, unless it is the one kept on below. The rest keep their order. Some source always stays on, and the rule holds over the sources the app can build: megaplay and zokoanime are built only where a curl binary resolves (an impersonating build first, then plain curl), so when every source that can be built is switched off, the first of those is kept on and asked. So there is a source to ask wherever any can be built. A name this build does not know is ignored, so a file a later build wrote, naming a source this one lacks, is read for the sources this one has. One function reads the list (`sources::switches`), and only in the video sources' mode: with [the rollout switch](#the-rollout-switch) off it is not read. Nothing in the app writes it yet.

## A source's health

Every request a source asked by number makes is recorded as its health, kept thirty days per source (`source-health:v1:`). A site that could not be reached at all (the network, its name not resolving, a request running out of time) or refused the client (a 403, a 429, a limit) is down at once. A 5xx status, or a page that is not the one asked for, counts as a miss, and three in a row put it down. Any answer clears the misses. A source that is down is not asked: it answers from what it kept, so what it holds stays known and stays withheld. A minute after it went down it is due a trial: it is seated as a source that can be asked, the next check a viewer waits on that needs its site asks it, and an answer brings it up. A check its kept facts answer, or that an earlier source settles, asks it nothing, and it stays due. Each further failure doubles the wait, up to thirty minutes. A card's check asks no source asked by number, so it never runs a trial. Any other failure that is not the site's (the app's own gate, cache or disk, or a stream the site's page named) and an answer that settles nothing are never recorded. hianime's health is not recorded yet.

## What the check answers

With the switch on, a page's question "what of this show can be played, and how far" is answered from every source that is switched on, each answering for itself (`backend/src/offer/`). No source's answer is taken whole: the facts are united (`offer::merge`), so an episode plays when any source that can be asked holds it. No field of the answer and no reason in it names a source. The one thing a source wrote that reaches the page is a copy's `show_key`: the address the source that lists the copy gave it, passed on as it came for a play to hand back, and it reads as that source's own.

It carries what the released answer carries, under the same names: whether anything plays, the last episode of the run that plays from episode 1, the extras, the show's copies, and why nothing was settled when nothing was. Beside those:

| Field | What it says |
|---|---|
| `known_upto` | How far the show is known to go, played or not: the furthest episode any source holds, or the catalogue's count or hint when that is further |
| `also_playable` | Runs that play past a gap in the run from episode 1 |
| `withheld` | Runs of episodes that exist and cannot be played now, each with a reason: `not_hosted_yet` (no source holds it) or `source_unreachable` (a source that holds it cannot be asked, or a source did not answer) |
| `resume`, `around`, `download`, `other_audio` | Continue's episode, the steps around the episode playing, the range a download starts with, and what is known of the other audio, worked out in the backend (`offer::resume`) from where the question says the viewer stands |
| `pending` | A source is still being read, and the answer carries a ticket for it |
| `revision` | Changes when anything else in the answer does |

An episode past what the catalogue says exists is never invented. With no count and no hint from the catalogue, nothing past the sources' own reach is listed as withheld. Continue's episode is never swapped for another one: when it cannot be played the answer says why.

The reasons and the answer's shape are published in `backend/wire-contract.json`, and the renderer's copies are held to them. The renderer reads an offer as the answer it has always read (`$lib/availability/offer`), and of the new fields it reads one thing: the last episode `withheld` names. The show page and the player draw their episode strip at least that far, so an episode that exists and cannot be played now is drawn past the playable count, dimmed, with the held tile's "Not listed yet" and its click to check again, even where Kitsu lists no record of it. The reasons are not told apart on the page yet.

**Who is asked.** Kept facts come first. A check nobody waits on (a card's), the batch and the other audio ask no site: every source answers from what it has kept. A card's check and the batch read no catalogue either. A check a viewer waits on reads the catalogue first ([What the catalogue reads for every source](#what-the-catalogue-reads-for-every-source)), which for a show not read before is Kitsu's entry, its mappings and the AniList lookups those call for (none for a show Kitsu maps to neither tracker, one for most shows, two when the number itself is read from AniList, and one more for each other Kitsu entry on the same MyAnimeList entry that Kitsu maps only to AniList), whichever sources are switched on. A check a viewer waits on asks a site only where what is kept does not settle the question. The sources asked by number are asked in their order, and one is asked only while those before it do not reach as far as the catalogue says the show goes, or cannot be asked; the count offered is the largest among them all the same. A viewer's click on a held-back episode asks every source that can be asked, past what is kept, and waits for each of them: the answer to a click is what the sites say now. What is kept is the claim the click questions, so it is never read in place of a site that does not answer or answers and settles nothing: nothing such a silent source kept is offered as playable, counted, or taken for a verdict that the show is not there. It is read all the same, once its site has failed, for what can no longer be played now: every episode it kept that no source that answered holds is withheld as `source_unreachable`, as far as its kept reach, with or without a count or hint from the catalogue, and past a count it outruns. Past its kept reach, up to the catalogue's count or hint, episodes are withheld the same way, since it may hold them. So a click one source answers while another's site fails never takes an episode the silent one had out of the grid. When no source says anything, the answer is that nobody answered (`unsettled: unanswered`), with what the sources kept withheld the same way; the page reads such an answer as no answer and keeps what it had. For every source, an ask that fails leaves its kept facts untouched, and they answer the next check that is not a click. A source that cannot be asked is read for what it kept on every kind of check, so what it holds stays known and stays withheld.

**A source with a list of its own is slower, and is not waited for when something already plays.** The answer goes out marked `pending` with a ticket in the `x-ani-gui-refill` header, the one a page read served without a fill carries ([AniList's budget](./architecture.md#anilists-budget)). The page waits on the ticket and makes the check once more when the reading lands. Nothing is timed and nobody polls. When nothing plays yet, the reading is waited for, as the released check waits for it. A reading that ends without settling anything ends its ticket unlanded, and the page keeps the answer it has.

**The batch** answers from what the sources have kept and asks nothing, the catalogue included. A source asked by number keeps its facts by the number the catalogue gives a show, so the batch cannot read it, and counts it as not having answered. While such a source is switched on, the batch therefore never lists a show as unplayable. A card's background check is read the same way.

**Which sources are switched on, and whether each can be asked,** is read in one function, `offer::standing::seated`. A source [switched off](#switching-a-source-off) is left out, but for the one kept on when every source that can be built is switched off. A source [that is down](#a-sources-health) is seated as one that cannot be asked, and one due a trial as one that can.

## What a source is trusted for

Two checks can run on a file before it is played:

- **`dub_same_as_sub`**: a file served as a dub is compared with the same source's sub for that episode, so that a copy of the sub filed under a dub address, with no dubbed audio in it, is not played as a dub. A file that carries both audio tracks is a dub and a sub at once, and is not what this catches.
- **`length`**: the file's length is compared with the length Kitsu gives the episode, so that a different episode or film filed under the number is caught.

For each check a source is either `checked`, meaning the check runs on its files, or `trusted`, meaning it does not. Nobody is trusted by omission: the code has no default, so a source's declaration does not compile until both are chosen and the measurement behind each choice is written beside it. A source's directory may also not reach into another source's module ([Where a source may be named](#where-a-source-may-be-named)), which is how it would take another's declaration whole. The headers of the two checks say which ways of writing either get past them. What nothing gets past is the listing: whatever a source declares is a line under its own name in `backend/src/sources/trusts.tsv`.

One more trust belongs to the list itself: `megaplay_first`, the choice to ask megaplay before the others.

The checks themselves are not built yet. What exists is the declaration.

### The measurements

Both were taken on 2026-12-06.

- **fake-dub**: the dub pages of 60 shows were read on megaplay and on zokoanime, at episode 1 and, for 53 of them, at one late episode, and each dub was compared with the same episode's sub. megaplay answered 106 dub pages: 93 were a separate file whose audio differs from the sub's, 13 were one file with a track tagged English and a track tagged Japanese, and none was a separate file with the same audio as its sub. zokoanime answered 108: 90 separate files whose audio differs, 12 files tagged with both tracks, and 6 separate files with the same audio as their sub, all at episode 1. Those 6 are what the table calls fake. In the two-track files only the default track was read, so that they carry a dub rests on their tags.
- **flag-compare**: plays of 22 shows, and of 8 further entries that are a later part or a continuation of a show, were resolved both through hianime's list and by number, and the files compared. megaplay's numbered address named the file hianime's list names for megaplay in 41 of the 42 slots where the two could be compared. In the other one the number led to a different, much longer file, and hianime's row to the right one. In all 25 of hianime's listings that were sampled, the zokoanime rows were zokoanime's own numbered addresses, so there the comparison of a number with the list had nothing to tell apart. With megaplay refused, hianime's list served the JoJo dub on zokoanime that is one of the 6 fakes above. Another hianime listing of the same show had a zokoanime dub row at an address of another form, carrying different audio. The measurement did not listen to it, and does not say whether that listing was one of the 25.

### The declared trusts

One row per trust, as `backend/src/sources/trusts.tsv` lists them.

<!-- trusts:begin -->
| Source | Check | Standing | Measurement | What was found | Measured on |
|---|---|---|---|---|---|
| megaplay | dub_same_as_sub | trusted | fake-dub | 0 of 106 dub pages fake | 2026-12-06 |
| megaplay | length | checked | flag-compare | 1 wrong file in 42 comparable slots | 2026-12-06 |
| zokoanime | dub_same_as_sub | checked | fake-dub | 6 of 108 dub pages fake | 2026-12-06 |
| zokoanime | length | checked | flag-compare | hianime's rows for it were its numbered addresses in all 25 listings sampled | 2026-12-06 |
| hianime | dub_same_as_sub | checked | flag-compare | its own list served zokoanime's fake JoJo dub with megaplay refused | 2026-12-06 |
| hianime | length | checked | flag-compare | its row was the right file in the 1 of 42 comparable slots where megaplay's number was not | 2026-12-06 |
| registry | megaplay_first | trusted | flag-compare, fake-dub | wrong file 1 of 42; fake dub 0 of 106 | 2026-12-06 |
<!-- trusts:end -->

A row holds what the measurement found for that source and that check, and nothing else. For a `trusted` row that is what the source earned the trust on. For a `checked` row it is usually the fault that makes the check worth running. Two checks are kept on with nothing found against the source, zokoanime's and hianime's length, and the reason is not in their rows because it is not a finding: the length check is meant to cost one small request. It is not built, and nothing measured its cost. The date is the day of the measurement, in Japan Standard Time.

### Changing a trust

A trust is written in three places, and they are held to each other:

1. the declaration, in the source's `trusts.rs` (`backend/src/sources/<source>/trusts.rs`, or `backend/src/sources/registry/trusts.rs` for the list's own),
2. the line in `backend/src/sources/trusts.tsv`,
3. the row in the table above.

A test renders the declarations and fails when they differ from `trusts.tsv` by a byte. `tests/arch/source_trusts.sh` builds the table from `trusts.tsv` and fails when the lines between the two markers above differ from it. So a new source, a changed trust or a newer measurement shows as a changed line in a file a reviewer reads.

What none of this proves is that the words in a row are true. The checks hold the three places to each other, and a person holds them to the measurement.

### Stale evidence blocks a release

A `trusted` row is a check the app skips because a measurement said it could, and a measurement grows old. So a release is refused once a `trusted` line of `trusts.tsv` was measured more than three calendar months before the day the release is checked. That holds for hotfixes too, and whether or not [the rollout switch](#the-rollout-switch) is on. `checked` lines are not judged by their age.

The three months run to the same day of the month, three months on, and a release checked on that day still passes. Measured on 2026-12-06, a release checked on 2027-03-06 passes and one checked on 2027-03-07 is refused. A month that has no such day ends the three months on its last day: measured on 30 November, the last good day is 28 February, or 29 February in a leap year. Dates are days in Japan Standard Time, the zone the listing is written in.

`tools/trust-evidence-gate.sh` decides, from the listing and the day it is given and nothing else. It names every stale line. It also refuses a listing that is missing or empty, a line without exactly six fields, a line without a source or a check, a line whose standing is neither `checked` nor `trusted`, a trusted line dated on a day the calendar does not have, and a trusted line dated after the day it is given, which would keep a trust fresh for as long as the date is wrong. The rest of the format, such as the shape of a `checked` line's date and the study and finding fields, is held by `tests/arch/source_trusts.sh` ([Changing a trust](#changing-a-trust)). It runs in three places:

1. **The release's pull request.** The release gate workflow (`.github/workflows/release-gate.yml`) reports on every pull request. `tools/release-filter.sh` reads the version in `electron/package.json` where the pull request branched off and at its head. Only when the two differ, as in a release or a hotfix, is the gate run, over the listing as it would land.
2. **The release files built in CI.** The Packages workflow, started by hand on a release tag, runs the gate before it builds anything, over the listing of the commit it builds. A commit that has neither the gate nor a trust listing predates both and is built as before, and the run's summary says so. A commit with only one of the two is refused. Each of these decisions is written to the run's summary.
3. **A release built on a host.** By hand, before building, from the repository root of the release commit on Linux: `sh tools/trust-evidence-gate.sh backend/src/sources/trusts.tsv "$(date -u -d '+9 hours' +%F)"`. The gate reads one committed file, so it does not matter which machine builds the packages.

When the gate refuses, the measurement is taken again and the new date written in the three places [Changing a trust](#changing-a-trust) lists. A measurement that finds the fault the trust was granted against does not move the date: it makes the trust `checked`. The one command meant to re-measure is `tools/measure-trusts.sh`, and it is not in the repository yet. Until it is, the measurement a line names has to be re-run by hand.

`tests/arch/release_gate.sh` holds that both workflows run the gate as described, and that the committed listing passes it on the day its newest trusted line was measured. A listing that fails there could not pass on any day.

What the gate cannot detect:

- whether a measurement was really taken again. A date can be edited by hand. The gate is a reminder that cannot be skipped by accident, not proof.
- whether a trust is still true within its three months.
- a release built on a host by someone who did not run the gate, or evidence that runs out between a passing release pull request and a later build on a host.
- a release that does not bump the version in `electron/package.json`, which AGENTS.md §13 rules out already.
- that a tag was released already. Rebuilding an older release's files in the Packages workflow after its evidence ran out is refused too.
- a Packages run started from a branch whose workflow lacks the step. A run started by hand uses the workflow of the branch it was started from, whatever commit it builds, so a branch without the step builds a release's files unchecked. `tests/arch/release_gate.sh` holds the workflow on the branch it runs on.
- whether the release gate is a required check. That is the repository's ruleset, not a file here.

## Where a source may be named

A source's name belongs in its own directory, in the registry, in the trust files, in the client that reads its site and in the docs. Much of the code that predates the rule names a source elsewhere, and `tests/arch/provider_names.allow` lists every such file with the number of its lines that do.

`tests/arch/provider_names.sh` holds this for `backend/src` and `frontend/src`: a name outside those places fails unless the file is on the list with exactly that many lines, and a count on the list that is higher than the file's fails too, so a file's count comes down with the file. The list is meant only to shrink. The check cannot see a count being raised or a file being added to the list in the same change, so that part is held by whoever reviews a change to the list. The check also refuses a source's directory that names another source's module. Frontend tests are outside the rule, and so is everything outside those two directories.
