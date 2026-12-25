import Lean.Elab.BuiltinEvalCommand
import Lean.Util.CollectAxioms
import LibraryDomain.Concurrency
import LibraryDomain.Decimal
import LibraryDomain.DependencySql
import LibraryDomain.HistorySql
import LibraryDomain.Record
import LibraryDomain.Schema
import LibraryDomain.Slots

open Lean

-- Audit transitive dependencies, including private helpers. Kernel replay
-- alone accepts declarations that depend on new axioms or unfinished proofs.
def LibraryDomain.auditAxioms (root : Name) : Elab.Command.CommandElabM Unit := do
  let header := (← getEnv).header
  for name in header.moduleNames, data in header.moduleData do
    if root.isPrefixOf name then
      for decl in data.constants do
        for ax in ← collectAxioms decl.name do
          unless [``propext, ``Classical.choice, ``Quot.sound].contains ax do
            throwError "{decl.name} depends on forbidden axiom {ax}"

run_cmd LibraryDomain.auditAxioms `LibraryDomain
