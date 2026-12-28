# The steps oracle

Up to v0.19.0 the renderer worked out where a viewer goes from where
they stand: the episodes the player's Previous and Next arrows name,
whether each takes a step (auto-play's next step is Next's), and the
episode Continue plays. Those rules now live in the backend's steps
route (`POST /api/availability/steps`, `backend/src/offer/steps.rs` and
`steps_joined.rs`), and the claim is that the episodes chosen are the
same as before, save where a decision says otherwise (the held episode
and the tag spellings, below). This directory holds that claim over a
closed grid rather than a handful of points.

`oracle.py` is v0.19.0's rules transcribed from its own source at
`84d1877fc`:

| v0.19.0 | What it decides |
|---|---|
| `frontend/src/lib/play/episode-step.ts` `previousEpisode`, `nextEpisode` | The episode either side: one away for a whole episode; from an extra, the next extra listed beside the same episode, else the whole episode beyond. A whole episode steps to the next whole one, past a recap listed beside it (7 → 8, not 7.5). |
| `episode-step.ts` `stepAllowed`, and the player page's `hasNext` | Next is open up to the cap, or onto a listed extra past it. No cap is no bound. |
| the player page's `hasPrev` | Previous is open when the episode before is 1 or more. |
| `frontend/src/lib/detail/episode-caps.ts` `airedCap`, the player page's `totalEpisodes` | The cap the player steps under: the playable count, else Kitsu's count, clamped to the aired count. |
| `episode-step.ts` `extraNumbers` | The extras' tags read as numbers past zero. |
| `frontend/src/lib/play/next-episode.ts` `pickResumeEpisode` | Continue's episode: 1 with no history, the last again when left part-way or when the next would pass the cap, else the next. |

`test_oracle.py` holds the model to the rows of v0.19.0's own unit
tests of those functions.

## The grid

`oracle.py gen` writes every case of six families, each with the ask a
page sends and what v0.19.0 answered (save the last, below):

- **steps** — the arrows on every episode in {0.5, 1 to 30, k.1 to k.5
  beside each}, under every cap in {none, 0 to 30}, beside every subset
  of the extras {0.5, 7.5, 12.1, 12.2, 12.3, 12.4, 13.5}. This is the
  model check: the domain is finite once the episodes are bounded, and
  it is walked whole.
- **tags** — the arrows beside an extra spelled as a check may write
  it: a leading or trailing zero, a sign, an exponent, the space around
  it, and tags that name no episode.
- **page** — the end of what can be played as the player reaches it:
  the cap from the playable count, Kitsu's count and the aired count,
  at and around the last episode either allows.
- **resume** — Continue's episode for every last episode, under every
  cap, left part-way or not.
- **held** — the arrows beside a plain hole (below), on a finished show
  and on one still airing.
- **spellings** — the arrows beside a tag JavaScript's `Number` reads
  otherwise than the backend does (below). These expect the backend's
  reading and record v0.19.0's answer beside it.

The ends of a show and the places between all fall inside it: the
first episode, the middle, the last of a finished show (`cap` = 12,
playing 12), the last aired of an airing show (the aired count under
the playable one), an upcoming show (aired 0), a recap between two
episodes or past the last, an episode past the cap (a continuation's
episode opened by a number its listing carries over), and a hole with
the switch on.

The Rust driver, `run_the_steps_oracle_cases` in
`backend/src/api/availability_steps_oracle_test.rs`, puts every ask to
the route itself, in both states of the video sources' switch, naming
the show and the audio as the player does, and fails on any answer that
differs, naming the first cases. It runs as the `steps oracle agreement`
job of `.github/workflows/rust.yml` with the rest of the Rust pipeline.

## Running it

From the repository root, with `python3` and the Rust toolchain:

```sh
# The model against v0.19.0's own tests
python3 -I -m unittest discover -s tests/steps-oracle -p 'test_*.py'

# The route against the model
python3 -I tests/steps-oracle/oracle.py gen /tmp/steps-cases.jsonl
(cd backend && STEPS_ORACLE_CASES=/tmp/steps-cases.jsonl \
    cargo test --lib -- --ignored --exact --nocapture \
    api::availability::steps_oracle_tests::run_the_steps_oracle_cases)
```

The generated set is a deterministic function of `oracle.py`, so it is
not committed; it is large (about 751,000 cases, one a line).

## Where the switch differs

With the video sources on, the route reads what the show's sources keep,
and two things answer otherwise by design:

- **A plain hole.** Where every switched-on source still notes, within
  the hour such a note answers for, that it has nothing at an episode
  of a show known to have finished, Next does not step onto it: the
  step is closed, the answer says it is held (`next_held`), and it is
  asked again within the minute (`recheck_in`). Auto-play stops there
  and says why (#644, `play_auto_play_held`). On a show still airing
  nothing is held. The **held** family carries this answer for the
  switch on, and v0.19.0's for the switch off, where nothing is read.
- **A file holding two episodes.** Next goes past the file playing as
  far as its play said, and Back onto an episode inside a kept joined
  file goes to the file (`backend/src/offer/steps_joined.rs`). The
  model has no joined files; the route's answers across them are held
  by `backend/src/api/availability_joined_test.rs` in both states, and
  the rules themselves by the pure tests in
  `backend/src/offer/steps_joined_test.rs`.

## What the model does not reach

- **The page's own inputs.** The driver hands the route the cap v0.19.0
  would have composed; whether today's player composes the same cap
  from its counts and the aired count is the page's, and is held by
  `frontend/tests/acceptance/play-steps-show-end.test.ts` and, against
  the real route in the packaged app, by
  `electron/e2e/flags/video_sources_steps.spec.ts`.
- **What the player refuses on top of the answer.** An open step onto an
  episode the page knows cannot be played (unaired, past the playable
  count, a show no longer listed) is turned away by the player itself
  (`frontend/src/lib/play/step-enabled.ts`); v0.19.0's episode switch
  refused those presses too, with the arrow drawn enabled.
- **What the player shuts on top of the answer.** Next also stays shut
  where the page's counts belong to another show at a finale
  (`stepOpen` in `frontend/src/lib/play/up-next-window.ts`), as in
  v0.19.0.

## Tags read otherwise, by decision

v0.19.0 read a tag with JavaScript's `Number`; the backend reads it as
a decimal numeral once the space Unicode names is trimmed from either
end (`named_episode`, `backend/src/offer/resume_number.rs`). The two disagree on a few
spellings, and the backend's reading is the intended one:

- `0x10`, `0b1` and `0o7` (either case) name no episode. `Number` read
  them as 16, 1 and 7, so beside the tag `0x10` v0.19.0 opened Next from
  15 onto 16 past a cap of 12. That was JavaScript's leniency, not a
  rule: a provider writing a tag so does not mean an episode by it.
- A number wrapped in a byte-order mark (U+FEFF) names no episode.
  `Number` trims the mark; Unicode does not count it as space.
- A number beside U+0085, a line break, names that number, as one
  beside a newline does. `Number` does not trim it and dropped the tag.

The **spellings** family holds the route to that decision in both states
of the switch, and `tags_javascript_read_otherwise_are_read_as_decided`
in `backend/src/offer/resume_test.rs` names each spelling. Every other
tag the grid writes is read the same both ways. The renderer's fake of
the route (`frontend/src/test/steps-fake.ts`) reads tags as the backend
does, held to it by `frontend/src/lib/availability/steps-vectors.test.ts`.
