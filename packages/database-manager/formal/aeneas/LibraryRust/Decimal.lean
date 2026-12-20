import LibraryRust.Generated
import LibraryDomain.Decimal

open Aeneas Aeneas.Std Aeneas.Std.WP Result
open LibraryDomain.Decimal library_rules

namespace LibraryRust.Decimal

abbrev format (p s : U32) : Format := ⟨p.val, s.val⟩

theorem valid_correct (p s : U32) :
    decimal_valid p s = ok (valid (format p s)) := by
  simp [decimal_valid, valid]
  split_ifs <;> simp <;> omega

private theorem scale_bound {p s : U32} (h : valid (format p s)) : s.val ≤ p.val := by
  simp [valid] at h
  exact h.2.2

theorem fits_correct (p s w f : U32) :
    decimal_fits p s w f ⦃ b => b = true ↔ valid (format p s) = true ∧
      fits (format p s) w.val f.val ⦄ := by
  simp only [decimal_fits, valid_correct, bind_ok]
  split
  · rename_i h
    have hs := scale_bound h
    apply spec_bind (U32.sub_spec hs)
    intro n hn
    split <;> simp [h, fits, UScalar.le_equiv] at * <;> omega
  · simp_all

theorem widens_correct (p s q t : U32) :
    decimal_widens p s q t ⦃ r =>
      r = if valid (format p s) && valid (format q t) then
        some (widens (format p s) (format q t)) else none ⦄ := by
  simp only [decimal_widens, valid_correct, bind_ok]
  by_cases ho : valid (format p s)
  · by_cases hn : valid (format q t)
    · simp only [ho, hn, ↓reduceIte, Bool.and_self]
      split
      · apply spec_bind (U32.sub_spec (scale_bound hn))
        intro n en
        apply spec_bind (U32.sub_spec (scale_bound ho))
        intro m em
        rename_i le
        have st := (UScalar.le_equiv s t).mp le
        simp [widens, ho, hn, en.1, em.1, st]
      · rename_i h
        have e : ¬ s.val ≤ t.val := fun hst => h ((UScalar.le_equiv ..).mpr hst)
        simp [widens, ho, hn, e]
    · simp [ho, hn]
  · simp [ho]

/-- Every previously representable pair of digit counts is retained exactly
when the Rust decision accepts the change. No enumeration bound is needed. -/
theorem preserves_values {p s q t : U32}
    (ho : valid (format p s)) (hn : valid (format q t)) :
    decimal_widens p s q t ⦃ r =>
      r = some true ↔ ∀ w f, fits (format p s) w f → fits (format q t) w f ⦄ := by
  refine spec_mono (widens_correct p s q t) ?_
  intro r hr
  simpa [hr, ho, hn] using widens_iff ho hn

end LibraryRust.Decimal
