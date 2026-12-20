import LibraryDomain
import Lean.Data.Json
import Lean.Elab.Deriving.FromToJson

/-!
Executable witnesses for domain/tests/lean_conformance.rs. Expected
decisions and outputs come directly from the functions used in the proofs.
-/
open Lean LibraryDomain LibraryDomain.Record

deriving instance ToJson for Cell, Entry, Kind, Schema.Kind, Schema.Field, Decimal.Format

inductive Sample where
  | decimal (formats : List Decimal.Format) (allowed : List (List Bool))
  | create (auto : Bool) (input : Option Cell) (expected : Option Row)
  | patch (fields : List Kind) (before edits : Row) (expected : Option Row)
  | replace (before edits : Row) (accepted : Bool) (expected : Row)
  | removal (ids : List Nat) (loaded : List Schema.Field) (accepted : Bool)
  | slot (used : List Nat) (expected : Option Nat)
  deriving ToJson

def emit (s : Sample) : IO Unit := IO.println (toJson s).compress

def subsets : List Nat → List (List Nat)
  | [] => [[]]
  | x :: xs => let rest := subsets xs; rest ++ rest.map (x :: ·)

def slotCases : IO Unit := do
  let full := List.range 51
  for used in subsets (List.range 7) ++ [full, [0, 0, 2, 51]] ++ full.map full.erase do
    emit (.slot used (Slots.firstFree 51 used))

def removalCases : IO Unit := do
  let mut loaded := []
  for (tenant, db) in [(0, 0), (0, 1), (1, 0), (1, 1)] do
    for f in [Schema.Field.mk tenant db 2 (.formula [0, 1]),
              ⟨tenant, db, 3, .rollup 0 1⟩,
              ⟨tenant, db, 4, .plain⟩] do
      for ids in subsets [0, 1, 2, 3, 4] do
        emit (.removal ids [f] (Schema.allows ⟨0, 0, ids⟩ [f]))
      loaded := {f with id := loaded.length + 2} :: loaded
  for ids in subsets [0, 1, 2, 3, 4] do
    emit (.removal ids loaded (Schema.allows ⟨0, 0, ids⟩ loaded))

def patch (fields : List Kind) (before edits : Row) : IO Unit := do
  let schema := fun i => (fields[i]?).getD .blocked
  emit (.patch fields before edits (plan (patchCheck schema 0) before edits))

def replace (before edits : Row) : IO Unit := do
  let (ok, result) := updateMany before edits
  emit (.replace before edits ok result)

def recordCases : IO Unit := do
  -- Tag 0 is String, 1 is Integer and 2 is Boolean. ID 0 is the DataId.
  let writable : List Cell := [.unset, .scalar 0 0, .scalar 0 1, .scalar 1 0,
    .scalar 2 0, .ident 0, .ident 1, .ident 2]
  for auto in [false, true] do
    for input in none :: writable.map some do
      emit (.create auto input (createId auto 0 0 input))
  let stored := writable ++ [.locked 0, .locked 1]
  let kinds : List Kind := [.scalar 0, .scalar 1, .scalar 2, .ident true, .ident false, .blocked]
  let first : Entry := ⟨1, .scalar 0 1⟩
  let last : Entry := ⟨2, .unset⟩
  for prior in none :: stored.map some do
    let row := [⟨1, .scalar 0 0⟩] ++ prior.toList.map (Entry.mk 0) ++
      [⟨2, .scalar 1 1⟩, ⟨3, .locked 0⟩]
    for value in stored do
      let change : Entry := ⟨0, value⟩
      for edits in [[change], [first, change, last], [first, change, first]] do
        replace row edits
    for kind in kinds do
      let fields := [kind, .scalar 0, .scalar 1, .scalar 0]
      for value in writable do
        let change : Entry := ⟨0, value⟩
        for edits in [[change], [first, change, last], [first, change, first]] do
          patch fields row edits
  let row : Row := [⟨1, .scalar 0 0⟩]
  for edits in [[], [first, last], [last, first], [first, ⟨9, .unset⟩]] do
    patch [.blocked, .scalar 0, .scalar 1] row edits
    replace row edits
  -- Exercise the actual key and value adapters at every insertion point.
  -- The reverse order exposes accidental sorting or moving an existing key.
  let fields := List.replicate 16 (Kind.scalar 1)
  let updates := (List.range fields.length).reverse.map fun k =>
    Entry.mk k (if k % 3 == 0 then .unset else .scalar 1 (100 + k))
  for n in List.range (fields.length + 1) do
    let before := (List.range n).map fun k => Entry.mk k (.scalar 1 k)
    for edits in [updates, updates.filter (fun e => e.key % 2 == 0)] do
      patch fields before edits
      replace before edits

def main : IO Unit := do
  let formats := Decimal.formats
  emit (.decimal formats (formats.map fun old => formats.map (Decimal.widens old)))
  slotCases
  removalCases
  recordCases
