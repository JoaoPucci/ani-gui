# Video sources

A video source is one site the app can ask for an episode's stream. This page lists the sources the code declares, what each one brings, what each is trusted for, and the measurement behind each trust.

**The list is declared and not in use yet.** It lives in `backend/src/sources/`, ahead of the work that will ask the sources through it. Until that work lands, a play is resolved as [the architecture page describes](./architecture.md#providers-and-failover): the app searches hianime, and plays the video hianime's server list points at. Nothing on this page changes what plays, and no setting reads it.

## The rollout switch

Asking the sources through this list ships behind a rollout switch, the flag `video_sources` ([Remote flags](./architecture.md#remote-flags)). It is off by default in every build, and a release turns it on only from a signed flags file.

One function reads it: `offer::mode::of` (`backend/src/offer/mode.rs`), which answers with the mode a request runs in. Off, and for every failure to read the flags, the mode is the released path: the play is resolved exactly as before the switch existed. On, the mode is the video sources. The mode is read from the flags the launch decided, which are decided once, so one launch never runs some requests one way and some the other. A request that arrives before the flags are decided waits for them, for the three seconds the flags themselves are waited on at most, and then runs the released path.

**No entry point branches on the mode yet.** Play, download, hand-off, episode switch and the playable check all run the released path whatever the switch says. So turning the switch on changes nothing a user can see in this build. Each entry point gains its branch with the work that gives the new mode something to do there.

One function does read the mode already: `offer::catalogue::show` (`backend/src/offer/catalogue.rs`), the way to [what the catalogue reads for every source](#what-the-catalogue-reads-for-every-source) from code that does not hold a mode yet. On the released path it answers nothing, having asked Kitsu nothing, asked no site and kept no row. Nothing calls it from a play either.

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
| A read that did not answer (Kitsu, AniList's list of the entries recording the number, or a site asked for the total that did not answer while no other site settled it) | not kept; the next read asks again |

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

Some of these reads can reach AniList. The number does, for a show Kitsu maps to an AniList entry and to no MyAnimeList number. Who is filed on an entry does: AniList is asked once per MyAnimeList number for its entries recording it, and each Kitsu entry found through them has its own number read as the show's is. Each answer is kept. With no kept answer and AniList down, the filing is not read, and megaplay and zokoanime answer "I do not know" for that show until it is. Kitsu's entry, the page of episodes a play reads, and the hint ask AniList nothing. The show's page fills a cover Kitsu lacks from AniList's banner, and this read does not ask for one. Where AniList's answer for such a show is already at hand (a banner the home page's trending row brought, or what the Continue row was told when it asked, a banner or that AniList has none), the read takes it and keeps the entry, as the page would. Where no answer is at hand, the entry is handed over and not kept, since the kept entry carries what AniList said and one kept without asking would show the page no banner until it expired. Until the entry is kept, by this read once an answer is at hand or by a reader that asks AniList and is answered, as the show's page does, each read of such a show asks Kitsu for its entry again. And while the entry is not kept the show is not known to have settled, which is to be finished and a week past its last day, so a page of its episodes read for a play is kept for a day, as an airing show's is, rather than the week a settled show's is.

A read that takes one of Kitsu's answers also fetches the images that answer names by an address that expires, as it does when the show's page makes it, and whether or not the answer is then kept. That happens apart from the read and does not hold it up. A kept row is the page's too, and its pictures would not load later otherwise.

**Nothing calls this read from a play yet.** It is written and tested ahead of the sources that will use it.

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

A source that cannot answer says which of four things happened: it could not be reached, it does not carry the show, it has the show and not that episode, or its answer settles nothing. Only the first counts against the source's health. A source that answered "not here" answered.

No source implements these questions yet. The contract is `backend/src/sources/contract.rs`. The show a source is asked about carries what the catalogue read for it ([What the catalogue reads for every source](#what-the-catalogue-reads-for-every-source)): `backend/src/sources/numbering.rs` holds those words and the one function that turns a show's episode into an entry's.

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

## Where a source may be named

A source's name belongs in its own directory, in the registry, in the trust files, in the client that reads its site and in the docs. Much of the code that predates the rule names a source elsewhere, and `tests/arch/provider_names.allow` lists every such file with the number of its lines that do.

`tests/arch/provider_names.sh` holds this for `backend/src` and `frontend/src`: a name outside those places fails unless the file is on the list with exactly that many lines, and a count on the list that is higher than the file's fails too, so a file's count comes down with the file. The list is meant only to shrink. The check cannot see a count being raised or a file being added to the list in the same change, so that part is held by whoever reviews a change to the list. The check also refuses a source's directory that names another source's module. Frontend tests are outside the rule, and so is everything outside those two directories.
