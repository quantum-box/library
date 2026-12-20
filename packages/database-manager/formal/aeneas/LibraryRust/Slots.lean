import LibraryRust.Generated
import LibraryDomain.Slots

open Aeneas Aeneas.Std Aeneas.Std.WP Result
open LibraryDomain.Slots library_rules

namespace LibraryRust.Slots

/-- The adapter sets a bit for each in-range occupied slot. -/
def occupancy (flags : Slice Bool) (used : List Nat) : Prop :=
  ∀ i (h : i < flags.length), flags.val[i] = true ↔ i ∈ used

/-- The loop consumes one occupied slot per iteration. The postcondition
also requires a successful return, excluding both panics and divergence. -/
theorem first_free_correct (flags : Slice Bool) (used : List Nat)
    (bits : occupancy flags used) :
    first_free flags ⦃ r =>
      firstFree flags.length used = r.map (fun i => i.val) ⦄ := by
  unfold first_free first_free_loop
  apply loop.spec_decr_nat (fun i : Usize => flags.length - i.val)
    (fun i => i.val ≤ flags.length ∧ ∀ j < i.val, j ∈ used)
  · intro i hi
    simp only [first_free_loop.body]
    split
    · rename_i h
      have lt : i.val < flags.length := by simpa using h
      apply spec_bind (Slice.index_usize_spec flags i lt)
      intro bit hbit
      subst bit
      split
      · rename_i set
        have inc : i.val + (1#usize).val ≤ Usize.max := by
          have bound := flags.property
          simp only [Slice.length] at lt
          exact Nat.le_trans (by simpa using lt) bound
        apply spec_bind (Usize.add_spec inc)
        intro j hj
        simp only [spec_ok]
        simp at hj
        refine ⟨⟨by omega, ?_⟩, by omega⟩
        intro k hk
        by_cases e : k = i.val
        · subst k
          exact (bits i.val lt).mp set
        · exact hi.2 k (by omega)
      · rename_i unset
        apply (spec_ok _).mpr
        exact (firstFree_some ..).mpr ⟨lt, fun h => unset ((bits i.val lt).mpr h), hi.2⟩
    · rename_i h
      have ge : flags.length ≤ i.val := by simpa using h
      apply (spec_ok _).mpr
      exact (firstFree_none ..).mpr fun k hk => hi.2 k (lt_of_lt_of_le hk ge)
  · simp

end LibraryRust.Slots
