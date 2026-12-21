import LibraryDomain.Isolation

/-!
An interleaving of locking reads and releases. Uncommitted writes are
private by rollback. A release installs only the changes made since the
locking read. A transaction on a different key can finish in between.
-/
namespace LibraryDomain.Transaction
open Sql

abbrev Locks := Key → Option (Attempt × Store)

def acquire (locks : Locks) (a : Attempt) (db : Store) : Locks :=
  fun k => if k = a.patch.key then some (a, db) else locks k

def unlock (locks : Locks) (key : Key) : Locks :=
  fun k => if k = key then none else locks k

open Classical in
/-- Abstract write set, without assuming which keys the SQL changed.
No equality test on a store or record is performed by the application. -/
noncomputable def release (a : Attempt) (snapshot current : Store) : Store × Option Nat :=
  let result := run a snapshot
  (fun k => if result.1 k = snapshot k then current k else result.1 k, result.2)

theorem outside_key (a : Attempt) (db : Store) (k : Key) (other : k ≠ a.patch.key) :
    (run a db).1 k = db k := by
  cases h : (run a db).2 with
  | none => rw [rejected _ _ h]
  | some n =>
    obtain ⟨_, _, _, _, _, after⟩ := committed _ _ _ h
    simp [after, replace, other]

/-- Only the locked record has to agree. In particular an abort cannot
erase a commit made by someone else since this writer took its lock. -/
theorem release_eq (a : Attempt) (snapshot current : Store)
    (held : snapshot a.patch.key = current a.patch.key) :
    release a snapshot current = run a current := by
  have localResult : ((run a snapshot).1 a.patch.key, (run a snapshot).2) =
      ((run a current).1 a.patch.key, (run a current).2) := by
    rw [atomic, atomic, held]
    split
    · simp [held]
    · split <;> simp [replace, held]
  have proj := Prod.mk.inj localResult
  refine Prod.ext ?_ proj.2
  funext k
  by_cases eq : k = a.patch.key
  · subst k
    simp [release, proj.1, held]
    exact Eq.symm
  · simp [release, outside_key a _ _ eq]

/-- The engine supplies mutual exclusion and a current read when a
lock is granted. Independent attempts need not finish in start order.
The log includes aborted attempts so their replies are also checked. -/
inductive Schedule (initial : Store) : Store → Locks → List Attempt → Prop where
  | empty : Schedule initial initial (fun _ => none) []
  | start {db locks log} (a : Attempt) (prior : Schedule initial db locks log)
      (free : locks a.patch.key = none) :
      Schedule initial db (acquire locks a db) log
  | finish {db locks log} (a : Attempt) (snapshot : Store)
      (prior : Schedule initial db locks log)
      (owner : locks a.patch.key = some (a, snapshot)) :
      Schedule initial (release a snapshot db).1 (unlock locks a.patch.key) (log ++ [a])

variable {initial db : Store} {locks : Locks} {log : List Attempt}

theorem serializable (history : Schedule initial db locks log) :
    db = replay initial log ∧
      ∀ k a snapshot, locks k = some (a, snapshot) → snapshot k = db k := by
  induction history with
  | empty => simp [replay]
  | start a prior free ih =>
    refine ⟨ih.1, ?_⟩
    intro k b snapshot h
    unfold acquire at h
    split at h
    · simp_all
    · exact ih.2 _ _ _ h
  | @finish current active completed a snapshot prior owner ih =>
    have same := release_eq a snapshot current (ih.2 _ _ _ owner)
    rw [same]
    constructor
    · rw [ih.1]
      simp [replay]
    · intro k b view h
      unfold unlock at h
      split at h
      · contradiction
      · rename_i other
        rw [outside_key _ _ _ other]
        exact ih.2 _ _ _ h

/-- The state and the server-side outcome at each release coincide with
running the next patch after all previously completed attempts. -/
theorem release_in_order (history : Schedule initial db locks log)
    (a : Attempt) (snapshot : Store) (owner : locks a.patch.key = some (a, snapshot)) :
    release a snapshot db = run a (replay initial log) := by
  obtain ⟨state, stable⟩ := serializable history
  rw [release_eq a snapshot db (stable _ _ _ owner), state]

end LibraryDomain.Transaction
