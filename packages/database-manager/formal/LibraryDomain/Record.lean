import Std

/-!
A record is an ordered list, as in Data. An absent entry, an explicit
Clear (unset), and a read-only envelope (locked) are three distinct states.
Numeric tokens stand for IDs, type references, and normalized payloads.
-/
namespace LibraryDomain.Record

inductive Cell where
  | unset
  | scalar (tag payload : Nat)
  | ident (value : Nat)
  | locked (token : Nat)
  deriving DecidableEq, Repr

structure Entry where
  key : Nat
  cell : Cell
  deriving Repr

abbrev Row := List Entry
def keys (r : Row) := r.map Entry.key

def lookup : Row → Nat → Option Cell
  | [], _ => none
  | e :: es, k => if k = e.key then some e.cell else lookup es k

/-- Replace in place, appending only when absent (rules::put). -/
def put : Row → Entry → Row
  | [], e => [e]
  | x :: xs, e => if e.key = x.key then e :: xs else x :: put xs e

theorem lookup_put (r : Row) (e : Entry) (k : Nat) :
    lookup (put r e) k = if k = e.key then some e.cell else lookup r k := by
  induction r with
  | nil => simp [put, lookup]
  | cons x xs ih => simp [put]; split <;> simp [lookup, ih] <;> grind

theorem keys_put (r : Row) (e : Entry) :
    keys (put r e) = if e.key ∈ keys r then keys r else keys r ++ [e.key] := by
  induction r with
  | nil => simp [keys, put]
  | cons x xs ih =>
    simp only [keys, List.map_cons, List.mem_cons] at ih ⊢
    simp only [put]
    split <;> simp only [List.map_cons, List.cons_append, ih] <;> grind

theorem put_unique {r : Row} (unique : (keys r).Nodup) (e : Entry) :
    (keys (put r e)).Nodup := by
  rw [keys_put]
  split
  · exact unique
  · simp [List.nodup_append, unique]
    grind

theorem fold_unique {r : Row} (unique : (keys r).Nodup) (edits : Row) :
    (keys (edits.foldl put r)).Nodup := by
  induction edits generalizing r with
  | nil => exact unique
  | cons e es ih => exact ih (put_unique unique e)

theorem fold_omitted (r edits : Row) (k : Nat) (absent : k ∉ keys edits) :
    lookup (edits.foldl put r) k = lookup r k := by
  induction edits generalizing r with
  | nil => rfl
  | cons e es ih =>
    simp [keys] at absent
    rw [List.foldl_cons, ih _ (by simpa [keys] using absent.2), lookup_put, ite_eq_right absent.1]

theorem fold_edited (r edits : Row) (unique : (keys edits).Nodup) (e : Entry) (h : e ∈ edits) :
    lookup (edits.foldl put r) e.key = some e.cell := by
  induction edits generalizing r with
  | nil => simp at h
  | cons x xs ih =>
    simp only [keys, List.map_cons, List.nodup_cons] at unique
    rw [List.foldl_cons]
    rcases List.mem_cons.mp h with rfl | mem
    · rw [fold_omitted _ _ _ unique.1, lookup_put, ite_eq_left rfl]
    · exact ih _ unique.2 mem

abbrev Check := Nat → Option Cell → Cell → Bool

/-- All checks use the original record, before the first change is applied. -/
def plan (check : Check) (r edits : Row) : Option Row :=
  if (keys edits).Nodup ∧ edits.all (fun e => check e.key (lookup r e.key) e.cell) then
    some (edits.foldl put r)
  else none

variable {r edits next : Row} {check : Check}

theorem plan_iff :
    plan check r edits = some next ↔
      (keys edits).Nodup ∧ (∀ e ∈ edits, check e.key (lookup r e.key) e.cell = true) ∧
      edits.foldl put r = next := by
  simp [plan, List.all_eq_true, and_assoc]

theorem preserves_unique (unique : (keys r).Nodup) (ok : plan check r edits = some next) :
    (keys next).Nodup := by
  rw [← (plan_iff.mp ok).2.2]
  exact fold_unique unique edits

theorem omitted_unchanged (ok : plan check r edits = some next) (k : Nat)
    (absent : k ∉ keys edits) : lookup next k = lookup r k := by
  rw [← (plan_iff.mp ok).2.2, fold_omitted r edits k absent]

theorem edited_exactly (ok : plan check r edits = some next) (e : Entry) (he : e ∈ edits) :
    lookup next e.key = some e.cell := by
  obtain ⟨nd, _, rfl⟩ := plan_iff.mp ok
  exact fold_edited r edits nd e he

theorem effect (ok : plan check r edits = some next) (k : Nat) :
    lookup next k = lookup r k ∨
    ∃ v, lookup next k = some v ∧ check k (lookup r k) v = true := by
  by_cases h : k ∈ keys edits
  · obtain ⟨e, mem, rfl⟩ := List.mem_map.mp h
    exact .inr ⟨e.cell, edited_exactly ok e mem, (plan_iff.mp ok).2.1 e mem⟩
  · exact .inl (omitted_unchanged ok k h)

/-- The pre-resolved definition for a patch key. An unknown, out-of-scope,
or computed field is blocked. Inputs have passed their type-specific codecs. -/
inductive Kind where
  | scalar (tag : Nat)
  | ident (auto : Bool)
  | blocked

/-- Historical IDs win. A record predating an auto ID projects its DataId. -/
def visibleId (auto : Bool) (recordId : Nat) : Option Cell → Option Nat
  | some (.ident id) => some id
  | none | some .unset => if auto then some recordId else none
  | _ => none

def patchCheck (schema : Nat → Kind) (recordId : Nat) : Check :=
  fun k old v =>
    match schema k with
    | .blocked => false
    | .ident auto =>
      match v with
      | .ident id => visibleId auto recordId old == some id
      | _ => false
    | .scalar tag =>
      let compatible := fun c => match c with
        | .unset => true
        | .scalar t _ => t == tag
        | _ => false
      old.all compatible && compatible v

/-- Direct Data::update_many_property_data requires an existing entry.
Unlike a patch, it has no Property definition for an unset envelope. -/
def replaceCheck : Check := fun _ old v =>
  match old, v with
  | none, _ | some (.locked _), _ | _, .locked _ => false
  | some .unset, _ => true
  | some (.ident id), .ident id' => id == id'
  | some (.scalar t _), .scalar t' _ => t == t'
  | some (.scalar ..), .unset => true
  | _, _ => false

variable {schema : Nat → Kind} {recordId k : Nat}

theorem visible_id_preserved (ok : plan (patchCheck schema recordId) r edits = some next)
    {auto : Bool} (field : schema k = .ident auto) :
    visibleId auto recordId (lookup next k) = visibleId auto recordId (lookup r k) := by
  rcases effect ok k with same | ⟨v, changed, valid⟩
  · rw [same]
  · rw [changed]
    cases v <;> simp [patchCheck, field] at valid
    exact valid.symm

theorem blocked_unchanged (ok : plan (patchCheck schema recordId) r edits = some next)
    (field : schema k = .blocked) : lookup next k = lookup r k := by
  rcases effect ok k with same | ⟨v, _, valid⟩
  · exact same
  · simp [patchCheck, field] at valid

theorem locked_unchanged (ok : plan (patchCheck schema recordId) r edits = some next)
    {token : Nat} (locked : lookup r k = some (.locked token)) :
    lookup next k = some (.locked token) := by
  rcases effect ok k with same | ⟨v, _, valid⟩
  · exact same.trans locked
  · cases h : schema k <;> cases v <;> simp [patchCheck, locked, h, visibleId] at valid

/-- Failing anywhere, including on the last edit, leaves the whole row intact. -/
def updateMany (r edits : Row) : Bool × Row :=
  match plan replaceCheck r edits with
  | none => (false, r)
  | some changed => (true, changed)

theorem invalid_batch_unchanged
    (invalid : ¬(keys edits).Nodup ∨
      ∃ e ∈ edits, replaceCheck e.key (lookup r e.key) e.cell = false) :
    updateMany r edits = (false, r) := by
  unfold updateMany
  cases h : plan replaceCheck r edits with
  | none => rfl
  | some result =>
    obtain ⟨unique, allValid, _⟩ := plan_iff.mp h
    grind

theorem replace_protected (ok : plan replaceCheck r edits = some next) {value : Nat}
    (protectedCell : lookup r k = some (.ident value) ∨ lookup r k = some (.locked value)) :
    lookup next k = lookup r k := by
  rcases effect ok k with same | ⟨v, changed, valid⟩
  · exact same
  · rcases protectedCell with h | h <;> cases v <;>
      simp [replaceCheck, h] at valid <;> grind

theorem replace_keeps_keys (ok : plan replaceCheck r edits = some next) :
    keys next = keys r := by
  have member : ∀ row : Row, ∀ i, lookup row i ≠ none → i ∈ keys row := by
    intro row i
    induction row with
    | nil => simp [lookup]
    | cons e es ih => simp only [keys, List.map_cons, List.mem_cons, lookup] at *; grind
  obtain ⟨nd, checked, rfl⟩ := plan_iff.mp ok
  have subset : ∀ e ∈ edits, e.key ∈ keys r := by
    intro e he
    apply member
    intro absent
    have test := checked e he
    simp [replaceCheck, absent] at test
  clear checked nd ok
  induction edits generalizing r with
  | nil => rfl
  | cons e es ih =>
    have same : keys (put r e) = keys r := by
      rw [keys_put, ite_eq_left (subset e (by simp))]
    rw [List.foldl_cons, ih, same]
    intro x hx
    rw [same]
    exact subset x (by simp [hx])

/-- Shape of the known envelopes in a normalized row. Locked values are
opaque to the writer and therefore impose no type coercion. -/
def Fits (kind : Kind) : Cell → Prop
  | .scalar tag _ => kind = .scalar tag
  | .ident _ => ∃ auto, kind = .ident auto
  | .unset | .locked _ => True

def Typed (schema : Nat → Kind) (r : Row) : Prop :=
  ∀ k v, lookup r k = some v → Fits (schema k) v

theorem patch_preserves_types (before : Typed schema r)
    (ok : plan (patchCheck schema recordId) r edits = some next) :
    Typed schema next := by
  intro key cell found
  rcases effect ok key with same | ⟨v, set, valid⟩
  · exact before key cell (same.symm.trans found)
  · obtain rfl := Option.some.inj (found.symm.trans set)
    cases h : schema key <;> cases cell <;> simp [Fits, patchCheck, h] at valid ⊢
    grind

/-- Projection of create onto the single ID field. For ID input, unset
represents Clear or an empty typed ID; a different scalar kind remains invalid. -/
def createId (auto : Bool) (recordId k : Nat) (input : Option Cell) : Option Row :=
  match auto, input with
  | true, none | true, some .unset => some [⟨k, .ident recordId⟩]
  | false, none => some []
  | false, some .unset => some [⟨k, .unset⟩]
  | false, some (.ident id) => some [⟨k, .ident id⟩]
  | _, _ => none

theorem auto_id_exactly_once (recordId k : Nat) (input : Option Cell) (r : Row) :
    createId true recordId k input = some r ↔
      (input = none ∨ input = some .unset) ∧ r = [⟨k, .ident recordId⟩] := by
  cases input with
  | none => simp [createId, eq_comm]
  | some v => cases v <;> simp [createId, eq_comm]

theorem manual_id_is_input {input : Option Cell}
    (ok : createId false recordId k input = some r) : lookup r k = input := by
  cases input with
  | none => simp [createId] at ok; subst r; rfl
  | some v => cases v <;> simp [createId] at ok <;> subst r <;> simp [lookup]

/-- Serial history of accepted patches under the same definitions. -/
inductive Patches (schema : Nat → Kind) (recordId : Nat) (initial : Row) : Row → Prop where
  | start : Patches schema recordId initial initial
  | step {s t changes} (past : Patches schema recordId initial s)
      (ok : plan (patchCheck schema recordId) s changes = some t) :
      Patches schema recordId initial t

theorem history_preserves_id {auto : Bool} (field : schema k = .ident auto)
    (history : Patches schema recordId r next) :
    visibleId auto recordId (lookup next k) = visibleId auto recordId (lookup r k) := by
  induction history with
  | start => rfl
  | step _ ok ih => exact (visible_id_preserved ok field).trans ih

theorem history_preserves_shape (typed : Typed schema r) (unique : (keys r).Nodup)
    (history : Patches schema recordId r next) :
    Typed schema next ∧ (keys next).Nodup := by
  induction history with
  | start => exact ⟨typed, unique⟩
  | step _ ok ih => exact ⟨patch_preserves_types ih.1 ok, preserves_unique ih.2 ok⟩

end LibraryDomain.Record
