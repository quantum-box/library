# ADR-0012 · Repository scenarios

Proposed 2026-12-13. Applies to the Library API, primary client and MCP.
Baseline 818697698a. Before this change Library can evaluate a formula on
current records. It has no shared, reviewable plan based on frozen facts.

## Observable rules

* A repository can have multiple independent models. An immutable proposal
  contains a complete snapshot of one model, a base revision, actor, reason,
  effective date and server recording time. Approving it advances just that
  model by one version. Rejecting it leaves history intact. Opening a revision
  must never resolve its facts against today's records.
* A policy change (including creation) freezes named inputs, record evidence,
  calculations, checks and starting values. It needs explicit review and a
  reason. The starting values are a simulation, never an approved plan.
  Approving a policy does not assert that its starting values pass.
* A plan can only assign variables from the base. Sources, constants,
  expressions and checks come exclusively from the saved snapshot.
  The server recomputes, including on approval. A missing or erroneous
  calculation cannot count as a pass. A proposal can fail and still be
  discussed. Only passing plans become accepted plans.
* Inputs use exact decimal strings (28 digits, 12 fractional). For an
  inclusive maximum, minimum or exact equality, a check passes iff the
  actual value is known and respectively ≤, ≥ or = the threshold. Equal
  values pass all three. Individual integer inputs can require whole units.
  Scalar checks are conjunctive. Zero checks or unresolved inputs cannot
  authorize a plan.
* Approval requires a user with repository write access, a pending immutable
  proposal for that repository and model, a matching base version, and a
  representable next revision. Two competing approvals cannot both advance
  the same head. The approval records who decided, why, and when. An MCP
  caller may simulate and propose variable changes. It has no tool to
  alter policy or decide. Editing and reading private drafts are scoped to
  authorized repository editors even when a repository is public.
* An effective date and a recorded time answer different questions. For an
  as-of view select the greatest effective date on or before the requested
  date among accepted snapshots, breaking ties by version. Exact links use
  immutable IDs. A new plan must not predate its base. Changes to real
  records remain distinct from suggestions and accepted plans.

## Replaying a decision that was passed over

An editor can explore a rejected plan or one superseded by a different
winner of the same version slot. A separate append-only table stores named
alternatives under that proposal using a scoped origin, optional parent,
approved fork version, actor, timestamp and a full set of normalized variable
values with units. The server derives the model from the root and validates
the parent, fork order, variable domain and calculation against the approved
revision. An alternative can fail a constraint. It has no review or promotion
path. The ordinary history, as-of queries and approval kernel never read it.

At each comparison point both paths use that revision's frozen evidence,
constants, expressions and checks. The actual path follows adopted plans.
At policy changes, the client simulates the last adopted choices against
the new rules, identifying initial test values when no plan existed yet.
The alternative keeps its choices until the chosen path forks again.
Earlier points use the corresponding ancestor. Matching keys and units
carry over, other inputs use the checkpoint's defaults, and unmatched or
out-of-domain choices are marked when comparison is unavailable. The
client displays exact decimal differences and uses the existing authenticated
simulation endpoint. This is a conditional model evaluation. It makes no
claim about consequences outside the recorded rules or observed outcomes.

## Verification boundary and ledger

The production kernel in `verified_scenario` must prove both directions
of inclusive comparisons and of the decision to assign the next version.
The decision ranges over every check in a non-empty slice. A policy is
distinguished from a plan by the persisted proposal kind, assigned by the
server, never by a flag on the review request. The verifier must reject
a false postcondition and broken variants covering missing values, comparator
direction, vacuity, ignored failures, stale heads, closed proposals, non-user
reviewers and the policy exception. Run
`python3 scripts/verus/verify.py --all --self-test --mutations`.

The proof assumes correct decoding, exact scaling to integers, authenticated
identity, authorization, correct mapping of proposal kinds and a consistent
locked head. It does not establish those assumptions, the meaning of
human-entered data, the arithmetic of the formula interpreter, database
isolation or UI behavior. Exercise these with adapter, boundary, integration
and client tests. In particular race two commits from one base, reject
cross-repository reads, and replay a plan after source changes. The
acceptance example is a 60,000,000 yen April–March hiring budget, 12 hires
at 500,000 per month. The four costs are 72m, 60m, 60m and 60m.
Only the last two plans meet both targets. Requiring eight people in April
leaves the last plan.

## Verification record · 2026-12-13

Verified the clean implementation commit
`d4b482b5abc34e1694e780e9a09173f11fc2a214` locally.
The production source `packages/verified_scenario/src/lib.rs` had SHA-256
`b9b87372aa7ad06579cfac80cccd1cabf36882ee1bfcffb3607e84b4a3a46338`.
Verus 0.2026.11.02.8bf68ee with Z3 4.16.0 checked the whole crate.
It reported 7 verified and 0 errors. Proving the two implications matters
here because always refusing a plan would also prevent bad approvals.

| Claim | Production call site | Independent checks |
| --- | --- | --- |
| Each comparison includes equality and requires a known value. A passing plan requires a nonempty set of passing checks. | `engine::evaluate` calls `satisfied` and `passes`. Calculation errors add a missing value to the checks. | Exact decimal boundaries, invalid graphs, pinned sources and the four hiring plans. |
| Approval advances the current version exactly once under the stated preconditions. Only a policy or record collection may advance without passing checks. | `POST /v1beta/repos/{org}/{repo}/scenarios/review` calls `Store::review`. It reruns `Snapshot::recheck` before taking locks and calls `next_version` on the locked head and decision. | MySQL 8.4 admitted one of two concurrent approvals. The same test exercised cross-repository reads, repeated review, rejection, historical cutoffs and stale bases. |
| MCP can read, simulate and submit plans. It cannot change a policy or decide a proposal. | `handler/mcp/scenarios.rs` restricts proposals to variable changes. REST performs separate caller and repository checks. | MCP adapter tests and a REST/MCP round trip against a freshly migrated MySQL database. This boundary is tested outside the proof. |

The false postcondition and all 14 changes to executable statements were
rejected. The cases in `scripts/verus/scenario_mutations.py` cover missing
values, all three comparisons, empty or skipped checks, a stale base,
repeat and automated approval, overflow, missing initial policy, bypassing
plan checks, blocking policy creation and failing to advance the version.

Run `mise run verus` or the command below on the checkout being tested.
The `rust-verus` job uses the workflow SHA on pull requests and pushes to
main. The generated `target/verus/scenario.json` records the commit, working
tree status, solver, toolchain and source digests, reports and mutations.
The eleven file digests identify the integration context. The proof covers
only the Rust decision kernel under the assumptions above.

```sh
python3 scripts/verus/verify.py --all --self-test --mutations --expected-commit "$(git rev-parse HEAD)"
```
