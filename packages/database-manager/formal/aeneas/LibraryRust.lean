import LibraryDomain
import Lean.Util.FoldConsts
import LibraryRust.Generated
import LibraryRust.Decimal
import LibraryRust.Record
import LibraryRust.Patch
import LibraryRust.Batch
import LibraryRust.Schema
import LibraryRust.Slots

-- Include the generated definitions as well as theorems. An unsupported
-- Rust call might otherwise be silently accepted as an external axiom.
run_cmd LibraryDomain.auditAxioms `LibraryRust

-- Start at theorem statements, never proof bodies or compiler-generated
-- equation lemmas. Follow local definitions, including the generated
-- loop bodies, to cover Rust calls made inside larger operations.
open Lean in
run_cmd do
  let env ← getEnv
  let mut required : NameSet := {}
  let mut pending := #[]
  for mod in env.header.moduleNames, data in env.header.moduleData do
    if !(`LibraryRust).isPrefixOf mod then continue
    for decl in data.constants do
      if let .defnInfo f := decl then
        if f.name.getPrefix == `library_rules then
          required := required.insert f.name
      if let .thmInfo thm := decl then
        if thm.name.getPrefix == mod then
          pending := pending ++ thm.type.getUsedConstants
  let mut seen : NameSet := {}
  while !pending.isEmpty do
    let dep := pending.back!
    pending := pending.pop
    if seen.contains dep then continue
    seen := seen.insert dep
    if (`LibraryRust).isPrefixOf dep || (`library_rules).isPrefixOf dep then
      if let some (.defnInfo f) := env.find? dep then
        pending := pending ++ f.value.getUsedConstants
  if required.isEmpty then throwError "No generated Rust functions found"
  for fnName in required do
    unless seen.contains fnName do
      throwError "{fnName} is not covered by a theorem statement"
