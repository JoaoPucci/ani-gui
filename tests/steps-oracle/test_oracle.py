"""The model's own tests: the rows of v0.19.0's unit tests about the
rules it transcribes answer as they did; the grid is the closed
set the README names; the switch's one approved difference is drawn
where it applies and nowhere else, and so is the decision on the tag
spellings the backend reads otherwise."""

import math
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import oracle  # noqa: E402
from oracle import (  # noqa: E402
    aired_cap,
    around,
    extra_numbers,
    held_on,
    next_episode,
    previous_episode,
    resume,
    step_allowed,
)

# Satsuriku no Tenshi's four web episodes, the extras 12.1 to 12.4.
SATSURIKU = [12.1, 12.2, 12.3, 12.4]


def auto_play(episode, total, extras=()):
    """`decideAutoPlayNext` with the toggle on: the arrow's next step,
    taken where it is open."""
    target = next_episode(episode, list(extras))
    return target if step_allowed(target, total, list(extras)) else None


class EpisodeStepExtras(unittest.TestCase):
    """frontend/src/lib/play/episode-step-extras.test.ts at v0.19.0."""

    def test_steps_from_an_extra_to_the_next_extra_beside_the_same_episode(self):
        self.assertEqual(next_episode(12.1, SATSURIKU), 12.2)
        self.assertEqual(next_episode(12.3, SATSURIKU), 12.4)
        self.assertEqual(previous_episode(12.2, SATSURIKU), 12.1)
        self.assertEqual(previous_episode(12.4, SATSURIKU), 12.3)

    def test_leaves_the_run_to_the_whole_episodes_either_side(self):
        self.assertEqual(next_episode(12.4, SATSURIKU), 13)
        self.assertEqual(previous_episode(12.1, SATSURIKU), 12)
        self.assertEqual(next_episode(7.5, [7.5]), 8)
        self.assertEqual(previous_episode(7.5, [7.5]), 7)
        self.assertEqual(next_episode(7.5, [7.5, 8.5]), 8)

    def test_steps_from_a_whole_episode_as_before(self):
        self.assertEqual(next_episode(12, SATSURIKU), 13)
        self.assertEqual(previous_episode(13, SATSURIKU), 12)
        # A whole episode steps to the next whole one, past a recap
        # listed beside it.
        self.assertEqual(next_episode(7, [7.5]), 8)

    def test_lets_a_step_past_the_cap_land_on_a_listed_extra_and_nowhere_else(self):
        self.assertTrue(step_allowed(12.2, 12, SATSURIKU))
        self.assertFalse(step_allowed(13, 12, SATSURIKU))
        self.assertTrue(step_allowed(12, 12, SATSURIKU))
        self.assertTrue(step_allowed(99, None, []))

    def test_auto_plays_through_the_run_and_stops_at_its_end(self):
        self.assertEqual(auto_play(12.1, 12, SATSURIKU), 12.2)
        self.assertEqual(auto_play(12.3, 12, SATSURIKU), 12.4)
        self.assertIsNone(auto_play(12.4, 12, SATSURIKU))
        self.assertIsNone(auto_play(12, 12, SATSURIKU))

    def test_reads_the_listed_tags_as_numbers(self):
        self.assertEqual(extra_numbers(["12.1", "12.2", "x", "", "0"]), [12.1, 12.2])


class AutoPlayNext(unittest.TestCase):
    """frontend/src/lib/play/auto-play-next.test.ts at v0.19.0, the rows
    about where the next step goes."""

    def test_advances_to_the_next_episode_short_of_the_last(self):
        self.assertEqual(auto_play(5, 12), 6)

    def test_does_not_advance_past_the_last_known_episode(self):
        self.assertIsNone(auto_play(12, 12))
        self.assertIsNone(auto_play(13, 12))

    def test_advances_when_the_count_is_unknown(self):
        self.assertEqual(auto_play(99, None), 100)

    def test_from_a_recap(self):
        self.assertEqual(auto_play(7.5, 12), 8)
        self.assertEqual(auto_play(11.5, 12), 12)
        self.assertIsNone(auto_play(12.5, 12))


class NextEpisode(unittest.TestCase):
    """frontend/src/lib/play/next-episode.test.ts at v0.19.0."""

    def test_no_history_or_no_episode_plays_one(self):
        for last in [None, math.nan, math.inf, 0, -3]:
            self.assertEqual(resume(last, 12, False), 1, last)
        self.assertEqual(resume(None, None, False), 1)

    def test_the_next_episode(self):
        self.assertEqual(resume(5, 12, False), 6)
        self.assertEqual(resume(1, 24, False), 2)
        self.assertEqual(resume(5, None, False), 6)

    def test_the_last_again_past_the_cap(self):
        self.assertEqual(resume(12, 12, False), 12)
        self.assertEqual(resume(1, 1, False), 1)

    def test_left_part_way_the_same_episode(self):
        self.assertEqual(resume(5, 12, True), 5)
        self.assertEqual(resume(12, 12, True), 12)
        for last in [None, math.nan, 0]:
            self.assertEqual(resume(last, 12, True), 1, last)

    def test_from_a_recap(self):
        self.assertEqual(resume(7.5, 12, False), 8)
        self.assertEqual(resume(7.5, None, False), 8)
        self.assertEqual(resume(12.5, 12, False), 12.5)
        self.assertEqual(resume(7.5, 12, True), 7.5)
        self.assertEqual(resume(0.5, 12, False), 1)
        self.assertEqual(resume(0.5, 12, True), 0.5)


class AiredCap(unittest.TestCase):
    """`airedCap` in frontend/src/lib/detail/episode-airing.test.ts at
    v0.19.0."""

    def test_clamps_the_cap_to_the_aired_count(self):
        self.assertEqual(aired_cap(12, 2), 2)

    def test_passes_the_cap_through_on_unknown_airing(self):
        # No airing data, and airing data whose aired count is unknown.
        self.assertEqual(aired_cap(12, None), 12)

    def test_collapses_to_zero_for_a_show_not_yet_premiered(self):
        self.assertEqual(aired_cap(12, 0), 0)

    def test_takes_the_aired_count_with_no_cap(self):
        self.assertEqual(aired_cap(None, 2), 2)

    def test_keeps_a_smaller_cap_over_a_larger_aired_count(self):
        self.assertEqual(aired_cap(2, 10), 2)

    def test_stays_unbounded_when_neither_is_known(self):
        self.assertIsNone(aired_cap(None, None))


class TheArrows(unittest.TestCase):
    """The player's arrows at the ends of a show, as v0.19.0 drew them."""

    def test_the_last_episode_of_a_finished_show(self):
        a = around(12.0, 12, [])
        self.assertEqual(a["previous"], {"episode": 11.0, "open": True})
        self.assertEqual(a["next"], {"episode": 13.0, "open": False})

    def test_the_last_aired_episode_of_an_airing_show(self):
        cap = oracle.page_cap(12, 12, 6)
        self.assertEqual(around(6.0, cap, [])["next"], {"episode": 7.0, "open": False})
        self.assertEqual(around(5.0, cap, [])["next"], {"episode": 6.0, "open": True})

    def test_an_upcoming_show(self):
        self.assertEqual(around(1.0, oracle.page_cap(None, 12, 0), [])["next"]["open"], False)

    def test_the_first_episode_and_the_recap_before_it(self):
        self.assertEqual(around(1.0, 12, [])["previous"], {"episode": 0.0, "open": False})
        self.assertEqual(around(0.5, 12, ["0.5"])["previous"], {"episode": 0, "open": False})

    def test_a_recap_past_the_last_episode_is_passed_from_it_and_a_run_of_extras_stepped_through(self):
        self.assertEqual(around(12.0, 12, ["12.5"])["next"], {"episode": 13.0, "open": False})
        self.assertEqual(around(12.1, 12, ["12.1", "12.2"])["next"], {"episode": 12.2, "open": True})


class TheSwitch(unittest.TestCase):
    """The plain hole, the one difference the switch on makes here."""

    def test_closes_the_step_onto_a_hole_of_a_finished_show(self):
        on = held_on(around(6.0, 12, []), True, 7)
        self.assertEqual(on["around"]["next"], {"episode": 7.0, "open": False})
        self.assertTrue(on["next_held"])
        self.assertEqual(on["recheck_in"], 60)

    def test_closes_the_step_from_a_recap_onto_a_hole(self):
        self.assertIsNotNone(held_on(around(6.5, 12, ["6.5"]), True, 7))

    def test_changes_nothing_on_a_show_still_airing(self):
        self.assertIsNone(held_on(around(6.0, 12, []), False, 7))

    def test_changes_nothing_where_the_step_does_not_land_on_the_hole(self):
        self.assertIsNone(held_on(around(5.0, 12, []), True, 7))
        self.assertIsNone(held_on(around(7.0, 12, []), True, 7))

    def test_changes_nothing_where_the_step_is_closed_already(self):
        self.assertIsNone(held_on(around(12.0, 12, []), True, 13))


class TheGrid(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = list(oracle.gen())

    def families(self):
        out = {}
        for case in self.cases:
            family = case["id"].split("/")[0]
            out[family] = out.get(family, 0) + 1
        return out

    def test_is_the_closed_grid(self):
        playing = 1 + oracle.TOP * 6
        caps = 2 + oracle.TOP
        subsets = 2 ** len(oracle.EXTRA_POOL)
        self.assertEqual(self.families()["steps"], playing * caps * subsets)
        self.assertEqual(set(self.families()), {"steps", "tags", "page", "resume", "held", "spellings"})

    def test_is_reproducible_and_named_once(self):
        self.assertEqual([c["id"] for c in self.cases], [c["id"] for c in oracle.gen()])
        self.assertEqual(len({c["id"] for c in self.cases}), len(self.cases))

    def test_every_ask_names_the_show_and_audio_as_the_player_does(self):
        for case in self.cases[:: len(self.cases) // 997]:
            self.assertIn("kitsu_id", case["ask"])
            self.assertEqual(case["ask"]["mode"], "sub")

    def test_reaches_the_ends_of_a_show(self):
        around_cases = [c for c in self.cases if "around" in c["expect"]]
        nexts = {c["expect"]["around"]["next"]["open"] for c in around_cases}
        backs = {c["expect"]["around"]["previous"]["open"] for c in around_cases}
        self.assertEqual(nexts, {True, False})
        self.assertEqual(backs, {True, False})

    def test_draws_the_switch_s_difference_on_held_cases_alone(self):
        differing = [c for c in self.cases if "on" in c["expect"]]
        self.assertTrue(differing)
        self.assertTrue(all(c["id"].startswith("held/") for c in differing))
        self.assertTrue(all(c["seed"]["status"] == "finished" for c in differing))

    def test_records_the_spellings_decision_on_spellings_cases_alone(self):
        recorded = [c for c in self.cases if "v0190" in c["expect"]]
        self.assertTrue(all(c["id"].startswith("spellings/") for c in recorded))
        self.assertEqual(len(recorded), self.families()["spellings"])
        self.assertTrue(all(c["expect"]["decision"] == oracle.SPELLINGS_DECISION for c in recorded))

    def test_every_spelling_read_otherwise_moves_an_arrow(self):
        moved = {
            c["ask"]["extras"][0]
            for c in self.cases
            if c["id"].startswith("spellings/") and c["expect"]["around"] != c["expect"]["v0190"]["around"]
        }
        self.assertEqual(moved, set(oracle.SPELLINGS_READ_OTHERWISE))


class TheSpellings(unittest.TestCase):
    """The tag spellings `Number` and the backend read differently, and
    the decision on them: the backend's reading stands."""

    # What `Number` gave each in v0.19.0's runtime (node), NaN as None.
    V0190 = {
        "0x10": 16.0,
        "0X10": 16.0,
        "0b1": 1.0,
        "0B1": 1.0,
        "0o7": 7.0,
        "0O7": 7.0,
        "\ufeff7.5": 7.5,
        "7.5\ufeff": 7.5,
        "\u00857.5": None,
        "7.5\u0085": None,
    }

    # The decision: no 0x/0b/0o form and no byte-order mark names an
    # episode; U+0085 is space around the number.
    DECIDED = {**{t: None for t in V0190 if "\u0085" not in t}, "\u00857.5": 7.5, "7.5\u0085": 7.5}

    @staticmethod
    def read(reader, tag):
        n = reader(tag)
        return n if math.isfinite(n) else None

    def test_are_the_spellings_read_otherwise(self):
        self.assertEqual(set(self.V0190), set(oracle.SPELLINGS_READ_OTHERWISE))

    def test_number_reads_them_as_v0190_did(self):
        for tag, n in self.V0190.items():
            self.assertEqual(self.read(oracle.js_number, tag), n, repr(tag))

    def test_the_backend_reads_them_as_decided(self):
        for tag, n in self.DECIDED.items():
            self.assertEqual(self.read(oracle.backend_number, tag), n, repr(tag))

    def test_every_other_tag_the_grid_writes_reads_alike_both_ways(self):
        tags = {
            tag
            for case in oracle.gen()
            if not case["id"].startswith("spellings/")
            for tag in case["ask"].get("extras", [])
        }
        self.assertTrue(set(oracle.TAG_SPELLINGS) <= tags)
        for tag in tags:
            self.assertEqual(
                extra_numbers([tag]), extra_numbers([tag], oracle.backend_number), repr(tag)
            )

    def test_a_hex_tag_past_the_doubles_is_infinite_to_number(self):
        self.assertEqual(oracle.js_number("0x" + "f" * 300), math.inf)

    def test_a_hex_tag_no_longer_opens_next_past_the_cap(self):
        self.assertTrue(around(15.0, 12, ["0x10"])["next"]["open"])
        self.assertFalse(around(15.0, 12, ["0x10"], read=oracle.backend_number)["next"]["open"])


if __name__ == "__main__":
    unittest.main()
