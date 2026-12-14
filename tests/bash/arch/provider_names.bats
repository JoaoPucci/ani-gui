#!/usr/bin/env bats
#
# What the provider-names check holds: a video source is named only
# under its own directory, in the registry, in the trust files, under
# its site client, under the trusts' re-measure example, and in the
# files of a list that only shrinks, and
# that holds for the backend's examples, integration tests, benches
# and build script as for its library; no source reaches into
# another's module; the offer names nothing of the scraper; and no
# file under the frontend's code or its tests names a source.
#
# Each case runs the real check against a repository it builds,
# through the ARCH_REPO_ROOT seam every check in tests/arch/ takes.
# The planted sources are `alpha`, which has a site client of its
# own, and `beta`, which is read by the shared modules.

load '../helpers/loader'

setup() {
    CHECK="$REPO_ROOT/tests/arch/provider_names.sh"
}

# Write `$2` (with a trailing newline) to `$1` under the planted root,
# making its directory.
plant() {
    mkdir -p "$(dirname "$root/$1")"
    printf '%s\n' "$2" >"$root/$1"
}

# A synthetic repository: two sources and the registry's own trust in
# the listing, each source named in every place it may be, and one
# file on the list naming `alpha` on two lines.
planted_repo() {
    root=$(mktemp -d "$BATS_TEST_TMPDIR/repo-XXXXXX")
    mkdir -p "$root/tests/arch"
    plant backend/src/sources/trusts.tsv "$(printf 'alpha\tlength\tchecked\ta\tb\t2026-12-06\nbeta\tlength\tchecked\ta\tb\t2026-12-06\nregistry\talpha_first\ttrusted\ta\tb\t2026-12-06')"
    plant backend/src/sources/alpha/mod.rs '// alpha declares itself'
    plant backend/src/sources/alpha/trusts.rs '// alpha was measured beside beta'
    plant backend/src/sources/beta/mod.rs '// beta declares itself'
    plant backend/src/sources/registry.rs '// alpha, then beta'
    plant backend/src/sources/registry/clients.rs '// the client for alpha'
    plant backend/src/sources/registry_test.rs '// alpha, then beta'
    plant backend/src/sources/registry_prop_test.rs '// alpha or beta'
    plant backend/src/sources/trusts_test.rs '// the listing names alpha and beta'
    plant backend/src/scraper/alpha/mod.rs '// the alpha client'
    plant backend/src/scraper/direct/mod.rs '// reads beta by number'
    plant backend/src/scraper/embed_hosts/mod.rs '// decodes beta'
    plant backend/src/commands/play.rs "$(printf '// asks alpha\nfn alpha_first() {}\nfn other() {}')"
    plant backend/examples/tool/main.rs '// no source here'
    plant backend/examples/measure_trusts/main.rs '// measures alpha against beta'
    plant backend/tests/flow.rs '// no source here'
    plant frontend/src/lib/keys.test.ts '// a key under omega, a label no source has'
    plant frontend/src/lib/keys.ts '// no source here'
    plant frontend/tests/acceptance/home.test.ts '// rows under omega'
    printf '# the list\n\nalpha\t2\tbackend/src/commands/play.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    printf '%s\n' "$root"
}

@test "a tree that names its sources only where they live passes" {
    root=$(planted_repo)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "this repository passes" {
    run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a tree with no listing fails rather than passing about nothing" {
    # The names are read from the listing. Without it there is no
    # name to look for, and every tree would pass.
    root=$(planted_repo)
    rm "$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL"* ]]
    [[ "$output" == *"trusts.tsv is missing or empty"* ]]
}

@test "a listing that names only the registry fails" {
    root=$(planted_repo)
    plant backend/src/sources/trusts.tsv "$(printf 'registry\talpha_first\ttrusted\ta\tb\t2026-12-06')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"names no source"* ]]
}

@test "a listing filed under something that is not a label fails" {
    root=$(planted_repo)
    plant backend/src/sources/trusts.tsv "$(printf 'al.*\tlength\tchecked\ta\tb\t2026-12-06')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"not a source's label"* ]]
}

@test "a tree with no list fails" {
    root=$(planted_repo)
    rm "$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"provider_names.allow is missing"* ]]
}

@test "a file that starts naming a source is caught, with its line count" {
    root=$(planted_repo)
    plant backend/src/commands/kitsu.rs "$(printf 'if p == "beta" {\n}\n// beta again')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/kitsu.rs names beta on 2 line(s) and is not on the list"* ]]
}

@test "a name is found in any case and inside a longer word" {
    root=$(planted_repo)
    plant backend/src/api/mod.rs "$(printf 'struct AlphaRow;\nconst BETA_BASE: u8 = 0;')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/api/mod.rs names alpha on 1 line(s)"* ]]
    [[ "$output" == *"backend/src/api/mod.rs names beta on 1 line(s)"* ]]
}

@test "a test file under the backend is held like any other file" {
    root=$(planted_repo)
    plant backend/src/commands/play_test.rs '// a row under alpha'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play_test.rs names alpha on 1 line(s) and is not on the list"* ]]
}

@test "an example that names a source is caught" {
    root=$(planted_repo)
    plant backend/examples/tool/main.rs "$(printf '// asks alpha\nconst SUBJECT: &str = "alpha";')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/examples/tool/main.rs names alpha on 2 line(s) and is not on the list"* ]]
}

@test "an integration test that names a source is caught" {
    root=$(planted_repo)
    plant backend/tests/flow.rs '// beta answers'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/tests/flow.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "a bench or a build script that names a source is caught when there is one" {
    root=$(planted_repo)
    plant backend/benches/speed.rs '// times alpha'
    plant backend/build.rs '// stages beta'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/benches/speed.rs names alpha on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"backend/build.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "an example on the list passes at its count and fails past it" {
    root=$(planted_repo)
    plant backend/examples/tool/main.rs '// asks alpha'
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tbackend/examples/tool/main.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]

    plant backend/examples/tool/main.rs "$(printf '// asks alpha\n// alpha again')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/examples/tool/main.rs names alpha on 2 line(s) and its entry allows 1: the list only shrinks"* ]]
}

@test "a listed file that names its source on one more line is caught" {
    root=$(planted_repo)
    plant backend/src/commands/play.rs "$(printf '// asks alpha\nfn alpha_first() {}\nfn alpha_again() {}')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs names alpha on 3 line(s) and its entry allows 2: the list only shrinks"* ]]
}

@test "a listed file that names its source on fewer lines must have its entry lowered" {
    # Left alone, the spare count would let the name come back.
    root=$(planted_repo)
    plant backend/src/commands/play.rs "$(printf '// asks alpha\nfn first() {}')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs names alpha on 1 line(s) and its entry still says 2: lower the entry to 1"* ]]
}

@test "a listed file that no longer names its source must leave the list" {
    root=$(planted_repo)
    plant backend/src/commands/play.rs 'fn first() {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs no longer names alpha: remove its entry"* ]]
}

@test "an entry for a file where the source may be named anyway is called needless, not stale" {
    # The file does name its source. It needs no entry because of
    # where it is, and the report may not say it stopped naming it.
    root=$(planted_repo)
    printf 'alpha\t1\tbackend/src/scraper/alpha/mod.rs\n' \
        >>"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/alpha/mod.rs is where alpha may be named with no entry: remove its entry"* ]]
    [[ "$output" != *"backend/src/scraper/alpha/mod.rs no longer names alpha"* ]]
}

@test "the trusts' re-measure example may name any source with no entry" {
    # Picking the sources it measures is what the example is for, so
    # its names are not debt the list could ever pay down.
    root=$(planted_repo)
    plant backend/examples/measure_trusts/main.rs "$(printf '// measures alpha\n// against beta')"
    plant backend/examples/measure_trusts/args.rs '// alpha first'
    plant backend/examples/measure_trusts/report/lines.rs '// beta second'
    plant backend/examples/measure_trusts/shows.tsv "$(printf '1\talpha\n2\tbeta')"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "an entry for the trusts' re-measure example is called needless" {
    root=$(planted_repo)
    plant backend/examples/measure_trusts/main.rs '// measures alpha'
    printf 'alpha\t1\tbackend/examples/measure_trusts/main.rs\n' \
        >>"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/examples/measure_trusts/main.rs is where alpha may be named with no entry: remove its entry"* ]]
}

@test "only the re-measure's own directory is excused among the examples" {
    root=$(planted_repo)
    plant backend/examples/measure_trusts_extra/main.rs '// alpha'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/examples/measure_trusts_extra/main.rs names alpha on 1 line(s) and is not on the list"* ]]
}

@test "an entry for a file that is gone must leave the list" {
    root=$(planted_repo)
    rm "$root/backend/src/commands/play.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs no longer names alpha: remove its entry"* ]]
}

@test "an entry excuses only the source it names" {
    root=$(planted_repo)
    plant backend/src/commands/play.rs "$(printf '// asks alpha\nfn alpha_first() {}\n// and beta')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "an entry out of the list's format is caught" {
    root=$(planted_repo)
    for entry in 'alpha 2 backend/src/commands/play.rs' \
        "$(printf 'alpha\tbackend/src/commands/play.rs')" \
        "$(printf 'alpha\tmany\tbackend/src/commands/play.rs')" \
        "$(printf 'alpha\t0\tbackend/src/commands/play.rs')"; do
        printf '%s\n' "$entry" >"$root/tests/arch/provider_names.allow"
        ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
        [[ "$output" == *'an entry is not "name<TAB>lines<TAB>path"'* ]]
    done
}

@test "an entry for a name that is no source is caught" {
    root=$(planted_repo)
    printf 'alpha\t2\tbackend/src/commands/play.rs\ngamma\t1\tbackend/src/commands/play.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *'an entry is for "gamma", which is no source'* ]]
}

@test "a file listed twice for one source is caught" {
    # Two entries would let a reader add the counts, or pick one.
    root=$(planted_repo)
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t2\tbackend/src/commands/play.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/play.rs is on the list twice for alpha"* ]]
}

@test "no entry may sit under the sources" {
    # Code written after the rule has no excuse: a source's directory
    # naming another source is not something the list can allow.
    root=$(planted_repo)
    plant backend/src/sources/beta/mod.rs '// beta, unlike alpha'
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tbackend/src/sources/beta/mod.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/beta/mod.rs is on the list for alpha: no entry may sit under the sources or the offer"* ]]
    [[ "$output" == *"backend/src/sources/beta/mod.rs names alpha on 1 line(s) and is not on the list"* ]]
}

@test "a source named in another source's directory is caught" {
    root=$(planted_repo)
    plant backend/src/sources/alpha/mod.rs '// alpha, faster than beta'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/alpha/mod.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "a source named in the contract or the shared trust types is caught" {
    # Only the registry, its tests and the trust files may name every
    # source. The rest of the module speaks of sources in general.
    root=$(planted_repo)
    plant backend/src/sources/mod.rs '// a source such as alpha'
    plant backend/src/sources/trusts.rs '// beta was found faulty'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/mod.rs names alpha"* ]]
    [[ "$output" == *"backend/src/sources/trusts.rs names beta"* ]]
}

@test "a source with a client of its own is not excused in the shared modules" {
    # The shared modules read the pages of sources that have no client
    # directory. A source that has one keeps its name there.
    root=$(planted_repo)
    plant backend/src/scraper/embed_hosts/mod.rs '// decodes beta, as alpha lists it'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/embed_hosts/mod.rs names alpha on 1 line(s) and is not on the list"* ]]
    [[ "$output" != *"names beta"* ]]
}

@test "one source's client naming another source is caught" {
    root=$(planted_repo)
    plant backend/src/scraper/alpha/mod.rs '// the alpha client, which lists beta rows'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/alpha/mod.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "a trust file may quote another source and may not reach into its module" {
    root=$(planted_repo)
    plant backend/src/sources/alpha/trusts.rs '// its list served the faulty file beta holds'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]

    plant backend/src/sources/alpha/trusts.rs 'pub const TRUSTS: Trusts = super::super::beta::trusts::TRUSTS;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches into another source's module"* ]]
    [[ "$output" == *"backend/src/sources/alpha/trusts.rs:1:"* ]]

    plant backend/src/sources/alpha/trusts.rs 'use crate::sources::registry::beta;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches into another source's module"* ]]
}

@test "while the offer does not exist the run says its rule has no subject" {
    root=$(planted_repo)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"backend/src/offer does not exist yet, so rule 3 has no subject"* ]]
}

@test "an offer that asks through the contract passes, and the rule has its subject" {
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use crate::sources::{registry, Source};'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" != *"no subject"* ]]
}

@test "an offer that names a source is caught, and the list cannot excuse it" {
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'if id.label() == "alpha" {}'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs names alpha on 1 line(s) and is not on the list"* ]]

    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tbackend/src/offer/plan.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs is on the list for alpha: no entry may sit under the sources or the offer"* ]]
}

@test "an offer that reaches a site client is caught" {
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use crate::scraper::direct::DirectClient;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer reaches a site client"* ]]
    [[ "$output" == *"backend/src/offer/plan.rs:1:"* ]]

    plant backend/src/offer/plan.rs 'use crate::scraper::embed_hosts::walk;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer reaches a site client"* ]]
}

@test "an offer written as one file is held like the directory" {
    # A module is a directory or a file beside where the directory
    # would be, and this repository writes both.
    root=$(planted_repo)
    plant backend/src/offer.rs 'use crate::sources::{registry, Source};'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" != *"no subject"* ]]

    plant backend/src/offer.rs 'use crate::scraper::direct::DirectClient;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches a site client"* ]]
    [[ "$output" == *"backend/src/offer.rs:1:"* ]]
}

@test "the file at the root of the offer is held with the directory under it" {
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use crate::sources::Source;'
    plant backend/src/offer.rs 'use crate::scraper::embed_hosts::walk;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches a site client"* ]]
    [[ "$output" == *"backend/src/offer.rs:1:"* ]]
}

@test "the list cannot excuse a source named in the offer's root file" {
    root=$(planted_repo)
    plant backend/src/offer.rs 'if id.label() == "alpha" {}'
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tbackend/src/offer.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer.rs is on the list for alpha: no entry may sit under the sources or the offer"* ]]
}

@test "an offer that reaches a site client through a grouped import is caught" {
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use crate::scraper::{direct::DirectClient, provider::Provider};'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches a site client"* ]]

    plant backend/src/offer/plan.rs 'use crate::scraper::{embed_hosts, provider::Provider};'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"reaches a site client"* ]]
}

@test "a client written as one file is a client of the source's own" {
    # `beta` is excused in the shared modules because it has no client
    # of its own. One file named for it is such a client.
    root=$(planted_repo)
    plant backend/src/scraper/beta.rs '// the beta client'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/direct/mod.rs names beta on 1 line(s) and is not on the list"* ]]
    [[ "$output" != *"backend/src/scraper/beta.rs"* ]]
}

@test "an offer names nothing of the scraper, a site client or not" {
    # The offer imports the contract, the registry and the health
    # record. Which module under the scraper is a site client is not
    # something a fixed text decides, so none of it may be named.
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use crate::scraper::provider::ProviderId;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer reaches"* ]]
    [[ "$output" == *"backend/src/offer/plan.rs:1:"* ]]

    plant backend/src/offer/plan.rs 'use crate::scraper as site;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs:1:"* ]]
}

@test "a module of another crate that ends in the same letters is not the scraper" {
    # `redirect::` ends in `direct::`. A text that matched it would
    # fail an offer for following a redirect.
    root=$(planted_repo)
    plant backend/src/offer/plan.rs 'use reqwest::redirect::Policy;'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "the offer's test files beside its one file are the offer's" {
    # Tests sit beside the file they test here (`offer_test.rs` beside
    # `offer.rs`), outside the directory and under another name.
    root=$(planted_repo)
    plant backend/src/offer_test.rs 'use crate::scraper::direct::DirectClient;'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer_test.rs:1:"* ]]
    [[ "$output" != *"no subject"* ]]

    plant backend/src/offer_test.rs 'assert_eq!(first.label(), "alpha");'
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tbackend/src/offer_test.rs\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer_test.rs is on the list for alpha: no entry may sit under the sources or the offer"* ]]
}

@test "a one-file client's test files beside it are the client's" {
    root=$(planted_repo)
    plant backend/src/scraper/beta.rs '// the beta client'
    plant backend/src/scraper/beta_test.rs '// beta answers a page'
    plant backend/src/scraper/direct/mod.rs '// reads a page by number'
    plant backend/src/scraper/embed_hosts/mod.rs '// decodes a payload'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

# A tree the check cannot read whole is not searched: whatever a
# search of it found would not be all there is. The cases below hold
# that nothing is then said about the list, about a source reaching
# into another, or about the offer.
TREE_UNREAD='not every file under backend/src can be read'

@test "a file that cannot be read stops the check before the list is judged" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant backend/src/commands/locked.rs '// alpha'
    chmod 000 "$root/backend/src/commands/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/commands/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" == *"backend/src/commands/locked.rs"* ]]
    [[ "$output" != *"remove its entry"* ]]
    [[ "$output" != *"is named outside its own directory"* ]]
    [[ "$output" != *"An entry is lowered"* ]]
}

@test "an example that cannot be read stops the check too" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant backend/examples/tool/locked.rs '// alpha'
    chmod 000 "$root/backend/examples/tool/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/examples/tool/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: not every file under backend/examples can be read"* ]]
    [[ "$output" == *"backend/examples/tool/locked.rs"* ]]
}

@test "a build script that cannot be read stops the check too" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant backend/build.rs '// alpha'
    chmod 000 "$root/backend/build.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/build.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: not every file under backend/build.rs can be read"* ]]
    [[ "$output" != *"is named outside its own directory"* ]]
}

@test "a frontend file that cannot be read stops the check too" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant frontend/src/lib/locked.ts '// alpha'
    chmod 000 "$root/frontend/src/lib/locked.ts"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/frontend/src/lib/locked.ts"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: not every file under frontend/src can be read"* ]]
    [[ "$output" == *"frontend/src/lib/locked.ts"* ]]
}

@test "a directory that cannot be read stops the check the same way" {
    # Not every grep's exit status says it passed over a directory it
    # could not open. busybox's does not.
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/backend/src/commands"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/backend/src/commands"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"remove its entry"* ]]
}

@test "a file of the offer that cannot be read is not reported as reaching the scraper" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant backend/src/offer/locked.rs 'use crate::sources::Source;'
    chmod 000 "$root/backend/src/offer/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/offer/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"reaches a site client"* ]]
}

@test "a file of a source that cannot be read is not reported as reaching into another" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    plant backend/src/sources/alpha/locked.rs '// alpha keeps this'
    chmod 000 "$root/backend/src/sources/alpha/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/sources/alpha/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"reaches into another source"* ]]
}

@test "a listing that cannot be read is reported as that, not as naming no source" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/backend/src/sources/trusts.tsv"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/src/sources/trusts.tsv"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"names no source"* ]]
}

@test "a list that cannot be read is reported as that" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/tests/arch/provider_names.allow"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: tests/arch/provider_names.allow cannot be read"* ]]
}

@test "a tree that is not there fails rather than passing about nothing" {
    root=$(planted_repo)
    rm -r "$root/frontend/src"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: frontend/src is missing or cannot be reached"* ]]
}

@test "a backend tree that is not there fails the same way" {
    root=$(planted_repo)
    mv "$root/backend/src" "$root/backend/gone"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: backend/src is missing or cannot be reached"* ]]
}

@test "the backend's examples or integration tests not there fail the same way" {
    for tree in backend/examples backend/tests; do
        root=$(planted_repo)
        rm -r "${root:?}/$tree"
        ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
        [[ "$output" == *"arch/provider_names FAIL: $tree is missing or cannot be reached"* ]]
    done
}

@test "a benches that is a file is refused as not a directory, not as missing" {
    # Cargo takes no targets from such a file, so the run fails; it is
    # there, so "missing" would send the reader looking for nothing.
    root=$(planted_repo)
    plant backend/benches '// not a directory'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: backend/benches is not a directory"* ]]
    [[ "$output" != *"missing"* ]]
}

@test "a list that cannot be reached is not called missing and nothing more" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    chmod 000 "$root/tests"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/tests"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: tests/arch/provider_names.allow is missing or cannot be reached"* ]]
}

@test "a tree that cannot be reached fails the same way" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a directory whatever its mode"
    root=$(planted_repo)
    plant frontend/src/lib/player.ts '// alpha plays here'
    chmod 000 "$root/frontend"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 755 "$root/frontend"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: frontend/src is missing or cannot be reached"* ]]
}

@test "a path with a tab in it is refused, since the check splits its lines on tabs" {
    # Read as it stands, the file below would be taken for the listed
    # one beside it.
    root=$(planted_repo)
    plant "$(printf 'backend/src/commands/play.rs\tx.rs')" "$(printf '// asks alpha\nfn alpha_first() {}')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a path under backend/src carries a tab or a line break"* ]]
}

@test "a path with a line break in it is refused too" {
    root=$(planted_repo)
    plant "$(printf 'frontend/src/lib/a\nb.ts')" '// no source here'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a path under frontend/src carries a tab or a line break"* ]]
}

# A `grep` that fails when one of its arguments is exactly
# `$STUB_FAILS_ON`, with status 2 or with `$STUB_STATUS`, and is the
# real one otherwise. It stands first on the PATH of the run that
# wants a search to fail.
failing_grep() {
    real=$(type -P grep)
    mkdir -p "$BATS_TEST_TMPDIR/stub"
    # The stand-in's own `$@` and `$arg`, written out as they are.
    # shellcheck disable=SC2016
    printf '#!/bin/sh\nfor arg in "$@"; do\n    [ "$arg" != "$STUB_FAILS_ON" ] || exit "${STUB_STATUS:-2}"\ndone\nexec %s "$@"\n' "$real" \
        >"$BATS_TEST_TMPDIR/stub/grep"
    chmod +x "$BATS_TEST_TMPDIR/stub/grep"
    printf '%s\n' "$BATS_TEST_TMPDIR/stub"
}

@test "a search for a name that fails stops the run, and the list is not judged" {
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-rilF PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  under backend/src (grep status 2)"* ]]
    [[ "$output" != *"remove its entry"* ]]
}

@test "a search of a source's directory that fails stops the run" {
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=::beta PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  under backend/src/sources/alpha (grep status 2)"* ]]
    [[ "$output" != *"reaches into another source"* ]]
}

@test "a search of the offer that fails stops the run" {
    root=$(planted_repo)
    plant backend/src/offer.rs 'use crate::sources::Source;'
    stub=$(failing_grep)
    STUB_FAILS_ON=crate::scraper PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  under backend/src/offer.rs (grep status 2)"* ]]
    [[ "$output" != *"reaches a site client"* ]]
}

@test "a count of a file's lines that fails stops the run, and the list is not judged" {
    # A count that failed would read as no line at all, and the file's
    # entry would be reported as one to lower.
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-ciF PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  in backend/src/commands/play.rs (grep status 2)"* ]]
    [[ "$output" != *"lower the entry"* ]]
}

@test "a search that drops the registry's name and fails stops the run" {
    # Taken for a search that left nothing, it reads as a listing that
    # names no source. Taken for one that left some names, it would
    # leave the others unheld.
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-vFx PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  of the names in backend/src/sources/trusts.tsv (grep status 2)"* ]]
    [[ "$output" != *"names no source"* ]]
}

@test "the counts on the closing line do not rest on a grep" {
    # One that failed there left a blank where a count goes, on a run
    # that ended green.
    root=$(planted_repo)
    stub=$(failing_grep)
    STUB_FAILS_ON=-c PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok (2 names, 1 entries on the list)"* ]]
    STUB_FAILS_ON=-cvE PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
    [[ "$output" == *"ok (2 names, 1 entries on the list)"* ]]
}

# The planted repository with `backend/src` turned into a symbolic
# link to a directory beside it.
linked_backend() {
    root=$(planted_repo)
    mv "$root/backend/src" "$root/backend/real"
    ln -s real "$root/backend/src"
    printf '%s\n' "$root"
}

@test "a tree reached through a symbolic link passes when it names its sources only where they live" {
    root=$(linked_backend)
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]
}

@test "a tree reached through a symbolic link is read whole first like any other" {
    [ "$(id -u)" -ne 0 ] || skip "root reads a file whatever its mode"
    root=$(linked_backend)
    plant backend/real/commands/locked.rs '// alpha'
    chmod 000 "$root/backend/real/commands/locked.rs"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    chmod 644 "$root/backend/real/commands/locked.rs"
    [ "$status" -ne 0 ]
    [[ "$output" == *"arch/provider_names FAIL: $TREE_UNREAD"* ]]
    [[ "$output" != *"a search failed"* ]]
}

@test "a path with a tab is refused under a tree reached through a symbolic link too" {
    root=$(linked_backend)
    plant "$(printf 'backend/real/commands/play.rs\tx.rs')" "$(printf '// asks alpha\nfn alpha_first() {}')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a path under backend/src carries a tab or a line break"* ]]
}

@test "a check of the labels that fails stops the run" {
    # Taken for a check that found nothing odd, it would let a label
    # that is no word through to the searches.
    root=$(planted_repo)
    printf 'al.ha\tlength\tchecked\ta\tb\t2026-12-06\n' >>"$root/backend/src/sources/trusts.tsv"
    stub=$(failing_grep)
    STUB_FAILS_ON=-vE PATH="$stub:$PATH" ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: a search failed"* ]]
    [[ "$output" == *"  of the labels in backend/src/sources/trusts.tsv (grep status 2)"* ]]
}

@test "a needless entry is called that when it is the last line and has no line ending" {
    root=$(planted_repo)
    printf 'alpha\t1\tbackend/src/scraper/alpha/mod.rs' \
        >>"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/alpha/mod.rs is where alpha may be named with no entry: remove its entry"* ]]
}

@test "a source called needless or failed is held like any other" {
    # The check marks two kinds of line among those it reads back: a
    # needless entry, and a search that failed. A source may be called
    # by either word.
    root=$(planted_repo)
    printf 'needless\tlength\tchecked\ta\tb\t2026-12-06\nfailed\tlength\tchecked\ta\tb\t2026-12-06\n' \
        >>"$root/backend/src/sources/trusts.tsv"
    plant backend/src/commands/kitsu.rs "$(printf '// needless here\n// failed here')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/kitsu.rs names needless on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"backend/src/commands/kitsu.rs names failed on 1 line(s) and is not on the list"* ]]
    [[ "$output" != *"a search failed"* ]]
}

@test "an offer that reaches the scraper in a file with a NUL byte is caught" {
    # A grep that takes such a file for binary prints no line of it.
    root=$(planted_repo)
    mkdir -p "$root/backend/src/offer"
    printf '// a\0b\nuse crate::scraper::direct::DirectClient;\n' \
        >"$root/backend/src/offer/plan.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer/plan.rs:2:"* ]]
}

@test "a source that reaches into another in a file with a NUL byte is caught" {
    root=$(planted_repo)
    printf '// a\0b\nuse super::super::beta::trusts::TRUSTS;\n' \
        >"$root/backend/src/sources/alpha/borrow.rs"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/sources/alpha/borrow.rs:2:"* ]]
}

@test "a one-file client owns the files beside it, not a directory that starts with its name" {
    root=$(planted_repo)
    plant backend/src/scraper/beta.rs '// the beta client'
    plant backend/src/scraper/direct/mod.rs '// reads a page by number'
    plant backend/src/scraper/embed_hosts/mod.rs '// decodes a payload'
    plant backend/src/scraper/beta_shared/deep/other.rs '// beta is named here'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/scraper/beta_shared/deep/other.rs names beta on 1 line(s) and is not on the list"* ]]
}

@test "an offer that takes a file of the scraper by its path is caught" {
    # A module can be declared from any file by path, with no `::`
    # between the scraper and what is taken from it.
    root=$(planted_repo)
    plant backend/src/offer.rs "$(printf '#[path = "scraper/direct/mod.rs"]\nmod d;')"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/offer.rs:1:"* ]]
}

@test "a frontend file that names a source is caught" {
    root=$(planted_repo)
    plant frontend/src/lib/keys.ts "const LABELED = ['alpha'] as const;"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"frontend/src/lib/keys.ts names alpha on 1 line(s) and is not on the list"* ]]
}

@test "a frontend component that names a source is caught" {
    root=$(planted_repo)
    plant frontend/src/routes/+page.svelte '<p>Beta</p>'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"frontend/src/routes/+page.svelte names beta on 1 line(s)"* ]]
}

@test "a frontend file on the list passes at its count and fails past it" {
    root=$(planted_repo)
    plant frontend/src/lib/keys.ts "const LABELED = ['alpha'] as const;"
    printf 'alpha\t2\tbackend/src/commands/play.rs\nalpha\t1\tfrontend/src/lib/keys.ts\n' \
        >"$root/tests/arch/provider_names.allow"
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]

    plant frontend/src/lib/keys.ts "$(printf "const LABELED = ['alpha'] as const;\n// alpha again")"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"frontend/src/lib/keys.ts names alpha on 2 line(s) and its entry allows 1: the list only shrinks"* ]]
}

@test "a test is held like any other file" {
    # The renderer names no source, and neither do the cases that
    # describe it: a unit test, a spec, a helper beside the tests and
    # a backend file that borrows the suffix are all caught.
    root=$(planted_repo)
    plant frontend/src/lib/keys.test.ts '// a key under alpha'
    plant frontend/src/lib/api.spec.ts '// beta answers'
    plant frontend/src/test/fake.ts '// rows under alpha'
    plant backend/src/commands/odd.test.ts '// beta'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"frontend/src/lib/keys.test.ts names alpha on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"frontend/src/lib/api.spec.ts names beta on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"frontend/src/test/fake.ts names alpha on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"backend/src/commands/odd.test.ts names beta on 1 line(s) and is not on the list"* ]]
}

@test "a file under the frontend's tests is held too" {
    root=$(planted_repo)
    plant frontend/tests/acceptance/home.test.ts "$(printf '// rows under alpha
// and Beta')"
    plant frontend/tests/answers.ts '// beta answers'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"frontend/tests/acceptance/home.test.ts names alpha on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"frontend/tests/acceptance/home.test.ts names beta on 1 line(s) and is not on the list"* ]]
    [[ "$output" == *"frontend/tests/answers.ts names beta on 1 line(s) and is not on the list"* ]]
}

@test "a frontend tests tree that is not there fails rather than passing about nothing" {
    root=$(planted_repo)
    rm -r "$root/frontend/tests"
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"arch/provider_names FAIL: frontend/tests is missing or cannot be reached"* ]]
}

@test "a source added to the listing is held without a change to the check" {
    root=$(planted_repo)
    printf 'gamma\tlength\tchecked\ta\tb\t2026-12-06\n' >>"$root/backend/src/sources/trusts.tsv"
    plant backend/src/sources/gamma/mod.rs '// gamma declares itself'
    ARCH_REPO_ROOT="$root" run sh "$CHECK"
    [ "$status" -eq 0 ]

    plant backend/src/commands/kitsu.rs '// only gamma has this'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/kitsu.rs names gamma on 1 line(s) and is not on the list"* ]]
}

@test "a name out of place is reported against every place it may be" {
    root=$(planted_repo)
    plant backend/src/commands/kitsu.rs '// beta'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"a video source is named outside its own directory, the registry, the trust files, its site client and the trusts' re-measure example, or"* ]]
}

@test "every difference is reported in one run" {
    root=$(planted_repo)
    plant backend/src/commands/kitsu.rs '// beta'
    plant backend/src/commands/play.rs 'fn first() {}'
    plant frontend/src/lib/keys.ts '// alpha'
    ARCH_REPO_ROOT="$root" run ! sh "$CHECK"
    [[ "$output" == *"backend/src/commands/kitsu.rs names beta"* ]]
    [[ "$output" == *"backend/src/commands/play.rs no longer names alpha"* ]]
    [[ "$output" == *"frontend/src/lib/keys.ts names alpha"* ]]
}
