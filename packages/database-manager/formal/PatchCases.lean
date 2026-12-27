import LibraryDomain.Isolation
import Lean.Data.Json
import Lean.Elab.Deriving.FromToJson

/-! Executable witnesses used by the MySQL test in tests/record_context.rs.
The test uses decimal strings as tokens for names and property payloads. -/
open Lean LibraryDomain.Sql LibraryDomain.Transaction

structure Example where
  dual : Bool
  base : Nat
  expected : Option Nat
  interrupt : Bool
  returned : Option Nat
  stored : Nat
  name : Nat
  kept_time : Bool
  legacy : List (Option Nat)
  canonical : List (Option Nat)
  archived : List (Nat × List (Option Nat))
  deriving ToJson

def exampleFor (dual : Bool) (base : Nat) (expected : Option Nat) (interrupt : Bool) : IO Example := do
  let initial : Values := {
    legacy := fun i => if i.val < 3 then some (10 + i.val) else none
    canonical := fun i => if dual && i < 3 then some ⟨0, 1, 1, 10 + i⟩ else none }
  let key : Key := ⟨0, 1, 2⟩
  let db : Store := fun k => if k = key then some ⟨⟨⟨base, 20, 0⟩, initial⟩, []⟩ else none
  -- Update an existing value, insert a missing value, clear a third,
  -- and omit property 2. The trigger interrupts the final legacy clear.
  -- Distinguish the old timestamp (0), application (1) and SQL statement clocks.
  let edits : List Edit := [⟨0, 0, some ⟨30, ⟨0, 1, 1, 30⟩⟩, 3⟩,
                            ⟨3, 3, some ⟨33, ⟨0, 1, 1, 33⟩⟩, 4⟩, ⟨1, 1, none, 5⟩]
  let p : Patch := ⟨key, expected, 21, 1, 2, dual, edits, 4, by
    intro _; simp [edits] <;> decide⟩
  let clear := (program p).findIdx fun
    | .legacy e => e.value.isNone
    | _ => false
  let stop := if interrupt then some clear else none
  let (after, returned) := run ⟨p, stop⟩ db
  let some row := after key | throw (IO.userError "patch deleted the record")
  let values := row.live.values
  let slots : List (Fin 51) := [0, 1, 2, 3]
  return ⟨dual, base, expected, interrupt, returned, row.live.header.version, row.live.header.name,
   row.live.header.time == 0, slots.map values.legacy,
   [0, 1, 2, 3].map (fun i => (values.canonical i).map Envelope.payload),
   row.history.map (fun old => (old.header.version, slots.map old.values.legacy))⟩

def main : IO Unit := do
  for dual in [false, true] do
    for (v, expected, interrupt) in [
        (1, some 1, false), (7, none, false), (7, some 6, false), (7, some 8, false),
        (7, some 7, true), (maxVersion - 1, some (maxVersion - 1), false),
        (maxVersion, some maxVersion, false), (maxVersion, none, false)] do
      IO.println (toJson (← exampleFor dual v expected interrupt)).compress
