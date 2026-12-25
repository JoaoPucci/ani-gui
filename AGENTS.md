# AGENTS.md

Operational contract for any AI agent (Claude Code, Codex, others) working in this repository.

## 1. Project map

`ani-gui` is a desktop app: an Electron shell (`electron/`) hosts a SvelteKit static SPA (`frontend/`) and launches a Rust sidecar (`backend/`) that resolves streams natively. The app's logic belongs in the Rust backend by default, and its rendering in the renderer's own stack; "Choosing between options" in §14 says what each covers.

The project began as a fork of [`pystardust/ani-cli`](https://github.com/pystardust/ani-cli) that drove the vendored shell scraper as a subprocess. Nothing of that remains in the tree: resolution went native, the packages stopped carrying the script, and the repository stopped vendoring it. `backend/src/legacy_script.rs` exists only to delete the copy earlier versions maintained in the user's cache, and pulling from upstream ended with the vendoring.

Read first:

- `docs/architecture.md` — components, data flow, why a local desktop app exists at all
- `docs/testing.md` — test pyramid and how to run each layer
- `docs/development.md` — dev environment, build, debug
- `docs/i18n.md` — the copy rules every user-visible string follows, in every locale, and adding a locale
- `docs/title-resolution.md` — the cross-API bridge (Kitsu ↔ the streaming provider ↔ MAL ↔ aniskip / AniList) and how disambiguation by episode count works
- `docs/proposals/` — plans for features nobody is building yet

A proposal exists so that a plan made well before it is built is remembered until it is actually built. It lives in `docs/proposals/` only until its feature ships. The change that ships the feature moves what is still true of it and still useful — the design rationale, the privacy reasoning, the constraints the feature works under — into `docs/architecture.md`, or into the document that covers that area, and deletes the proposal. A proposal that covers several features loses each part as that part ships, and the change that ships the last part deletes the file. A proposal written for a feature that is already being built does not land on its own; the build's pull requests carry the final docs. So a file in `docs/proposals/` always describes something the app does not do yet, and a shipped feature is described in one place.

## 2. Test discipline (non-negotiable, TDD)

Every change starts red:

1. Write or modify a test first. Commit it failing, with subject prefix `test(red): …`.
2. Make it pass with the minimum code. Commit with prefix `feat(green): …` or `fix(green): …`.
3. Refactor only after green. Commit with prefix `refactor: …` and prove tests still pass.

A PR with a `feat`/`fix` commit lacking a paired `test(red)` predecessor will be rejected. `git log --format='%s' master..<branch-head> | grep '^test(red): '` reconstructs the spec.

The contract binds this repository's own commits. History still carries sync merges from the vendoring era, whose upstream `feat` commits arrived with no red of ours preceding them; whether a commit is upstream's is a provenance question with a mechanical answer — it is reachable from a sync merge's second parent (`git merge-base --is-ancestor <sha> <merge>^2`). No new sync will be made.

**Verify that ordering against the branch, never against a squash preview.** GitHub synthesizes a preview object for every PR: master's head as its sole parent, carrying the entire PR diff. Read as history it always looks like tests and production code landed in one commit, so it manufactures this exact violation for branches that are correctly ordered. Before filing (or accepting) a missing-`test(red)` finding:

```sh
git merge-base --is-ancestor <cited-sha> <branch-head>  # fails → not branch history; you are describing the preview
git log --format='%h %p %s' master..<branch-head>       # the real pairing: each green's parent is its red
git log --format='%s' master..<branch-head> | grep '^test(red): '   # the branch's red SUBJECTS, if any
git merge-base --is-ancestor <test> <fix>               # FAILS → the red does not precede its green
```

Test reachability, not existence. `git cat-file -t` reports only an object's type, so once tooling has fetched the preview it answers `commit` for the preview exactly as it does for a real commit — the two are indistinguishable by that check, and a reviewer who accepts the preview sha reproduces the very false result this procedure exists to prevent. `--is-ancestor` is the check that separates them: it fails for an object that isn't in the branch's history and errors for one that isn't present at all, and both answers mean the same thing here.

A finding is actionable on either path:

- **Red does not precede its green** — the cited objects are reachable from `<branch-head>` and `--is-ancestor <test> <fix>` fails. Assert the invariant directly rather than testing for its negation: `--is-ancestor <fix> <test>` catches only a red committed *after* its green, and says nothing when the two landed on separate branches later merged together. Both are then reachable from the head, neither is an ancestor of the other, and a red-subject search still finds a test — so an unpaired green passes every check. Asking whether the red is an ancestor of the green covers the later-red case and the incomparable case with one question.
- **No red at all** — the subject listing over `master..<branch-head>` shows the branch has no `test(red)` commit covering the behavior the `feat`/`fix` introduced. Filter formatted subjects, not `--grep`: `--grep` matches the whole log message, so `^test(red)` also hits a *body* line and a branch with no red subject can look as though it has one whenever another commit quotes such a line. There is no `<test>` sha to compare in this case, and none is required.

Both outcomes are real. A green-before-red defect has been confirmed this way; so have repeated preview artifacts citing ids absent from the branch. What is never sufficient on its own is a claim about an object that is not reachable from the branch head.

Per layer:

- Shell with a **subject under test** requires bats-core coverage — today that is the arch harness under `tests/bash/arch/`, which drives the checks in `tests/arch/` through their cases. The question is not how much logic a file contains but whether something else is being exercised: a file that builds fixtures, drives a subject through cases and compares results needs a runner that names the failing case, and hand-rolling that is how you end up with an assertion harness nobody reviews. A file that inspects this repository and reports the invariant it found broken is not in that position however many checks it performs — its output *is* the report, and `tests/arch/run-all.sh` already names which check failed. The existing architectural checks stay standalone on that basis.
- Rust changes require `cargo test`, plus a `proptest` if the function under change is pure.
- Picker changes (`backend/src/commands/play_native*`) answer to two checks under `tests/picker-oracle/`: every recorded pool picks as the golden records, and the picker agrees with the model of `docs/title-resolution.md`. A reported mispick becomes a recorded fixture under `tests/fixtures/hianime/picker/` — a `MANIFEST.json` entry and an expectation in the fixture test's table — in the PR that fixes it. The golden and the allowlist change only in the PR that changes the picker, with the reason in the commit body; the model follows the docs and is never bent to the code. `tests/picker-oracle/README.md` has the commands.
- Frontend changes require a `vitest` test (component or store) and an acceptance test if a user-visible flow changes.

Architectural invariants in `tests/arch/` are load-bearing. Do not weaken them — extend them.

**How an architectural check may establish its invariant.** Reading
source is allowed — `shellcheck` runs over this repository and is the
right shape of tool. What is not allowed is inferring behaviour from
source with ad-hoc pattern matching. A check may:

- **run its subject** and assert on what it does, or
- **assert a syntactic constraint** — something a `grep` either finds
  or does not, such as a marker at column zero or exactly one mention
  of a declared path per file, or
- **use a real parser**, meaning an existing tool with a grammar, not
  one assembled here.

It may not decide, from regular expressions, what a piece of source
*means*: which `$NAME` is a read from the environment, which
assignment owns it, which text is code at all. Those questions need a
shell parser, and the attempt to build one out of `grep` and `awk`
cost this repository ten review rounds — comments, then quoting, then
heredocs, then heredoc delimiters, then several heredocs per command,
then line continuations, then command-scoped assignment prefixes —
seven of them defects introduced by the fix before. Every one of the
findings was correct, and every fix revealed the next rule of the
grammar.

The distinction is empirical, not aesthetic. On that same branch the
constraint-shaped rules each closed their category permanently and
generated no further findings; the interpretation-shaped ones did not
terminate.

Where the property is behavioural and cheap to exercise, run the
subject. `tests/bash/arch/invocation.bats` establishes that no stray
environment can redirect a check by running each one twice — once
clean, once under a hostile environment — and comparing output and
exit status. It replaced an audit that tried to find the same thing by
reading variable names.

And a check that is deliberately incomplete has to say so. The failure
worth avoiding is not a gap; it is a green run that implies more than
the check knows.

Never modify a test to make production code pass. Modify production code, or change the test in its own `test(red)` commit with a written justification in the body.

The full pyramid (unit → acceptance → e2e → property → architectural invariants → mutation) lives in `docs/testing.md`.

**The CRAP ceilings (`crap.max_le`, `crap.p95_le`, `crap.high_risk_le` in `coverage-baseline.json`) are firm.** A PR that would push a file's CRAP above `max_le`, or push the count of high-risk files above `high_risk_le`, must refactor — split the file, extract helpers, cover more code — rather than raise the ceiling. The historical pattern of bumping the ceiling on every feature was lenient by accident; bringing code under a fixed bar is the actual quality signal.

**The coverage floors (`rust.*`, `frontend.*`, `bash.*`) are also firm — tighten-only.** `node tools/check-coverage-baseline.mjs --update` now refuses to lower a floor below the recorded baseline, even if the current measurement would drop it. A PR that removes coverage must restore it (delete-with-tests, port the assertions to a new layer), not paper over the regression by re-baselining. Use `--update` when tests were deliberately added or scope grew and the floor should genuinely rise; never as a workaround for new code that skipped testing.

**Svelte component logic must be testable.** The M3 design + UX detour shipped several pieces of behaviour inside `.svelte` files (BackButton depth tracking, topbar dropdown state machine, detail-page URL `$effect`s, hero rotation). Mounting Svelte 5 components against SvelteKit's runtime in vitest is brittle, so the rule is: **when you find yourself writing more than a couple of lines of imperative code inside a `<script>`, extract it into a sibling `.ts` module under `$lib` and unit-test the module.** The component becomes a thin adapter that pulls inputs from the Svelte runtime and hands them to the pure function. This keeps rendering code, as §14's "Choosing between options" defines it, testable; logic in that subsection's sense belongs in the backend by default, not in this module. `$lib/history/nav-depth.ts` is the canonical example — the layout's `afterNavigate` hook is glue around a tested function: it passes the event, `page.state` and the browser's index for the entry in, and writes back the stamp it gets.

Known test debt (extract + unit-test next time you touch them):

- Topbar live-results dropdown state machine in `+layout.svelte` (↑/↓ navigation, blur-dismiss timing, recent-search persistence). The debounced live search itself is `$lib/topbar/live-search`.

## 3. Provenance

The repository no longer vendors the `ani-cli` script, and there is nothing to sync. What this section used to govern — byte-for-byte formatting parity with upstream, carried fork patches marked in-file, merge-based sync PRs — governed the vendored copy, and retired with it. The history keeps the sync merges of that era; §2 describes how their commits read against the TDD contract. The project's remaining relationship to upstream is its origin and its license.

## 4. Layer boundaries

Mechanical rules, enforced by `tests/arch/no_reacquired_script.sh`, `tests/arch/i18n.sh`, `tests/arch/provider_names.sh`, `tests/arch/source_trusts.sh` and `tests/arch/rollout_switch.sh` where a grep can carry them:

- Nothing depends on the retired `ani-cli` script, and nothing may start to. Re-vendoring the file itself is loud, but reacquisition has silent routes — a manifest staging a fetched copy, a workflow installing one onto a runner — and those are what the check greps for. The one path that mentions the script by name is the boot sweep that removes the copy earlier versions kept in the user's cache.
- The frontend never fetches an upstream URL directly. All stream traffic flows through the local proxy at `http://127.0.0.1:<port>/s/<token>/...`.
- SQLite holds metadata only. Image bytes live on the filesystem under `$XDG_CACHE_HOME/ani-gui/images/`.
- The backend never returns localized strings. It returns stable error keys (`error.search.no_results`); the frontend resolves them via Paraglide.
- In the backend's code (every file under `backend/src`, `backend/examples` and `backend/tests`, and under `backend/benches` and in `backend/build.rs` once there are any), a video source is named only where it lives: its own directory under `backend/src/sources/`, the registry, the trust files, the client that reads its site, and the example that re-measures the trusts (`backend/examples/measure_trusts/`). Everything else there is handed what it needs by its caller, and under `frontend/src` and `frontend/tests` no file names one. The code in those trees that predates the rule is counted, file by file, in `tests/arch/provider_names.allow`, and `tests/arch/provider_names.sh` holds each count exactly: one more line fails, and one fewer fails until the entry comes down. The list only shrinks, and that half is review's. The check reads one tree and cannot see the one before it, so an entry added or a count raised shows only in the list's diff. Nor can a grep tell shared code that is shaped for one source without naming it. Nothing outside those trees is held: the end-to-end tests and fixtures under `tests/`, the tools, the Electron shell, the workflows, and the docs, where a source's name belongs.
- No source reaches into another source's module. Two sources meet only in their caller, which is also what stops one from taking another's declared trusts whole. `tests/arch/provider_names.sh` refuses the plain ways of writing that path under a source's directory. An alias or a grouped import carries it past a fixed string, and the check's header says so.
- The offer names no source and nothing of the scraper. It asks sources through the contract and the registry, reads the flags for its mode, and reads a show through the catalogue's own code (`backend/src/foundation/`). The offer is `backend/src/offer/` (and `backend/src/offer.rs` with `offer_*.rs` files beside it, should it ever be written that way). `tests/arch/provider_names.sh` holds that the scraper's path is not written there, in code or in a comment, with no entry of the list allowed for it; in a tree with no offer it says, on a run that gets as far as this rule, that the rule has no subject. Something of the scraper's that another module re-exports gets past a fixed string. That the offer imports nothing else of the resolver's is review's.
- The video sources' rollout switch is read in one place. `backend/src/offer/mode.rs` declares the flag `video_sources` and holds the one function that turns it into the mode a request runs in; an entry point asks that function and branches on the mode it is handed, and never tests the flag itself, so two places cannot disagree about which way a request runs. `tests/arch/rollout_switch.sh` holds that under `backend/src` the flag's constant is written only in that file and the `mode_*.rs` files beside it, in the list of declared flags (`flags/mod.rs`) and in the flag matrix (`flags/matrix.rs`), and that the flag's name appears in no other file there but a test. It reads fixed strings: an alias, a re-export under another name, or a name assembled at run time gets past it, nothing outside `backend/src` is held, and it cannot tell whether an entry point asks for its mode at all. The check's header says so.
- A trust is written out in full and listed once. For each check that can run on a source's files, the source declares whether it is checked or trusted and on what measurement. There is no default and no struct-update shorthand, so nobody is trusted by omission. Every declared trust is a line of `backend/src/sources/trusts.tsv`, which a test holds to the declarations byte for byte. `tests/arch/source_trusts.sh` holds the table in `docs/sources.md` to that file, refuses a source's check listed twice, and refuses a trust written anywhere but a source's `trusts.rs`, the file that defines the types, or a test. It reads fixed strings, so a trust built through an alias, or as `Self {` inside an `impl` of the types, gets past it. What does not depend on it is the listing.

## 5. Rust conventions (`backend/`)

- Errors: `thiserror`-based `AniError` enum at the library boundary. `anyhow` allowed only inside command bodies.
- Subprocess: `tokio::process::Command` with `kill_on_drop(true)`, `TERM=dumb`, `NO_COLOR=1`.
- HTTP: `axum` for serving, `reqwest` (rustls) for outbound. Two clients: `meta_http` for Kitsu/AniList, `proxy_http` for stream upstream.
- Logging: `tracing` + `tracing-subscriber`. No `println!` in production code.
- Forbidden: `sqlx` (overkill for local SQLite), `actix-web`, `openssl-sys`, `*` version ranges in `Cargo.toml`.

## 6. Frontend conventions (`frontend/`)

- Every user-visible string goes through Paraglide. The `no-hardcoded-strings` ESLint rule enforces this by heuristic, in `.svelte`, `.svelte.ts` and `.svelte.js` files anywhere under `frontend/` and in `.ts` modules under `frontend/src/` other than `*.test.ts` and `*.spec.ts`. It flags template text, string and template literals that read as copy (in script or inside a template expression), and the literal value of each user-facing attribute it lists (`aria-label`, `title`, `placeholder`, `alt` and a few more). Other attributes, `data-testid` and the rest of `aria-*` among them, are not read. There is no dev-only exemption: a flagged string that is not copy takes an `i18n-ignore` comment. The rule's header (`frontend/tools/eslint-rules/no-hardcoded-strings.js`) lists what it misses.
- Every user-visible string, in every locale, follows the copy rules in `docs/i18n.md` ("Writing the copy"): short sentences, no semicolons joining them, no em-dash asides, native phrasing per locale, one phrase per term.
- Use logical CSS properties (`margin-inline-start`, not `margin-left`) so adding RTL locales later is translation-only.
- No DOM-snapshot tests. Assert behavior: rendered text via `i18n.m`, role queries, user events.
- hls.js is used as a singleton inside the player page (`routes/play/[id]/+page.svelte`); no `new Hls()` outside it.

## 7. Design direction guard rails

UI is top priority for this project; defaults to Netflix-style polish. Avoid:

- Generic Tailwind/shadcn dark mode
- Glassmorphism without purpose
- Neon-purple gradients
- AI-styled abstract blob backgrounds
- Auto-rotating carousels (carousels respond to user scroll, not timers)
- Inter-everywhere typography

Embrace:

- Dynamic per-anime theming using AniList's `coverImage.color` for accents on detail/watch pages
- Editorial typography pairing (display face + body face) — pick concretely at the start of M3
- Motion as structure, not decoration: elastic-eased carousels, parallax cards, shared-element page transitions, theater-dim into playback
- Subtle anime motifs: oversized tabular numerals for episode counts, manga-page-inspired dividers used sparingly. No literal sakura or holographic katakana banners.
- Player chrome that auto-hides cleanly (Apple TV+ feel, not VLC)

## 8. `frontend-design` skill usage

When invoking the Anthropic `frontend-design:frontend-design` skill for component generation:

- Always pass design-direction constraints (§7) in the prompt verbatim
- Always run a sub-agent reviewer pass against the output before merging
- Never accept generated code as-is — the skill has produced repetitive AI-styled output before

## 9. UI is top priority

Once a milestone affects the UI surface, treat the work as v1-quality, not as a quick patch. Specifically: M4 ani-skip integration explicitly triggers a UI revisit, since the player overlay changes shape when intro-skip exists.

## 10. PR conventions

Set the assignee on every PR (`gh pr create --assignee @me`). Add a label from the repo's existing set (`bug`, `enhancement`, `documentation`, …) when one obviously fits the change; skip the label otherwise — don't invent new ones without asking.

A PR description is read by someone deciding whether to merge it and by someone testing it by hand, and both read it before the diff. So it opens with what that reader needs, in plain words and without function, field or module names: the behaviour as the user sees it today (for a bug, how to reproduce it in the app; for a feature, what is missing), what changes with the PR, and how to check it by hand — including anything the tests could not settle. Those steps are claims under §16: say which were run and which were not. Give each of these the weight the change calls for, not a fixed template: a one-line fix can say all of it in a short paragraph, and a change with no user-visible behaviour (tests, CI, refactors) says so in a sentence and describes what it changes for a contributor instead, naming the check or workflow where that is the plainest way to say it. The technical detail — the mechanism, the code it touches, the tests — follows, under plain headings, and only as much of it as a reviewer needs.

## 11. System-modifying actions require explicit approval

This rule holds in **all modes**, including auto mode. Pause and surface a request — never silently execute — for any action that:

- Requires `sudo` or any privilege escalation
- Modifies anything under `/etc`, `/usr`, `/opt`, `/var`, system services, or systemd units
- Modifies user-global state outside the repo: `~/.bashrc`, `~/.zshrc`, `~/.profile`, `~/.cargo/`, `~/.rustup/`, `~/.nvm/`, `~/.npm/`, `~/.local/bin/`, `~/.config/` (other than this app's own config), the user's `PATH`, `corepack enable`, `cargo install -g`, etc.
- Installs system packages (`apt`, `dnf`, `pacman`, `brew`, `pkg`, `snap`, `flatpak install`)
- Modifies firewall rules, network config, environment variables persisted to shell rc files
- Affects any file outside the repo working directory tree

Project-local writes inside the repo are always fine (the test toolchain installer at `tests/bash/helpers/install-bats.sh` writes only to `tests/bash/.bats-vendor/`, which is gitignored — that's project-local and proceeds).

When pausing for approval, explain what the action does, why it's needed, and what the alternative is if the user declines. Examples of safe alternatives: ship a Docker dev image rather than asking the user to install system packages; vendor a tool into the repo rather than `cargo install -g`; document the requirement in `docs/development.md` so the user installs it themselves.

### A safety check is not an obstacle

Some checks exist to stop harm rather than to judge code: the e2e
launch guard (`electron/lib/e2e-display.cjs`), which keeps test
windows off the screen of whoever runs the suite; the git hooks; the
architectural checks; the coverage and CRAP gates. Never get past one
by making it believe something untrue — setting `GITHUB_ACTIONS=true`
outside CI, unsetting the variables it reads so it cannot see what it
guards, pointing it at a stand-in — or by any route it was not
written to allow. That holds even when the run would have been
harmless: a check worked around once stops being a check, and nobody
reviewing the result can tell.

A check that blocks legitimate work is a finding. Stop, say what it
blocked and why the work needs it, and then either add an explicit,
documented mode to the check in its own reviewed change, or ask.

What a check allows is not getting past it. The launch guard has two
modes: locally, the suite runs through `tools/headless-wayland.sh`;
on GitHub's runners, under Xvfb. A local headless X11 run is neither:
it needs its own mode, added to the guard as above, before anything
uses it.

Skipping a check outright happens in these cases, and only these.
Each is either a rule written here or a skip someone with the
authority directed, never a route an agent picks for itself:

- A frontend `test(red):` commit excludes the hook checks §12 names
  (`frontend-test`, and `frontend-check` when the red names a module
  its green adds), and its body says so.
- Any other hook skip (`--no-verify`, `LEFTHOOK=0`,
  `LEFTHOOK_EXCLUDE`) needs the user's explicit direction, as §12
  says.

## 12. Git hygiene

- **Stage files individually, by full path.** Never use `git add .`, `git add -A`, `git add -u`, or directory-level adds like `git add docs/`. Each file goes into the index by name. This forces an intentional review of every file in every commit and prevents accidental inclusion of secrets, scratch files, or unrelated edits.
- **Commit subjects use the conventional prefix matching the change kind**: `test(red): …`, `test: …` (test maintenance whose subject already ships — added coverage, ported assertions, harness repair — so there is no failing state to commit), `feat(green): …`, `fix(green): …`, `refactor: …`, `chore: …`, `docs: …`, `chore(deps): …`, `chore(ci): …`. Anything that introduces a `feat` or `fix` must have a paired predecessor `test(red): …` commit (see §2).
- **No `git push --force` to `master`.** If a force-push is genuinely needed (e.g. accidentally committed credentials), pause and confirm with the user before doing it.
- **Never `--no-verify` past hooks** unless the user explicitly directs it. If a pre-commit hook fails, fix the underlying issue. The one standing exception to fixing it is a frontend `test(red):` commit: the pre-commit `frontend-test` check runs the suite, and a red fails it by construction, so the red is committed with that check excluded — `LEFTHOOK_EXCLUDE=frontend-test`, and `frontend-test,frontend-check` when the red names a module its green adds and so does not type-check either. `frontend-lint` still runs, and the commit body says which checks were excluded and why. Nothing else is excluded, and a green runs the full hook.

## 13. Release & versioning

- **No post-tag pre-bump.** Do not bump the version after cutting a release. `master` stays at the **last shipped version**; the bump happens **inside the release PR** itself, so `master` never runs ahead of what's published.
- **The four version files move in lockstep** in that release PR: `backend/Cargo.toml`, `backend/Cargo.lock` (`cargo update -p ani-gui`), `frontend/package.json`, `electron/package.json`.
- **Hotfixes branch off `master`.** Because `master == last shipped`, a patch branches straight off it — apply the fix, bump the patch version in the same PR, merge, tag from `master`. No release branch, no version gap to bridge. (Lesson from the v0.9.1 Wayland-crash hotfix: a prior post-tag pre-bump had stranded `master` ahead of the released line, forcing an awkward version downgrade-merge that regressed `master`.)
- **Milestones are decoupled from the version file.** After a tag, create the next-minor GitHub milestone for tracking and assign new PRs to it explicitly — do **not** infer the milestone from the in-tree version.
- **Releases publish as pre-releases** (`gh release create --prerelease`); pre-1.0, none are promoted to "Latest".
- **Stale trust evidence blocks a release**, hotfixes included: a `trusted` line of `backend/src/sources/trusts.tsv` measured more than three calendar months ago fails the release PR's `release gate (trust evidence)` check and the Packages run on the tag. A release built on a host runs the gate by hand first, from the repository root of the release commit on Linux: `sh tools/trust-evidence-gate.sh backend/src/sources/trusts.tsv "$(date -u -d '+9 hours' +%F)"` (`docs/sources.md`, "Stale evidence blocks a release").

### A flagged feature ships switched off

The remote flags file (`flags.json` on the `flags` branch, read by `backend/src/flags/`) is checked against the minisign signature published beside it, under the public keys the build trusts (`backend/src/flags/signature.rs`). **Flags are default OFF, and any read failure means OFF.** A flag's built-in default is off, and no file, a broken one, a value its declaration does not allow and a flag the file does not mention all leave it off (`backend/src/flags/decl.rs`). The renderer reads a flag through `flagOn` (`frontend/src/lib/flags.ts`), which is on only for exactly `true`. A flag is declared as a rollout (`FlagKind::Rollout`, the only kind). **A verified file may turn a flagged feature on; an unverified one only moves it toward off:** every `true` it sends is dropped, and its `false` values count. The rules for a flagged feature follow from that:

- **A flagged feature ships with its flag off.** In the release that introduces the feature, its flag is a rollout, which is off until a verified file turns it on.
- **A signed file may switch it on; removing the flag ends it either way.** A verified file may turn a flagged feature on for every install, and any file may turn it off again. About four released versions after the one that introduced the feature, a release ends its flag, shipped like any other change, in one of two ways: kept on, the release removes the flag and keeps the code it gated; kept off, the release removes the flag and the feature's code with it. That grace period is a policy that review holds; nothing in the code counts releases.
- **Both states are tested.** While the feature ships off, its tests cover it off and on. That is a review rule; nothing checks it unless the feature is declared as a flag. A declared flag is held by the flag matrix (`backend/src/flags/matrix.rs`) to a case for every value it allows.

**Whether a feature gets a flag is the maintainer's decision.** A feature without one ships as any other change does, and needs no exception from anything here. An agent that thinks a feature should be behind a flag asks (§14, **Ask**) and does not add one on its own judgement.

The launch splash, including its progress rail and stall line (`electron/lib/splash.cjs`, `electron/lib/splash-progress.cjs`, `electron/splash/`), is part of the flags mechanism and is not behind a flag. It is what is on screen while the backend starts and the launch's flags are decided, so gating it would put the flags mechanism behind a feature flag of its own.

## 14. Scope is negotiable, delivery is not

Never drop a piece of work on the grounds that it is too large. "Too
much for this change" is a statement about where the work goes, not
about whether it happens.

When a reviewer raises something valid, or you find something valid
mid-task, exactly one of these is an acceptable outcome:

- **Do it here.** The default. Estimate the work before declining it —
  an estimate made in order to justify not doing something tends to
  come out high.
- **Do it in its own PR.** Yours to choose, as long as you open that
  PR now. Land it, then update the original, and say on the thread
  which PR carries it.
- **Add an entry to the deferred-work log — only when the maintainer
  has chosen it.** A deferral is never yours to pick: **Ask**, below,
  with do it here, its own PR now, or defer as the options and your
  recommendation. That covers everything that defers: a new entry, an
  existing one extended or reworded so it defers more, and a note such
  as "later", "not covered", "left open" or "out of scope" in a PR
  body, a commit or a doc that leaves known work undone with no PR
  opened now to carry it. Keeping an entry true is not a deferral: when
  a change makes part of one false, correct it in that change, or
  remove it when the work lands, and say so in the PR body. An entry
  is false only when something it states no longer holds, or never
  did; a view that the work is not worth doing never makes it false.
  An entry that is wholly false is removed as its correction. Removing
  an entry, or part of one, for any other reason, such as work that
  still holds but that you think is not worth doing, is the
  maintainer's choice, however you came to it: put it to them as a
  choice to drop it. Where only part of an entry is false, correct
  that part; the rest stays unless the maintainer chooses to drop it.

  Once the maintainer has chosen it, link the entry wherever the work
  was deferred. An unwritten deferral is a dropped one, and a deferral
  written only where you happen to be standing is the same thing: the
  internal planning directory is ignored by git, so an entry there
  leaves with your checkout and a thread citing it points at a file
  nobody else has. Issues are disabled on this repository, so they are
  not an option either. Keep the internal queue if it helps you — the
  durable record, the one you cite, is the tracked log.

  Write enough to pick the work back up later and no more: what it is,
  why it waited, and anything genuinely surprising about it. The log is
  a set of reminders, not a specification. It does not want a file
  list, acceptance criteria, or a plan — whoever takes the work scopes
  it against the code at the time, which is the only scoping worth
  trusting.

  Reviewing an entry follows from that. An entry that says something
  false is a defect: it would send a reader to rebuild what already
  works, or let them believe the job is done when it is not. An entry
  that leaves things out is not a defect, and asking for the omission
  to be added is how a reminder turns into a specification. If a `grep`
  would surface it, leave it out.

  Any path declared below is checked for being readable from a fresh
  clone, by `tests/arch/deferral_record.sh`.

<!-- record-path: docs/deferred-work.md -->
- **Ask.** If the tradeoff is genuinely the maintainer's call, put the
  options to them. A deferral always is. Silence is not a way to ask.

What is never acceptable is the fifth outcome: replying that the fix
is out of scope or too costly and leaving nothing behind. That reads
as a considered engineering judgement while being, in effect, a
refusal — and the work is lost, because nothing records it.

A note in the PR's own description or commit message is the same
failure in a quieter form. "Not covered", "left open", "not done
here" or "predates this change", written beside a defect the change
knows about — one it introduced, uncovered, or was told of in
review — records the gap where it will be read once, as context,
and then merged past. That defect leaves the change by one of the
four outcomes above, and the note links whichever carries it: the
PR, the deferred-work entry the maintainer chose, or the question put
to them, which the change then waits on. A reviewer reading such a
note with no link beside it treats it as a finding, not as a
disclosure that settles it. Saying which checks were not run, as §10
asks, or describing behaviour that is intended, is not such a note.

The same rule applies to your own estimates. Before invoking cost,
check the cheap path actually is closed: existing conventions in the
package, a helper already extracted, a test glob that already covers
the directory. More than once the "large refactor" turned out to be
one new file next to two just like it.

An entry already in the log is considered only when it bears on the
change directly: tackling it would unblock the change, or without it
the change would have to be built differently or around it, with a
workaround the entry's fix would remove. Then check the entry is still
true and still worth doing, and prefer tackling it within the change —
that is **Do it here**, and the change removes the entry it lands. If
tackling it is genuinely large or risky, put the options to the
maintainer, as **Ask** describes. An entry you think is not worth
doing is also the maintainer's to drop, as above. An entry that merely
sits in the same area is not a reason to raise it, so do not scan the
log by area or by keyword for work to add. An entry the change makes
false is still corrected in that change, as above. An entry is a
reminder, never a constraint the design has to respect.

### Choosing between options

The rules under this heading are defaults that serve quality, security
and good sense, not ends in themselves. Any of them can be questioned
with a reason. When following one would cost one of those, say so and
put it to the maintainer before acting. The rule holds until the
maintainer agrees.

When a change can be made more than one way, rank the options on
correctness, safety, maintainability and the user's experience,
weighed together rather than in a fixed order.

"Faster to write" is not an argument on its own. Development effort
counts only when it would become a real blocker for the schedule.
Compile time and binary size are different: they are real costs, and
may be weighed against the rest.

The ranking is how a recommendation is made, not a licence to decide
alone. When the choice is the maintainer's — anything users see,
scope (deferring work always is), anything new to the stack, or a
real trade-off between these criteria — put the options to them, as
**Ask** above describes, with the ranking as the recommendation.

The stack is a Rust backend and a SvelteKit frontend in an Electron
shell, plus the tools the app already uses: the binaries its packages
bundle, listed in the `DEPS` of `electron/scripts/fetch-linux-deps.mjs`
and `fetch-windows-deps.mjs`, the external programs it runs, listed
under External processes in `docs/architecture.md`, and the libraries
its manifests already declare. Anything new to it is the
maintainer's decision: another language, a library or binary in any
language, a new runtime, toolchain or build step, or a piece of logic
placed outside the Rust backend against the default below. It is put
to them before it is built, with the investigation and the ranking as
the recommendation, and never appears first in a pull request.

Where the code a change adds lives, and so its language, is one of
these choices. Logic — the app's decisions about its data and the
rules it follows whatever the screen shows: matching, naming,
grouping, ranking and validating its data, and its maths — belongs in
the Rust backend by default. New logic is not written in another
language because the code it touches is there; "it was already written
that way" is not a reason for where new logic goes. A different choice
needs a reason specific to that logic, naming what Rust would cost
there by the criteria above, and it is the maintainer's, put to them
as the stack paragraph describes.

The default is Rust because this repository is developed mostly by AI
agents. A compiler that checks types, ownership and exhaustive
matches turns their mistakes into build failures rather than defects
a user meets at runtime.

Rendering — the code that draws and drives the interface, and state
that exists only on screen — is written in the renderer's own stack
and needs no language reason. A decision that would come out the same
with nothing on screen is logic; one that exists only because of what
is on screen is rendering. Text shown to the user is resolved as §4
describes. Rendering is not put in Rust to satisfy this rule, whether
behind a request to the backend or compiled to WebAssembly.

The split is the default, not a sorting machine every piece has to
fit. A piece the test above does not settle — part of it would stand
with nothing on screen and part would not, or it is a protocol
carried across both sides — is decided for that piece by the criteria
above. Where any of its logic would land outside the Rust backend,
the choice and its reason go to the maintainer before it is built, as
the stack paragraph describes, and the pull request repeats them.
Showing a decision on screen does not make it such a piece. A
well-reasoned exception, agreed with the maintainer, is the rule
working, not breaking.

Code doing a job the backend cannot do — starting it, building or
packaging the app, checking it — is written where that job runs, in
the language already used there; another is new to the stack. Tests
are written for their subject's layer, as §2 requires. Configuration
is not logic in this sense.

This decides where the logic a change adds goes. It does not ask for
existing code to be ported. A fix, making existing code do what it
already sets out to do, stays where that code is. When added logic
cannot stand apart from a rule that lives elsewhere, adding it there
and moving the rule are both options, and the choice is the
maintainer's: put both to them, as **Ask** describes.

## 15. Every change ships on every platform we package

The packaged platforms are **Linux** (AppImage and `.deb`) and
**Windows** (NSIS). A change is not finished when it works on the one
you happen to be running.

This binds hardest on anything the app needs at runtime that is not
Rust: a bundled binary, a spawned executable, a path convention, a
dependency probe. Those are where a platform gets left behind in
silence. Nothing fails to compile, no test goes red, and the platform
simply does the wrong thing on a machine nobody in the loop is using.
So a change of that kind answers the question for both platforms
inside the same change, or it does not land. "Linux stages one;
Windows is untouched" is not a state a merge may leave behind.

Where an invariant guards one platform, it guards both.
`tests/arch/linux_deps.sh` asserts that the Linux packages stage their
bundled binaries, and its own header says the Windows installer has
the same shape and that the check exists so a refactor cannot quietly
drop one side. For a long time it had no counterpart, and an invariant
written for two platforms while enforced on one is worse than no
invariant, because the green run reads as coverage of both. That is
how the transport gap reached a release.

`tests/arch/windows_deps.sh` is that counterpart now. Add a bundled
dependency to one fetcher and the other check goes red. Both are
static, though: they assert that a package is *configured* to carry
what it needs, not that a built installer does. CI builds the Windows
installer only for some changes — `.github/workflows/packages.yml`
builds it when a pull request changes how a package is built, and on a
run started by hand — and nothing in CI ever installs or runs it. On
every other change the configuration is the only thing under guard,
and even a build proves only that the dependencies fetched and the
package assembled — which is worth knowing before trusting a green run
about a platform nobody in CI is running.

When a platform genuinely cannot be served in the same change — a
deferral, so the maintainer's call under §14 — the obligation moves
rather than disappearing, and the half that matters is user-facing:

- A release announces itself to everyone, not to the platforms it
  carries assets for.
- From 0.18.0 the update notifier offers a release to an install only
  when the release carries a package for that install's platform,
  matched by file name (`Platform::carries` in
  `backend/src/meta/github.rs`). A newer release without one is
  passed over for the newest of the ten most recent releases that
  carries one, or, failing that, for the newest full release, if that
  release carries one. The file names are matched by their endings,
  listed in `backend/src/meta/release_assets.json`, and
  `electron/lib/release-asset-names.test.cjs` fails when the names
  electron-builder gives the packages stop ending that way. Should no
  release read carry a file any packaged platform recognises, the
  notifier takes the naming to have changed and offers what it offered
  before it read files: the newest release, or with pre-releases
  excluded, the latest full release. Installs on 0.17.0 or earlier compare versions
  and nothing else: they do not read a release's assets and have no
  concept of platform, so shipping a release with no asset for a
  platform still prompts those of that platform's users toward a page
  with nothing on it for them. Any change to which platforms a release
  serves, or to how their files are named, has to answer for that
  path.
- Say it in the release notes, and record the gap where the next
  person will find it.

This section exists because of a shipped failure. The provider
migration bundled the impersonating transport the new catalogue
requires into the Linux packages alone — `fetch-windows-deps.mjs`
stages fzf, aria2c and yt-dlp and no transport. A Windows build of it
installs and browses metadata normally, then fails every play and
every download, because the resolver falls back to a plain curl that
the provider answers with its interstitial. Separately, Windows
packaging stopped after v0.8.0 while the notifier went on telling
those installs that five later releases were available, none of which
they could install. Both were written down as deferred work and
neither was treated as blocking. That judgement is what this rule
removes.

## 16. The change is reviewed before the reviewer sees it

External review rounds are the scarcest resource this repository
spends. Most findings external review has produced here were
correct, and the rest were correct in substance while overstating
their reach; each round costs more than the self-review that would
have made most of them unnecessary — so a change earns its push, not
just its merge.

Before a pull request opens, and before every push to one, the full
diff gets an adversarial pass — by a second agent where one is
available — instructed to walk the change as its most literal
consumer rather than to skim it:

- **Claims are verified the way their audience consumes them.** A
  document that names a platform is executed on that platform; a
  snippet that names a shell is traced in that shell's dialect,
  carrying the working directory and environment from step to step;
  a comment or note that describes behavior is checked against the
  code that would have to produce it. A claim that cannot be
  grounded does not ship. The gate exists because a run of exactly
  such claims shipped: snippets said to run in `cmd.exe` that cmd
  parses as arguments, steps whose `cd` assumed a directory an
  earlier step had already left, a documented log file no sink ever
  wrote.

- **A finding closes its class, not its instance.** Whether the
  gate or an external reviewer finds it, one instance means the
  whole diff — and the files it touches — get swept for the class
  before the next push. Four consecutive review rounds, each
  finding the next instance of the class the previous fix had
  patched by the line, are the history behind this rule.

- **Cross-file consistency is part of the diff.** An entry added to
  a tracked log is read against the rest of that log; a release
  note against the docs it summarizes; both against the code. Two
  statements the same change leaves in contradiction are a finding
  even when each file reads fine alone. Deletion has the inbound
  half of the same duty: removing a heading, an entry, or a promise
  means sweeping the repository for what referenced it — and the
  sweep's patterns must tolerate line-wrapped prose, which hides a
  reference from a naive grep behind a line break.

The gate spends the cheap budget so the expensive one confirms
instead of discovers. It does not replace external review — it is
what makes external review affordable.

## 17. Pointers

- `docs/architecture.md` — public architecture
- `docs/testing.md` — test pyramid, fixture management, coverage targets
- `docs/development.md` — dev setup
- `docs/i18n.md` — copy rules and locale-addition guide
- `docs/proposals/` — plans for features not yet built, kept until they ship (§1)
