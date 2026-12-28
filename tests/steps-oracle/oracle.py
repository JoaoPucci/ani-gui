"""A model of v0.19.0's Previous, Next and Continue rules, and the cases
that hold the backend's steps route to it.

    python3 -I tests/steps-oracle/oracle.py gen CASES.jsonl

Up to v0.19.0 the renderer worked out where a viewer goes from where
they stand: the episode either side of the one playing, whether each
step may be taken, and the episode Continue plays. Those rules moved to
the backend's steps route (`POST /api/availability/steps`), and the
claim is that the episodes chosen are the same as before, save where a
decision says otherwise (a held episode, the tag spellings below). This file is
v0.19.0's rules transcribed from its own source, read at 84d1877fc:

- `previousEpisode`, `nextEpisode`, `stepAllowed` and `extraNumbers`,
  frontend/src/lib/play/episode-step.ts;
- `hasPrev = previous >= 1` and `hasNext = stepAllowed(next, cap,
  extras)`, frontend/src/routes/play/[id]/+page.svelte, the player's
  arrows, which auto-play's next step (`decideAutoPlayNext`) shares;
- `airedCap`, frontend/src/lib/detail/episode-caps.ts, which clamps
  the cap the player steps under to what has aired;
- `pickResumeEpisode`, frontend/src/lib/play/next-episode.ts,
  Continue's episode.

`gen` writes every case of a closed grid (below), each with what the
backend is asked and what v0.19.0 answered, save the tag spellings the
backend reads otherwise by decision, which expect the decided answer
and record v0.19.0's beside it. The Rust driver
(`run_the_steps_oracle_cases`, backend/src/api/availability_steps_oracle_test.rs)
puts every ask to the real route, in both states of the video sources'
switch, and fails on any answer that differs. Standard library only;
nothing here reads the app's source.

Numbers are IEEE doubles here as in JavaScript, so `7.5`, `12.1` and
the comparisons between them read as v0.19.0 read them.
"""

import itertools
import re
import json
import math
import sys

# --- v0.19.0's rules ---------------------------------------------------


def is_integer(x):
    """`Number.isInteger`."""
    return math.isfinite(x) and math.floor(x) == x


def siblings(extra, extras):
    """The listed extras beside the same whole episode as `extra`."""
    anchor = math.floor(extra)
    return [e for e in extras if not is_integer(e) and math.floor(e) == anchor]


def previous_episode(episode, extras):
    """`previousEpisode`: one less for a whole episode; for an extra, the
    listed extra before it beside the same episode, else the whole
    episode below. May be 0, which is no episode."""
    if is_integer(episode):
        return episode - 1
    before = [e for e in siblings(episode, extras) if e < episode]
    return max(before) if before else math.floor(episode)


def next_episode(episode, extras):
    """`nextEpisode`: one more for a whole episode; for an extra, the
    listed extra after it beside the same episode, else the whole
    episode above."""
    if is_integer(episode):
        return episode + 1
    after = [e for e in siblings(episode, extras) if e > episode]
    return min(after) if after else math.ceil(episode)


def step_allowed(target, cap, extras):
    """`stepAllowed`: up to `cap` (None is no bound), or onto a listed
    extra."""
    return cap is None or target <= cap or target in extras


# The space `Number` trims: ECMAScript's WhiteSpace and LineTerminator,
# which take in the byte-order mark (U+FEFF) and leave out U+0085.
JS_SPACE = "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff"

# A decimal numeral in ASCII digits, as `Number` and the backend both
# read one.
DECIMAL = r"[+-]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][+-]?[0-9]+)?"


def js_number(text):
    """`Number(text)`: with the space JavaScript trims taken from either
    end, an empty tag is 0, and a decimal numeral, perhaps signed, a
    signed `Infinity`, or an unsigned `0x`, `0b` or `0o` integer reads
    as itself (one past the doubles, as `Infinity`); anything else is
    NaN."""
    t = text.strip(JS_SPACE)
    if t == "":
        return 0.0
    if re.fullmatch(r"[+-]?Infinity", t):
        return -math.inf if t.startswith("-") else math.inf
    for prefix, digits, base in (("0x", "0-9a-fA-F", 16), ("0b", "01", 2), ("0o", "0-7", 8)):
        if re.fullmatch(f"(?i:{prefix})[{digits}]+", t):
            try:
                return float(int(t[2:], base))
            except OverflowError:
                return math.inf
    if not re.fullmatch(DECIMAL, t):
        return math.nan
    return float(t)


def extra_numbers(tags, read=js_number):
    """`extraNumbers`: the tags as numbers, dropping any that is not a
    number past zero."""
    out = []
    for tag in tags:
        n = read(tag)
        if math.isfinite(n) and n > 0:
            out.append(n)
    return out


def aired_cap(cap, aired):
    """`airedCap`: the cap clamped to the aired count; unknown airing
    passes it through."""
    if aired is None:
        return cap
    return aired if cap is None else min(cap, aired)


def page_cap(playable, announced, aired):
    """The cap the v0.19.0 player stepped under: the provider's playable
    count, else Kitsu's announced count, clamped to the aired count
    (`totalEpisodes = airedCap(episodeCap, airing)`)."""
    return aired_cap(playable if playable is not None else announced, aired)


def around(playing, cap, tags, read=js_number):
    """The player's arrows on `playing`: the episodes they name, and
    whether each takes a step (`hasPrev`, `hasNext`), the tags read by
    `read`."""
    extras = extra_numbers(tags, read)
    previous = previous_episode(playing, extras)
    nxt = next_episode(playing, extras)
    return {
        "previous": {"episode": previous, "open": previous >= 1},
        "next": {"episode": nxt, "open": step_allowed(nxt, cap, extras)},
    }


def resume(last_watched, cap, left_part_way):
    """`pickResumeEpisode`: Continue's episode."""
    if last_watched is None or not math.isfinite(last_watched) or last_watched <= 0:
        return 1
    if left_part_way:
        return last_watched
    nxt = next_episode(last_watched, [])
    if cap is not None and nxt > cap:
        return last_watched
    return nxt


# --- the grid ----------------------------------------------------------

# The highest whole episode the grid walks.
TOP = 30

# The extras the grid lists beside whole episodes, in every subset: a
# recap before episode 1, a recap between 7 and 8, a run of four after
# 12 (Satsuriku no Tenshi's web episodes), and an extra past that run.
EXTRA_POOL = ["0.5", "7.5", "12.1", "12.2", "12.3", "12.4", "13.5"]

# The same extras as a check may spell them: with a leading or trailing
# zero, a sign, an exponent, the space a tag can carry, and tags that
# name no episode, which v0.19.0 dropped.
TAG_SPELLINGS = [
    "07.5",
    "7.50",
    "+7.5",
    "75e-1",
    " 7.5 ",
    "\u00a07.5",
    ".5",
    "8.",
    "1e1",
    "0",
    "-0.5",
    "",
    "SP1",
    "7.5.1",
    "NaN",
    "Infinity",
]


def playing_values():
    """Every episode the grid plays: the recap before episode 1, each
    whole episode to TOP, and the extras k.1 to k.5 beside each."""
    out = [0.5]
    for k in range(1, TOP + 1):
        out.append(float(k))
        # Read from text, as a page reads the episode from its address.
        out.extend(float(f"{k}.{f}") for f in range(1, 6))
    return out


def caps():
    return [None, *range(0, TOP + 1)]


def subsets(pool):
    for r in range(len(pool) + 1):
        yield from itertools.combinations(pool, r)


def steps_family():
    """The player's arrows: every episode played, under every cap, beside
    every subset of the extras."""
    for playing in playing_values():
        for cap in caps():
            for extras in subsets(EXTRA_POOL):
                ask = {"cap": cap, "extras": list(extras), "playing": playing}
                yield "steps", ask, {"around": around(playing, cap, list(extras))}


def tags_family():
    """The arrows beside extras spelled every way a check may write
    them."""
    for tag in TAG_SPELLINGS:
        for playing in [0.5, 7.0, 7.5, 8.0, 9.0, 10.0]:
            for cap in [None, 7, 8, 12]:
                ask = {"cap": cap, "extras": [tag], "playing": playing}
                yield "tags", ask, {"around": around(playing, cap, [tag])}


def page_family():
    """The end of what can be played, as a page reaches it: the cap the
    player stepped under from the playable count, Kitsu's count and the
    aired count, at and around the last episode either allows."""
    counts = [None, 0, 1, 6, 11, 12, 13]
    for playable, announced, aired in itertools.product(counts, counts, counts):
        cap = page_cap(playable, announced, aired)
        for playing in [1.0, 5.0, 6.0, 7.0, 11.0, 12.0, 12.5, 13.0]:
            extras = ["12.5"] if playing == 12.5 else []
            ask = {"cap": cap, "extras": extras, "playing": playing}
            page = {"playable": playable, "announced": announced, "aired": aired}
            yield "page", ask, {"around": around(playing, cap, extras), "page": page}


def last_watched_values():
    out = [None, -3.0, 0.0, 0.5]
    for k in range(1, TOP + 1):
        out.extend([float(k), float(f"{k}.1"), float(f"{k}.5")])
    return out


def resume_family():
    """Continue's episode: every last episode, under every cap, left
    part-way or not."""
    for last in last_watched_values():
        for cap in caps():
            for part in [False, True]:
                ask = {"cap": cap, "last_watched": last, "left_part_way": part}
                yield "resume", ask, {"resume": resume(last, cap, part)}


# --- with the video sources on: a plain hole -----------------------------

# How long an answer a plain hole closed holds before a page asks it
# again, in seconds.
HOLE_RECHECK_SECS = 60


def held_on(base, finished, hole):
    """What the switch on answers where v0.19.0 answered `base`, with
    every switched-on source noting it has nothing at episode `hole`:
    the step on closed when it lands on the hole of a show known to have
    finished, said to be held there, and asked again within the minute
    (the approved difference, README "Where the switch differs"). None
    where it answers as v0.19.0 did."""
    nxt = base["next"]
    if not (finished and nxt["open"] and is_integer(nxt["episode"]) and nxt["episode"] == hole):
        return None
    return {
        "around": {**base, "next": {**nxt, "open": False}},
        "next_held": True,
        "recheck_in": HOLE_RECHECK_SECS,
    }


def held_family():
    """The arrows beside a plain hole, on a finished show and on one still
    airing: from the episode before it, from a recap just before it, from
    the hole itself and from two before, with and without a cap. Each show
    has its own Kitsu id, its hole noted by every source."""
    show = 100
    for status in ["finished", "current"]:
        for hole in range(2, 15):
            show += 1
            seed = {"kitsu_id": str(show), "status": status, "hole": hole}
            plays = [(hole - 2.0, []), (hole - 1.0, []), (hole - 0.5, [f"{hole - 1}.5"]), (float(hole), [])]
            for playing, extras in plays:
                if playing <= 0:
                    continue
                for cap in [None, 12]:
                    ask = {"cap": cap, "extras": extras, "playing": playing, "kitsu_id": str(show)}
                    base = around(playing, cap, extras)
                    expect = {"around": base}
                    on = held_on(base, status == "finished", hole)
                    if on is not None:
                        expect["on"] = on
                    yield "held", ask, expect, seed


# --- tag spellings the backend reads otherwise, by decision -------------

# The space the backend trims from a tag: Unicode's White_Space (Rust's
# `str::trim`), which takes in U+0085 and leaves out the byte-order mark.
BACKEND_SPACE = "\t\n\v\f\r \u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"


def backend_number(text):
    """A tag as the backend reads it (`named_episode`,
    backend/src/offer/resume_number.rs): with the space it trims taken
    from either end, a decimal numeral reads as itself and anything else
    is NaN; `extra_numbers` then drops what is no number past zero, as
    the backend does."""
    t = text.strip(BACKEND_SPACE)
    return float(t) if re.fullmatch(DECIMAL, t) else math.nan


# Tags `Number` and the backend read differently, each read the
# backend's way on purpose: a tag a provider writes as `0x10`, `0b1` or
# `0o7`, or wrapped in a byte-order mark, is not an episode number, and
# v0.19.0 reading `0x10` as episode 16 was JavaScript's leniency, not a
# rule. A tag ending or starting in U+0085 (a line break) still means
# the number it carries, as one ending in a newline does; v0.19.0
# dropped it.
SPELLINGS_READ_OTHERWISE = [
    "0x10",
    "0X10",
    "0b1",
    "0B1",
    "0o7",
    "0O7",
    "\ufeff7.5",
    "7.5\ufeff",
    "\u00857.5",
    "7.5\u0085",
]

SPELLINGS_DECISION = (
    "a tag reads as an episode only as a decimal numeral, past the space "
    "Unicode names: 0x/0b/0o forms and a byte-order mark name none; "
    "U+0085 is space"
)


def spellings_family():
    """The arrows beside a tag `Number` read otherwise than the backend
    does: the case expects the backend's reading, and records the answer
    v0.19.0 gave beside it as an approved difference, in both states of
    the switch."""
    for tag in SPELLINGS_READ_OTHERWISE:
        for playing in [0.5, 1.0, 6.0, 7.0, 7.2, 7.5, 7.8, 8.0, 15.0, 16.0]:
            for cap in [None, 0, 7, 8, 12]:
                ask = {"cap": cap, "extras": [tag], "playing": playing}
                expect = {
                    "around": around(playing, cap, [tag], read=backend_number),
                    "v0190": {"around": around(playing, cap, [tag])},
                    "decision": SPELLINGS_DECISION,
                }
                yield "spellings", ask, expect


FAMILIES = [steps_family, tags_family, page_family, resume_family, held_family, spellings_family]

# The show the player names in every ask, and the audio it plays in, as
# it asks: with the switch on, the route reads what the show's sources
# keep for it. Nothing is kept for show 1.
SHOW = {"kitsu_id": "1", "mode": "sub"}


def gen():
    """Every case, in order, each named by its family and its place."""
    n = 0
    for family in FAMILIES:
        for name, ask, expect, *seed in family():
            case = {"id": f"{name}/{n}", "ask": {**SHOW, **ask}, "expect": expect}
            if seed:
                case["seed"] = seed[0]
            yield case
            n += 1


def main(argv):
    if len(argv) == 2 and argv[0] == "gen":
        # One case a line: the grid is too large to read as one value.
        counts = {}
        with open(argv[1], "w", encoding="utf-8") as f:
            for case in gen():
                f.write(json.dumps(case, separators=(",", ":")) + "\n")
                family = case["id"].split("/")[0]
                counts[family] = counts.get(family, 0) + 1
        total = sum(counts.values())
        print(f"{total} cases: " + ", ".join(f"{k} {v}" for k, v in counts.items()))
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
