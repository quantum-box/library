import LibraryRust.Patch

open Aeneas Aeneas.Std Aeneas.Std.WP Result Aeneas.Std.alloc.vec
open LibraryDomain.Record LibraryRust.Patch
open library_rules (Replacement replacement_position replace_many
  replace_many_loop0 replace_many_loop0_loop0)

namespace LibraryRust.Batch

variable {T E : Type} {policy : Replacement T E} {entry : T → Entry}

/-- The adapter checks envelope writability, type and ID equality and
constructs the domain error when a requested field is absent. -/
structure Checks (policy : Replacement T E) (entry : T → Entry) : Prop where
  read : KeysAgree policy.RecordFieldInst entry
  missing : ∀ v, policy.missing v ⦃ _ => True ⦄
  check : ∀ x y, (entry y).key = (entry x).key →
    policy.check_replacement x y ⦃ r =>
      r.ok? = replaceCheck (entry y).key (some (entry x).cell) (entry y).cell ⦄

private theorem lookup_by_index (row : Row) (k : Nat) :
    lookup row k =
      ((row.findIdx? (fun e => k == e.key)).bind (row[·]?)).map Entry.cell := by
  rw [← List.find?_eq_bind_findIdx?_getElem?]
  induction row with
  | nil => rfl
  | cons e es ih =>
    by_cases h : k = e.key <;> simp [lookup, h, ih]

def allowed (row : Row) (e : Entry) : Bool :=
  replaceCheck e.key (lookup row e.key) e.cell

/-- Each successful validation yields an in-bounds position of the right
key. A missing key and a rejected value both return a normal Rust error. -/
theorem replacement_position_correct (checks : Checks policy entry) (row : Slice T) (v : T) :
    replacement_position policy row v ⦃ result =>
      let original := row.val.map entry
      let next := entry v
      match result with
      | .Ok i => original.findIdx? (fun e => next.key == e.key) = some i.val ∧
                 allowed original next = true
      | .Err _ => allowed original next = false ⦄ := by
  unfold replacement_position
  apply spec_bind (checks.read v)
  intro key keyEq
  apply spec_bind (position_correct checks.read row key)
  intro index found
  rw [keyEq] at found
  cases index with
  | none =>
    apply spec_bind (checks.missing v)
    intro err _
    simp only [spec_ok, allowed, lookup_by_index, found]
    rfl
  | some i =>
    obtain ⟨bound, matched, _⟩ := List.findIdx?_eq_some_iff_getElem.mp found
    simp only [List.length_map] at bound
    simp only [List.getElem_map, beq_iff_eq] at matched
    apply spec_bind (Slice.index_usize_spec row i bound)
    intro x eq
    subst x
    apply spec_bind (checks.check _ v matched)
    intro result checked
    cases result <;>
      simp [core.result.Result.Insts.CoreOpsTry.branch,
        core.result.Result.Insts.CoreOpsTry_traitFromResidualResult.from_residual,
        allowed, lookup_by_index, found, bound] at checked ⊢ <;>
      exact checked

/-- The slots accumulated in the first pass refer to the original row. -/
private def Resolved (original edits : Row) (slots : List Usize) : Prop :=
  ∀ i (h : i < slots.length), ∃ e, edits[i]? = some e ∧
    original.findIdx? (fun x => e.key == x.key) = some slots[i].val ∧ allowed original e = true

private theorem append_slot {original edits : Row} {slots : List Usize} {i : Usize} {e : Entry}
    (resolved : Resolved original edits slots) (next : edits[slots.length]? = some e)
    (found : original.findIdx? (fun x => e.key == x.key) = some i.val)
    (checked : allowed original e = true) : Resolved original edits (slots ++ [i]) := by
  intro j hj
  by_cases h : j < slots.length
  · rw [List.getElem_append_left h]
    exact resolved j h
  · have eq : j = slots.length := by simp at hj; omega
    subst j
    exact ⟨e, next, by simpa using found, checked⟩

private theorem apply_slot {original current : Row} {e : Entry} {i : Nat}
    (same : keys current = keys original)
    (found : original.findIdx? (fun x => e.key == x.key) = some i) :
    i < current.length ∧ current.set i e = put current e ∧ keys (current.set i e) = keys original := by
  have locate (r : Row) :
      (keys r).findIdx? (fun k => e.key == k) = r.findIdx? (fun x => e.key == x.key) := by
    simp [keys, Function.comp_def]
  have pos : current.findIdx? (fun x => e.key == x.key) = some i := by
    rw [← locate, same, locate, found]
  obtain ⟨lt, key, _⟩ := List.findIdx?_eq_some_iff_getElem.mp pos
  have present : e.key ∈ keys current :=
    List.mem_map.mpr ⟨current[i], List.getElem_mem lt, (beq_iff_eq.mp key).symm⟩
  have set : current.set i e = put current e := by rw [put_by_index, pos]
  exact ⟨lt, set, by rw [set, keys_put, ite_eq_left present, same]⟩

/-- A swap consumes exactly the next edit. Its old contents are irrelevant
but all later edits must still equal the original inputs. -/
private theorem commit_correct (row : Slice T) (edits : Vec T) (slots : Vec Usize)
    (size : slots.val.length = edits.val.length)
    (resolved : Resolved (row.val.map entry) (edits.val.map entry) slots.val) :
    replace_many_loop0_loop0 row edits slots 0#usize ⦃ after =>
      after.val.map entry = (edits.val.map entry).foldl put (row.val.map entry) ⦄ := by
  unfold replace_many_loop0_loop0
  apply loop.spec_decr_nat (fun s : Slice T × Vec T × Usize => edits.val.length - s.2.2.val)
    (fun ⟨current, pending, i⟩ =>
      pending.val.length = edits.val.length ∧
      (∀ k, i.val ≤ k → pending.val[k]? = edits.val[k]?) ∧
      keys (current.val.map entry) = keys (row.val.map entry) ∧
      current.val.map entry = ((edits.val.take i.val).map entry).foldl put (row.val.map entry))
  · rintro ⟨current, pending, j⟩ ⟨len, rest, same, applied⟩
    simp only [replace_many_loop0_loop0.body, Vec.index_slice_index, Vec.index_mut_slice_index]
    split
    · rename_i h
      have lt : j.val < pending.val.length := by simpa using h
      have editBound : j.val < edits.val.length := by omega
      have slotBound : j.val < slots.val.length := by omega
      have next : pending.val[j.val] = edits.val[j.val] := by
        simpa [lt, editBound] using rest j.val (Nat.le_refl _)
      obtain ⟨e, get, found, _⟩ := resolved j.val slotBound
      have eq : entry edits.val[j.val] = e := by simpa [editBound] using get
      subst e
      obtain ⟨indexBound, set, keep⟩ := apply_slot same found
      simp only [List.length_map] at indexBound
      apply spec_bind (Vec.index_usize_spec slots j slotBound)
      intro index ix
      subst index
      apply spec_bind (Slice.index_mut_usize_spec current _ indexBound)
      rintro ⟨old, back⟩ ⟨_, rfl⟩
      apply spec_bind (Vec.index_mut_usize_spec pending j lt)
      rintro ⟨v, back⟩ ⟨rfl, rfl⟩
      have inc : j.val + (1#usize).val ≤ Usize.max :=
        Nat.le_trans (by simpa using lt) pending.property
      apply spec_bind (Usize.add_spec inc)
      intro j' step
      simp at step
      simp only [spec_ok, Slice.set_val_eq, Vec.set_val_eq, List.length_set,
        List.map_set, next]
      refine ⟨⟨len, ?_, keep, ?_⟩, by omega⟩
      · intro k hk
        rw [List.getElem?_set_ne (by omega)]
        exact rest k (by omega)
      · rw [set, applied, step, List.take_succ_eq_append_getElem editBound]
        simp only [List.map_append, List.map_cons, List.map_nil, List.foldl_append,
          List.foldl_cons, List.foldl_nil]
    · rename_i h
      have ge : edits.val.length ≤ j.val := by simpa [len] using h
      apply (spec_ok _).mpr
      rwa [List.take_of_length_le ge] at applied
  · simp

private theorem all_checked {row edits : Row} {slots : List Usize}
    (resolved : Resolved row edits slots) (size : slots.length = edits.length) :
    ∀ e ∈ edits, allowed row e = true := by
  intro e he
  obtain ⟨i, hi, rfl⟩ := List.mem_iff_getElem.mp he
  obtain ⟨v, get, _, checked⟩ := resolved i (by omega)
  rw [List.getElem?_eq_getElem hi] at get
  rwa [Option.some.inj get]

/-- After the caller's duplicate-key check, the generated two-pass mutation
implements updateMany. On any error even the concrete Rust slice is unchanged. -/
theorem replace_many_correct (checks : Checks policy entry) (row : Slice T) (edits : Vec T)
    (unique : (keys (edits.val.map entry)).Nodup) :
    replace_many policy row edits ⦃ status after =>
      updateMany (row.val.map entry) (edits.val.map entry) = (status.ok?, after.val.map entry) ∧
      (status.ok? = false → after = row) ⦄ := by
  unfold replace_many replace_many_loop0
  apply loop.spec_decr_nat (fun s : Vec Usize × Usize => edits.val.length - s.2.val)
    (fun ⟨slots, i⟩ => slots.val.length = i.val ∧ i.val ≤ edits.val.length ∧
      Resolved (row.val.map entry) (edits.val.map entry) slots.val)
  · rintro ⟨slots, i⟩ ⟨size, bound, resolved⟩
    simp only [replace_many_loop0.body, Vec.index_slice_index]
    split
    · rename_i h
      have lt : i.val < edits.val.length := by simpa using h
      apply spec_bind (Vec.index_usize_spec edits i lt)
      intro v eq
      subst v
      apply spec_bind (replacement_position_correct checks row _)
      intro result check
      cases result with
      | Err err =>
        have invalid : updateMany (row.val.map entry) (edits.val.map entry) =
            (false, row.val.map entry) :=
          invalid_batch_unchanged (.inr ⟨entry edits.val[i.val],
            List.mem_map_of_mem (List.getElem_mem lt), check⟩)
        simp [core.result.Result.Insts.CoreOpsTry.branch,
          core.result.Result.Insts.CoreOpsTry_traitFromResidualResult.from_residual,
          invalid]
      | Ok index =>
        obtain ⟨found, accepted⟩ := check
        have room : slots.val.length < Usize.max :=
          lt_of_lt_of_le (by omega) edits.property
        simp only [core.result.Result.Insts.CoreOpsTry.branch, bind_ok]
        apply spec_bind (Vec.push_spec slots index room)
        intro updated pushed
        have inc : i.val + (1#usize).val ≤ Usize.max :=
          Nat.le_trans (by simpa using lt) edits.property
        apply spec_bind (Usize.add_spec inc)
        intro j step
        simp at step
        simp only [spec_ok, pushed, List.length_append, List.length_cons, List.length_nil]
        exact ⟨⟨by omega, by omega, append_slot resolved (by simp [size, lt]) found accepted⟩,
          by omega⟩
    · rename_i h
      have ge : edits.val.length ≤ i.val := by simpa using h
      have len : slots.val.length = edits.val.length := by omega
      have planOk : plan replaceCheck (row.val.map entry) (edits.val.map entry) =
          some ((edits.val.map entry).foldl put (row.val.map entry)) :=
        plan_iff.mpr ⟨unique, all_checked resolved (by simpa using len), rfl⟩
      apply spec_bind (commit_correct row edits slots len resolved)
      intro after doneEq
      simp [updateMany, planOk, doneEq]
  · simp [Vec.with_capacity, Vec.new, Resolved]

/-- A returned value after a bind must have passed through a returned value
of the first computation. A panic or divergence is not a Rust `Err`. -/
private theorem returned {α β : Type} {m : Result α} {k : α → Result β} {out : β}
    (h : Aeneas.Std.bind m k = ok out) : ∃ v, m = ok v ∧ k v = ok out := by
  cases m <;> simp_all

/-- This safety property is independent of the validation policy and the
projection into Entry. Even with duplicate edits or an arbitrary checker,
a returned Rust Err always carries the original slice, field for field. -/
theorem rejection_unchanged (policy : Replacement T E) (row : Slice T) (edits : Vec T)
    {error : E} {after : Slice T}
    (rejected : replace_many policy row edits = ok (.Err error, after)) : after = row := by
  let body := fun s : Vec Usize × Usize =>
    replace_many_loop0.body policy row edits s.1 s.2
  suffices ∀ n (i : Usize) (slots : Vec Usize), edits.val.length - i.val = n →
      loop body (slots, i) = ok (.Err error, after) → after = row by
    exact this _ 0#usize (Vec.with_capacity Usize edits.len) rfl rejected
  intro n
  induction n using Nat.strong_induction_on with
  | ind n ih =>
    intro i slots remaining run
    rw [loop] at run
    obtain ⟨step, didStep, rest⟩ := returned run
    simp only [body, replace_many_loop0.body] at didStep
    split at didStep
    · rename_i h
      have lt : i.val < edits.val.length := by simpa using h
      obtain ⟨v, _, validated⟩ := returned didStep
      obtain ⟨result, _, branch⟩ := returned validated
      cases result with
      | Err err =>
        simp [core.result.Result.Insts.CoreOpsTry.branch,
          core.result.Result.Insts.CoreOpsTry_traitFromResidualResult.from_residual] at branch
        subst step
        exact (congrArg Prod.snd (Result.ok_injective rest)).symm
      | Ok index =>
        simp only [core.result.Result.Insts.CoreOpsTry.branch, bind_ok] at branch
        obtain ⟨updated, _, inc⟩ := returned branch
        obtain ⟨j, add, next⟩ := returned inc
        have bound : i.val + (1#usize).val ≤ Usize.max :=
          Nat.le_trans (by simpa using lt) edits.property
        have more := Usize.add_spec bound
        rw [add, spec_ok] at more
        simp at more
        simp only [Result.ok.injEq] at next
        subst step
        exact ih (edits.val.length - j.val) (by omega) j updated rfl rest
    · obtain ⟨_, _, completed⟩ := returned didStep
      simp only [Result.ok.injEq] at completed
      subst step
      simp at rest

end LibraryRust.Batch
