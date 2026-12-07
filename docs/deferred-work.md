# Deferred work

Valid work that was found during a change and deliberately not done in
that change. An entry says what the work is and why it waited, plus
anything genuinely surprising about it — enough for someone who was
not in the conversation to pick it back up.

These are reminders, not specifications. An entry does not have to
enumerate the files that will change, state acceptance criteria, or
define what "done" looks like; whoever takes the work scopes it
against the code as it is then, which is the only scoping worth
trusting. So an entry that states something false is a defect, and an
entry that leaves things out is not.

This file is tracked, so an entry survives leaving the checkout it was
written in and a pull request thread can cite it. That is the whole
point: the internal planning directory is git-ignored and this
repository has issues disabled, so neither can hold a record anyone
else is able to read.

Adding an entry is not a way to avoid the work. `AGENTS.md` §14 lists
it third of four options, after doing it here and doing it in its own
pull request, and it is the one an agent never takes alone: an entry
is added, or widened to defer more, only when the maintainer has
chosen to defer. Correcting an entry so it stays true, or removing it
when the work lands, needs no such choice — the pull request that does
it must say so. An entry is false only when something it states no
longer holds, or never did; a view that the work is not worth doing
never makes it false. An entry that is wholly false is removed as its
correction. Removing an entry, or part of one, for any other reason,
such as work that still holds but seems not worth doing, is the
maintainer's choice too, however it was reached. Where only part of an
entry is false, the change corrects that part, and the rest stays
unless the maintainer chooses to drop it.

An entry is a reminder, not a constraint. A change considers an entry
only when tackling it would unblock the change, or when the change
would otherwise have to be built differently or around it. Then, if
the entry is still true and worth doing, the change prefers tackling
it; one too large or risky to take on goes to the maintainer as a
choice, as `AGENTS.md` §14 describes, and so does one that seems not
worth doing, as above. An entry that only shares the change's area is
not raised, and the log is not scanned by area or keyword.

Write an entry about the code, not about the work in flight. An entry
stands on its own: what is wrong, where it lives, and what should
change, all readable without following anything. If taking the links
out would take the point with them, the entry is not written yet.

On that condition a commit sha or a merged pull-request number is
welcome. Both resolve forever, and where an entry is about this
repository's own history they are the precise evidence for it. Cite
them underneath the explanation, never in place of it — the reader
should reach for one to confirm what the entry already told them, not
to find out what it meant.

What stays out is state that expires: a branch name, a commit count, a
sentence like "the PR for this is open". A rotted entry is worse than
no entry, because it sends the next reader to rebuild finished work or
to reason from a state that no longer exists. References out of the
repository that do not rot — an upstream issue, a specification — are
fine on the same terms.

Remove an entry when the work lands, in the change that lands it.

---

## Known gaps in the deferral checks

What `tests/arch/deferral_record.sh` gets wrong today.

**Intent-to-add is read out of porcelain rather than index metadata.**
`record_is_recoverable` rejects a `git add -N` entry by matching `" A"`
in `git status --porcelain`. Delete that file from the working tree
afterwards and the porcelain line changes, so the check stops
recognising the state it is there to catch. Reading the intent-to-add
bit from index metadata is the robust form. A deleted-file variant of
the same state is worth handling in the same change.

The failure message is wrong for this case too. `why_unrecoverable`
sees `ls-files` succeed and reports "tracked as a symlink or submodule
rather than a file" — neither true nor actionable, when what the
reader needs is `git add` on a path that is already, in a sense,
added. A check that names the wrong reason is a defect in its own
right rather than a cosmetic one, because it sends whoever hits it to
fix something that is not broken. Correct the message in the change
that corrects the detection.

**A setext H2 does not end the section.** The body scan recognises
`^ {0,3}## ` only. A heading written as a line of text underlined with
`-` is also an H2, so the scan runs past it into the section below.

Adding setext handling is the wrong response. This is the
regex-interpretation trap `AGENTS.md` §2 describes, where each rule
added reveals the next one; the way out is to stop parsing document
structure, not to parse more of it.

---

# Backlog

Work that is known, wanted and not scheduled. Kept here rather than in
an agent's session state, which nobody else can read and which
disappears when the session does. An item leaves this list by being
done or by being decided against in writing.

**Treat every entry as a lead, not a fact.** These were carried across
from session state and reviewing them turned up more than a dozen
errors — mostly work that had already shipped, a couple of problems
that never existed as described. Check an item against the code before
starting it, and delete it when you find it done.

## Correctness in the app

- **A later season Kitsu titles only with a bare number is refused
  by the cross-cour guard.** "That Time I Got Reincarnated as a Slime
  Season 2" is Kitsu's `tensei-shitara-slime-datta-ken-2`, titled
  "That Time I Got Reincarnated as a Slime 2" and "Tensei Shitara Slime
  Datta Ken 2nd Season Part 1" — no title names it as the provider
  does, and the guard reads neither a slug's bare trailing number nor
  a title's as a season, so a play from its page records no id on its
  history row and stores no mapping. It waited because both obvious
  readings accept wrong pairings: read as a season, the slug's bare
  trailing number accepts the "Slime 2nd Season Part 2" listing
  against this Part 1 entry, and a title's bare trailing number
  collides with names that end in one (Mob Psycho 100). The 2nd-Season-Part-1 alias suggests reading a season and a
  part together rather than one trailing cour.

- **Decide the resolution cache's final shape after the opt-in
  trial.** Caching play resolutions is a setting now
  (`cache_resolutions`), default off: every play resolves fresh, the
  page-mount warm narrows to the single next episode, and the
  day-one quality pin — a cached master URL replaying a release-day
  encode for up to seven days — cannot bite unless the user opts in.
  Rows written while the setting was on are ignored when it is off,
  never cleared, so toggling is lossless.

  What remains is the decision the trial informs: keep the setting,
  reshape the cache (re-resolve only the master on a hit, keeping
  the disambiguation — ~2–2.5s per play, closes the pin with the
  cache on), or remove resolution caching outright. The measured
  frame (2026-09-01, live provider, debug build, one residential
  connection; per-request timings land in the transport's debug
  log): a clean resolve is ~4.7s over 7 requests, a franchise-heavy
  title needing sibling probes ~6.8s over 10, a cache hit ~0.5s;
  candidate disambiguation dominates at ~2–3s, the post-pick episode
  leg is ~1.8–2.4s. The pin itself was only ever confirmed as a
  hypothesis — a day-one Bleach episode improved after a full cache
  clear, which also reran candidate selection; nobody captured the
  two master URLs to compare.

- **A page that loads but never mounts leaves a blank window.** The
  boot counts the first page as there once it arrives with a good
  status. If the bundle's scripts are then missing, or throw before
  the app mounts, what is on screen is the frameless window with
  nothing in it — no titlebar, so no close button — and the backend
  running behind it. The main process cannot tell: everything it
  can see says the page loaded.

  It waited because it is not a check the main process can make
  alone. The renderer has to say it has mounted, and the boot has to
  give up when it does not — which is one more deadline, with the
  fault the other two had to be widened for: on a slow disk a working
  install takes long enough to look like a broken one
  (`electron/lib/backend-handshake.cjs` has the measurement). Whatever
  bounds the wait has to be sized for "never", not for "slow".

- **A broad listing completed by a sibling in another script is never
  cut.** The spanning cut finds the sibling that completes a broad
  listing by the broad listing's stem, so a sibling written in another
  script cannot complete it: for an entry known only as "怪獣８号", a
  24-episode "怪獣８号" beside "Kaiju No. 8 Season 2" (12) is not cut,
  and any other listing of the entry's length plays instead. It needs a
  way to tell that two titles in different scripts name one show, which
  the title rules do not have; the provider's catalogue is in Latin
  script, so the shape has not been seen in a real pool. A dedicated
  listing in the other script competes on count like any exact fit.
  Repro: entry ["怪獣８号"], count 12, a pool of "怪獣８号" (24), "Kaiju
  No. 8 Season 2" (12) and "Kaiju No. 8 Recap" (12), picks the recap.

- **A same-year show of the right length whose name an entry title
  shares can still play for an entry the provider does not list.** An
  entry with a count takes only a hit a name vouches for, dated or not,
  and for a dated entry a name of the show it shares with one of the
  entry's titles — one starting with the other's name, whatever follows
  — is enough. That reach is what keeps Gintama.'s second Silver Soul
  half ("… Silver Soul Arc - Second Half War" for "… Silver Soul Arc 2")
  and Stone Ocean Part 2 ("JoJo's Bizarre Adventure Part 6: Stone Ocean
  Part 2", named "JoJo's Bizarre Adventure") picked, neither carrying a
  name of the entry's on its card or page; it also vouches for any
  listing that goes on past a short entry title ("Show Other Thing" for
  "Show"), so such a listing from the entry's year, within the count
  tolerance, still plays when the entry itself is not listed. No
  recorded pool has the shape. Something narrower than a shared name
  would have to keep those two picks.

- **The provider's server listing names the MyAnimeList id of the show
  an embed streams, which the walk never compares with Kitsu's.** For a
  server on zokoanime.video, the base64 `data-hash` of an item in
  `/api/theme/episode/servers?episodeId=<id>` decodes to
  `https://zokoanime.video/stream/mal/<MAL id>/<episode>/<mode>`. Ohanashi
  de Te Koi (Kitsu 40684, MAL 35061) was played as a hentai OVA whose
  listing names MAL 36256 (episode 33370, 2026-10-16); HenSemi (TV) was
  played as Medaka Box Abnormal, whose listing names MAL 14527. Kitsu's mapping is
  already cached per entry (`kitsu:external-ids:v3:k<id>`). It waited
  because it is not free where it would decide: the listing is fetched
  only after the pick — for the requested episode on the play path, for
  sampled episodes in the availability probe — so choosing among
  candidates by it would cost a listing per candidate, and the resolve
  carries no Kitsu identity to compare with. As a check on the pick it
  could only add to the name rule, not override it: the megaplay.buzz
  servers name an id of their own (`/stream/s-2/21649/…` for Medaka
  Box Abnormal), so only some listings carry a MAL id, and a stitched
  pick or a cut broad listing streams under a MAL id that is not the
  entry's.

- **A listing that answers not-found never blocks a pick it would
  have changed.** The pick guards a winner, an airing rescue and a
  stitched chain against a candidate whose probe died in transport,
  never against one whose listing answered not-found: such a candidate
  is dropped as a stale slug. So a dead completing sibling leaves its
  broad listing uncut and another listing of the right length wins
  (a 22-episode "Show Season 3" beside a dead "… Part 2" and a live
  14-episode hit, against 12), a confirmed split lead whose later part
  is dead is rescued alone, and a three-part chain with its last part
  dead is stitched short as an airing one. The success paths waited
  because blocking on a not-found answer turns every stale slug into a
  pool that never picks, and the shape has not been seen in a recorded
  pool. The rejection verdicts read a dead completing sibling by
  restating the spanning cut's conditions on the broad listing as it
  stands, not by running the cut with the sibling put back: where
  another broad listing wins the cut over it, or an exact listing of
  the entry's own stands beside it, they can read the sibling
  otherwise than the cut would — shapes no review has built a pool
  for.

- **A refusal by name is probed again on every look.** A pool rejected
  after a hit the count accepted was scored out on how it is named is
  the refusal by title, which the availability cache does not persist,
  so an entry refused that way is walked again whenever it is looked
  at: an undated entry with a count (fourteen in Kitsu's catalogue,
  2026-10-15) and a dated one with a count that the provider does not
  list (HenSemi, HenSemi (TV)). The refusal is an inference, which is
  why it is not persisted; nothing bounds the dated ones but how many
  such entries a user opens.

## Testing and CI

- **The CRAP ratchet can disagree between CI and local.** Coverage
  attribution differs between the runner's toolchain and local ones,
  and once put the high-risk count at 26 in one and 25 in the other.
  It matters because the count sits at its ceiling of 25 with files on
  the boundary — at or within a point of a CRAP of 30 — where a sliver
  of coverage moved either way decides whether the gate passes. Which
  files those are changes with every merge, so they are not named
  here: the scorer's table (`tools/crap-score.mjs` without `--json`,
  as the "Compute CRAP" step of `.github/workflows/crap.yml` runs it)
  lists every file over the bar and every one within five of it, in
  the build log and in a local run.
- **The pre-commit hook and strict TDD are in tension — for frontend
  commits.** `frontend-test` is the only hook command that runs tests,
  so a frontend `test(red):` commit fails by construction and is
  rejected. AGENTS.md §12 sanctions committing such a red with that
  check excluded by name, and the type check too when the red does
  not compile; what remains is that the exclusion is by hand and
  nothing ties it to the subject — any commit can exclude the check
  and nothing notices.

  The non-obvious part: pre-commit cannot see the commit message. Git
  writes `COMMIT_EDITMSG` after pre-commit runs, even for `git commit
  -m` — verified with a probe hook. So a gate that skips the tests
  only for a `test(red):` subject has to live in `commit-msg`.
- **No download is stopped on Windows under test.** When the shell
  dies without quitting, the backend stops itself, and the guards on
  its running downloads kill each tool's tree — on Windows by ending
  the inner of the two job objects each tool runs in from its start.
  The test that runs a real download and takes the parent away
  (`backend/tests/backend_stop.rs`) is Unix-only: its stand-ins for
  the provider's transport and for yt-dlp are shell scripts, and the
  backend looks both up as a bare name or an `.exe`, neither of
  which a script can be on Windows. The Windows leg runs the parent
  watch, the cases for a dead parent's pipes, and the guard's own
  case of a tool that starts a helper and exits; what it never does
  is stop a download.

  The same goes for what the shell shows on that platform: the
  failed-startup dialog and the quit prompt have been seen on Linux
  only, since nothing launches the Windows app in CI: a workflow
  builds the Windows installer, and nothing installs or runs it.
- **Nothing runs the Windows installer's script.** A workflow builds
  the Windows installer (`packages.yml`), but nothing installs or runs
  it, so a change to `electron/build-resources/installer.nsh` cannot
  start from a failing test, as `AGENTS.md` §2 asks. The maintainer
  accepted the fix for a restored ffmpeg whose version stamp could not
  be put back (it is now downloaded again instead of taken for 7.1.1)
  on that basis, checked by reading, and chose to make the script
  testable later rather than hold that fix for it. NSIS and Wine on the Linux runners is the
  cheaper route, but Wine is not Windows, and file renames and locks
  are where the two can differ; a Windows runner that installs the
  installer it built and runs an update is the faithful one, at more
  CI time. Either is new to the stack and the maintainer's decision.
- **Test builds and release builds from the Packages workflow.** A
  run started by hand builds whatever version the committed manifests
  carry, so a test build cannot be told from a release by its version.
  The builds themselves differ now: a run on a commit no tag points at
  builds test packages, whose backend has the Debug page's flag
  overrides, and ends its artifact names in `-branch`, while a run on a
  tag or a tagged commit builds the release. The version, and the file
  names inside the artifacts, are still the release's. It could give
  a test build a generated version (for example
  `<next patch>-test.<run number>`, marked as a test in its file names,
  and below the real release in semver so the update notifier still
  offers that release), and keep the committed version for a release
  build, run on the release tag. The point is
  telling test builds apart and ordering them, not installing one over
  another: the Windows installer already replaces an existing install
  whatever its version, since electron-builder's NSIS template runs the
  old install's uninstaller without comparing versions
  (`uninstallOldVersion` in `templates/nsis/include/installUtil.nsh`).
  The maintainer chose to revisit it with the planned quality work.

## Correctness in the app (continued)

- **A stamp repair can land inside an older instance's play.** The
  repair that puts a legacy history row's display stamp back on its
  slot (the rule in `numbering_offset_drift.rs`, the repair in
  `numbering_offset_repair.rs`) can run beside a build from before
  history rows recorded the app's own number, on the same files. Of
  those builds, 0.15.1 and older can: 0.16.0 takes the single-instance
  lock this one does. Such a build writes a play's stamp, then its
  history row. If the repair reads that stamp as it stands, and the
  row lands after the repair's last read of the history file, the
  repair moves the stamp back to the old row's slot, and the new row
  reads one episode high. The repair reads the stamp as it stands when
  the stamp was written before its first read, or when a replay of the
  episode the stamp already names wrote the same value again. What the
  repair reads is then exactly what a warm moving the stamp leaves, and
  the older build leaves no marker another process can see between its
  two writes. The window lasts milliseconds on a play, or until an
  external player starts on a handoff. The next listing at hand puts
  the stamp on the new row. A stamp that moved to another value while
  the repair waited for the lock is left alone. Nothing closes the rest
  short of a marker those builds never write; it stops mattering once
  no build of 0.15.1 or older shares a profile with this one.
- **Two app instances do not share the playback record, the paced
  lanes or the host budget.** The proxy's record of media served, the
  lanes that paced downloads and their subtitle fetches take in turn
  and the per-host budget the
  proxy paces the player's fetches to all live in one backend process,
  so a download started in a second instance runs at full speed beside
  the first instance's playback, and two instances playing from one
  host each spend a full burst against the one address the host
  counts — the loads the pacing exists to remove. Two instances
  downloading the same file already coordinate through a lock file in
  the download folder, chosen because it is the one location both
  provably agree on while anything a process is configured with can
  differ between them; the record, the lane and the budget want the
  same shape. It waited because the single-instance path was being
  reworked around the host's per-address request budget first, and
  the shared version follows that answer.
- **An ffmpeg fallback keeps the source it started with.** Started
  while nothing plays it reads from the host at full speed for its
  run, holding the lane, and keeps that when playback starts under it
  — a spender the pacing leaves; started while playback is live it
  reads through the proxy's budget to its end, even after playback
  stops, at whatever pace the budget leaves it — or, after a run
  through the proxy failed, from the host at the stream's own rate.
  ffmpeg cannot switch source mid-run and cannot be resumed, so the
  change the supervisor could make is to take it down and start it
  again from the other source from scratch — cheap early in a run, a
  full re-download late in one. Whether to, and where a cutover pays,
  is the maintainer's call; it waits on that.
- **An external player streams outside the pacing.** mpv and Syncplay
  are handed the stream's own URL and fetch from the host themselves,
  so the proxy's record sees none of it: a download started while one
  plays runs at full speed, and nothing spaces the external player's
  own requests. Routing the handoff through the proxy would make it
  observable and budgeted like the embedded player, at the cost of
  tying the external player to the app being open. It waits because
  nothing has shown the gap hurting — the external player has not been
  seen to refetch or error out beside a download, as the embedded one
  did — and the routing changes how a working handoff behaves.

- **The resolver's requests to a CDN pass the host's budget.** A
  fresh resolve fetches the master playlist through the impersonating
  transport — and the variant too, for a download whose download
  quality is not Best; a play or hand-off fetches the master alone —
  ahead of the player's own fetches of the same host, and the budget
  does not count them. Downloads running past the budget are held to what their
  requests in flight leave and a cached row's liveness check waits
  for its tokens; the resolver is not counted, because it runs in
  the providers, which hold no budget, and its other requests go to the
  provider's site rather than the CDN. It is one or two requests
  against a burst of twenty.

- **A resumed download's late fragment partials read as speed.** The
  speed indicator holds what a resumed yt-dlp run starts from — its
  partial and the partials of fragments that were in flight — for five
  seconds from each format's first count, so resumed bytes do not read as
  speed. yt-dlp reports a fragment's partial only when that fragment
  starts, and a run restarted at fewer fragments in flight than the
  one it resumes (playback starting under a free run: sixteen in
  flight, then one, or four through the relay) starts some of them
  after the five seconds, as can a run whose fragments wait their turn
  at the relay or a fragment whose first connection hangs; their bytes then read as speed once, up to
  the partials' size. Telling them apart needs yt-dlp to report per
  fragment, which its progress line does not. It waits because the
  effect is on the indicator only, bounded by the partials' size, and
  over once the last of those fragments has started.

- **A download running past the budget is held, not counted.** While
  yt-dlp runs free, or an ffmpeg fallback reads the host directly,
  every host is held to what the tool's requests in flight leave of
  the burst, and left there when it ends. That keeps a player starting
  beside it from adding a whole burst, but the tool's requests are not
  counted: a run that sent hundreds of fragments in the last minute
  leaves a host the same four tokens as one that sent sixteen. The
  hold also ends with the run — when its tree outlives its teardown,
  or while a cancelled tool's processes are still exiting — so their
  last requests go uncounted. Counting would need the tool's requests
  in view: routing a free run through the proxy, or reading its
  fragment progress. It waits
  because the hold already bounds what the player adds, and whether
  the host refuses a player held that way has not been measured.

- **What a history removal does not reach.** Removing a show from the
  history, or clearing it, misses five things, each described in
  [`architecture.md`](./architecture.md#watch-history-and-removing-it):
  a show the history never linked to a Kitsu id; a resolution row from before
  rows recorded their page; numbering whose resolution row is already
  gone (a hand-off that never started, a re-resolve that landed on
  another key, an evicted row); a row of the same show under another
  key; and a numbering file that cannot be written, whose failure is
  logged while the removal succeeds. Each of the first four is a link
  nothing stores, so closing one means storing it, and the change that
  made removal thorough chose not to add new records.

- **Some guessed Continue cards still open the wrong show.** A
  Continue row that recorded no show is matched by a Kitsu search for
  its title (`pickKitsuMatch` in `frontend/src/lib/history/resolve.ts`,
  narrowed first by `frontend/src/lib/history/pick-rank.ts`, after the
  hits the row itself rules out are withheld,
  `backend/src/commands/continue_guess.rs`). Of the hianime listings the
  season picker's audit paired with their Kitsu entries, these still
  pick another entry, and a click on the card opens that one, playing
  whatever the provider lists for it, if anything:

  - "Haikyuu!!: To the Top (Part 1+2)" takes To the Top 2.
  - "Attack on Titan: Final Season, Part 1" takes the Final Chapters'
    Part 1: at the row's first episode nothing rules that one-episode
    special out, and past it the resolve from the show key's words
    answers the same entry.
  - "JoJo's Bizarre Adventure Part 2: Stardust Crusaders (Uncensored)"
    takes Stone Ocean Part 2, the only hit Kitsu's search returns for
    it, which carries the title's first word and no season.

  Two of the corpus's other cards pick another entry too, and nothing
  the row carries can settle them:

  - The 1993 "JoJo's Bizarre Adventure" OVA takes the 2012 series: the
    provider lists the OVA under the bare title, as it does the 2000
    OVA, and the OVA's show key (`jojos-bizarre-adventure-706`) names
    no year.
  - "My Star: Specials" takes [Oshi no Ko]: neither Kitsu's answer for
    its title nor the one for its show key's words holds the specials.

  What corrects these two is the user rather than a rule, where Kitsu
  holds the entry at all: the player's "Is this the show you meant?"
  on a guessed play, the other ways to correct a card by hand, or a
  play of the show from its own page, all below.

  The first three waited because no rule tried fixed them without
  breaking picks that are right. Ruling out a hit whose titles and the
  row's each carry a word the other lacks would refuse Stone Ocean Part
  2 here, but it also refused the right entry for "86 EIGHTY-SIX Season
  2 Recap", which Kitsu titles "86 Part 2 Recaps", and it would refuse
  any entry Kitsu titles only in romanized Japanese. Stripping "(TV)",
  "(Uncensored)" and "(Part 1+2)" before comparing titles changed no
  pick.

  The user can correct a card by hand: its "Not what you watched?" pill
  on Home, its failed resume, the player's slip and ⋯ menu, and the show
  page its player led to all link the line to the show the user names.
  Playing the show from its own page also corrects one: when that play
  lands on the card's listing, the line records the show and the card
  goes by it from then on — unless the cross-cour guard refuses the
  record, as it does for the Slime season (the entry on a later season
  Kitsu titles only with a bare number). The guess itself is what
  waits, and it is worth revisiting when the guess can read
  more of the provider's listing than its title, the year and words its
  key names and the episode it reached — the year it aired, its
  format, or its episode count — or when another wrong pick on a
  user's card is reported.

- **Kitsu hides every entry it marks adult, and some are not hentai.**
  Read without a login, Kitsu leaves out every entry it flags `nsfw`
  (all of them rated R18): search and browse never return one,
  `filter[ageRating]=R18` answers an empty list, and `/anime/<id>`
  answers 404. So the app cannot search for, browse to or open these
  shows. The flag is meant for hentai, but of 152 hidden shows
  checked, 13 were not hentai, among them Redo of Healer, Kanashimi no
  Belladonna, Cleopatra (1970), Senya Ichiya Monogatari, the Nukitashi
  OVAs, Maou Evelogia ni Mi wo Sasageyo and Ikenai BOY. It waits
  because the maintainer chose to leave it for now. Two things worth
  knowing: nor does the flag follow erotic content, since Kitsu rates
  some erotic short series that aired censored R and shows them
  (Yubisaki kara Honki no Netsujou), so the line it draws is its own;
  and the mappings lookup by MAL or AniList id does serve a hidden
  entry inline (MAL 40750 gives Redo of Healer, Kitsu 42732, R18); the
  trending row and the Watch Later rail are built on that lookup and
  leave such entries out, so they show only what search and browse can.

## Interface

- **A crowded top bar leaves the show's title no room at the smallest
  window.** The top bar (`frontend/src/routes/+layout.svelte`) is one
  row: the trail (on the player's page Home · the show's title · the
  episode, with Search before the title when the show was opened from
  a search), the search pill, then an update badge, the download dock
  and a signed-in account's chip when there is one, then the window's
  buttons. How the trail and the pill share the row was measured for
  the row a signed-out viewer has with no update waiting and no
  download: there the title is the one label that gives way, and it is
  owed 6rem. Even that row falls a little short of it while the field
  is focused, beside a three- or four-digit episode, in a face wider
  than the one measured (5.9rem and 5.3rem), because the focused
  pill's floor is sized to leave 6rem in the measured face only. Once
  the pill is at its narrowest, as it is at 960 wide, each badge, dock
  or chip takes its width out of the trail's, and no order says what
  gives way to it. Measured at 960 wide with a chip carrying a long
  name and an update badge, the title has no room at all and the pill
  covers the trail's other labels: the idle pill's start covers the
  episode's label, and the focused pill cuts Home. At 1280×800 the
  same row left the title 215px to 236px by locale. This is a design
  choice, not a measurement: a fixed minimum for the title, and an
  order in which the other items give way (the chip's name, the
  dock's speed readout, the update badge, the dock's button, the
  search pill, the trail's Home), held against every locale, the
  longest account name, an update and a download at once. Showing the
  chip's picture alone was considered and does not by itself guarantee
  the title its room.

- **GNOME's newer Reduced Motion preference does not reach the renderer.**
  On GNOME 50.1 with Electron 33, the accessibility preference was
  `reduce` while the older global animation switch remained enabled;
  Electron still reported `prefers-reduced-motion: no-preference`.
  The app's motion honours that media query, so on such a system it
  still plays. What Electron reported matched the older switch, not the
  new preference. The preference could be read another way and handed
  to the renderer, or a later Electron may expose it to the query.

- **Small text over a thumbnail can fall below WCAG AA on a bright
  frame.** The "EP" key and number set over an episode thumbnail (the
  show page's tiles, the Continue cards) rely on a bottom scrim that
  fades from transparent to the page ink at 75%, drawn at 0.85 until
  hover. The text sits partway up that gradient, so over a near-white
  frame the 11–12px key falls well under 4.5:1; over a typical frame
  it clears with room. The text tiers themselves meet AA on every ink
  surface, which `frontend/tests/lint/text-contrast.test.ts` holds.
  The one text measured against imagery is the franchise page's
  masthead: `electron/e2e/franchise-hero.spec.ts` holds its words to
  AA over an all-white banner, which they clear because they start
  below the band. Nothing measures a thumbnail's text, or a hero's
  eyebrow. Closing it means a scrim strong enough at the text's height
  to hold AA over white, which darkens the lower part of every
  thumbnail, or a local protection behind the text alone; either
  changes how the thumbnails look, so it waits on a design choice. The
  show page's eyebrow over its banner is in the same position: over an
  all-white banner in a 1280×800 window it measured about 2.2:1 under
  the Fill height, Fit and Centre crop framings, and about 13:1 under
  Top crop, whose scrim is the heavier one.

- **An episode's listed length can disagree with the video.** The
  detail page's episode list shows the length Kitsu gives each
  episode, and Kitsu sometimes gives a double-length episode its
  show's usual length. Fate/stay night: Unlimited Blade Works'
  episode 1 is listed at 28 minutes while the episode the provider
  serves, and the one played, runs about 47; the skip-intro data for
  the same episode puts its ending credits at 46–47 minutes, so the
  video is right and the listed length is not. Nobody has yet
  measured how often Kitsu's per-episode lengths are wrong this way,
  whether other cases look the same, or what the list should show
  instead: the length a played video reported, the skip data's
  credits as a hint, or no length where the sources disagree. That
  work is finding the causes, counting the occurrences across the
  catalogue, and choosing a source the list can trust.
- **A franchise is found only from one of its shows.** The franchise
  page (`/anime/<id>/franchise`) is reached from a show page (the
  watch-order strip's link, or that link alone where the show has no
  strip), so a viewer has to find one show of the franchise first.
  The watch-order plan also named search results as a way in; the maintainer
  dropped it in favour of a study of how to make franchises
  findable gracefully, such as a franchise search or a similar
  mechanic.
- **Localised content fetch** — synopsis and episode titles.
- **Search has no sort *direction* control.** Sorting by relevance,
  year and rating ships, as do subtype filter chips; only
  ascending/descending is absent. Kitsu does the sorting, and it takes
  `startDate` and `averageRating` in either direction. Name any further
  filters wanted before starting, rather than reading this as filters
  being missing.
- **A search result the provider turns out not to carry vanishes
  from under the user.** The search page renders each page of
  results first and checks it against the provider afterwards
  (`frontend/src/lib/availability/progressive.ts`). Cached verdicts
  and those that settle within two seconds shape the first render. A
  later "not carried" for a finished show removes its card from a
  grid the user is already reading, on any page loaded so far, with
  no motion and no explanation. The other surfaces that hide such
  cards never remove one in view: Home's rows, a show page's
  similar-titles strip, the search page's own discovery rows and the
  topbar's live results filter against verdicts before rendering, so
  a card known to be unplayable never appears there in the first
  place. Continue Watching never hides a card on an availability
  verdict. What search should do instead is undecided. One option is
  the exit motion Continue Watching plays when the user deletes a
  card. The other, which the maintainer leans towards, is to keep the
  card and mark it, so a show the user searched for by name doesn't
  silently disappear and the reason is visible. That raises questions
  a design pass has to settle: what the mark says and where it sits,
  whether a marked card still opens its page, whether the grid's
  order or count changes, and whether the surfaces that hide such
  cards before rendering should show them marked too. Once that is
  decided, search's exclusion of music videos is to be revisited
  (maintainer, 2026-11-16): music videos are kept out because Kitsu
  lists far more of them than the provider serves, so showing them
  would put many results in search that then get filtered out as not
  carried; they would belong in search only if that ratio were good.
  The revisit covers the detail page too, which holds every music
  video unavailable, the ones the provider does play included, and
  the search page's type filters, which offer none for music.
- **Search has no title order.** Kitsu cannot sort a text search by
  title: `sort=canonicalTitle` and `sort=slug` answer 500, and
  `titles.en` is refused as a sort criterion. Sorting only the pages
  loaded so far re-sorts the whole grid as each page lands, which is
  why the chip was removed rather than kept. The way back is a full
  load: choosing Title fetches every remaining page first, with the
  bottom indicator showing progress, then shows the whole list sorted
  and never reorders it. A broad query costs several requests
  ("dragon ball" is 3 pages, "gundam" 9), bounded by the deepest
  offset a search walks to.
- **Update notifier is not resilient to GitHub rate limits.**
- **Picture-in-picture shows no subtitles; a mini-player window is to
  replace it.** Chromium's picture-in-picture window draws the video's
  picture and not its text tracks, so the subtitles stay behind in the
  main window. The pop-out the player needs is an app-owned window
  carrying the player itself, studied in
  [`proposals/mini-player.md`](./proposals/mini-player.md).

  The `documentPictureInPicture` browser API ("Document
  Picture-in-Picture" is the W3C API's name) would have been the other
  way, but Electron exposes it without the window-creation glue, so it
  cannot work: electron/electron#39633, open since 2023. The maintainer
  chose not to wait for it. PiP as it exists now — the player's video,
  while the player is open — ships and is described in `README.md` and
  `docs/architecture.md`.
- **An mp4 stream resumed at a point can still show its first frame
  in picture-in-picture.** The resume hold (`$lib/play/resume-hold`)
  hides the picture with the page's CSS until the resume seek lands,
  and picture-in-picture and a `<video>` that is itself fullscreen
  show the element, not the page. An hls stream closes that gap by
  starting its engine at the fragment that holds the point, so
  nothing before it is fetched. An mp4 stream is played from `src`,
  and there Chromium starts the stream at 0 and decodes and shows the
  frame there unless the seek reaches the media pipeline first. Every way the page can
  say "start here" becomes that same seek, issued from the main
  thread when the metadata arrives: `currentTime` set before the
  metadata, a `#t=` media fragment, and `preload="metadata"` all
  race. Measured in Electron 33 by noting every frame the element
  presented (`requestVideoFrameCallback`) across an episode switch
  in picture-in-picture, with segment latency and a busy main thread:
  each of the three still showed frame 0 in some switches — in
  setups where hls never did, and where the hold without any of them
  showed it every time. The two fixes that do not race are making the
  proxy serve an mp4 that starts at the point (a backend change that
  has to ship on Linux and Windows alike, AGENTS.md §15), or playing
  mp4 sessions through Media Source Extensions with a remuxer, so the
  page appends only what follows the point. When this entry was
  written the maintainer's recorded plays were all hls, so the gap
  reaches only sources the provider serves as mp4.
- **Subtitle presentation: user styling, and the anime's own
  colours.** Subtitle cues render as the browser draws them — the
  play page only picks which track shows — with no styling and no
  preference behind it, for the tracks inside a playlist and the
  sidecar ones alike. The two directions this could take, not
  exclusive: letting the user style cues, and tinting them with the
  per-anime accent the app already picks for a show.

  Worth knowing before starting: the browser's cue styling honours
  only a short allow-list of properties, and position is not on it;
  hianime's sidecar WebVTT carries inline markup and its own cue
  settings; and external players and Syncplay receive the tracks as
  files and style them themselves, so this is the embedded player
  only.
- **One set of player controls.** The player has two: the app's own,
  and Chromium's native ones, which Settings swaps in when "Custom
  player controls" (`use_custom_player_controls`, on by default) is
  turned off. Every player feature has to work through
  both, so it is built twice. The per-show subtitle memory is one
  case: a pick in the app's captions menu is recorded as it
  is made, while a pick in the browser's menu has to be inferred from
  the video's text-track changes. The quality picker is another: the
  native bar has none, so with it the picker is in the page's ⋯ menu,
  as Watch together is.

  Investigate choosing one. Before deciding, measure what the native
  path still offers that the custom one does not — the setting's own
  hint names picture-in-picture and the native captions menu — and
  decide from that.
- **The starting captions on a playlist-only stream.** The app
  applies a session's starting captions — the language last picked on
  the show (Off included), else the app's language — only where the
  session lists sidecar subtitle tracks. A stream whose subtitles
  exist only inside its own playlist never gets one, whichever player
  controls are on: hls.js's own choice plays, a language or Off
  picked in the app's captions menu is remembered but not applied on
  the show's next such episode, and with the custom controls off a
  pick in Chromium's own menu is not remembered at all, since that is
  recorded only once the app has applied a start.

  It waits because no episode seen has that shape — every one lists
  its tracks beside the stream — and because the obvious fix, taking
  the captions as they stand when such a session starts, would let
  hls.js's own switching of playlist tracks read as the viewer's pick.

  The gap is in where the start is applied, not in either menu, so
  choosing one set of player controls (above) would not remove it.
- **Illustrated brand assets** — post-1.0.
- **A notification center.** Two jobs, and the second is the reason
  the feature exists. The first is aggregation: the app's notices are
  scattered today — update availability is a topbar badge with its
  dialog, download outcomes live on the dock's terminal rows, and the
  diagnostics page holds boot-time notices — and a single surface
  would give them, and whatever later features emit, somewhere to go
  when the user was not looking. The second is telling users about
  outages like the provider failure of 2026-08-27 — the outage that
  led the app to hianime: every
  uncached play failed as unreachable and
  the app had nowhere to say the problem was the provider's, not
  their setup's. That job needs a
  notice source that does not exist yet — the app inferring an outage
  from its own failures, or fetching announcements from somewhere it
  trusts — and choosing one is the design work, along with which
  signals feed the surface and what persistence they get.

  Tracker sign-in problems are among the notices the first job would
  gather. A tracker can refuse to
  renew a sign-in, which means reconnecting, or fail to answer the
  renewal, which means the sign-in may still be valid and the app keeps
  trying. Until the centre exists, a pinned toast carries both, and it
  is the stopgap rather than the design: one toast per incident is all
  it can do. It is not kept anywhere, so once dismissed it is gone.
  While the sign-in stays expired, the amber dot on the account chip is
  the only trace. A sign-in still valid whose renewal was refused
  leaves none. A tracker list
  pull for the Watch Later rail that fails for any other reason is
  quieter still: the rail keeps its saved copy and nothing says so.
- **No way from a Continue Watching card to the show's page.** A
  card on the home page's Continue Watching row, once its history
  entry has been matched to a Kitsu show, is a button that tries to
  take the user into playback — with a fresh resolution or a cached
  one, or, when the resolution fails, a failure notice instead — of an
  episode chosen when the button is clicked: the last watched when it
  was left part-way, otherwise usually the one after it, so
  the number the card shows beforehand, where it shows one, is not
  always the episode played. Nothing else on the card or the row
  leads to the show either: the chip on a card removes it, the
  row's Clear history action clears it whole, the strip's arrows
  scroll it.
  (An entry the matcher could not place renders as a link to search
  instead, and has no show to route to; one whose match came back
  without a title renders as a card whose click does nothing. One
  whose show was played through to its finale, with one aired show
  after it in the series that has not been started, becomes a card
  for that next show and opens the next show's page, not its own.
  This entry is about the matched, titled cards that still offer an
  episode.) The
  route that exists runs through playback: the play page's poster,
  title and breadcrumb link to the show's page, so a user who wants
  the show itself — its episode list, its synopsis, its list entry —
  starts the episode first, or finds the show again through search
  or the lists. What is missing is a direct route from the card that
  does not start playback, and wanting one is a recurring itch.

  Why it waited: the direction is undecided and wants discussion
  before anything is built. A further target on the card is the
  small answer — the remove chip shows a card can carry one — and a
  card that is a play button with a busy state does not obviously
  have room for a second; a Continue Watching page of
  its own, where each entry can afford the show's page as a
  destination, is the larger answer that may make the small one moot.
  Either way it is a design conversation first, not a change to make
  on sight.

  Worth knowing: a matched card already holds the show's Kitsu match
  to play it, so knowing where the show's page is was never the hard
  part.

- **A spoiler-free mode.** Episode thumbnails and episode titles
  give away what happens — a thumbnail of a character who was not
  meant to survive, a title that names the twist — and the app shows
  both wherever it lists episodes, the detail page's grid, the play
  page's strip and the Continue Watching cards among them. A
  mode that hides thumbnails and censors titles, and whatever else
  turns out to spoil, would let someone browse a show they are
  partway through without being told what comes next.

  Why it waited: there is not much to it yet beyond the wish. What
  counts as a spoiler, whether it is a global switch or per show, and
  where the line sits — everything after the episode being watched,
  or everything unwatched — are for the discussion at implementation
  time, not for this entry.

- **Nothing enforces the red-before-green pairing.** `AGENTS.md` §2
  requires a `test(red):` predecessor for anything that introduces a
  `feat` or a `fix`, and spells the verification out as a mechanical
  procedure, but nothing runs it. Unpaired commits have reached
  master; each was caught by a reviewer reading the log by hand, or
  missed.

  Four things trip an implementation, and the first is what let the
  known violations through:

  - **The subject is the type, not the scope.** The rule covers every
    `feat` and `fix`, so a gate keyed on `feat(green):`/`fix(green):`
    misses a bare `fix:` — which is the form every unpaired commit
    took.
  - **Ancestry is not pairing.** Asking whether the branch contains
    *a* red passes a green whose red landed on a separately-merged
    branch. Narrowing that to "this green has a red **ancestor**" is
    still too weak: once one honest pair lands, its red is an
    ancestor of everything after it, so the next unpaired green
    inherits it and passes. The gate has to attribute a specific red
    to a specific green — §2 reads that off adjacency, each green's
    parent being its red — not merely find one somewhere behind it.

    Direction matters too, wherever an ancestry test does get used:
    `--is-ancestor <green> <red>` is not the ancestry question
    negated. It exits nonzero for the separately-merged case exactly
    as it does for a correct pair, so all it detects on its own is a
    red committed after its green.
  - **Upstream commits are exempt** (§2). A sync merge imports
    upstream history verbatim, so its `feat` commits have no red of
    ours and cannot acquire one. Provenance is mechanical: reachable
    from the sync merge's second parent.
  - **It has to run before the merge.** A squash merge fuses a
    branch's reds and greens into a single commit, so for anything
    landed that way master's history no longer holds a pairing to
    check and a gate reading master cannot reconstruct one. This
    repository merges both ways, which makes the shortfall silent
    rather than obvious. Run the gate over `master..<branch-head>`
    while the branch is still there. `0dccb527` is one of the fused
    commits, carrying its tests and its fix together.

  Related to the pre-commit and TDD tension above — both are about
  giving the contract teeth instead of restating it.

- **Per-episode audio-mode caps.** Availability answers whether a
  show carries the requested mode, not which of its episodes do, so
  a partly dubbed show advertises its whole listing under the dub
  key and an undubbed episode fails when clicked.

  This is a regression the move away from allanime introduced, not
  longstanding behaviour. allanime returned `availableEpisodesDetail`
  with separate `sub` and `dub` arrays, so a single show fetch gave
  the exact per-mode cap and the per-mode extras for free. No
  provider since has published audio on the listing: hianime types
  each server sub or dub, which is the per-episode signal wanted
  here, but it lists servers per episode in its own request, so the
  answer for a show costs one request per episode.

  Deriving the prefix anyway was attempted and withdrawn: a
  sub-linear search cannot vouch for rows it never fetched, and
  three review rounds each found the next place where an unfetched
  row got counted (the tail, the front, then anywhere below a
  bisected boundary). Whoever picks this up needs a cheaper source
  of per-episode audio, or a budget for the full scan on listings
  small enough to afford it — not a smarter search over the same
  requests.

- **The Home banner's message states have no artwork.** When there is
  no show to feature (the trending list came back empty, every show in
  it was filtered out as unavailable, or the fetch failed), the banner
  shows a short message and an Open Search button as plain text on a
  dark band, at the banner's full height. It works, but it looks
  unfinished next to a banner with art. A placeholder image or
  illustration for those states would let them look finished. It
  waits on a design study, held to the guard rails in `AGENTS.md` §7.
  [`proposals/luma-custom-assets.md`](proposals/luma-custom-assets.md)
  plans original illustrations for empty, loading and error states
  elsewhere in the app (the "Illustrated brand assets" entry above is
  that same work); the banner would be one more surface for it,
  though the proposal does not list it. The proposal also rules out
  generated art standing in for a licensed show's banner, so the
  artwork here would be the app's own, not a substitute for a show.

## A second provider, and what it would allow

- **Add a second provider when one is worth having.** One provider
  ships, hianime. The walk, the per-provider gates, the availability
  rows that name their provider and the show keys that carry its
  label are all written for several, so a second is mostly a client
  behind the `Provider` trait; the recipe in
  `backend/src/provider_set.rs` lists every place it has to be named.
  The survey in [`architecture.md`](./architecture.md#adding-a-provider)
  is the starting list; it rots quickly, so re-verify every row.

  anidb.app, which shipped first, left in October 2026 after its
  domain began redirecting every page to an unrelated site. Its
  operator's site now appears to live at https://anidb.se, a
  WordPress site titled "AniDB - Watch Anime online English Subbed
  and Dubbed HD". `/browse` answers 404; shows live at
  `/anime/<slug>/` and episodes at `/<show>-episode-<n>-english-subbed/`;
  the search form posts to `/?s=`, but a `?s=naruto` request answered
  with the front page's list; and an episode page carries no player
  iframe in its static HTML, so the player is most likely loaded by
  script. Supporting it would be a new scraper, not a domain switch.

  Two things waited on a second provider and still do. The catalogue
  union: asking the next provider when the first answers a miss, so a
  show one catalogue lacks plays from the other instead of being
  hidden. An answered miss ends the walk today, and the measurement
  that gates the union was never made: a miss costs a full walk —
  every alias searched, up to five candidates the entry's titles
  admit probed per alias, and with a count up to five refused ones
  besides — so the union makes every genuinely absent show cost one walk per
  provider, and what a provider tolerates at that rate is unknown; in
  September 2026 hianime carried every request as the only working
  provider without visible pushback, and a breaker learns after the
  block, not before. And a provider order and switch in settings:
  with one provider there is nothing to order, and the union should
  come first, so that putting a provider first is a preference rather
  than a way of shrinking the catalogue to one site. The cache's read
  rule already copes with a provider the app no longer walks — a row
  naming it is not served, and re-probes.

  Two things a grep will not surface: only the zokoanime embed pages
  carry the MyAnimeList id in their path, so a cross-check against
  Kitsu's mapping is per host, not a signal every pick gets; and with
  one provider load-bearing, its domain churn is the whole app's —
  the canonical domain is filtered per ISP, and the origin is a
  constant with a test override only.

- **Subtitles burned into the picture (hardsub).** Every stream the
  app plays today carries its subtitles as separate files beside the
  video, which the player switches on and off. A provider, or hianime
  itself, could instead serve video with the subtitles drawn into the
  picture. The app would not know, and would then offer its own
  captions over them: two sets of text on screen, a captions menu
  that cannot turn the burned-in ones off, and a remembered "Off"
  that appears to be ignored. Handling it needs the stream to say so
  (a provider label such as hardsub or softsub, or a server that only
  serves one kind), the player to start with its own captions off and
  say why, and the external-player hand-off to pass no subtitle file.
  It waited because no stream seen so far has been burned in, so
  there is nothing to detect yet. Subtitles carried as tracks inside
  the stream's own playlist are a different case: they can be turned
  off.

- **The show-matching code is shaped by hianime's catalogue and sits
  flat in the commands folder.** Picking which of a provider's
  listings is the Kitsu show (titles, years, counts, cours, parts)
  lives in `backend/src/commands/play_native*.rs`, dozens of files
  beside the commands they serve. None of them is named after
  hianime, but the recorded pools the picker is tested on are all
  hianime's. A second provider that finds shows by title will need
  the same kind of matching, and only building one shows which rules
  are shared and which are hianime's habits. When that provider is
  built, sort the two and give the shared part its own module. It
  waited because moving it earlier would be a guess at that split,
  and because the move is wider than the folder: these files are
  named outside the code too.

## Following a provider's legitimate domain move

- **Let a provider's move to another domain reach the app without a
  release.** A provider's own requests are held to its origin: a
  redirect off it is not followed, and an answer from elsewhere is a
  failure (`docs/architecture.md`, "Providers and failover"). That
  stops a redirect to an unrelated site from being read as the
  provider's answer, as anidb.app's was; the price is that a
  provider's legitimate move by redirect looks like an outage until a
  release changes the client's base URL. That happened when, by
  2026-11-17, hianime.at was redirecting every request to hianime.fm:
  nothing played in any release that reads hianime until pull request
  #473 changed the base and 0.18.0 shipped, which every user then had
  to install by hand.

  Why it waits: the maintainer chose (2026-11-18) to keep fixing a
  move with a release, and to revisit it later. Whatever names the
  address decides where every user's searches and plays go, and from
  that host's answers which embed pages and video servers the app
  contacts and what plays; moving it outside a release means trusting
  a signing key with all of that, and that trade was declined for now.

  What a revisit needs: the address signed, not merely fetched. A
  flag's file can only choose among the values its declaration
  allows, while an address can name any host, so a signature is the
  only limit on where it sends every user. A signature alone is not
  enough either: an old signed file still verifies, and one naming a
  domain the site later abandoned and someone else registered is a
  hijack. So the file also needs a sequence number that only rises,
  with each release's own number as the floor so a fresh install
  cannot be handed an older file; an expiry; and strict checks on the
  value. It builds on the signed flags work, whose signature check it
  would reuse, and on refusing a signed file older than the one
  already held, which that check does not do by itself.

  Less of it is new than it sounds: the client already takes its base
  as a value (`HianimeClient::with_base`), the provider set carries a
  per-provider override that every client the app builds reads, fixed
  when the app starts (`ProviderSet::set_origin`, set only by tests
  today), and nothing on disk — show keys, availability rows,
  history — names the host, so a new address invalidates no cache.

## Video hosts and delivery networks the app does not read yet

- **Read the pages of the video hosts the app does not read yet**, so
  an episode plays from whichever server hianime lists for it. An
  episode's server list names several servers by slot and hianime
  moves the slots between hosts; the client reads a page by its shape,
  not the host's name. Two shapes are read: zokoanime's page,
  which carries the stream in a payload, and megaplay's, which names a
  media id megaplay's own sources endpoint answers for. vidtube.site
  is the host seen in listings whose page the client does not read; a
  server on it is stepped over, and a mode listed only there has no
  stream.

  What its page looks like: a player page with no payload in its
  markup and a script that fetches the sources. Reverse-engineering
  that is the work, and each host read is a maintenance cost of its
  own, since a host changes what its player fetches. Not urgent
  while every listing seen so far carries a zokoanime or a megaplay
  server.

- **Read megaplay's other delivery networks too**, so an episode is
  not lost when the one the client asks for goes bad. megaplay can
  stream an episode from several content delivery networks and the
  sources request names which one it is answered for; the client asks
  every megaplay page for `bcdn`, and only for `bcdn`. The other two
  are not readable as they stand. The default network — the one a
  request names by carrying no selector at all — answers a master on a
  host that refuses a playlist fetch which did not come from
  megaplay's own player. `tcdn` answers renditions whose segments are
  real PNG files with the transport stream behind a fixed 252-byte
  prefix that megaplay's player strips before decoding and the proxy
  does not.

  What makes `tcdn` worth a note rather than obvious: everything ahead
  of the segment works. The page reads, the sources answer opens, the
  master and the chosen rendition are valid playlists — only the first
  segment fails, inside the player. And the file name is no help
  either way: `bcdn` names its segments `.png` too, and serves them
  under an image content type, while the bytes are a transport stream
  from the first byte.

  Beside it, and the reason this is worth having at all: megaplay
  publishes a health list at `lib/check_domain.json`, naming the
  delivery hosts it currently considers failed and a host to fall back
  to, and its own player consults it before it streams. Nothing in
  this client does. `bcdn` has been healthy, so neither the list nor a
  second network has been missed; when that host goes bad, megaplay's
  player will move and this client will have no way to know it should.

## Reading hianime.ms and vidnest.fun as providers

- **Read hianime.ms, and the embeds it lists beside its megaplay
  server**, so an episode has somewhere left to play from when the
  hianime the app reads runs out of working embed hosts. hianime.ms
  is a second front under the hianime name and a different
  application from hianime.fm (formerly hianime.at): its watch page
  takes its own shape
  (`https://hianime.ms/watch-<slug>-episode-1-f3808`) and is served
  from its own templates, and it exposes a `/api/player/check`
  endpoint rather than hianime.fm's `/api/theme/...` listing
  endpoints. Its first server is not a host of its own, though:
  "Ryu" (`data-server="backup"`) redirects to megaplay.buzz's
  `/stream/s-2/<id>/<mode>`, the host and address the app already
  decodes from hianime.fm's listings, so the two sites are fronts over
  the same library there. What hianime.ms adds is the servers beside
  Ryu, embeds keyed by AniList id on hosts the app does not read: two
  on vidnest.fun (`https://vidnest.fun/anime/<id>/...` and
  `/animepahe/...`) and one on tryembed.us.cc.

  Why it matters: on 2026-09-17 both embed hosts hianime.at lists
  for an episode failed for the app at once — zokoanime's CDN origin
  timed out with a 522, and megaplay changed its sources answer to
  an encrypted field with a CDN selector on the embed URL — while
  the provider the app then asked first was under maintenance, and
  hianime.ms kept playing the same episodes through Ryu. Ryu
  redirects to megaplay today; if it did then too, that was most
  likely megaplay's own player reading the answer the client could
  not yet read (it reads it now), not a host the app lacked. Whatever
  hianime.ms offers against megaplay itself failing lies in its other
  servers.

  Why it waited: reading it is its own reverse-engineering —
  hianime.ms's player and catalogue API, the vidnest and tryembed
  embed pages — each a maintenance cost of its own, like every host
  the client reads.

## Retiring the legacy-script sweep — the v1.0 marker

- **Remove the boot sweep that cleans the retired script from old
  installs**, and everything that exists to report it: the sweep
  module, the field it carries onto app-info, and the diagnostics
  notice that renders it. The maintainer has tied this removal to
  v1.0 — it is one of the last pieces of the app that exist because of
  what the app used to be, and shipping without them is what 1.0 means
  here.

  Why it waits: the sweep serves installs upgrading from before 0.12,
  which kept a maintained copy of the script in the cache. Removing
  it orphans that copy for anyone who jumps straight from an old
  version to a post-removal one — the file just stays, unreported.
  The judgment of when that cost is acceptable is the whole decision,
  which is why it is a version call and not a cleanup.

## Retiring the legacy-history stamp repair — the v1.0 marker

- **Remove the repair that puts a legacy history row's display stamp
  back on its slot** (`backend/src/commands/numbering_offset_drift.rs`,
  its rule module and its tests), together with the guard that leaves
  alone a stamp that moved while the repair waited for the lock, and
  the entry "A stamp repair can land inside an older instance's play"
  under "Correctness in the app (continued)". The maintainer has tied
  this removal to v1.0, with the legacy-script sweep.

  Why it waits: the repair serves rows written before history rows
  recorded the app's own number, carrying drift left by builds from
  before that marker. A row is put right only when its show is next
  resolved, probed or downloaded against a listing that agrees with
  the numbering sidecar, so a show not touched since upgrading still
  carries the drift. Removing the repair leaves such a row reading one
  episode high where the show has a single recap, for good. The guard
  and the window it narrows matter only while a build of 0.15.1 or
  older can share a profile with this one. When that cost is
  acceptable is the decision, which is why it is a version call and
  not a cleanup.

## Retiring the Continue-card title guess — the v1.0 marker

- **Remove everything that exists only for history rows that record
  no Kitsu id.** That is the title guess — the rules that rule hits
  out (`backend/src/commands/continue_guess*.rs`) and the route the
  renderer asks them through, `/api/history/guess/ruled-out`; the
  regression corpus under `tests/fixtures/continue-guess/`; the stored
  title matches and their version; and `/api/kitsu/resolve-allmanga/`,
  whose one caller is the guess and whose mappings, stored without a
  play, come back as the guess's first answer — and, once the
  guessed-card linking work lands, the player's "Is this the show you
  meant?" and its slip, the rows' `guessed_from` notes, the failure
  overlay's "Pick the right show", and the "Which show is it?" picker
  with "Not this show?", Home's "Not what you watched?" and the
  marks on rows named through it. A row a normal play wrote
  records the show it was played from, so the card cannot name the
  wrong show and needs no correcting. The entry
  "Some guessed Continue cards still open the wrong show" goes with
  it. The maintainer has tied this removal to v1.0, with the two
  above.

  What stays: the rematch of a row whose recorded Kitsu entry Kitsu
  has since deleted, still needed because Kitsu deletes and merges
  entries. It is not separate code today. Home matches such a row
  exactly as a row with no id (`resolveKitsuMatchWithTrust` in
  `frontend/src/lib/history/match.ts`), and the detail page's resume
  lookup finds it by the title match Home stored
  (`backend/src/commands/history_claim.rs`). So the title matches,
  and the mappings `/api/kitsu/resolve-allmanga/` stores, serve this
  rematch as well, and it needs a route of its own before they go. The launch sweep of a retired
  source's rows also reads a row's title matches to judge which show
  it stands for.

  Decided for v1.0: a row with no id still present stays on Continue
  Watching with its title, the one the streaming site listed it
  under, and its episode. A click on it opens the search page with
  that title filled in; the site's title can differ from the
  catalogue's ("My Star" for [Oshi no Ko]), so the viewer may have to
  edit it. Nothing is deleted on the viewer's behalf. Rows are keyed
  by the listing, so a play of the same listing writes the Kitsu id
  onto the old row, while a play that lands on another listing (the
  show now listed elsewhere, or a retired source's row) writes a new
  row and leaves the old one; only a retired source's row can go on
  its own, through the launch sweep, once the new row resumes over
  it. So a small bridge goes with it: the search opened from such a
  card remembers the row it came from, and the first play started
  from that search replaces that row, leaving one line, on the right
  show. What the app tracks today is the page behind a page, not the
  row a search came from, so that part is new.

  Decided for v2.0: the bridge goes too. A row with no id still
  present then only opens the search with its title, and if the play
  lands on another listing the viewer removes the old card by hand.

  Why it waits: the guess is how such rows are shown today, and the
  removal is a version call. The guess's own writer of rows with no
  id — a guessed card's play that lands on a listing other than the
  card's — goes with it. A play from a show's page records the show's
  Kitsu id, except when the cour check refuses the pairing, or when
  the id waits for the watch and the window closes first; both write
  a row without one and go on doing so after v1.0, and such a row is
  answered by the same search. The marks on named rows are what keep
  a refused watch from clearing an id the viewer chose, so once they
  go, a refused watch of such a show joins those rows too. A change of
  streaming source creates no such rows of itself, since the id names
  the show, not the listing, though a source that names its seasons
  its own way can add cour refusals. Moving off Kitsu as the catalogue
  would be its own migration, through the cross-catalogue id mappings
  first, and is no reason to keep the guess.

## Retiring the old-scratch sweep — the v1.0 marker

- **Remove the sweep that clears the scratch files versions up to
  0.18.0 left in a download folder**
  (`backend/src/commands/download_old_scratch.rs`, its name parser and
  their tests). Those versions wrote a transfer's unfinished files
  beside the episode, and a quit that ended the backend outright —
  every quit on Windows — left them there, in view on Windows. A
  download now removes the ones more than a day old from each folder
  it runs into. It is migration code: the maintainer has tied its removal
  to around v1.0, once installs from before 0.18.1 are no longer
  expected.

  Why it waits: nothing else removes those files. Taking the sweep out
  leaves them, often most of an episode each, in the folders of anyone
  who upgrades straight from 0.18.0 or earlier.

## Recovering a download's abandoned claim automatically

- **Take back the empty file an interrupted download left at an
  episode's name**, instead of asking the user to delete it.

  Where the destination has no hard links, publication claims the name
  by creating it empty and renames onto its own claim. A process that
  dies between those two calls leaves the empty file, and the app now
  refuses that name and says so rather than clearing it.

  Clearing it automatically was tried three ways and each failed
  differently. Gating on the download's lock does not work: the lock
  file is named for the target, so two spellings of one name take two
  lock files, and requiring a lock blocks recovery wherever no lock
  can be made. Unlinking and re-claiming leaves a window where the
  name is free. Renaming over the claim closes that window but still
  acts on a classification that can be stale, so two publishers each
  replace the other's finished file — and the target name carries
  neither mode nor quality, so those need not be the same episode.

  What is missing is a conditional replace: swap in a file only if the
  name still holds exactly what was inspected. Nothing portable to
  FAT32 and exFAT on both Linux and Windows offers one. Anyone picking
  this up should start there rather than at the reclaim, and should
  know that every scheme layered on top of a plain classify-then-act
  has been tried on this branch.

## A scratch name that overflows where the target does not

- **Publication's scratch file adds about 60 characters to the
  destination path — the hidden working folder and the scratch's own
  name — so a folder deep enough can accept the episode's own name and
  reject the scratch's** — the transfer then fails on a target the
  user was allowed to choose.

  Closing it is not a rename: the spawned tools receive the scratch
  path as an argument, so the honest fix hands them a name relative
  to the destination (`current_dir`) — but that alone moves the
  failure later instead of removing it, because the app's own stat,
  link and rename still use the full path, and `std` has no
  `renameat`-style relative operations. The whole of it means
  directory-handle-relative filesystem work (a `cap-std`-shaped
  dependency) on Linux and a separate answer for Windows path limits.

## The AppImage runs without Chromium's sandbox where the namespace sandbox cannot start

- **The AppImage starts Electron with `--no-sandbox` wherever
  Chromium's namespace sandbox cannot start for it** — Ubuntu 23.10
  and later, by default. The unprivileged FUSE mount an AppImage runs
  from does not honour setuid execution, so Chromium's setuid sandbox
  helper cannot be used from inside it. The `.deb` sets the helper's
  SUID bit in its postinst and keeps the sandbox. It is a packaging
  question of its own, described in `docs/architecture.md`; the
  renderer's content security policy is enforced either way, but
  script that got past it in an AppImage that fell back would run
  unsandboxed.

## Which program the app runs is the page's choice

- **The external player's and Syncplay's program paths are stored
  from Settings unchecked, so the app's own page chooses what runs.**
  The page writes them, with the rest of Settings, through
  `PUT /api/settings` (`external_player`, `syncplay_binary`), and the
  backend starts whatever path it was handed when the user next opens
  an episode in the external player or watches together. No request
  names a program any more, but a script running in the app's page,
  which holds the launch's secret, can still pick the program by
  rewriting Settings first. The Browse buttons open a
  main-process file picker, but its answer comes back to the page and
  is saved through the same `PUT`, like a typed path.

  The direction chosen is that a path is set only through the
  main-process file picker. It waited for a small Settings UI study:
  dropping the free-text path changes how both fields look and
  behave. What a picker cannot cover is the custom-arguments template
  (`external_player_custom_args`): no dialog picks arguments, so it
  needs an answer of its own.

## Metadata the app does not use yet

A survey, on 2026-10-12, of fields the metadata sources answer that the
app does not show, kept so features can be derived from it. It records
what each source was seen to return, not a design; whoever picks one up
checks the source again. Not listed is what the app already reads from
AniList: the current trending order (AniList's `trending` counts
activity over the past hour) behind the home hero and Trending strip; the `id` and `idMal` lookups that bridge AniList entries to
Kitsu and resolve tracker ids; the airing status and schedule
(`status`, `episodes`, `nextAiringEpisode`, `airingSchedule`) that gate
and date episode tiles; the signed-in account's profile (name, avatar,
list count and mean score) and list sync; and two artwork fields: the
banner, which the home and detail heroes show first, with Kitsu's cover
as the fallback, and which stands in for the cover where Kitsu has none;
and per-episode thumbnails, which fill episodes Kitsu has no thumbnail
for when AniList's listing is the show's.

- **Accent colour.** AniList `coverImage.color` gives a show's colour as
  a hex string (`#bbf1a1` for Frieren) where AniList has one; the field
  is nullable. The trending query already selects it, but only for
  trending entries, and the bridge to Kitsu drops it; nothing in the
  renderer reads it: `accentFor()` in `frontend/src/lib/design/accent.ts`
  hashes the Kitsu id into a fixed eight-colour palette, and its TODO
  says to replace that with this colour. The palette stays as the
  fallback for shows without one.
- **Title logos for the home banner.** Neither Kitsu nor AniList has
  logos. TMDB (`/tv/{id}/images`, `/movie/{id}/images`) returns
  transparent title logos, and fanart.tv has clear-logo art. Both
  answer 401 without an API key, so how many anime carry a logo was
  not measured. Kitsu's mappings carry a TVDB id for older shows only,
  in more than one form (`thetvdb` as `76885` or `267440/1`,
  `thetvdb/series`, `thetvdb/season`); Demon Slayer and Frieren have
  none. The community mapping at `github.com/Fribb/anime-lists`
  (`anime-list-mini.json`, about 39,600 entries) links Kitsu, MAL and
  AniList ids to TMDB and TVDB ids where it has them: about 22,000
  entries carry a Kitsu id and about 8,500 a TMDB id, so the mapping is
  itself a coverage limit (Frieren: Kitsu 46474, TMDB tv 209867, TVDB
  424536). Open questions: a key shipped inside an open-source app can
  be read out of it, the alternative being a key the user supplies in
  Settings; TMDB requires visible attribution; TMDB groups seasons
  under one show, so a later season gets the series logo; titles
  without a logo keep the text.
- **Studio.** AniList `studios(isMain: true)` lists the main studios:
  usually one ("MADHOUSE" for Frieren), sometimes several (GAINAX and
  Tatsunoko Production for Evangelion), none for some minor entries.
- **Rankings.** AniList `rankings` gives entries such as "#1 highest
  rated all time" and "#51 most popular all time", with a context
  string and whether the ranking is all-time, for a year or for a
  season. The list is empty for minor shows. The detail page shows only
  Kitsu's `popularityRank` today.
- **Recommendations.** AniList `recommendations` lists related shows
  readers recommend. The detail page's "Similar titles" strip is filled
  today by a Kitsu search on the first words of the title; its comment
  names AniList recommendations as the richer source.
- **Official links.** AniList `externalLinks` lists the official site,
  social accounts and legitimate streaming services (Crunchyroll,
  Netflix, Hulu, Prime Video). A link's type, icon and colour are each
  optional (Frieren's official-site link has neither icon nor colour),
  so a link without them still needs a way to be shown; links also
  carry a language and an `isDisabled` flag.
- **Openings and endings.** AnimeThemes answers a show's OP and ED
  videos by MAL, AniList or Kitsu id; see the openings mode under
  "Three listening and watching modes" below.
- **Runtime.** Kitsu `episodeLength` and `totalLength` give minutes per
  episode and for the whole show. Episode tiles already show each
  episode's own `length`, but the show-level fields are unused.
  `totalLength` is nullable regardless of airing status (Frieren,
  finished, answers null; One Piece, still airing, answers 33840), and
  `episodeLength` can be 0.
- **Trailer.** AniList `trailer` gives a video id, site and thumbnail
  where it has one (site `"youtube"` for Frieren; null for shows
  without), and Kitsu `youtubeVideoId` a YouTube id of its own, also
  nullable. The two need not agree (Frieren: AniList `tR8YH0G67Rk`,
  Kitsu `qgQunxD0qCk`).
- **Characters and cast.** AniList `characters` lists characters by
  role (`MAIN`, `SUPPORTING`, `BACKGROUND`) with their voice actors per
  language. `voiceActors` answers null unless the query also selects
  the edge's `node`, and minor shows have no characters at all.
- **Relations.** AniList `relations` names prequels, sequels, side
  stories, adaptations and looser links by `relationType`, and includes
  manga and novel entries, so grouping anime filters on the related
  node's `type`. The franchise walk's design compared it with Kitsu's relations
  and chose Kitsu's
  ([`title-resolution.md`](./title-resolution.md#what-the-links-say-and-what-they-do-not)),
  so this stays unused.
- **Spoiler-safe tags.** AniList `tags` carry a relevance rank and two
  spoiler flags: `isMediaSpoiler` (spoils this show) and
  `isGeneralSpoiler` (spoils any show it is on). Showing tags without
  spoilers means leaving out a tag that sets either. Related to the
  spoiler-free mode entry above.
- **Rating breakdown and counts.** Kitsu `ratingFrequencies`,
  `favoritesCount` and `userCount`, and AniList's score distribution.

## Three listening and watching modes: openings, soundtracks, reactions

Three ideas for what the app could offer beyond episodes, each still
open-ended. What is written here is the state of one round of
research on 2026-09-12 — which sources exist, what each was seen to
do, and what closes a path — not a shape. Whoever picks one up
researches it again against what the services do then, and decides
the shape against the app as it is then.

- **An openings mode: watch a show's opening and ending sequences,
  browse and search them, play them in a queue.** The only known
  source of truth is AnimeThemes, which hosts the opening and ending
  videos themselves (not only the songs): a WebM per theme at 720p or
  1080p with a separate OGG audio file, the song title and artists,
  the theme's number and kind, credited and creditless variants, and
  links to the MyAnimeList, AniList and Kitsu ids of each show —
  the ids the title-resolution bridge already speaks — plus an
  AniDB.net id — a database's id, not a streaming provider's —
  resolved by title. Seen on
  the day: the API answers without a key at ninety requests a minute
  and its CDN serves the files to a plain GET with range requests;
  its JSON API is marked deprecated in favour of a GraphQL endpoint
  with a lookup by external site id; and the CDN answers 403 to a
  HEAD request while serving the GET, which any liveness check has
  to allow for. WebM plays natively in the renderer, so no HLS
  machinery is involved, and the proxy already has a progressive
  pass-through route beside its HLS one — but that route is chosen
  by the media kind whoever opens the session names, and the kinds
  there are HLS and MP4; WebM is neither, so a session for a theme
  is not only wiring but a kind its opener names for the
  pass-through route to serve.
  The alternative — cutting openings
  out of episodes with the skip intervals the player already has —
  was looked at and set aside: the intervals are crowd-sourced and
  shift between releases; a cut without re-encoding lands on a
  segment or keyframe boundary rather than on the interval's exact
  second, and a frame-exact cut re-encodes around the boundaries;
  and the result is the credited opening at stream quality. What it
  does make cheap is a "jump to the opening" inside the normal
  player.

- **A soundtrack mode: a show's music, playable where a source
  allows and linked out where it does not.** Full playback inside
  the app has three known sources: the OP and ED audio AnimeThemes
  serves beside its videos; the rights-holder uploads on YouTube,
  where labels distribute soundtracks through auto-generated artist
  channels (seen for one show: the composer's own channel carrying
  the tracks, the studio's channel carrying the music videos); and
  the user's own library, whether a folder or a Jellyfin, Navidrome
  or other Subsonic-compatible server, all with open DRM-free
  interfaces. What closes the streaming services: Spotify, Apple
  Music, Deezer and TIDAL gate full playback behind a DRM module the
  app's Electron build does not carry, plus a subscription; Spotify
  also removed preview links from its API for new applications in
  November 2024; SoundCloud's API is closed to new applications
  unless approved case by case. What they still give: thirty-second
  previews from the iTunes and Deezer search APIs with no key and
  with cover art, previews through TIDAL's own player module, and a
  link out per track, which needs nothing. For album and tracklist
  data, VGMdb has an unofficial JSON front and MusicBrainz an
  official API; Jikan lists only the theme song titles. So linking
  is the fallback per track, not the design — but which sources are
  worth the maintenance is the open question.

- **A reactions mode: find and watch reaction videos for an
  episode.** No index of reaction videos exists anywhere; YouTube is
  the whole corpus, and every option runs through it. Discovery has
  three known routes and each has a cost: the YouTube Data API
  needs a project key — bundled in the app it gives one project a
  hundred searches a day shared by every user, supplied by the user
  in settings it gives each user their own quota at the cost of a
  setup step; the public Invidious and Piped
  instances are blocked at the IP level and down to a handful; and
  the yt-dlp the app already bundles searches YouTube with no key —
  seen working on the day, with titles, channels, durations and view
  counts — but scrapes a private API that breaks when YouTube
  changes, which means the app would need a way to refresh yt-dlp.
  Playback: YouTube's embedded player in a frame is the sanctioned
  way, common, and plays every quality; its costs are a Google
  origin inside the app (the renderer's content security policy
  refuses every frame today, so it would have to allow that one
  frame source, and the no-cookie embed domain limits tracking),
  ads in the frame, and
  videos whose owners refuse embedding. And one open question sits
  in front of it: the packaged app serves its page from a custom
  `app://` origin, Chromium sends no Referer from a non-HTTP one,
  and YouTube's player refuses an embed that identifies no site
  (its error 153), so a frame that plays under the dev server's
  HTTP origin is not known to play in the shipped app — that needs
  checking from the packaged origin, and if it fails, a way to
  identify the site (a header the main process adds to the frame's
  requests, or the player's own client-identity parameters), which
  is another piece of the written exception below. Extracting the
  stream with yt-dlp and relaying it through the proxy keeps the
  app's boundary but sits in a grey area of YouTube's terms and caps
  combined audio-and-video at 360p. The proxy rule was written for
  provider streams — the referer their CDNs want, CORS, local
  tokens — and none of that applies to a third-party player, so the
  frame would want a written exception rather than a design bent
  around the rule. A first shape that touches none of that exists:
  discovery in the app from a curated channel list, playback in the
  browser through the link-out that already exists. The external
  player is one step further than it looks: the hand-off gives the
  player a page URL, and mpv plays a YouTube page only by calling
  yt-dlp, which the app bundles but puts on a spawned tool's search
  path in the download flow alone — the external-player spawn
  inherits the app's environment — so that route needs the same
  path wiring on the hand-off, or a yt-dlp the user installed
  themselves.

## Update information in the AppImage

The AppImage carries no update information and releases publish no
`.zsync` file beside it, so AppImageUpdate and similar tools cannot
update an installed AppImage in place. The AppImageHub catalog's check
reports it as a warning, not a failure. It waited because the app's own
update notifier already announces new releases, and in-place updating
is a convenience on top of that. The notifier covers installs that keep
"Include prereleases" on, which is the default: with it off, the
notifier asks only for full releases, and since every release so far is
a pre-release, it announces none.

Updating from inside the app is studied in
[`proposals/in-app-updater.md`](proposals/in-app-updater.md), which
recommends the app replace its own AppImage without this mechanism;
what this entry covers is for AppImageUpdate and other third-party
tools.

Three things are worth knowing before starting:

- `electron/scripts/repack-appimage.mjs` builds the final AppImage
  itself — the type2 runtime concatenated with a squashfs it makes with
  `mksquashfs` — so `appimagetool -u` is not on the path. The update
  information belongs in the runtime's `.upd_info` ELF section, which
  the repack would have to fill.
- Every release is published as a pre-release, and the `latest` tag of
  the usual `gh-releases-zsync|JoaoPucci|ani-gui|latest|…` string goes
  through GitHub's latest-release lookup, which skips pre-releases.
  The format also defines `latest-pre` and `latest-all`, and upstream
  AppImageUpdate reads them from the releases list, but it takes the
  newest release and fails when that one has no matching AppImage, so
  a release without an AppImage would stall updates until the next
  one that has one.
- The `.zsync` file comes from `zsyncmake`, which the release build
  does not provision: nothing in the packaging scripts fetches it, the
  way the repack fetches the runtime. Requiring it to be installed on
  the machine that builds is a system change (`AGENTS.md` §11), so the
  alternative is for the build to fetch a copy into the repository too.

## What the in-app updater leaves out

[`proposals/in-app-updater.md`](proposals/in-app-updater.md) plans a
first version that downloads updates in the app and installs them for
the AppImage and the Windows installer. It leaves out, on purpose:

- **A silent Windows install.** The first version starts the
  installer with its own window, which explains itself, asks for UAC
  when the install is per-machine, and reports its own failures. A
  silent install trades all three away, so it waits until the window
  has been used across a few releases.
- **An apt repository for the `.deb`.** The way `.deb` users expect
  updates, but a project of its own: a signing key, hosting that can
  serve packages over 100 MiB (GitHub Pages cannot), and a one-time
  root setup on the user's side. The app only offers to download the
  `.deb` meanwhile.
- **Authenticode signing of the Windows installer.** The updater's own
  signature check does not need it; browser downloads would benefit.
  The cheap services want either an individual developer in the
  United States or Canada (Azure Artifact Signing) or binaries built
  "from source code in a verifiable way" (SignPath Foundation), which
  in practice means CI, so it waits for releases to take their files
  from the Packages workflow (which builds them in CI and signs
  nothing) or a change in those terms.

## Studying a frontend written in Rust

The maintainer wants a study of rewriting the frontend as a native
Rust interface: drawn by a Rust toolkit, with no web engine, not the
same web interface moved into another shell. Today the interface is
SvelteKit in an Electron shell, and `AGENTS.md` §14 keeps rendering
in the renderer's own stack, and says the Rust default never moves
rendering into Rust, "whether behind a request to the backend or
compiled to WebAssembly". That rule holds until the study is decided;
revisiting it is the study's job.

It waited because it rewrites the whole interface, far beyond any one
change, and because a Rust interface is new to the stack, which is the
maintainer's decision after an investigation.

It is more than a change of language. With no web engine there is no
Electron and no hls.js, so playback needs a native player embedded in
the window on both platforms, likely the largest unknown. The
Paraglide translations (§6), packaging on both platforms (§15) and the
frontend layers of the test pyramid all change with it. A shell around
the system webview is not the alternative it looks like: the app ran
on Tauri until it moved to Electron, because the Linux webview could
not keep up drawing the interface.

## Housekeeping

- **Snapshot `$0`: preserve the basename as well as the directory**, if
  a script ever needs it.
- **`paths::logs_dir()` has no consumer.** The helper and its doc
  comment describe a log directory, and the development docs used to
  promise a rotated log file there, but no file sink exists — the
  backend's `tracing_subscriber::fmt()` writes to the default stream
  only. Either wire a file appender to the helper or remove it; a
  file sink would also give packaged desktop launches, which have no
  terminal, somewhere to leave a trace, and it is what detaching a
  terminal launch waits for (the next entry).
- **Detaching a terminal launch instead of relaying its output.**
  Started from a terminal, the Linux launcher keeps the app as its
  child and relays its output to the terminal through pipes
  (`electron/lib/linux-launcher.cjs`), so the app never holds the
  terminal and a closed one cannot abort it as it exits. The
  alternative is to detach the app from the terminal by default, as
  VS Code's `code` command does, with an opt-in to stay attached (a
  flag, or `ANI_GUI_DEV=1`). It waits for the log file in the entry
  above: detached, a launch's output has nowhere to go until there is
  one.
- **Three pieces of the change-show flow's logic stay in the renderer
  for now.** `AGENTS.md` §14 puts the app's decisions about its data in
  the Rust backend, and the flow's rules moved there, but three pieces
  that sit in its grey area did not: what a player session's plays go
  out as and whether trackers hear of them after a pick
  (`frontend/src/lib/play/session-show.ts`), the Sub or Dub a picked
  show takes from the one watched in
  (`frontend/src/lib/history/carry-audio.ts`), and the notes of this
  run's guessed plays that bound what a revisited guessed URL may ask
  (`frontend/src/lib/history/guess-plays.ts`). They are worth
  reconsidering for the backend. The maintainer chose to wait because
  each is tied to something the renderer owns by design — the tracker
  sending, the per-show Sub or Dub storage, notes that last one run
  of the app — so moving one means moving that too, a refactor larger
  than the change that found them.
- **Runs on the dev profile have no icon of their own.** `pnpm dev`
  (in `electron/`) and a packaged build started with `ANI_GUI_DEV=1`
  both run as `ani-gui-dev` (`APP_NAME` in `electron/main.js`), and
  where a dev run shows an icon it is the installed app's, so the two
  are not told apart at a glance. The wanted icon is the app's own
  with its two colours swapped, cream for near-black and near-black
  for cream. The maintainer chose to leave it.

  GNOME on Wayland ignores the icon a window sets and takes the icon
  of the desktop entry matching the window's app ID (`APP_NAME`), so
  there the dev icon shows only if an `ani-gui-dev` desktop entry
  exists (without one a dev run there shows GNOME's generic icon).
  Making one, for instance a hidden (`NoDisplay=true`) entry written
  by `pnpm dev`, writes outside the repository, under
  `~/.local/share/applications/` (`AGENTS.md` §11). Recent KDE Plasma
  on Wayland, and X11, use the icon the window sets. A packaged build
  sets a window icon only from a file electron-builder's `build.files`
  allowlist packages, so a dev icon for packaged test builds has to be
  added there too.
