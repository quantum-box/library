import LibraryRust.Generated
import LibraryDomain.Record
import LibraryDomain.Isolation

open Aeneas Aeneas.Std Aeneas.Std.WP Result
open LibraryDomain.Record library_rules

namespace LibraryRust.Record

/-- The abstract model uses natural numbers as names. This encoding is
injective on all byte slices, including empty and non-ASCII IDs. -/
def token (id : Slice U8) : Nat := Encodable.encode (id.val.map fun b => b.val)

theorem token_injective : Function.Injective token := by
  intro a b h
  apply (Slice.eq_iff a b).mpr
  have inj : Function.Injective (fun b : U8 => b.val) :=
    fun _ _ e => UScalar.eq_of_val_eq e
  exact (List.map_injective_iff.mpr inj) (Encodable.encode_injective h)

def cell : IdValue → Cell
  | .Unset => .unset
  | .Id id => .ident (token id)
  | .Other => .locked 0

/-- The command codec turns an empty ID into Clear. This normalization
does not apply to an existing ID read from a stored envelope. -/
def commandCell : IdValue → Cell
  | .Id id => if id.val = [] then .unset else .ident (token id)
  | input => cell input

theorem auto_id_correct (recordId key : Nat) (input : IdValue) :
    auto_id_input_allowed input ⦃ b =>
      b = (createId true recordId key (some (commandCell input))).isSome ⦄ := by
  cases input <;>
    simp [auto_id_input_allowed, core.slice.Slice.is_empty, createId, commandCell, cell]
  split <;> simp_all

private theorem bytes_equal (x y : Slice U8) :
    core.slice.cmp.PartialEqSlice.eq core.cmp.PartialEqU8 x y ⦃ b =>
      b = true ↔ x = y ⦄ := by
  apply core.slice.cmp.PartialEqSlice.eq_homo_spec
  intro a b
  change ok (decide (a ≠ b)) ⦃ r => r = true ↔ ¬ a = b ⦄
  simp

theorem bytes_match (x y : Slice U8) :
    core.slice.cmp.PartialEqSlice.eq core.cmp.PartialEqU8 x y ⦃ b =>
      b = (token y == token x) ⦄ := by
  refine spec_mono (bytes_equal x y) ?_
  intro b hb
  apply Bool.eq_iff_iff.mpr
  rw [hb, beq_iff_eq, token_injective.eq_iff]
  exact eq_comm

theorem update_correct (auto : Bool) (record : Slice U8) (stored input : IdValue) :
    id_update_allowed auto record stored input ⦃ b =>
      b = patchCheck (fun _ => .ident auto) (token record) 0
        (some (cell stored)) (commandCell input) ⦄ := by
  cases input with
  | Unset | Other => simp [id_update_allowed, commandCell, cell, patchCheck]
  | Id id =>
    by_cases empty : id.val = []
    · simp [id_update_allowed, core.slice.Slice.is_empty, commandCell, empty, patchCheck]
    · cases stored <;> cases auto <;>
        simp [id_update_allowed, core.slice.Slice.is_empty, commandCell, empty, cell,
          patchCheck, visibleId]
      all_goals exact bytes_match _ _

theorem increment_correct (v : U64) :
    next_version v ⦃ out => match out with
      | none => v.val = 2 ^ 64 - 1
      | some n => n.val = v.val + 1 ∧ v.val < n.val ⦄ := by
  have h := U64.checked_add_bv_spec v 1#u64
  have hv : v.val < 2 ^ 64 := v.hBounds
  simp only [next_version, spec_ok]
  cases he : U64.checked_add v 1#u64 <;> rw [he] at h <;>
    simp [U64.max, U64.numBits] at h <;> omega

/-- The increment used to bind the new SQL version agrees with the
production Rust implementation, including the exhausted case. -/
theorem sql_increment (v : U64) :
    next_version v ⦃ out =>
      out.map (·.val) = LibraryDomain.Transaction.checkedIncrement v.val ⦄ := by
  apply spec_mono (increment_correct v)
  intro out h
  unfold LibraryDomain.Transaction.checkedIncrement LibraryDomain.Transaction.maxVersion
  cases out with
  | none => simp at h; simp [h]
  | some n =>
    have bound : n.val < 2 ^ 64 := n.hBounds
    simp at h
    split <;> simp <;> omega

end LibraryRust.Record
