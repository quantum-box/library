import LibraryDomain.Transaction

namespace LibraryDomain.Transaction
open Sql

private theorem no_early_commit (p : Patch) :
    Op.phase .commit ∉ (program p).dropLast := by
  rw [program_order, ← List.append_assoc, ← List.append_assoc, List.dropLast_append_cons]
  have noCommit (e : Edit) : Op.phase .commit ∉ writes p.dual e := by
    cases p.dual <;> cases col : e.legacySlot <;> simp [writes, col]
  simp [List.mem_flatMap, noCommit]

private theorem unpublished (p : Patch) (base : Nat) (k : Key) (t : Tx) (ops : List Op)
    (h : Op.phase .commit ∉ ops) : (ops.foldl (step p base k) t).visible = t.visible := by
  induction ops generalizing t with
  | nil => rfl
  | cons op ops ih =>
    simp only [List.mem_cons, not_or] at h
    rw [List.foldl_cons, ih _ h.2]
    cases op with
    | phase s => cases s <;> simp_all [step] <;> split <;> rfl
    | _ => rfl

/-- An error after *any* number of steps before COMMIT leaves the public
store unchanged. This includes a failure between the two encodings of a Set
or Clear, or after every write during the final parent checks. -/
theorem rollback (db : Store) (p : Patch) (base n : Nat) :
    execute p base ((program p).dropLast.take n) db = db := by
  have noCommit : Op.phase .commit ∉ (program p).dropLast.take n :=
    fun h => no_early_commit p (List.mem_of_mem_take h)
  funext k
  cases h : db k <;> simp [execute, h, unpublished p base k _ _ noCommit]

def maxVersion : Nat := 2 ^ 64 - 1

def checkedIncrement (v : Nat) : Option Nat :=
  if v < maxVersion then some (v + 1) else none

def reserve (expected : Option Nat) (v : Nat) : Option Nat :=
  if v = 0 || expected.any (· != v) then none else checkedIncrement v

theorem reserve_iff (expected : Option Nat) (v next : Nat) :
    reserve expected v = some next ↔
      0 < v ∧ v < maxVersion ∧ (expected = none ∨ expected = some v) ∧ next = v + 1 := by
  cases expected <;> simp [reserve, checkedIncrement] <;> grind

/-- Independent of the caller's snapshot. lock_exactly characterizes every
candidate row, so only the entry at this key can be returned by the SELECT. -/
def readLocked (p : Patch) (db : Store) : Option Record :=
  (db p.key).filter fun r =>
    locksData Source.lockRow (keyArgs p.key) (dataRow p.key r.live.header none)

theorem read_current (p : Patch) (db : Store) : readLocked p db = db p.key := by
  cases h : db p.key <;> simp [readLocked, h, lock_exactly]

/-- None for stopAfter means all non-version checks and IO succeed.
Some n models failure after n pre-commit steps (at most the entire body).
The return version records the server's decision, not receipt of an ACK. -/
structure Attempt where
  patch : Patch
  stopAfter : Option Nat

def run (a : Attempt) (db : Store) : Store × Option Nat :=
  let p := a.patch
  match readLocked p db with
  | none => (db, none)
  | some old =>
    let v := old.live.header.version
    match reserve p.expected v, a.stopAfter with
    | none, _ => (db, none)
    | some _, some n => (execute p v ((program p).dropLast.take n) db, none)
    | some next, none => (execute p v (program p) db, some next)

/-- All complete and interrupted executions have an atomic specification.
No successful write uses an old version supplied by the client as its base. -/
theorem atomic (a : Attempt) (db : Store) :
    run a db =
      match db a.patch.key with
      | none => (db, none)
      | some old =>
        match reserve a.patch.expected old.live.header.version, a.stopAfter with
        | some n, none => (replace db a.patch.key (revised a.patch old), some n)
        | _, _ => (db, none) := by
  simp only [run, read_current]
  cases found : db a.patch.key with
  | none => rfl
  | some r =>
    cases h : reserve a.patch.expected r.live.header.version <;>
      cases a.stopAfter <;> simp [h, full_effect _ _ _ found, rollback]

theorem rejected (a : Attempt) (db : Store) (h : (run a db).2 = none) :
    (run a db).1 = db := by
  rw [atomic] at h ⊢
  split <;> first | rfl | split <;> simp_all

theorem returns_iff (a : Attempt) (db : Store) (n : Nat) :
    (run a db).2 = some n ↔ a.stopAfter = none ∧
      ∃ old, db a.patch.key = some old ∧
        reserve a.patch.expected old.live.header.version = some n := by
  rw [atomic]
  cases db a.patch.key with
  | none => simp
  | some r =>
    cases a.stopAfter <;> cases h : reserve a.patch.expected r.live.header.version <;> simp [h]

theorem committed (a : Attempt) (db : Store) (n : Nat) (ok : (run a db).2 = some n) :
    ∃ old, db a.patch.key = some old ∧
      (a.patch.expected = none ∨ a.patch.expected = some old.live.header.version) ∧
      n = old.live.header.version + 1 ∧ n ≤ maxVersion ∧
      (run a db).1 = replace db a.patch.key (revised a.patch old) := by
  rw [atomic] at ok ⊢
  split <;> simp_all
  split <;> simp_all [reserve_iff]
  grind

/-- Versions observed at a given key do not decrease even when attempts
at other keys and arbitrary failed attempts are interspersed. -/
def version (db : Store) (k : Key) : Nat :=
  ((db k).map (·.live.header.version)).getD 0

theorem step_version (a : Attempt) (db : Store) (k : Key) :
    version (run a db).1 k = version db k +
      if a.patch.key = k ∧ (run a db).2 ≠ none then 1 else 0 := by
  cases h : (run a db).2 with
  | none => simp [rejected _ _ h]
  | some n =>
    obtain ⟨old, found, _, _, _, after⟩ := committed _ _ _ h
    rw [after]
    by_cases hit : a.patch.key = k
    · subst k; simp [version, replace, found, revised]
    · simp [version, replace, hit, Ne.symm hit]

/-- Under the row lock, the server may choose any acquisition order. Count
only commits at k. There are no deletes or recreations in these traces. -/
def commits (k : Key) : Store → List Attempt → Nat
  | _, [] => 0
  | db, a :: rest =>
    (if a.patch.key = k ∧ (run a db).2 ≠ none then 1 else 0) + commits k (run a db).1 rest

def replay (db : Store) (as : List Attempt) : Store :=
  as.foldl (fun s a => (run a s).1) db

theorem version_trace (db : Store) (as : List Attempt) (k : Key) :
    version (replay db as) k = version db k + commits k db as := by
  induction as generalizing db with
  | nil => rfl
  | cons a as ih =>
    change version (replay (run a db).1 as) k = _
    rw [ih, step_version, commits, Nat.add_assoc]

/-- After a successful compare-and-swap, another writer with that
precondition cannot commit, even after arbitrary intervening patches. -/
theorem no_second_winner (db : Store) (a b : Attempt) (between : List Attempt)
    (key : b.patch.key = a.patch.key) (expected : Nat)
    (first : a.patch.expected = some expected) (second : b.patch.expected = some expected)
    (won : (run a db).2 ≠ none) :
    run b (replay (run a db).1 between) = (replay (run a db).1 between, none) := by
  let later := replay (run a db).1 between
  have higher : expected < version later b.patch.key := by
    obtain ⟨n, hn⟩ := Option.ne_none_iff_exists'.mp won
    obtain ⟨r, hr, hv, _⟩ := committed _ _ _ hn
    rw [first] at hv
    simp at hv
    unfold later
    rw [key, version_trace, step_version]
    simp [won, version, hr, hv]
    omega
  change run b later = _
  cases h : (run b later).2 with
  | none => exact Prod.ext (rejected _ _ h) h
  | some n =>
    obtain ⟨r, hr, hv, _⟩ := committed _ _ _ h
    rw [second] at hv
    simp at hv
    simp [version, hr, hv] at higher

end LibraryDomain.Transaction
