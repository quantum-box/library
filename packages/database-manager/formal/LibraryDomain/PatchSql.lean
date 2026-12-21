import LibraryDomain.SqlSource

namespace LibraryDomain.Sql

structure Key where
  tenant : Nat
  database : Nat
  record : Nat
  deriving DecidableEq

structure Header where
  version : Nat
  name : Nat
  time : Nat

structure Envelope where
  typeKey : Nat
  typeVersion : Nat
  encoding : Nat
  payload : Nat

/-- Two encodings of one Set. A Clear has neither encoding. -/
structure Encoded where
  legacy : Nat
  canonical : Envelope

structure Edit where
  property : Nat
  slot : Fin 256
  value : Option Encoded
  /-- Server time of the legacy UPDATE, at the column's precision. -/
  slotTime : Nat

/-- Slots 0 through 50 have physical columns. Other accepted slots live
only in property_values and never acquire a legacy slot by truncation. -/
def Edit.legacySlot (e : Edit) : Option (Fin 51) :=
  if h : e.slot.val < 51 then some ⟨e.slot.val, h⟩ else none

theorem extended_slot (e : Edit) :
    e.legacySlot = none ↔ 51 ≤ e.slot.val := by
  unfold Edit.legacySlot
  split <;> simp_all <;> omega

abbrev Cells := Column → Option Nat
abbrev Args := Param → Option Nat

def dataRow (k : Key) (h : Header) (slot : Option Nat) : Cells
  | .tenant_id => some k.tenant
  | .object_id => some k.database
  | .id => some k.record
  | .name => some h.name
  | .updated_at => some h.time
  | .record_version => some h.version
  | .slot => slot
  | _ => none

def valueRow (k : Key) (p : Nat) (v : Envelope) : Cells
  | .tenant_id => some k.tenant
  | .database_id => some k.database
  | .data_id => some k.record
  | .property_id => some p
  | .type_key => some v.typeKey
  | .type_version => some v.typeVersion
  | .value_encoding_version => some v.encoding
  | .value => some v.payload
  | _ => none

def keyArgs (k : Key) : Args
  | .tenant => some k.tenant
  | .database => some k.database
  | .record => some k.record
  | _ => none

def headerArgs (k : Key) (base : Nat) (new : Header) : Args
  | .previous => some base
  | .next => some new.version
  | .name => some new.name
  | .time => some new.time
  | other => keyArgs k other

def editArgs (k : Key) (e : Edit) : Args
  | .property => some e.property
  | .legacy => e.value.map Encoded.legacy
  | .typeKey => e.value.map (·.canonical.typeKey)
  | .typeVersion => e.value.map (·.canonical.typeVersion)
  | .encoding => e.value.map (·.canonical.encoding)
  | .payload => e.value.map (·.canonical.payload)
  | other => keyArgs k other

/-- SQL WHERE keeps only TRUE. In particular, NULL = NULL never passes. -/
def accepts (conditions : List Bind) (args : Args) (row : Cells) : Bool :=
  conditions.all fun (col, arg) => (row col).isSome && row col == args arg

/-- Each RHS is a parameter, NULL, or VALUES(column) from the proposed row.
The assignments here never read a previous assignment's destination. -/
def write {α : Type} (pairs : List (Column × α)) (rhs : α → Option Nat) (before : Cells) : Cells :=
  pairs.foldl (fun acc pair c => if c = pair.1 then rhs pair.2 else acc c) before

/-- The single record passed from archive_locked_row to push_values.
The count excludes computed fields and is supplied by archive_properties. -/
def archive (k : Key) (old : Header) (count : Nat) : Cells :=
  let args : Args := fun
    | .previous => some old.version
    | .name => some old.name
    | .time => some old.time
    | .count => some count
    | other => keyArgs k other
  write Source.archiveHeader args (fun _ => none)

theorem archived_header (k : Key) (old : Header) (count : Nat) :
    archive k old count = fun
      | .tenant_id => some k.tenant
      | .database_id => some k.database
      | .data_id => some k.record
      | .record_version => some old.version
      | .name => some old.name
      | .updated_at => some old.time
      | .property_count => some count
      | _ => none := by
  funext c; cases c <;> rfl

def locksData (query : Statement) (args : Args) (row : Cells) : Bool :=
  match query with
  | .lockData filters => accepts filters args row
  | _ => false

def locksValue (query : Statement) (args : Args) (row : Cells) : Bool :=
  match query with
  | .lockValue filters => accepts filters args row
  | _ => false

/-- data.updated_at has ON UPDATE CURRENT_TIMESTAMP. An explicit assignment
overrides it. A write with no changed column leaves the timestamp alone.
A missing result represents a nonmatching row, not a deletion. -/
def update (query : Statement) (args : Args) (row : Cells) (now : Nat) : Option Cells :=
  match query with
  | .updateData set filters =>
    if accepts filters args row then
      let written := write set args row
      if set.any (·.1 == .updated_at) then some written
      else if set.any (fun b => row b.1 != written b.1) then
        some (fun c => if c = .updated_at then some now else written c)
      else some written
    else none
  | _ => none

def inserted (query : Statement) (args : Args) : Cells :=
  match query with
  | .upsertValue insert _ => write insert args (fun _ => none)
  | _ => fun _ => none

/-- Effect at *any* primary key in property_values. The only unique
constraint on this table is (tenant_id, database_id, data_id, property_id). -/
def changeValue (query : Statement) (args : Args) (k : Key) (p : Nat)
    (old : Option Cells) : Option Cells :=
  match query with
  | .deleteValue filters => old.filter fun row => !accepts filters args row
  | .upsertValue _ overwrite =>
    let proposed := inserted query args
    if proposed .tenant_id = some k.tenant ∧ proposed .database_id = some k.database ∧
        proposed .data_id = some k.record ∧ proposed .property_id = some p then
      some (old.elim proposed (write overwrite proposed))
    else old
  | _ => old

theorem key_eq (k target : Key) :
    k = target ↔ k.tenant = target.tenant ∧ k.database = target.database ∧ k.record = target.record := by
  cases k; cases target; simp

theorem lock_exactly (target k : Key) (h : Header) (v : Option Nat) :
    locksData Source.lockRow (keyArgs target) (dataRow k h v) = true ↔ k = target := by
  simp [locksData, Source.lockRow, accepts, dataRow, keyArgs, key_eq]

theorem compare_and_swap (target k : Key) (base : Nat) (new old : Header) (v : Option Nat)
    (now : Nat) :
    update Source.updateRow (headerArgs target base new) (dataRow k old v) now =
      if k = target ∧ old.version = base then some (dataRow k new v) else none := by
  simp [update, Source.updateRow, accepts, dataRow, headerArgs, keyArgs, key_eq, and_assoc]
  split
  · congr 1; funext c; cases c <;> rfl
  · rfl

theorem value_lock_exactly (target k : Key) (e : Edit) (p : Nat) (v : Envelope) :
    locksValue Source.lockValue (editArgs target e) (valueRow k p v) = true ↔
      k = target ∧ p = e.property := by
  simp [locksValue, Source.lockValue, accepts, editArgs, keyArgs, valueRow, key_eq, and_assoc]

def slotStmt (e : Edit) := if e.value.isSome then Source.setSlot else Source.clearSlot

def slotTimestamp (t : Nat) (old : Option Nat) (e : Edit) : Nat :=
  if old = e.value.map Encoded.legacy then t else e.slotTime

theorem slot_exactly (target k : Key) (e : Edit) (h : Header) (old : Option Nat) :
    update (slotStmt e) (editArgs target e) (dataRow k h old) e.slotTime =
      if k = target then
        some (dataRow k {h with time := slotTimestamp h.time old e} (e.value.map Encoded.legacy))
      else none := by
  rcases e with ⟨p, slot, _ | val, now⟩ <;>
    simp [slotStmt, Source.setSlot, Source.clearSlot, update, accepts, dataRow,
      editArgs, keyArgs, key_eq, write, slotTimestamp] <;>
    split <;> try rfl
  all_goals split <;> congr 1 <;> funext c <;> cases c <;> rfl

def valueStmt (e : Edit) := if e.value.isSome then Source.upsert else Source.clearValue

theorem value_exactly (target k : Key) (e : Edit) (p : Nat) (old : Option Envelope) :
    changeValue (valueStmt e) (editArgs target e) k p (old.map (valueRow k p)) =
      (if k = target ∧ p = e.property then e.value.map Encoded.canonical else old).map
        (valueRow k p) := by
  rcases e with ⟨prop, slot, _ | val, now⟩
  · cases old <;> simp [valueStmt, Source.clearValue, changeValue, accepts,
      editArgs, keyArgs, key_eq, and_assoc] <;> split <;> simp_all [valueRow] <;> grind
  · have proposed :
        inserted Source.upsert (editArgs target ⟨prop, slot, some val, now⟩) =
          valueRow target prop val.canonical := by
      funext c; cases c <;> rfl
    unfold Source.upsert at proposed
    simp only [valueStmt, Option.isSome_some, ↓reduceIte, Source.upsert, changeValue, proposed]
    by_cases h : k = target ∧ p = prop
    · obtain ⟨rfl, rfl⟩ := h
      simp [valueRow]
      cases old <;> first | rfl | congr 1; funext c; cases c <;> rfl
    · simp [valueRow, key_eq, and_assoc] at h ⊢
      grind

end LibraryDomain.Sql
