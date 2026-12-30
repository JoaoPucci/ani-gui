# Fixture manifest

Every fixture under `tests/fixtures/` is a recorded response or sample input
used by tests across every layer (Bash, Rust, TypeScript). Each directory of
recorded or synthesized fixtures carries a `MANIFEST.json` recording where
every file came from and its SHA-256, and in most its size and capture date.
The hand-written inputs in `history/`, `arch/` and `onboarding/` carry none. Every fixture is small and committed as an ordinary file;
git-LFS is not configured.

## Subdirectories (populated as tests are added)

| Path | Contents |
|---|---|
| `hianime/picker/` | Real hianime pools, one file per Kitsu entry: the arguments the app sends for the entry (canonical title, fallbacks, episode count, year, subtype — and, for an entry Kitsu does not date, the premiere year AniList names as `anilist_year`, when the recording also holds the pages a walk given that year reads) and every search result, episode listing and entry page the pick walk read for it from the live site, reduced to what the client's parsers return — a search card's slug, title, badge and romanized name (`jnames`), an entry page's year (`years`), the other names it gives the show (`page_names`) and its genres (`genres`). Captured by running the walk against hianime through the impersonating transport (`backend/src/commands/play_native_walk_record_test.rs`, which keeps every page it fetched so a recording can be reduced again without asking the site twice). |
| `hianime/embed/` | Recorded embed pages from the hosts hianime's server listings name, as the host served them. One page so far: zokoanime.video's HTTP 200 answer for an episode it has nothing for — its own error card and no player payload — which the client reads as the stream server answering absence, not as a page it cannot read. |
| `hianime/appended/` | Real listings where hianime appends extras after a show's last episode as whole-numbered rows — Noragami and Noragami Aragoto's OADs, Satsuriku no Tenshi's web-only episodes — each with the Kitsu entry, its first episode page, the entries Kitsu relates it to and AniList's airing answer as served. Beside them, `corpus.json`: 113 shows' Kitsu status, count, the episode pages the evidence reader asks for and the entries Kitsu relates each to, AniList's status and count, and the picked hianime listing reduced to slot, number and title — the shows on which nothing may move. |
| `direct/` | Recorded pages from megaplay.buzz at the address it serves an episode by number, `/stream/mal/<MAL id>/<episode>/<mode>` with `sub` or `dub` as the mode, as it served them: its player page for an episode it has, and its error card — HTTP 200, the code 404, no player element — for one it does not, which megaplay's client reads as megaplay answering that it has nothing there. And zokoanime.video's card at the same address shape, for an id that names no entry and for an episode a show lacks alike; its earlier recording, reached through hianime's listing, is under `hianime/embed/`. |
| `continue-guess/` | The regression corpus for a Continue row's guess: 124 hianime listings — the picker's audited pairings, other cards of its recorded pools (movies, OVAs, specials, remakes) and the reported Continue cards — each with its show key, card title, the Kitsu entry it is (`right`) and the pick the guess makes at its first and last episode (`picks`; the last is the listing's recorded count, else the entry's, and is missing only for the one case whose entry Kitsu's answers do not hold), the recorded hits the row rules out at each (`ruled_out`) and, for a row whose guess reaches it, what the resolve from its show key's words answers (`enrichment`), in `cases.json`; and every Kitsu answer the guess reads for them, recorded once from the live API with the app's query and reduced to the fields the guess reads, indexed by request in `requests.json`. |
| `franchise/` | The franchise walk's regression corpus: every relation listing and entry detail the walk read from Kitsu for big franchises with many films, specials and spin-offs (One Piece, Naruto, Bleach, Dragon Ball, Detective Conan, Gintama, Pokémon, Lupin III, Fate, Monogatari, JoJo, Attack on Titan), recorded with the app's query and artwork dropped, in `listings.json`; what the walk must answer from each anchor, in `cases.json`; and the walk's answers for One Piece, LEGO ONE PIECE, Naruto, Bleach and Dragon Ball as the endpoint serves them (`served-<id>.json`), which the frontend's tests read. One Piece's own pages, as Kitsu served them, are under `kitsu/`. |
| `kitsu/` | JSON:API responses for `/anime?filter[text]=`, `/anime/:id` (with and without a cover image), `/anime/:id/episodes`, and the franchise read's `/anime/:id/media-relationships` pages. Beside them, `franchise_corpus.json`: 120 shows' franchise walks as the app's cache held them, every relation listing each walk read and each show's own entry, which the walk's first hop is checked against. |
| `episode-thumbs/` | AniList's `streamingEpisodes` reply and Kitsu's matching episode page for each show the episode-thumbnail fit rule is checked against — every Gintama entry AniList gives the 2006 series' 49-entry listing, and shows whose listing is right but worded differently, runs past their count, belongs to another season in the show's recurring words, or meets a page Kitsu has not titled — captured with the production queries. |
| `cache/` | A metadata cache as the 0.17.0 code leaves one on disk, schema history included, as base64 text: the test that opens it with the current code checks that an existing cache migrates with no change to its schema or its history. |
| `history/` | Watch-history samples for the GUI's reader: empty, single-entry, multi-entry. |
| `hls/` | Synthesized MPEG-TS samples for the player's demuxer regression tests, as base64 text: a stream whose video starts under one second and whose audio starts after it. And a master playlist the quality-selection tests read, as plain text: written by hand in the shape of anidb.app's, and moved here from `anidb/` when that client was removed. And three masters as two stream hosts served them: a dub episode with a Japanese and an English audio rendition, one defaulting to Japanese and one to English, and a sub episode with no separate audio, which the audio-track rule, the proxy rewrite and the download tests read. |
| `same-name/` | Shared vectors for the name comparison the cross-cour guard consults on both sides (the backend's mapping guard and reverse resolve, the frontend's stored-binding check): provider titles with the titles of the Kitsu entry they name or do not, and the comparison's edges, cour numbers at the edge of what both sides read among them. |
| `single-video/` | Shared vectors for whether the player treats a Kitsu entry as a single video, which the backend (`backend/src/watch_order/up_next.rs`) and the renderer (`frontend/src/lib/detail/play-label.ts`) must decide alike: every combination of the subtypes, counts and statuses the rule reads, Kitsu's own and the edges beside them, with the answer. |
| `steps/` | Shared vectors for where a viewer goes from where they stand, which the backend works out for every page (`backend/src/offer/steps.rs`) and the renderer's tests fake: what a page holds of a show (the cap it draws with, the extras it was answered, how far a download may go) and where the viewer stands (the last episode watched, whether it was left part-way, the episode playing), with Continue's episode, the steps either side and the range a download opens on. The cases are the renderer's own from when it worked these out itself, and so are their answers. |
| `tag-numbers/` | Shared vectors for reading a listed extra's tag as an episode number, which the backend (`backend/src/offer/resume_number.rs`) and the renderer (`frontend/src/lib/play/episode-number.ts`) must do alike: each tag with the episode it names, or none. The spellings JavaScript's `Number` reads otherwise (`0x10`, a byte-order mark, U+0085) are read the backend's way, by decision. |
| `title-words/` | Shared vectors for the title-word rule the frontend's Continue resolution and the backend's show-id resolve both apply to a Kitsu search hit: pairs of a show's titles with its Kitsu entry, the unrelated hits Kitsu returned for the provider's Seitokai ni mo Ana wa Aru! title, and the rule's edges, sequel markers among them. |
| `tracker-map/` | Recorded cases for the episode map that files a Kitsu episode under a tracker's entry (`backend/src/account/episode_map_rules.rs`): one file per tracker (`anilist.json`, `mal.json`) holding a case per show, each the evidence as the readers return it — Kitsu's entry, the tracker's entry, its sequel chain, the Kitsu entries sharing or chained under it, the numbers its episode list carries — and the map the documented rules answer for it. `wire/` holds the bodies AniList, MyAnimeList and Kitsu served for the shows the evidence readers are checked against, captured with the production queries, and AniList's by-MyAnimeList-id page as it served one naming many ids and as it served each id's own, which the grouping read's batching is checked against. |
| `arch/` | Stand-in checks the bats harness under `tests/bash/arch/` drives: a check a stray environment can redirect. |
| `onboarding/` | Feature-tip registries a test run reads in place of the shipped `backend/src/onboarding/tips.json` (`ANI_GUI_TEST_ONBOARDING_REGISTRY`), written by hand: `tools.json` declares the entry point and its walkthrough, `load-tip.json` the player's load tip, the tools no shipped tip uses. Their tips take the shipped tips' ids, so they show words the release has. |

## Keeping manifests true

There is no refresh target: a fixture is re-captured or regenerated by hand —
from the request or command its entry records, where it records one — and the
entry is updated in the same change. `tests/arch/fixture_manifests.sh` holds
every manifest to its directory: each listed file exists as a regular file and
matches its recorded SHA-256, and its size where the entry records one; each
file beside a manifest is listed; a subdirectory beside a manifest carries its
own; and nothing beside a manifest is a symbolic link. An entry whose file is
base64 text declares `"encoding": "base64"`. Its size and digest are then of
the decoded bytes, and the text must be canonical base64 apart from spaces,
tabs and line breaks.

Reviewers should look for *unexpected* diffs (e.g. a Kitsu response that
gained a new field — investigate before accepting), and for changes in
fixtures that property tests depend on.

## Capture conventions

- Responses are captured with the same User-Agent the production code uses.
- For a provider behind cloudflare, capture through the same
  impersonating transport the resolver spawns — a plain client is
  answered with the cloudflare interstitial.
- Personally-identifying fields (none expected for these APIs, but worth
  checking) are scrubbed before commit.
- Binary fixtures (the `tobeparsed` blobs) are committed as base64 text in
  `.b64` files so a reviewer can `git diff` them.
