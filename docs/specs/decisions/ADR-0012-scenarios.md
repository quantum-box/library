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
