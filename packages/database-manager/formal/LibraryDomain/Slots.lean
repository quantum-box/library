import Std

/-!
The field_num allocator and logical values of one database. Rust allocates
51 slots by default or 256 in extended mode. These proofs cover both bounds.
-/
namespace LibraryDomain.Slots

def firstFree (capacity : Nat) (used : List Nat) : Option Nat :=
  (List.range capacity).find? fun i => !used.contains i

theorem firstFree_some (capacity i : Nat) (used : List Nat) :
    firstFree capacity used = some i ↔
      i < capacity ∧ i ∉ used ∧ ∀ j < i, j ∈ used := by
  simp [firstFree, List.find?_eq_some_iff_getElem]
  grind

theorem firstFree_none (capacity : Nat) (used : List Nat) :
    firstFree capacity used = none ↔ ∀ i < capacity, i ∈ used := by
  simp [firstFree]

/-- Rows and slots are indexed independently. SQL NULL is represented by none. -/
structure Table (α : Type) where
  used : List Nat
  value : Nat → Nat → Option α

variable {α : Type} {n : Nat} {t : Table α}

def Valid (n : Nat) (t : Table α) : Prop :=
  t.used.Nodup ∧ (∀ i ∈ t.used, i < n) ∧
    ∀ row i, i ∉ t.used → t.value row i = none

def reserve (t : Table α) (i : Nat) : Table α :=
  { t with used := i :: t.used }

def write (t : Table α) (r i : Nat) (v : Option α) : Table α :=
  { t with value := fun row slot =>
      if row = r ∧ slot = i then v else t.value row slot }

def release (t : Table α) (removed : List Nat) : Table α :=
  { used := t.used.filter (fun i => !removed.contains i)
    value := fun row i => if i ∈ removed then none else t.value row i }

theorem release_clears (t : Table α) (removed : List Nat) (row i : Nat) (h : i ∈ removed) :
    (release t removed).value row i = none := by
  simp [release, h]

theorem release_keeps (t : Table α) (removed : List Nat) (row i : Nat) (h : i ∉ removed) :
    (release t removed).value row i = t.value row i := by
  simp [release, h]

/-- A serial history of successful operations, starting at any valid snapshot. -/
inductive Reachable (n : Nat) : Table α → Prop where
  | start {s} (valid : Valid n s) : Reachable n s
  | add {s i} (before : Reachable n s) (free : firstFree n s.used = some i) :
      Reachable n (reserve s i)
  | update {s r i v} (before : Reachable n s) (owned : i ∈ s.used) :
      Reachable n (write s r i v)
  | remove {s} (before : Reachable n s) (removed : List Nat) :
      Reachable n (release s removed)

theorem reachable_valid (history : Reachable n t) : Valid n t := by
  induction history with
  | start h => exact h
  | add _ free ih =>
    obtain ⟨lt, fresh, _⟩ := (firstFree_some ..).mp free
    obtain ⟨nd, bound, clean⟩ := ih
    simp only [Valid, reserve, List.nodup_cons, List.mem_cons]
    grind
  | update _ owned ih =>
    obtain ⟨nd, bound, clean⟩ := ih
    refine ⟨nd, bound, ?_⟩
    intro row i unused
    simp only [write] at unused ⊢
    split <;> grind
  | remove _ removed ih =>
    obtain ⟨nd, bound, clean⟩ := ih
    refine ⟨nd.filter _, ?_, ?_⟩
    · intro i hi
      exact bound i (List.mem_filter.mp hi).1
    · intro row i unused
      simp [release] at unused ⊢
      grind

/-- Even after interleaved writes and deletions, a newly allocated property
cannot expose the former owner's value in any row. -/
theorem allocation_empty (history : Reachable n t) {i : Nat}
    (free : firstFree n t.used = some i) (row : Nat) :
    (reserve t i).value row i = none :=
  (reachable_valid history).2.2 row i ((firstFree_some ..).mp free).2.1

end LibraryDomain.Slots
