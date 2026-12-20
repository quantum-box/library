import LibraryRust.Record

open Aeneas Aeneas.Std Aeneas.Std.WP Result Aeneas.Std.alloc.vec
open LibraryDomain.Record LibraryRust.Record
open library_rules (RecordField position position_loop apply_patch apply_patch_loop)

namespace LibraryRust.Patch

variable {T E F : Type} {field : RecordField T} {entry : T → Entry}

/-- Contract of the PropertyData adapter. Only a field's ID is inspected;
the payload may carry any cell, including opaque and computed values. -/
def KeysAgree (field : RecordField T) (entry : T → Entry) : Prop :=
  ∀ v, field.key v ⦃ bytes => token bytes = (entry v).key ⦄

/-- Find the first match, even if given a row with duplicate keys. -/
theorem position_correct (keys : KeysAgree field entry) (row : Slice T) (key : Slice U8) :
    position field row key ⦃ index =>
      (row.val.map entry).findIdx? (fun e => token key == e.key) = index.map (·.val) ⦄ := by
  unfold position position_loop
  simp only [List.findIdx?_map, Function.comp_def]
  apply loop.spec_decr_nat (fun i : Usize => row.val.length - i.val)
    (fun i => ∀ j, j < i.val → ∀ h : j < row.val.length, token key ≠ (entry row.val[j]).key)
  · intro i previous
    simp only [position_loop.body]
    split
    · rename_i h
      have lt : i.val < row.val.length := by simpa using h
      apply spec_bind (Slice.index_usize_spec row i lt)
      intro value eq
      subst value
      apply spec_bind (keys _)
      intro bytes keyEq
      apply spec_bind (bytes_match bytes key)
      intro same compare
      rw [keyEq] at compare
      split
      · rename_i matched
        apply (spec_ok _).mpr
        apply List.findIdx?_eq_some_iff_getElem.mpr
        refine ⟨lt, compare.symm.trans matched, ?_⟩
        intro j hj
        exact fun eq => previous j hj _ (beq_iff_eq.mp eq)
      · rename_i missed
        have inc : i.val + (1#usize).val ≤ Usize.max :=
          Nat.le_trans (by simpa using lt) row.property
        apply spec_bind (Usize.add_spec inc)
        intro next step
        simp only [spec_ok]
        simp at step
        refine ⟨?_, by omega⟩
        intro j hj hj'
        by_cases hjj : j = i.val
        · subst j
          exact fun eq => missed (compare.trans (beq_iff_eq.mpr eq))
        · exact previous j (by omega) hj'
    · rename_i h
      have ge : row.val.length ≤ i.val := by simpa using h
      apply (spec_ok _).mpr
      apply List.findIdx?_eq_none_iff.mpr
      intro value mem
      obtain ⟨j, hj, rfl⟩ := List.mem_iff_getElem.mp mem
      exact beq_eq_false_iff_ne.mpr (previous j (lt_of_lt_of_le hj ge) hj)
  · simp

theorem put_by_index (row : Row) (e : Entry) :
    put row e = match row.findIdx? (fun x => e.key == x.key) with
      | none => row ++ [e]
      | some i => row.set i e := by
  induction row with
  | nil => rfl
  | cons x xs ih =>
    by_cases same : e.key = x.key
    · simp [put, List.findIdx?_cons, same]
    · rw [put, ite_eq_right same, ih, List.findIdx?_cons]
      cases xs.findIdx? (fun y => e.key == y.key) <;> simp [same]

/-- The generated Rust mutation keeps the original order and adds at most
one element. An available vector slot suffices even on a miss. -/
theorem put_correct (keys : KeysAgree field entry) (row : Vec T) (v : T)
    (room : row.val.length < Usize.max) :
    library_rules.put field row v ⦃ after =>
      after.val.map entry = put (row.val.map entry) (entry v) ∧
      after.val.length ≤ row.val.length + 1 ⦄ := by
  unfold library_rules.put
  apply spec_bind (keys v)
  intro key hkey
  apply spec_bind (position_correct keys row.deref key)
  intro index found
  simp only [Vec.deref, Slice.from_val] at found
  rw [hkey] at found
  cases index with
  | none =>
    refine spec_mono (Vec.push_spec row v room) ?_
    intro after pushed
    rw [put_by_index, found, pushed]
    simp
  | some i =>
    have bound := (List.findIdx?_eq_some_iff_findIdx_eq.mp found).1
    simp only [List.length_map] at bound
    simp only [Vec.index_mut_slice_index]
    apply spec_bind (Vec.index_mut_usize_spec row i bound)
    rintro ⟨_, back⟩ ⟨_, rfl⟩
    apply (spec_ok _).mpr
    rw [put_by_index, found]
    simp

variable {render : core.ops.function.Fn F E T} {materialize : F} {edit : E → Entry}

/-- Contract of PropertyValueChange::property_data, which materializes
the already normalized input, keeping its key and the distinction Set/Clear. -/
def Renders (render : core.ops.function.Fn F E T) (materialize : F)
    (entry : T → Entry) (edit : E → Entry) : Prop :=
  ∀ e, render.call materialize e ⦃ value => entry value = edit e ⦄

/-- The destructive Rust loop refines a left fold over the original row.
No assumption about distinct keys or validity of edits is needed here. -/
theorem apply_patch_correct (keys : KeysAgree field entry)
    (renders : Renders render materialize entry edit) (row : Vec T) (edits : Slice E)
    (room : row.val.length + edits.val.length ≤ Usize.max) :
    apply_patch field render row edits materialize ⦃ after =>
      after.val.map entry = (edits.val.map edit).foldl put (row.val.map entry) ⦄ := by
  unfold apply_patch apply_patch_loop
  apply loop.spec_decr_nat (fun s : Vec T × Usize => edits.val.length - s.2.val)
    (fun s => s.1.val.length ≤ row.val.length + s.2.val ∧
      s.1.val.map entry = ((edits.val.take s.2.val).map edit).foldl put (row.val.map entry))
  · rintro ⟨current, i⟩ ⟨size, prefixEq⟩
    dsimp only at size prefixEq
    simp only [apply_patch_loop.body]
    split
    · rename_i h
      have lt : i.val < edits.val.length := by simpa using h
      apply spec_bind (Slice.index_usize_spec edits i lt)
      intro e eq
      subst e
      apply spec_bind (renders _)
      intro v rendered
      apply spec_bind (put_correct keys current v (by omega))
      rintro updated ⟨valueEq, sizeBound⟩
      have inc : i.val + (1#usize).val ≤ Usize.max := by simp; omega
      apply spec_bind (Usize.add_spec inc)
      intro next step
      simp only [spec_ok]
      simp at step
      refine ⟨⟨by omega, ?_⟩, by omega⟩
      rw [valueEq, rendered, prefixEq, step, List.take_succ_eq_append_getElem lt]
      simp only [List.map_append, List.map_cons, List.map_nil, List.foldl_append,
        List.foldl_cons, List.foldl_nil]
    · rename_i h
      have ge : edits.val.length ≤ i.val := by simpa using h
      apply (spec_ok _).mpr
      rwa [List.take_of_length_le ge] at prefixEq
  · simp

/-- Compose the extracted mutation with validation. Every accepted patch
keeps omitted fields, writes each edit exactly once and preserves unique keys. -/
theorem accepted_patch (keys : KeysAgree field entry)
    (renders : Renders render materialize entry edit) (row : Vec T) (edits : Slice E)
    (room : row.val.length + edits.val.length ≤ Usize.max)
    {schema : Nat → Kind} {recordId : Nat} {next : Row}
    (unique : (LibraryDomain.Record.keys (row.val.map entry)).Nodup)
    (checked : plan (patchCheck schema recordId) (row.val.map entry) (edits.val.map edit) =
      some next) :
    apply_patch field render row edits materialize ⦃ after =>
      let result := after.val.map entry
      result = next ∧ (LibraryDomain.Record.keys result).Nodup ∧
      (∀ k, k ∉ LibraryDomain.Record.keys (edits.val.map edit) →
        lookup result k = lookup (row.val.map entry) k) ∧
      (∀ e ∈ edits.val.map edit, lookup result e.key = some e.cell) ∧
      (∀ k auto, schema k = .ident auto →
        visibleId auto recordId (lookup result k) =
          visibleId auto recordId (lookup (row.val.map entry) k)) ⦄ := by
  refine spec_mono (apply_patch_correct keys renders row edits room) ?_
  intro after eq
  have same := eq.trans (plan_iff.mp checked).2.2
  rw [same]
  exact ⟨rfl, preserves_unique unique checked, omitted_unchanged checked, edited_exactly checked,
    fun _ _ fieldId => visible_id_preserved checked fieldId⟩

end LibraryRust.Patch
