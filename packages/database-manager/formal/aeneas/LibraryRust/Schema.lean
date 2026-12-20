import LibraryRust.Generated
import LibraryDomain.Schema
import LibraryDomain.DependencySql

open Aeneas Aeneas.Std Aeneas.Std.WP Result
open LibraryDomain.Schema library_rules

namespace LibraryRust.Schema

variable {T Q E : Type} {adapter : RemovalQuery Q T E} {query : Q} {c : Removal}

/-- What the adapter reads from the versioned type and the set of deleted IDs. -/
def removedInputs (c : Removal) (f : Field) : RemovedInputs :=
  match f.kind with
  | .plain => .None
  | .formula ids =>
    if f.db == c.db then .Formula (ids.any c.ids.contains) else .None
  | .rollup via target => .Rollup (c.ids.contains via) (c.ids.contains target)

/-- Only surviving fields of this tenant need readable dependencies. -/
structure Reads (adapter : RemovalQuery Q T E) (query : Q) (c : Removal)
    (x : T) (f : Field) : Prop where
  owner : adapter.owner query x =
    ok ⟨f.tenant == c.tenant, f.db == c.db, c.ids.contains f.id⟩
  inputs : f.tenant = c.tenant → (f.db = c.db → f.id ∉ c.ids) →
    adapter.inputs query x (f.db == c.db) = ok (.Ok (removedInputs c f))

theorem blocks_removal_correct {x : T} {f : Field} (reads : Reads adapter query c x f) :
    blocks_removal adapter query x = ok (.Ok (conflicts c f)) := by
  by_cases ht : f.tenant = c.tenant
  · by_cases hd : f.db = c.db
    · by_cases deleted : f.id ∈ c.ids
      · simp [blocks_removal, reads.owner, conflicts, ht, hd, deleted]
      · have facts := reads.inputs ht (fun _ => deleted)
        simp [hd] at facts
        cases h : f.kind <;>
          simp [blocks_removal, reads.owner, facts, conflicts, ht, hd, deleted, h,
            removedInputs, core.result.Result.Insts.CoreOpsTry.branch]
        split <;> simp_all
    · have facts := reads.inputs ht (fun h => (hd h).elim)
      have remote : (f.db == c.db) = false := beq_eq_false_iff_ne.mpr hd
      rw [remote] at facts
      cases h : f.kind <;>
        simp [blocks_removal, reads.owner, facts, conflicts, ht, remote, h,
          removedInputs, core.result.Result.Insts.CoreOpsTry.branch]
  · simp [blocks_removal, reads.owner, conflicts, ht]

/-- Stop at the first conflict or error. The unexamined suffix may be
malformed, even when the conflict precedes an invalid formula. -/
def scan (check : T → Result (core.result.Result Bool E)) :
    List T → Result (core.result.Result Bool E)
  | [] => ok (.Ok true)
  | x :: xs => Aeneas.Std.bind (check x) fun result =>
    match result with
    | .Err e => ok (.Err e)
    | .Ok true => ok (.Ok false)
    | .Ok false => scan check xs

private theorem returned {α : Type} {m : Result α} {p : α → Prop}
    (h : m ⦃ x => p x ⦄) : ∃ x, m = ok x ∧ p x := by
  cases m <;> simp_all

/-- The Rust loop implements a short-circuiting scan for every adapter,
even if reading a dependency fails. No validity premise is needed. -/
theorem removal_scan (adapter : RemovalQuery Q T E) (query : Q) (fields : Slice T) :
    removal_allowed adapter query fields = scan (blocks_removal adapter query) fields.val := by
  let body := removal_allowed_loop.body adapter query fields
  suffices ∀ n (i : Usize), fields.val.length - i.val = n →
      loop body i = scan (blocks_removal adapter query) (fields.val.drop i.val) by
    simpa [removal_allowed, removal_allowed_loop, body] using this _ 0#usize rfl
  intro n
  induction n using Nat.strong_induction_on with
  | ind n ih =>
    intro i remaining
    rw [loop]
    by_cases lt : i.val < fields.val.length
    · have inside : i < fields.len := by simpa using lt
      obtain ⟨_, access, rfl⟩ := returned (Slice.index_usize_spec fields i lt)
      have inc : i.val + (1#usize).val ≤ Usize.max :=
        Nat.le_trans (by simpa using lt) fields.property
      obtain ⟨j, add, step⟩ := returned (Usize.add_spec inc)
      simp at step
      have next := ih (fields.val.length - j.val) (by omega) j rfl
      rw [step] at next
      rw [List.drop_eq_getElem_cons lt, scan]
      simp only [body, removal_allowed_loop.body, ite_eq_left inside, access, bind_ok,
        Aeneas.Std.bind_assoc]
      apply congrArg (Aeneas.Std.bind _)
      funext result
      cases result with
      | Err err =>
        simp [core.result.Result.Insts.CoreOpsTry.branch,
          core.result.Result.Insts.CoreOpsTry_traitFromResidualResult.from_residual]
      | Ok b =>
        cases b
        · simp only [core.result.Result.Insts.CoreOpsTry.branch, bind_ok, Bool.false_eq_true,
            ↓reduceIte, add]
          exact next
        · simp [core.result.Result.Insts.CoreOpsTry.branch]
    · have outside : ¬ i < fields.len := by simpa using lt
      rw [List.drop_eq_nil_of_le (Nat.le_of_not_gt lt)]
      simp [body, removal_allowed_loop.body, outside, scan]

/-- A deletion can only be approved when every field was checked and
each check succeeded without a conflict. This also covers malformed input. -/
theorem approval_iff (adapter : RemovalQuery Q T E) (query : Q) (fields : Slice T) :
    removal_allowed adapter query fields = ok (.Ok true) ↔
      ∀ x ∈ fields.val, blocks_removal adapter query x = ok (.Ok false) := by
  rw [removal_scan]
  generalize fields.val = xs
  induction xs with
  | nil => simp [scan]
  | cons x xs ih =>
    rw [scan, List.forall_mem_cons]
    cases blocks_removal adapter query x <;> simp
    rename_i result
    cases result with
    | Err e => simp
    | Ok b => cases b <;> simp [ih]

theorem removal_allowed_correct (fields : Slice T) (project : T → Field)
    (reads : ∀ x ∈ fields.val, Reads adapter query c x (project x)) :
    removal_allowed adapter query fields ⦃ out =>
      out = .Ok (allows c (fields.val.map project)) ⦄ := by
  rw [removal_scan]
  suffices ∀ xs : List T, (∀ x ∈ xs, Reads adapter query c x (project x)) →
      scan (blocks_removal adapter query) xs = ok (.Ok (allows c (xs.map project))) by
    rw [this _ reads, spec_ok]
  intro xs
  induction xs with
  | nil => intro _; rfl
  | cons x xs ih =>
    intro h
    have head := blocks_removal_correct (h x (by simp))
    have tail := ih (fun y hy => h y (by simp [hy]))
    cases block : conflicts c (project x) <;> simp [scan, head, block, tail, allows]

open LibraryDomain.DependencySql in
/-- SQLx delivers the extracted query's result in any order. The SQL
proof handles extra matches from inactive type tags in both read modes. -/
theorem removal_correct (fields : Slice T) (decode : T → Field)
    (reads : ∀ x ∈ fields.val, Reads adapter query c x (decode x))
    (rows : List Stored) (rels : List Relation) (mode : Bool)
    (loaded : ∀ f, f ∈ fields.val.map decode ↔ f ∈ selected c rels mode rows)
    (before : Closed (rows.map (project mode)))
    (linked : Linked (rows.map (project mode)) rels)
    (keys : ∀ g ∈ rows.map (project mode), g.id ∈ c.ids → drops c g = true) :
    removal_allowed adapter query fields ⦃ out =>
      out = .Ok true ↔ Closed (survivors c (rows.map (project mode))) ⦄ := by
  refine spec_mono (removal_allowed_correct fields decode reads) ?_
  intro out result
  rw [result, ← removal c rels mode rows before linked keys]
  simp only [core.result.Result.Ok.injEq, allows_iff, loaded]

end LibraryRust.Schema
