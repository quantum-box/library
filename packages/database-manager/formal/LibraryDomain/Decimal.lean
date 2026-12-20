import Std

/-!
TypeDecimal counts integer digits after trimming leading zeros and counts
all supplied fractional digits. Syntax, sign, and the 64-byte input cap
are independent of a change in precision and scale.
-/
namespace LibraryDomain.Decimal

structure Format where
  precision : Nat
  scale : Nat

def valid (f : Format) : Bool :=
  1 ≤ f.precision && f.precision ≤ 28 && f.scale ≤ f.precision

def fits (f : Format) (whole fraction : Nat) : Prop :=
  whole + f.scale ≤ f.precision ∧ fraction ≤ f.scale

def widens (old new : Format) : Bool :=
  valid old && valid new && old.scale ≤ new.scale &&
    old.precision - old.scale ≤ new.precision - new.scale

/-- A single witness suffices: fill both digit budgets with nines.
When precision equals scale, the whole part is zero (no significant digits). -/
theorem boundary_iff {old new : Format} (ho : valid old) (hn : valid new) :
    widens old new = true ↔ fits new (old.precision - old.scale) old.scale := by
  simp [widens, ho, hn, fits]
  simp [valid] at ho hn
  omega

theorem widens_iff {old new : Format} (ho : valid old) (hn : valid new) :
    widens old new = true ↔ ∀ w f, fits old w f → fits new w f := by
  rw [boundary_iff ho hn]
  simp [valid] at ho
  unfold fits
  constructor
  · intro capacity w f value
    omega
  · intro all
    exact all _ _ (by omega)

/-- Finite enumeration used by the Rust differential test. -/
def formats : List Format :=
  (List.range 28).flatMap fun p =>
    (List.range (p+2)).map fun s => ⟨p+1, s⟩

theorem formats_iff (f : Format) : f ∈ formats ↔ valid f = true := by
  obtain ⟨p, s⟩ := f
  simp [formats, valid]
  constructor
  · rintro ⟨i, _, _⟩
    omega
  · intro h
    exact ⟨p - 1, by omega, by omega⟩

end LibraryDomain.Decimal
