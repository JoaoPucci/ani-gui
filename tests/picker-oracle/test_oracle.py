#!/usr/bin/env python3
"""The oracle's own tests: that it models docs/title-resolution.md, that
its generated set is reproducible, and that its comparison refuses what
it must. Standard library only — CI runs this with the runner's python3.

    python3 -I -m unittest discover -s tests/picker-oracle -p 'test_*.py'
"""

import copy
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import oracle  # noqa: E402

E = 12

_GENERATED = []


def generated_set():
    """The generated set, built by `oracle.gen()` once per process — it
    takes the better part of half a minute — and handed to each caller
    as a copy of its own, so no test sees another's edits. The set is
    still built afresh where building is what a test is about: twice in
    the test that it is the same every time, and in a second process by
    the command-line round trip."""
    if not _GENERATED:
        _GENERATED.append(oracle.gen())
    return copy.deepcopy(_GENERATED[0])


def pool(titles, count, rows, year=2020, dead=(), **names):
    """A pool; `names` may give the cards' romanized names (`jnames`) and
    the pages' names (`page_names`), as a case does."""
    return {
        "id": "t",
        "titles": list(titles),
        "count": count,
        "entry_year": year,
        "rows": [list(r) for r in rows],
        "dead": list(dead),
        "family": "test",
        **names,
    }


def pick(slug, count=E):
    return {"pick": slug, "count": count}


class Generation(unittest.TestCase):
    def test_the_set_is_the_same_every_time(self):
        self.assertEqual(oracle.gen(), generated_set())

    def test_every_id_is_unique(self):
        ids = [c["id"] for c in generated_set()]
        self.assertEqual(len(ids), len(set(ids)))

    def test_a_generated_id_follows_the_pool_not_its_position(self):
        case = next(c for c in generated_set() if c["family"].startswith("admission") and len(c["rows"]) > 1)
        again = oracle.case_id(
            case["family"], case["titles"], case["count"], case["entry_year"], case["rows"], case.get("dead", [])
        )
        self.assertEqual(again, case["id"])
        moved = oracle.case_id(
            case["family"], case["titles"], case["count"], case["entry_year"], list(reversed(case["rows"])), []
        )
        self.assertNotEqual(moved, case["id"], "the provider's order is part of the pool")

    def test_the_hand_written_sets_ride_along_with_their_expectations(self):
        by_id = {c["id"]: c for c in generated_set()}
        total = 0
        for name in sorted(os.listdir(os.path.join(HERE, "cases"))):
            with open(os.path.join(HERE, "cases", name), encoding="utf-8") as fh:
                for written in json.load(fh):
                    total += 1
                    self.assertIn(written["id"], by_id, name)
                    self.assertEqual(by_id[written["id"]]["expect"], written["expect"], written["id"])
        self.assertGreater(total, 100)

    def test_every_case_carries_an_expectation(self):
        for case in generated_set():
            self.assertIn("expect", case, case["id"])
            self.assertTrue(
                case["expect"] is None or set(case["expect"]) in ({"pick", "count"}, {"pick", "count", "versions"}),
                case["id"],
            )

    def test_the_generated_set_walks_versions_both_ways(self):
        fams = [c for c in generated_set() if c["family"].startswith("versions")]
        # generated pools tag titles that end on a division too: the tag hides none
        self.assertTrue(
            any(
                "/" in c["family"]
                and any(r[0].endswith("-u") for r in c["rows"])
                and any(r[1].endswith(("Season 2", " 2")) for r in c["rows"] if not r[0].endswith("-u"))
                for c in fams
            )
        )
        self.assertTrue(any(c["expect"] and "versions" in c["expect"] for c in fams))
        self.assertTrue(any(c["expect"] and "versions" not in c["expect"] for c in fams))


class TheModelReadsTheDocs(unittest.TestCase):
    """Rows transcribed from the decision tables in docs/title-resolution.md."""

    def test_admission_by_example(self):
        for titles, cand, want in [
            (["[Oshi no Ko]"], "My Star: Season 2", False),
            (["86 Part 2"], "Eighty Six: 2nd Season", True),
            (["Show"], "Show 2", False),
            (["Show"], "Show 2 Part 1", False),
            (["ショー"], "ショー２", False),
            (["Show"], "Show 1", True),
            (["Show 2"], "Show 2", True),
            (["Kaiju No. 8"], "Kaiju No. 8", True),
            (["怪獣８号"], "Kaiju No. 8", True),
            (["Mob Psycho 100"], "Mob Psycho 100", True),
            (["Show 2"], "Show20", False),
            (["Mob Psycho 100 II"], "Mob Psycho 1000 Part 2", False),
            (["86 Part 2"], "861", False),
            (["Kaiju No. 8 Season 2"], "Kaiju No. 8 2nd Season", True),
            (["Show 2"], "Show 2 (2020)", True),
            (["Show 2", "Other Name 20"], "Show20", False),
            (["Show 2", "Show 20"], "Show20", True),
            (["Show"], "Show Season 2 (2024)", False),
            (["Show"], "Show Part 2 (TV)", False),
            (["Show Season 2"], "Show Season 2 (TV)", True),
            (["Show"], "Show Seventh Season", False),
            (["Show Seventh Season"], "Show 7th Season", True),
            (["Show Season Seven"], "Show 7th Season", True),
            (["Show VII"], "Show Season 7", True),
            (["Spy x Family"], "Spy x Family", True),
            (["ショー 第十期"], "Show Season 10", True),
            (["ショー 第十二部"], "Show Part 12", True),
            (["怪獣八号"], "怪獣八十号", False),
            (["ショー 第〇期"], "Show Season 0", True),
            (["Show"], "Show Season 0", False),
        ]:
            self.assertEqual(oracle.admitted(titles, cand), want, (titles, cand))

    def test_the_entry_before_and_the_season_before(self):
        for titles, cand, pickable in [
            (["Show 2"], "Show", False),
            (["Show 2"], "Show Season 1", False),
            (["Show 2"], "Show First Half", False),
            (["Show 2"], "Show: Season 1", False),
            (["Show: Season 2"], "Show Season 1", False),
            (["Steins;Gate 0"], "Steins Gate", False),
            (["Show Part 2"], "Show Season 1", False),
            (["Show Seventh Season"], "Show", False),
            (["Show 2"], "Show Season 1 (2020)", False),
            (["Show 2"], "Show (TV)", False),
            (["Show 2"], "Show (Shin Series)", True),
            (["Gintama 2"], "Gintama'", True),
            (["Steins;Gate 0"], "Steins;Gate Zero", True),
            (["Show 2", "Show (2020)"], "Show", True),
            (["86"], "Eighty Six", True),
            (["ショー 第十期"], "Show Season 1", True),
            (["Show Season 3 Part 2"], "Show Season 2 Part 2", False),
            (["Show Season 3 Part 2"], "Show Season 2", False),
            (["Show 3 Part 2"], "Show 2 Part 2", False),
            (["Show Season 3", "Show Part 2"], "Show Season 2", False),
            (["86 Part 2"], "Eighty Six: 2nd Season", True),
            (["Kaiju No. 8 Season 2"], "Kaiju No. 8 2nd Season", True),
        ]:
            self.assertEqual(oracle.pickable(titles, cand), pickable, (titles, cand))

    def test_the_pools_the_table_answers_without_a_broad_listing(self):
        for titles, count, rows, want in [
            (["ショー 第十期"], E, [("x", "Show Season 10", E)], pick("x")),
            (["ショー 第十二部"], E, [("x", "Show Part 12", E)], pick("x")),
            (["怪獣八号"], E, [("x", "Kaiju No. 8", E)], pick("x")),
            (["怪獣八号"], E, [("x", "怪獣八十号", E)], None),
            (["ショー 第〇期"], E, [("x", "Show Season 0", E)], pick("x")),
            (["Show Seventh Season"], E, [("x", "Show 7th Season", E)], pick("x")),
            (["Show"], E, [("x", "Show Seventh Season", E)], None),
            (["Show Seventh Season"], E, [("x", "Show", E)], None),
            (["Show 2"], E, [("x", "Show", E)], None),
            (["Show Part 2"], E, [("x", "Show Season 1", E)], None),
            (["Show"], E, [("x", "Show Season 2 (2024)", E)], None),
            (["Show Season 2"], E, [("x", "Show Season 2 (TV)", E)], pick("x")),
            (["Hunter x Hunter"], None, [("new", "Hunter x Hunter (2011)", 148), ("old", "Hunter x Hunter", 62)], pick("old", 62)),
            (["Fruits Basket"], 25, [("new", "Fruits Basket (2019)", 25), ("old", "Fruits Basket", 25)], pick("old", 25)),
            (["Show (2011) Season 2"], E, [("a", "Show Season 2", E), ("b", "Show Season 2 (2011)", E)], pick("b")),
            (["Show 2"], E, [("x", "Show Season 1 (2020)", E)], None),
            (["Show 2"], E, [("x", "Show (Shin Series)", E)], pick("x")),
            (["Gintama 2"], E, [("x", "Gintama'", E)], pick("x")),
            (["Show 2", "Show (2020)"], E, [("x", "Show", E)], pick("x")),
            (["Show 2"], E, [("a", "Show 2", E), ("b", "Show", E)], pick("a")),
            (["86"], E, [("x", "Eighty Six", E)], pick("x")),
            (["Kaiju No. 8 Season 2"], E, [("x", "Kaiju No. 8 2nd Season", E)], pick("x")),
            (["Show 2"], E, [("x", "Show 2 (2020)", E)], pick("x")),
            (["Show 2", "Other Name 20"], E, [("x", "Show20", E)], None),
            (["Show"], E, [("x", "Show 2", E)], None),
            (["Show: Arc"], E, [("a", "Show 2", E), ("b", "Show", E)], pick("b")),
            # the probe head: five other entries are never charged to the five
            (
                ["Show 2"],
                E,
                [("a", "Show", E), ("b", "Show Season 1", E), ("c", "Show Part 1", E), ("d", "Show First Season", E), ("e", "Show First Half", E), ("own", "Show 2", E)],
                pick("own"),
            ),
            # five pickable hits fill the five: the sixth is never considered
            (
                ["Show 2"],
                E,
                [(f"r{i}", f"Show 2 Arc {c}", 50) for i, c in enumerate("ABCDE")] + [("own", "Show 2", E)],
                None,
            ),
            # two same-length cours: the one whose part agrees
            (["Show 2"], E, [("a", "Show 2nd Season Part 2", E), ("b", "Show Season 2", E)], pick("b")),
        ]:
            self.assertEqual(oracle.predict(pool(titles, count, rows)), want, (titles, count, rows))

    def test_copies_under_a_version_tag_are_versions_of_the_pick(self):
        def versions(slug, *vs, count=E):
            return {"pick": slug, "count": count, "versions": [list(v) for v in vs]}

        both = [("p", "Show", E), ("u", "Show (Uncensored)", E)]
        for titles, count, rows, want in [
            # the docs' table, row by row where a generated pool can say it
            (["Show"], E, both, versions("u", ("p", "standard"), ("u", "uncensored"))),
            (["Show"], E, list(reversed(both)), versions("u", ("u", "uncensored"), ("p", "standard"))),
            (["Other Name", "Show"], E, both, versions("u", ("p", "standard"), ("u", "uncensored"))),
            (["Show"], E, [("p", "Show", E), ("u", "Show [UNCENSORED]", E)], versions("u", ("p", "standard"), ("u", "uncensored"))),
            (["Show"], E, [("p", "Show", E), ("u", "Show （Uncensored）", E)], versions("u", ("p", "standard"), ("u", "uncensored"))),
            (["Show 2nd Season"], E, [("p", "Show 2nd Season", E), ("u", "Show 2nd Season (Uncensored)", E)], versions("u", ("p", "standard"), ("u", "uncensored"))),
            (["Show"], E, [("p", "Show", E), ("u", "Show (Uncensored)", 11)], pick("p")),
            (["Show"], E, [("p", "Show", 11), ("u", "Show (Uncensored)", 13)], pick("p", 11)),
            (["Show"], E, [("p", "Show", E), ("u", "Show Uncensored", E)], pick("p")),
            (["Show"], E, [("p", "Show", E), ("u", "Show Other (Uncensored)", E)], pick("p")),
            (["Show"], E, [("p", "Show", E), ("u", "Show (Uncensored)", E), ("q", "Show", E)], pick("p")),
            (["Show"], E, [("u", "Show (Uncensored)", E)], pick("u")),
            (["Show"], E, [("p", "Show Season 2", E), ("u", "Show Season 2 (Uncensored)", E)], None),
            (["Show"], None, both, pick("p")),
        ]:
            self.assertEqual(oracle.predict(pool(titles, count, rows)), want, (titles, count, rows))
        # a count and no year: the tagged copy is named by nothing
        self.assertEqual(oracle.predict(pool(["Show"], E, list(reversed(both)), year=None)), pick("p"))

    def test_a_version_tag_hides_no_division_from_the_title_rule(self):
        for count in (E, None):
            for year in (2020, None):
                for title in ("Show Season 2 [Uncensored]", "Show 2 (Uncensored)", "Show Part 2 （Uncensored）"):
                    case = pool(["Show"], count, [("x", title, E)], year=year)
                    self.assertIsNone(oracle.predict(case), (title, count, year))
                    self.assertEqual(oracle.refusal_expected(case), ("NoResults", False), (title, count, year))
        # a tagged entry before is another entry: never picked, a clean miss
        tagged_before = pool(["Show 2"], E, [("x", "Show 1 [Uncensored]", E)])
        self.assertIsNone(oracle.predict(tagged_before))
        self.assertEqual(oracle.refusal_expected(tagged_before), ("NoResults", True))
        # part agreement reads past the tag: the cour whose part agrees
        cours = [("a", "Show Season 2 Part 2 [Uncensored]", E), ("b", "Show Season 2 [Uncensored]", E)]
        self.assertEqual(oracle.predict(pool(["Show Season 2"], E, cours)), pick("b"))
        self.assertEqual(oracle.predict(pool(["Show Season 2"], None, cours)), pick("b"))
        # after the entry's own season, it admits as before
        self.assertEqual(oracle.predict(pool(["Show 2nd Season"], E, [("x", "Show 2nd Season [Uncensored]", E)])), pick("x"))

    def test_a_tag_is_read_a_character_at_a_time(self):
        # each character of a tag in ASCII or full-width on its own: a tag
        # mixing the two is the tag, a catalogue tag and a version tag alike
        for mixed, ascii in [
            ("(ｔv)", "tv"),
            ("（Ｏna）", "ona"),
            ("[oＶａ]", "ova"),
            ("（２0２0）", "2020"),
            ("【２０2４】", "2024"),
            ("［ＴＶ］", "tv"),
            ("［2020］", "2020"),
        ]:
            self.assertEqual(oracle.written(f"Show {mixed}"), f"show {ascii}", mixed)
            self.assertEqual(oracle.norm(f"Show {mixed} Season 2"), "show season 2", mixed)
        for mixed in ("(ｕncensored)", "［ＵＮＣＥＮsored］", "（Uncenｓｏｒｅｄ）", "【uＮＣＥＮＳＯＲＥＤ】"):
            self.assertEqual(oracle.version_of(f"Show {mixed}"), ("show", "uncensored"), mixed)
        # a word that is not the tag in either width is no tag, whatever its widths
        self.assertEqual(oracle.version_of("Show (ｕncensor)"), (oracle.written("Show (ｕncensor)"), "standard"))
        self.assertEqual(oracle.written("Show (ｔvx)"), "show (ｔvx)")
        # the docs' consequence: the entry's mixed-width tag is the listing's ASCII one
        rows = [("t", "Show (TV)", E), ("o", "Other", E)]
        self.assertEqual(oracle.predict(pool(["Show (ｔv)"], E, rows, year=None)), pick("t"))
        both = [("p", "Show", E), ("u", "Show (ｕncensored)", E)]
        self.assertEqual(
            oracle.predict(pool(["Show"], E, both)),
            {"pick": "u", "count": E, "versions": [["p", "standard"], ["u", "uncensored"]]},
        )
        self.assertIsNone(oracle.predict(pool(["Show"], E, [("x", "Show Season 2 [ｕncensored]", E)])))

    def test_a_tag_inside_other_bracketed_words_is_the_tag(self):
        # a bracket holding no tag is read past its opener, so the tag
        # inside it is found, by both readers alike
        self.assertEqual(oracle.version_of("Show (Shin (Uncensored)"), ("show (shin", "uncensored"))
        self.assertEqual(oracle.written("Show [Extra (TV)]"), "show [extra ] tv")
        rows = [("p", "Show (Shin", E), ("u", "Show (Shin (Uncensored)", E)]
        self.assertEqual(
            oracle.predict(pool(["Show (Shin"], E, rows)),
            {"pick": "u", "count": E, "versions": [["p", "standard"], ["u", "uncensored"]]},
        )
        self.assertTrue(any(c["family"] == "nested-tag" for c in generated_set()))

    def test_a_closing_bracket_around_the_name_is_a_separator_in_either_width(self):
        for entry in ("[Oshi no Ko] 2nd Season", "［Oshi no Ko］ 2nd Season"):
            self.assertIsNone(oracle.predict(pool([entry], E, [("x", "Oshi no Ko", E)])), entry)
        self.assertIsNone(oracle.predict(pool(["［Show］ 2"], E, [("x", "Show", E)])))

    def test_a_word_is_letters_and_digits_in_any_script(self):
        # a number is ASCII or full-width digits; any other letter or digit
        # is a word's, so "Show²" and "Show ٢" add a word to "Show"
        self.assertEqual(oracle._tokenize(oracle.norm("Pokémon Season 2")), ["pokémon", "season", "2"])
        self.assertEqual(oracle._tokenize(oracle.norm("Show² Season 1")), ["show²", "season", "1"])
        for cand in ("Show ٢", "Show² Season 1", "Show ١"):
            self.assertEqual(oracle.predict(pool(["Show 2"], E, [("x", cand, E)])), pick("x"), cand)
        self.assertIsNone(oracle.predict(pool(["Pokémon 2"], E, [("x", "Pokémon", E)])))
        # read past a name only at a word's end or before a glued digit or 第
        self.assertIsNone(oracle.past_stem("Showtime Season 1", "Show 2"))
        self.assertIsNone(oracle.past_stem("Show² Season 1", "Show 2"))
        self.assertEqual(oracle.past_stem("Show2 Part 2", "Show"), ("2 part 2", []))
        # a digit glued to a Latin word is the word's: "Show2" is no "Show 2"
        self.assertEqual(oracle.predict(pool(["Show 3"], E, [("x", "Show2", E)])), pick("x"))
        self.assertIsNone(oracle.predict(pool(["ショー３"], E, [("x", "ショー２", E)])))
        # the season before by a lower number: the candidate's stem ends on it
        self.assertFalse(oracle.season_before_entry(["Show 2"], "Show 1 Shin"))
        self.assertFalse(oracle.season_before_entry(["Show 2 Season 3"], "Show 1 Shin Season 1"))
        self.assertTrue(oracle.season_before_entry(["Show 3 Part 2"], "Show 2 Part 2"))
        self.assertTrue(any(c["family"] == "unicode-words" for c in generated_set()))

    def test_a_version_tag_folds_as_the_picker_folds(self):
        # ASCII or full-width, either case, each letter on its own — and no
        # Unicode case folding: "ſ" is no "s"
        for tag in ("(UNCENsored)", "（ＵＮＣＥＮsored）", "(ｕＮcensored)"):
            self.assertEqual(oracle.version_of(f"Show {tag}"), ("show", "uncensored"), tag)
            self.assertEqual(oracle._past_vtag(f"Show 1 {tag}"), "Show 1", tag)
        self.assertEqual(oracle.version_of("Show (Uncenſored)")[1], "standard")
        self.assertEqual(oracle._past_vtag("Show 1 (Uncenſored)"), "Show 1 (Uncenſored)")
        self.assertEqual(oracle.predict(pool(["Show"], E, [("p", "Show", E), ("u", "Show (Uncenſored)", E)])), pick("p"))
        self.assertTrue(any(c["family"] == "not-a-tag" for c in generated_set()))

    def test_letters_and_spaces_are_the_picker_s(self):
        # the picker's letters and digits: char::is_alphanumeric, a combining
        # mark of a letter included, and ・ or _ none
        for c in ("é", "²", "٢", "ा", "Ⓢ", "ー", "々"):
            self.assertTrue(oracle._alnum(c), c)
        for c in ("・", "_", "゛", " ", "-"):
            self.assertFalse(oracle._alnum(c), c)
        self.assertEqual(oracle.predict(pool(["Show 2"], E, [("x", "Showा Season 1", E)])), pick("x"))
        self.assertIsNone(oracle.predict(pool(["ショー・2"], E, [("x", "ショー", E)])))
        # a Roman numeral is a whole word, not letters inside one
        self.assertEqual(oracle.named(["Show éii"]), oracle.named(["Show"]))
        # U+001C to U+001F are marks, not spaces, as Rust's trim reads them
        self.assertEqual(oracle.version_of("Show (\x1fUncensored)")[1], "standard")
        self.assertEqual(oracle.version_of("Show ( Uncensored )")[1], "uncensored")
        # a number glued to a word is a number only after a Japanese letter
        for entry, cand in [("ＳＨＯＷ３", "ＳＨＯＷ２"), ("Café3", "Café2"), ("Шоу3", "Шоу2"), ("나혼자만레벨업3", "나혼자만레벨업2")]:
            self.assertEqual(oracle.predict(pool([entry], E, [("x", cand, E)])), pick("x"), entry)
        for entry, cand in [("ショー３", "ショー２"), ("ｼｮｰ3", "ｼｮｰ2"), ("時々3", "時々2")]:
            self.assertIsNone(oracle.predict(pool([entry], E, [("x", cand, E)])), entry)
        # digits before a letter outside Japanese are a word: "1é" is no
        # number in the stem's place, and names no division, so nothing
        # after it names a season before the entry
        self.assertEqual(oracle.predict(pool(["Show 2"], E, [("x", "Show 1é Season 1", E)])), pick("x"))
        self.assertEqual(oracle._opening_items("1é season 1"), [])
        self.assertEqual([o for o, _, _, _ in oracle._opening_items("season 1 arc")], [[1]])
        # an empty name is no name: nothing is read past it
        self.assertEqual(oracle.predict(pool(["Season 2"], E, [("x", "1st Season", E)])), pick("x"))
        self.assertEqual(oracle.predict(pool(["Season 2"], E, [("x", "Season 1", E)])), pick("x"))
        self.assertEqual(oracle.predict(pool(["Season 2"], E, [("x", "First Half", E)])), pick("x"))
        # a marker is read off a title that is nothing but one: "2nd Season"
        # names a 2 "Season 3" does not, and is refused by title
        self.assertEqual(oracle.refusal_expected(pool(["Season 3"], E, [("x", "2nd Season", E)])), ("NoResults", False))

    def test_the_generated_set_spells_tags_in_mixed_widths(self):
        def mixed(text):
            return any(
                "！" <= a <= "～" and "!" <= b <= "~" or "!" <= a <= "~" and "！" <= b <= "～"
                for a, b in zip(text, text[1:])
            )

        cases = generated_set()
        rows = [(c, r[1]) for c in cases for r in c["rows"]]
        self.assertTrue(any(mixed(m.group(0)[1:-1]) for _, t in rows for m in [oracle.VTAG.search(t.lower())] if m))
        self.assertTrue(any(mixed(m.group(0)[1:-1]) for _, t in rows for m in [oracle.CTAG.search(t.lower())] if m))
        self.assertTrue(any(mixed(m.group(0)[1:-1]) for c in cases for t in c["titles"] for m in [oracle.CTAG.search(t.lower())] if m))

    def test_the_countless_pick_takes_only_what_something_vouches_for(self):
        # with the entry's year, every listing's page year (the driver writes
        # 2020 on each) vouches for it: part agreement, then provider order
        self.assertEqual(oracle.predict(pool(["Show"], None, [("z", "Zeta Thing", 24), ("x", "Show Recap", E)])), pick("z", 24))
        # the exact title is taken before anything else
        self.assertEqual(oracle.predict(pool(["Show"], None, [("z", "Zeta Thing", 24), ("x", "Show", E)])), pick("x"))
        # with no year, only a hit the entry names: the title reads as one of
        # the entry's titles, under its name, with the same words past it
        for rows, want in [
            ([("z", "Zeta Thing", 24), ("x", "Show Recap", E)], None),
            ([("z", "Zeta Thing", 24), ("x", "Show (2020)", E)], pick("x")),
            ([("z", "Zeta Thing", 24), ("x", "Show Part 1", E)], pick("x")),
            ([("x", "Show Season 1", E)], pick("x")),
            ([("x", "Show", E)], pick("x")),
        ]:
            self.assertEqual(oracle.predict(pool(["Show"], None, rows, year=None)), want, rows)
        for titles, rows, want in [
            (["Show 2"], [("x", "Show 2nd Season", E)], pick("x")),
            (["Show 2"], [("x", "Show 2nd Season: Extra Arc", E)], None),
            (["Zzyzx Alias", "Show 2"], [("x", "Show Season 2", E)], pick("x")),
            (["Show 2nd Season"], [("x", "Other Show Season 2", E)], None),
            (["Gintama'"], [("x", "Gintama", E)], None),
            (["Hunter x Hunter"], [("x", "Hunter x Hunter (2011)", E)], pick("x")),
            (["Film (2019)"], [("x", "Film (2020)", E)], None),
            (["Dragon Ball Super: Ginga Patrol", "Dragon Ball Super: The Galactic Patrol"], [("x", "Dragon Ball Super: The Galactic Patrol", E)], pick("x")),
            (["ショウ ゼータ"], [("x", "Show Zeta", E)], None),
        ]:
            self.assertEqual(oracle.predict(pool(titles, None, rows, year=None)), want, (titles, rows))

    def test_a_count_with_no_year_takes_only_what_the_title_or_a_name_vouches_for(self):
        # "A count with no year is no identity either": with a count above
        # one and no year, a hit is picked only when it is the title
        # searched or the entry names it; any other is refused, and the
        # pool is the refusal by title, not the clean miss.
        other = ("o", "Other", E)
        for titles, rows, want in [
            (["Show: Arc"], [other], None),
            (["Show: Arc"], [other, ("s", "Show: Arc", E)], pick("s")),
            (["Show: Arc", "Shou Arc"], [other, ("a", "Shou Arc", E)], pick("a")),
            (
                ["Yi Ren Zhi Xia 6th Season", "The Outcast 6th Season"],
                [("s5", "The Outcast 5th Season", 12), ("s6", "The Outcast 6", 26), ("m", "The Outcast Movie: The Rusted Blade Resurfaces", 1), ("f", "Yi Ren Zhi Xia: Fanwai Pian", 2)],
                pick("s6", 26),
            ),
        ]:
            count = 26 if titles[0].startswith("Yi Ren") else E
            self.assertEqual(oracle.predict(pool(titles, count, rows, year=None)), want, (titles, rows))
        self.assertEqual(oracle.refusal_expected(pool(["Show: Arc"], E, [other], year=None)), ("NoResults", False))
        # a dated entry whose card carries the entry's name takes the hit
        # on its year and count
        self.assertEqual(oracle.predict(pool(["Show: Arc"], E, [other])), pick("o"))
        # and a countless one with no year is the clean miss, as before
        self.assertIsNone(oracle.predict(pool(["Show: Arc"], None, [other], year=None)))
        self.assertEqual(oracle.refusal_expected(pool(["Show: Arc"], None, [other], year=None)), ("NoResults", True))

    def test_a_year_and_a_count_take_only_what_a_name_vouches_for(self):
        # "A year and a count are no identity either": with a count above
        # one and a year, a hit is picked only when it is the title
        # searched, or a name of the show — its listing's title, its
        # card's romanized name, a name its page gives — is named by the
        # entry or shares one of its titles' names; any other is refused,
        # and the pool is the refusal by title, not the clean miss.
        other = ("o", "Other", E)
        bare = {"jnames": {}}
        for titles, rows, names, want in [
            (["Show: Arc"], [other], bare, None),
            (["Show: Arc"], [other, ("s", "Show: Arc", E)], bare, pick("s")),
            (["Show: Arc", "Shou Arc"], [other], {"jnames": {"o": "Shou Arc"}}, pick("o")),
            (["Show: Arc"], [other], {"jnames": {}, "page_names": {"o": ["Show: Arc"]}}, pick("o")),
            (["Show: Arc 2"], [("g", "Show: Arc - Second Half War", E)], bare, pick("g")),
            (["Show: Arc Part 2"], [("j", "Show Part 6: Arc Part 2", E)], bare, pick("j")),
            (["Show: Arc"], [("a", "Arcadia Show", E)], bare, None),
            (
                ["HenSemi (TV)", "変ゼミ", "Hentai Seiri Seminar", "Hen Zemi", "Abnormal Physiology Seminar"],
                [("m", "Medaka Box Abnormal", 12)],
                {"jnames": {"m": "Medaka Box Abnormal"}, "page_names": {"m": ["めだかボックス アブノーマル"]}},
                None,
            ),
        ]:
            self.assertEqual(oracle.predict(pool(titles, E, rows, **names)), want, (titles, rows, names))
        self.assertEqual(oracle.refusal_expected(pool(["Show: Arc"], E, [other], **bare)), ("NoResults", False))
        # a name is started at a word's end, or with a digit or 第 glued
        # to it — no digit when the name itself ends in one
        self.assertEqual(oracle.predict(pool(["Show"], E, [other], jnames={}, page_names={"o": ["Show2"]})), pick("o"))
        self.assertEqual(oracle.predict(pool(["ショー"], E, [other], jnames={}, page_names={"o": ["ショー第2期"]})), pick("o"))
        self.assertIsNone(oracle.predict(pool(["Show"], E, [other], jnames={}, page_names={"o": ["Showtime"]})))
        self.assertIsNone(oracle.predict(pool(["86"], E, [other], jnames={}, page_names={"o": ["861"]})))
        # a refused hit the airing rescue would have taken — from the
        # entry's year, shorter than the entry — is no clean miss either
        self.assertEqual(oracle.refusal_expected(pool(["Show"], E, [("x", "Other", 2)], **bare)), ("NoResults", False))
        self.assertEqual(oracle.refusal_expected(pool(["Show"], E, [("x", "Other", 40)], **bare)), ("NoResults", True))
        # a name of no words names no show
        self.assertFalse(oracle.shares_name(["Season 2"], "Other Show"))
        # the countless pick and an entry with no year read as before
        self.assertEqual(oracle.predict(pool(["Show: Arc"], None, [other], **bare)), pick("o"))
        self.assertIsNone(oracle.predict(pool(["Show: Arc"], E, [other], year=None, jnames={"o": "Show: Arc"})))

    def test_the_probe_head_stops_at_the_fifth_that_could_be_picked(self):
        rows = [(f"r{i}", f"Show 2 Arc {c}", 50) for i, c in enumerate("ABCDE")] + [("x", "Show 3", E)]
        picked, evidence = oracle.head(["Show 2"], rows, True)
        self.assertEqual([r[0] for r in picked], ["r0", "r1", "r2", "r3", "r4"])
        self.assertEqual(evidence, [], "a hit behind the fifth that could be picked is never read")
        self.assertTrue(oracle.clean_miss_expected(pool(["Show 2"], E, rows)))
        before = [("x", "Show 3", E)] + rows[:5]
        self.assertEqual([r[0] for r in oracle.head(["Show 2"], before, True)[1]], ["x"])
        self.assertFalse(oracle.clean_miss_expected(pool(["Show 2"], E, before)))

    def test_a_japanese_division_reads_alike_glued_or_apart(self):
        self.assertTrue(oracle.names(["ショー 第2期"], "ショー第2期"))
        self.assertTrue(oracle.names(["ショー第2期"], "ショー 第2期"))
        self.assertEqual(oracle.Reading("ショー第2期第2部").ords, [2, 2])
        self.assertEqual(oracle.Reading("ショー第2期第2部").name, ["ショー"])
        self.assertEqual(oracle.Reading("ショー 第2期 第2部").ords, [2, 2])
        self.assertEqual(oracle.Reading("ショー２").ords, [2])
        self.assertEqual(oracle.Reading("ショー２").name, ["ショー"])
        self.assertEqual(oracle.Reading("怪獣８号").ords, [], "the ８ inside 怪獣８号 is no division")
        self.assertEqual(oracle.Reading("ショー 第十期").ords, [10])

    def test_a_counter_s_number_is_named_up_to_three_digits_before_its_counter(self):
        # the counters are 号, 期 and 話; a 部 makes a division only after 第
        self.assertIn(100, oracle.named(["Show 100期"]))
        self.assertIn(100, oracle.named(["Show 百話"]))
        self.assertNotIn(100, oracle.named(["Show 100部"]))
        self.assertNotIn(8, oracle.named(["Show 八部"]))
        # one or two digits glued before a 部 still stand as a number
        self.assertIn(10, oracle.named(["Show 10部"]))
        # four digits are no ordinal anywhere, nor are their last three
        for n in (1220, 220):
            self.assertNotIn(n, oracle.named(["Show 1220期"]))
            self.assertNotIn(n, oracle.named(["Show 第1220部"]))

    def test_a_japanese_division_whose_number_reads_as_none_is_no_division(self):
        # 一〇〇〇 writes no kanji number, so 第一〇〇〇部 is no division and
        # the word it ends is not read apart at it, as 第1220部 is not
        self.assertEqual(oracle._tokenize("show 12第一〇〇〇部"), ["show", "12第一〇〇〇部"])
        self.assertEqual(oracle._tokenize("show 12第1220部"), ["show", "12第1220部"])
        self.assertEqual(oracle._tokenize("show 12第十二部"), ["show", "12", "第十二部"])
        self.assertFalse(oracle.before_entry(["Show 12第一〇〇〇部"], "Show"))

    def test_a_kanji_number_is_written_the_compound_way_and_zero_only_alone(self):
        # 〇 is the zeroth only standing alone; 零 is no kanji numeral
        self.assertEqual(oracle.kanji_number("〇"), 0)
        for text in ("十〇", "〇十", "百〇", "一〇", "零"):
            self.assertIsNone(oracle.kanji_number(text), text)
        self.assertEqual(oracle._tokenize("show 12第十〇部"), ["show", "12第十〇部"])
        self.assertEqual(oracle.strip_trailing("Show 第零期"), ("show 第零期", []))
        self.assertEqual(oracle.strip_trailing("Show 第十〇部"), ("show 第十〇部", []))

    def test_a_kanji_number_glued_straight_after_digits_is_no_number(self):
        # rewritten, the run would join the digits: "2八号" is no 28
        self.assertEqual(oracle.first_number("Show 2八号"), ("show", "2"))
        self.assertEqual(oracle.first_number("Show 1十話"), ("show", "1"))
        self.assertEqual(oracle.first_number("Show 第十期"), ("show第", "10"))
        # after 第 a kanji run is a number whatever follows it, as before
        # a counter whatever precedes it
        self.assertEqual(oracle.first_number("Show 第十章"), ("show第", "10"))
        self.assertEqual(oracle.first_number("Show 第十"), ("show第", "10"))
        self.assertEqual(oracle.first_number("Show 十章"), None)
        self.assertNotIn(28, oracle.named(["Show 2八号"]))
        # nor is any tail of such a run: the 二 of "100十二話" is no 2
        self.assertEqual(oracle.named(["Show 100十二話"]), set())
        self.assertEqual(oracle.kanji_as_digits("show 100十二話"), "show 100十二話")
        # digits glued after the run join it as well: 第十2期 is no 第10
        self.assertEqual(oracle.named(["Show 第十2期"]), {2})

    def test_a_span_through_the_first_part_reads_as_the_whole(self):
        self.assertEqual(oracle.Reading("Haikyuu!!: To the Top (Part 1+2)").ords, [])
        self.assertTrue(oracle.names(["Haikyuu!!: To the Top"], "Haikyuu!!: To the Top (Part 1+2)"))
        # a span's ordinals are read in turn, as "Show Part 2 III" reads
        self.assertEqual(oracle.Reading("Show Part 2+3").ords, [2, 3])
        self.assertEqual(oracle.Reading("Show Part 2 III").ords, [2, 3])

    def test_a_marker_season_below_an_entry_s_bare_number_is_the_season_before(self):
        self.assertFalse(oracle.pickable(["Show 3 Part 2"], "Show Season 2 Part 2"))
        self.assertFalse(oracle.pickable(["Show 3"], "Show Season 2"))
        self.assertTrue(oracle.pickable(["Show 2"], "Show Season 2"))
        self.assertTrue(oracle.pickable(["Show 3 Part 2"], "Show 3rd Season Part 2"))

    def test_parts_that_could_stitch_are_tabled_not_predicted(self):
        for rows in [
            [("a", "Show", 4), ("b", "Show Part 2", 3)],
            [("a", "Show", 4), ("b", "Show Part 2", 4), ("c", "Show Part 3", 4)],
            [("a", "Show", 11), ("b", "Show 2nd Stage", 1)],
            [("a", "Show", 1), ("b", "Show 2nd Stage", 11)],
        ]:
            self.assertIs(oracle.predict(pool(["Show"], E, rows)), oracle.NOT_MODELLED, rows)
        # two whole listings of the entry's length together explain nothing
        self.assertEqual(oracle.predict(pool(["Show"], E, [("a", "Show", E), ("b", "Show Part 1", E)])), pick("a"))
        # a three-digit stem keeps its number: "Mob Psycho 1 …" is no kin of it
        self.assertIsNone(oracle.predict(pool(["Mob Psycho 100"], E, [("w", "Mob Psycho 100", 24), ("x", "Mob Psycho 1 Part 2", E)])))

    def test_a_longer_number_glued_to_a_japanese_word_is_a_word_of_its_own(self):
        # the docs read a one- or two-digit number glued to a Japanese word
        # as a division; a longer one is no division, and glued or apart it
        # is the same word
        self.assertEqual(oracle.Reading("ショー200").name, ["ショー", "200"])
        self.assertEqual(oracle.Reading("ショー 200").name, ["ショー", "200"])
        self.assertTrue(oracle.names(["ショー 200"], "ショー200"))
        self.assertEqual(oracle.Reading("怪獣８号").name, ["怪獣8号"])

    def test_a_refused_lead_or_a_first_part_stitches_nothing(self):
        # a candidate the titles refuse may stitch as a later part, never as
        # the lead, and a first part completes no bare title: both pools are
        # decided by the rules the predicates read
        self.assertIsNone(oracle.predict(pool(["Show"], E, [("a", "Show 2", 6), ("b", "Show 2 Part 2", 6)])))
        # with no year the bare title is short of the count and nothing
        # else is read; with the entry's year it is an airing part, and the
        # rescue takes it alone
        self.assertIsNone(oracle.predict(pool(["Show"], E, [("a", "Show", 6), ("b", "Show Part 1", 6)], year=None)))
        self.assertEqual(
            oracle.predict(pool(["Show"], E, [("a", "Show", 6), ("b", "Show Part 1", 6)])),
            {"pick": "a", "count": 6},
        )

    def test_the_airing_rescue_takes_a_short_part_of_the_entry_s_year(self):
        # "Airing rescue (confirmed, short of E) | distance, exact title,
        # part agreement": only a hit whose year is the entry's, and only
        # when nothing fits
        self.assertEqual(oracle.predict(pool(["Show"], E, [("x", "Show", 5)])), {"pick": "x", "count": 5})
        self.assertIsNone(oracle.predict(pool(["Show"], E, [("x", "Show", 5)], year=None)))
        self.assertEqual(
            oracle.predict(pool(["Show"], E, [("a", "Show Arc", 4), ("b", "Show", 7)])),
            {"pick": "b", "count": 7},
        )
        self.assertEqual(oracle.predict(pool(["Show"], E, [("x", "Show", 5), ("y", "Show", 11)])), {"pick": "y", "count": 11})

    def test_a_half_names_its_ordinal_and_is_no_sequel_guard_marker(self):
        self.assertTrue(oracle.admitted(["Show 2nd Half"], "Show Season 2"))
        self.assertTrue(oracle.admitted(["Show Second Half"], "Show Season 2"))
        self.assertFalse(oracle.later_part_of(["Show 2nd Half"], "Show"))
        self.assertFalse(oracle.pickable(["Show 2nd Half"], "Show"), "the entry before, by every title naming a later division")

    def test_the_pools_a_broad_listing_shapes_are_tabled_not_predicted(self):
        self.assertIs(oracle.predict(pool(["Show 2"], E, [("w", "Show 2", 24), ("x", "Show 2 Part 2", E)])), oracle.NOT_MODELLED)
        self.assertIs(oracle.predict(pool(["Show 2"], E, [("d", "Show 2", E)], dead=["d"])), oracle.NOT_MODELLED)

    def test_the_tabled_families_agree_with_the_predicates(self):
        """Every generated pool the predicates can read predicts the
        expectation its family tabled from the docs: the two readings of
        the same document agree."""
        covered = 0
        for case in generated_set():
            want = oracle.predict(case)
            if want is oracle.NOT_MODELLED:
                continue
            covered += 1
            self.assertEqual(want, case["expect"], case)
        self.assertGreater(covered, 10000)

    def test_the_hand_written_cases_agree_with_the_predicates(self):
        covered = 0
        for name in sorted(os.listdir(os.path.join(HERE, "cases"))):
            with open(os.path.join(HERE, "cases", name), encoding="utf-8") as fh:
                for case in json.load(fh):
                    want = oracle.predict(case)
                    if want is oracle.NOT_MODELLED:
                        continue
                    covered += 1
                    self.assertEqual(want, case["expect"], case)
        self.assertGreater(covered, 60)


def outcome_of(case):
    """The outcome the driver would report for a pool the picker agrees on:
    the pick, or a refusal carrying the clean-miss verdict the docs give."""
    expect = case["expect"]
    if expect is None:
        err, clean = oracle.refusal_expected(case)
        return {"err": err, "clean_miss": clean}
    got = {"ok": expect["pick"], "count": expect["count"], "episodes": [[k, k, None] for k in range(1, expect["count"] + 1)]}
    if "versions" in expect:
        got["versions"] = expect["versions"]
    return got


REFUSED = {"refused": "NoResults", "clean_miss": True}


class Comparison(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.cases = [
            dict(pool(["Show"], E, [("x", "Show", E)]), id="a", expect=pick("x")),
            dict(pool(["Show"], E, [("x", "Show 2", E)]), id="b", expect=None),
            dict(pool(["Show 2"], E, [("x", "Show", E)]), id="c", expect=None),
        ]
        self.got = {c["id"]: outcome_of(c) for c in self.cases}

    def tearDown(self):
        self.tmp.cleanup()

    def run_cmp(self, allowlist=None, got=None):
        got = self.got if got is None else got
        paths = {}
        for name, data in [("cases", self.cases), ("out", [{"id": i, "got": g} for i, g in got.items()]), ("allow", allowlist)]:
            if data is None:
                continue
            paths[name] = os.path.join(self.tmp.name, name + ".json")
            with open(paths[name], "w", encoding="utf-8") as fh:
                json.dump(data, fh)
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = oracle.compare(paths["cases"], paths["out"], paths.get("allow"))
        return code, buf.getvalue()

    def test_agreement_everywhere_passes(self):
        code, out = self.run_cmp()
        self.assertEqual(code, 0, out)
        self.assertIn("disagreements 0", out)

    def test_a_refused_fitting_hit_must_leave_no_clean_miss(self):
        got = dict(self.got, b={"err": "NoResults", "clean_miss": True})
        code, out = self.run_cmp(got=got)
        self.assertEqual(code, 1)
        self.assertIn("b", out)
        got = dict(self.got, c={"err": "NoResults", "clean_miss": False})
        code, out = self.run_cmp(got=got)
        self.assertEqual(code, 1)

    def test_an_unlisted_disagreement_fails_and_is_named(self):
        got = dict(self.got, a={"err": "NoResults", "clean_miss": True})
        code, out = self.run_cmp(got=got)
        self.assertEqual(code, 1)
        self.assertIn("a [test]", out)
        self.assertIn("not in the allowlist", out)

    def test_a_listed_disagreement_with_the_recorded_outcome_passes(self):
        got = dict(self.got, a={"err": "NoResults", "clean_miss": True})
        code, out = self.run_cmp(allowlist=[{"id": "a", "got": REFUSED, "reason": "known"}], got=got)
        self.assertEqual(code, 0, out)
        self.assertIn("accepted 1", out)

    def test_a_listed_disagreement_that_moved_fails(self):
        got = dict(self.got, a=outcome_of(dict(self.cases[0], expect=pick("x", 11))))
        code, out = self.run_cmp(allowlist=[{"id": "a", "got": REFUSED, "reason": "known"}], got=got)
        self.assertEqual(code, 1)
        self.assertIn("recorded", out)

    def test_a_stale_allowlist_entry_fails(self):
        code, out = self.run_cmp(allowlist=[{"id": "a", "got": REFUSED, "reason": "fixed since"}])
        self.assertEqual(code, 1)
        self.assertIn("stale", out)

    def test_an_allowlist_entry_for_no_case_fails(self):
        code, out = self.run_cmp(allowlist=[{"id": "zz", "got": REFUSED, "reason": "gone"}])
        self.assertEqual(code, 1)
        self.assertIn("zz", out)

    def test_an_entry_without_a_reason_fails(self):
        got = dict(self.got, a={"err": "NoResults", "clean_miss": True})
        code, out = self.run_cmp(allowlist=[{"id": "a", "got": REFUSED}], got=got)
        self.assertEqual(code, 1)
        self.assertIn("reason", out)

    def test_a_pick_must_list_the_episodes_the_docs_give_it(self):
        # every generated listing numbers its rows 1..n; a pick plays the
        # first `count` of them — a cut its entry's own episodes from the
        # start, an uncut pick the whole listing
        for episodes in ([[k, k, None] for k in range(13, 25)], list(reversed(outcome_of(self.cases[0])["episodes"])), [[k + 100, k, None] for k in range(1, 13)]):
            got = dict(self.got, a={"ok": "x", "count": E, "episodes": episodes})
            code, out = self.run_cmp(got=got)
            self.assertEqual(code, 1, episodes)
            self.assertIn("a [test]", out)

    def test_an_allowlist_entry_records_a_pick_s_episodes(self):
        got = dict(self.got, a={"ok": "x", "count": E, "episodes": [[k, k, None] for k in range(13, 25)]})
        listed = {"pick": "x", "count": E, "episodes": [[k, k, None] for k in range(13, 25)]}
        code, out = self.run_cmp(allowlist=[{"id": "a", "got": listed, "reason": "known"}], got=got)
        self.assertEqual(code, 0, out)

    def test_a_refusal_must_name_the_error_the_docs_give_it(self):
        # nothing matching is NoResults; a transport failure is the network
        # failure it is
        code, out = self.run_cmp(got=dict(self.got, c={"err": "Network", "clean_miss": True}))
        self.assertEqual(code, 1, out)

    def test_a_dead_listing_that_blocks_the_winner_leaves_a_transient_verdict(self):
        dead = dict(pool(["Show 2"], E, [("dead", "Show 2nd Season", E), ("own", "Show Season 2", E)], dead=["dead"]), id="d", expect=None)
        self.cases.append(dead)
        self.assertEqual(outcome_of(dead), {"err": "Network", "clean_miss": False})
        for wrong in ({"err": "NoResults", "clean_miss": True}, {"err": "NoResults", "clean_miss": False}, {"err": "Network", "clean_miss": True}):
            code, out = self.run_cmp(got=dict(self.got, d=wrong))
            self.assertEqual(code, 1, wrong)
        code, out = self.run_cmp(got=dict(self.got, d={"err": "Network", "clean_miss": False}))
        self.assertEqual(code, 0, out)

    def test_a_pick_must_carry_the_versions_the_docs_give_it(self):
        two = dict(
            pool(["Show"], E, [("p", "Show", E), ("u", "Show (Uncensored)", E)]),
            id="v",
            expect={"pick": "u", "count": E, "versions": [["p", "standard"], ["u", "uncensored"]]},
        )
        self.cases.append(two)
        rows = [[k, k, None] for k in range(1, E + 1)]
        right = {"ok": "u", "count": E, "episodes": rows, "versions": [["p", "standard"], ["u", "uncensored"]]}
        code, out = self.run_cmp(got=dict(self.got, v=right))
        self.assertEqual(code, 0, out)
        for wrong in (
            {"ok": "u", "count": E, "episodes": rows},
            {"ok": "u", "count": E, "episodes": rows, "versions": [["u", "uncensored"], ["p", "standard"]]},
            {"ok": "p", "count": E, "episodes": rows, "versions": [["p", "standard"], ["u", "uncensored"]]},
        ):
            code, out = self.run_cmp(got=dict(self.got, v=wrong))
            self.assertEqual(code, 1, wrong)
        # and a pick the docs give no versions must carry none
        code, out = self.run_cmp(got=dict(self.got, a=dict(self.got["a"], versions=[["x", "standard"], ["y", "uncensored"]])))
        self.assertEqual(code, 1, out)

    def test_a_panic_or_a_missing_outcome_fails(self):
        code, out = self.run_cmp(got=dict(self.got, a={"panic": True}))
        self.assertEqual(code, 1)
        self.assertIn("panic", out)
        code, out = self.run_cmp(got={k: v for k, v in self.got.items() if k != "a"})
        self.assertEqual(code, 1)
        self.assertIn("no outcome", out)

    def test_the_command_line_round_trip(self):
        cases = os.path.join(self.tmp.name, "cases.json")
        out = os.path.join(self.tmp.name, "out.json")
        gen = subprocess.run([sys.executable, "-I", os.path.join(HERE, "oracle.py"), "gen", cases], capture_output=True, text=True)
        self.assertEqual(gen.returncode, 0, gen.stderr)
        with open(cases, encoding="utf-8") as fh:
            generated = json.load(fh)
        self.assertEqual(generated, generated_set())
        # every pool agrees but one picked pool, which the allowlist carries
        at, first = next((i, c) for i, c in enumerate(generated) if c["expect"])
        outcomes = [{"id": c["id"], "got": outcome_of(c)} for c in generated]
        outcomes[at]["got"] = {"err": "Network", "clean_miss": False}
        with open(out, "w", encoding="utf-8") as fh:
            json.dump(outcomes, fh)
        allow = os.path.join(self.tmp.name, "allow.json")
        with open(allow, "w", encoding="utf-8") as fh:
            json.dump([{"id": first["id"], "got": {"refused": "Network", "clean_miss": False}, "reason": "a probe dies here"}], fh)
        cmp = subprocess.run(
            [sys.executable, "-I", os.path.join(HERE, "oracle.py"), "cmp", cases, out, "--allowlist", allow],
            capture_output=True,
            text=True,
        )
        self.assertEqual(cmp.returncode, 0, cmp.stdout)
        self.assertIn("disagreements 1 accepted 1", cmp.stdout)
        # without the allowlist the same outcomes fail, naming the pool
        cmp = subprocess.run([sys.executable, "-I", os.path.join(HERE, "oracle.py"), "cmp", cases, out], capture_output=True, text=True)
        self.assertEqual(cmp.returncode, 1, cmp.stdout)
        self.assertIn(first["id"], cmp.stdout)


if __name__ == "__main__":
    unittest.main()
