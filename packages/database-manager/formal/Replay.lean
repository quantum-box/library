import LeanExport.Basic

open Lean

/-- Recheck the project theorems together with their transitive dependencies.
Loading overlapping sets of imports repeatedly in leanchecker can crash on
macOS. A single closed export can be replayed in an empty kernel. -/
def main (args : List String) : IO Unit := do
  let [name] := args | throw (IO.userError "expected a module name")
  let root := name.toName
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := root }] {}
  let mut targets := #[]
  for mod in env.header.moduleNames, data in env.header.moduleData do
    if root.isPrefixOf mod then
      for decl in data.constants do
        if let .thmInfo _ := decl then
          if root.isPrefixOf decl.name && !decl.name.isInternal then
            targets := targets.push decl.name
  if targets.isEmpty then
    throw (IO.userError s!"no theorems found in {root}")
  IO.println s!"Replaying {root} theorems and their dependencies"
  IO.FS.withTempFile fun output path => do
    IO.withStdout (IO.FS.Stream.ofHandle output) do
      LeanExport.dumpEnv env (some targets.toList)
    output.flush
    IO.print (← IO.Process.run {
      cmd := "leanchecker"
      args := #["--from-export", path.toString]
    })
