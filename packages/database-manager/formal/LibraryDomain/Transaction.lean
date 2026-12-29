import LibraryDomain.PatchSql

/-!
One call to RecordUnitOfWork::patch_atomically. A store is indexed by the
three non-null keys. This also makes the data uniqueness assumption explicit.
History records the logical inputs to archive_locked_row, not its encoding.
-/
namespace LibraryDomain.Transaction
open Sql

structure Patch where
  key : Key
  expected : Option Nat
  name : Nat
  time : Nat
  /-- Server time at the header UPDATE. The explicit binding takes precedence. -/
  casTime : Nat
  dual : Bool
  edits : List Edit
  archiveCount : Nat
  /-- The storage guard aborts unsupported slots before a successful commit. -/
  supported : dual = false → ∀ e ∈ edits, e.slot.val < 51

structure Values where
  legacy : Fin 51 → Option Nat
  canonical : Nat → Option Envelope

structure Image where
  header : Header
  values : Values

structure Record where
  live : Image
  history : List Image

abbrev Store := Key → Option Record

/-- Declarative postcondition, independent of the SQL evaluator. -/
def edit (dual : Bool) (before : Values) (e : Edit) : Values where
  legacy i := if e.legacySlot = some i then e.value.map Encoded.legacy else before.legacy i
  canonical p := if dual ∧ p = e.property then e.value.map Encoded.canonical
                 else before.canonical p

/-- A canonical-only edit issues no UPDATE on the data table. -/
def editTime (time : Nat) (v : Values) (e : Edit) : Nat :=
  match e.legacySlot with
  | some i => slotTimestamp time (v.legacy i) e
  | none => time

/- The last legacy write that changes a value supplies the timestamp.
With no such write, the explicitly bound application time survives. -/
def finalTime (dual : Bool) : List Edit → Values → Nat → Nat
  | [], _, time => time
  | e :: es, v, time =>
    finalTime dual es (edit dual v e) (editTime time v e)

def revised (p : Patch) (old : Record) : Record where
  live := ⟨⟨old.live.header.version + 1, p.name, finalTime p.dual p.edits old.live.values p.time⟩,
           p.edits.foldl (edit p.dual) old.live.values⟩
  history := old.live :: old.history

theorem omitted (before : Values) (dual : Bool) (es : List Edit) (slot : Fin 51) (id : Nat)
    (absent : ∀ e ∈ es, e.legacySlot ≠ some slot ∧ id ≠ e.property) :
    (es.foldl (edit dual) before).legacy slot = before.legacy slot ∧
    (es.foldl (edit dual) before).canonical id = before.canonical id := by
  induction es generalizing before with
  | nil => simp
  | cons e es ih =>
    simp only [List.forall_mem_cons] at absent
    rw [List.foldl_cons, (ih _ absent.2).1, (ih _ absent.2).2]
    simp [edit, absent.1.1, absent.1.2]

/-- At the last write to a property and its assigned slot both encodings
reflect that edit, including deletion. No assumption about previous values. -/
theorem dual_write (before : Values) (xs ys : List Edit) (e : Edit)
    (slot : Fin 51) (column : e.legacySlot = some slot)
    (last : ∀ later ∈ ys, later.legacySlot ≠ some slot ∧ e.property ≠ later.property) :
    let after := (xs ++ e :: ys).foldl (edit true) before
    after.legacy slot = e.value.map Encoded.legacy ∧
    after.canonical e.property = e.value.map Encoded.canonical := by
  simp only [List.foldl_append, List.foldl_cons]
  rw [(omitted _ true ys _ _ last).1, (omitted _ true ys _ _ last).2]
  simp [edit, column]

/-- Both Set and Clear of an extended property change the canonical value
without touching any physical slot or the timestamp of the last data UPDATE. -/
theorem canonical_only (before : Values) (e : Edit) (time : Nat) (ext : 51 ≤ e.slot.val) :
    let after := edit true before e
    after.legacy = before.legacy ∧ after.canonical e.property = e.value.map Encoded.canonical ∧
      editTime time before e = time := by
  simp [edit, editTime, (extended_slot e).mpr ext]

theorem legacy_only (before : Values) (es : List Edit) :
    (es.foldl (edit false) before).canonical = before.canonical := by
  induction es generalizing before with
  | nil => rfl
  | cons e es ih => rw [List.foldl_cons, ih]; simp [edit]

def replace (db : Store) (key : Key) (r : Record) : Store :=
  fun k => if k = key then some r else db k

/-- Value writes split at the SQL statement boundary, including in dual mode. -/
inductive Op where
  | phase (stage : Stage)
  | lockValue (e : Edit)
  | canonical (e : Edit)
  | legacy (e : Edit)
  | parent (e : Edit)

def writes (dual : Bool) (e : Edit) : List Op :=
  (if dual then [.lockValue e, .canonical e] else []) ++
    (if e.legacySlot.isSome then [.legacy e] else [])

theorem extended_writes (e : Edit) (ext : 51 ≤ e.slot.val) :
    writes true e = [.lockValue e, .canonical e] := by
  simp [writes, (extended_slot e).mpr ext]

def expand (p : Patch) : Stage → List Op
  | .changes => p.edits.flatMap (writes p.dual)
  | .parents => p.edits.map Op.parent
  | stage => [.phase stage]

def program (p : Patch) := Source.patch.flatMap (expand p)

/-- This equation is checked against the inlined Rust bodies, including
the early returns, the transaction executor, and propagation of errors. -/
theorem program_order (p : Patch) :
    program p =
      [.phase .validate, .phase .beginTx, .phase .relations, .phase .fields,
       .phase .lockRow, .phase .readVersion, .phase .checkExpected, .phase .increment,
       .phase .archive, .phase .updateRow, .phase .checkCount] ++
      (p.edits.flatMap (writes p.dual) ++
      (p.edits.map Op.parent ++ [.phase .commit])) := by
  rfl

/-- Projection of the public and private state at an arbitrary existing
key. Helpers can fail at any step. Only commit publishes the private state. -/
structure Tx where
  visible : Record
  pending : Record

def headerOf (row : Cells) : Header :=
  ⟨(row .record_version).getD 0, (row .name).getD 0, (row .updated_at).getD 0⟩

def snapshot (k : Key) (live : Image) (count : Nat) : Image :=
  {live with header := headerOf (archive k live.header count)}

private theorem snapshot_eq (k : Key) (live : Image) (count : Nat) :
    snapshot k live count = live := by
  unfold snapshot
  rw [archived_header]
  rfl

def envelopeOf (row : Cells) : Envelope :=
  ⟨(row .type_key).getD 0, (row .type_version).getD 0,
   (row .value_encoding_version).getD 0, (row .value).getD 0⟩

def cas (p : Patch) (base : Nat) (k : Key) (h : Header) : Option Header :=
  let args := headerArgs p.key base ⟨base + 1, p.name, p.time⟩
  (update Source.updateRow args (dataRow k h none) p.casTime).map headerOf

def setCanonical (target k : Key) (e : Edit) (v : Values) : Values :=
  { v with canonical := fun prop =>
      let old := (v.canonical prop).map (valueRow k prop)
      (changeValue (valueStmt e) (editArgs target e) k prop old).map envelopeOf }

def setLegacy (target k : Key) (e : Edit) (live : Image) : Image :=
  let v := live.values
  match e.legacySlot with
  | none => live
  | some slot =>
    let old := dataRow k live.header (v.legacy slot)
    let row := (update (slotStmt e) (editArgs target e) old e.slotTime).getD old
    ⟨headerOf row, {v with legacy := fun i => if slot = i then row .slot else v.legacy i}⟩

def step (p : Patch) (base : Nat) (k : Key) (t : Tx) (op : Op) : Tx :=
  let r := t.pending
  let h := r.live.header
  let v := r.live.values
  match op with
  | .phase .archive =>
    if k = p.key then
      { t with pending.history := snapshot k r.live p.archiveCount :: r.history }
    else t
  | .phase .updateRow =>
    { t with pending.live.header := (cas p base k h).getD h }
  | .canonical e => { t with pending.live.values := setCanonical p.key k e v }
  | .legacy e => { t with pending.live := setLegacy p.key k e r.live }
  | .phase .commit => { t with visible := r }
  | _ => t

theorem cas_result (p : Patch) (base : Nat) (k : Key) (h : Header) :
    cas p base k h = if k = p.key ∧ h.version = base
      then some ⟨base + 1, p.name, p.time⟩ else none := by
  simp only [cas, compare_and_swap]
  split <;> rfl

/-- The caller tests rows_affected() == 1. Exactly the locked row changes,
even when every other row starts with the same name and version. -/
theorem exactly_one (db : Store) (p : Patch) (old : Record) (found : db p.key = some old) :
    ∀ k, (∃ r h, db k = some r ∧ cas p old.live.header.version k r.live.header = some h ∧
      h.version ≠ r.live.header.version) ↔ k = p.key := by
  intro k
  simp only [cas_result]
  constructor
  · rintro ⟨r, h, _, hcas, _⟩
    split at hcas <;> simp_all
  · rintro rfl
    exact ⟨old, ⟨old.live.header.version + 1, p.name, p.time⟩, found, by simp, by simp⟩

private theorem write_one (p : Patch) (base : Nat) (k : Key) (t : Tx) (e : Edit) :
    (writes p.dual e).foldl (step p base k) t =
      if k = p.key then
        { t with pending.live.values := edit p.dual t.pending.live.values e
                 pending.live.header.time :=
                   editTime t.pending.live.header.time t.pending.live.values e }
      else t := by
  have canon (k : Key) (prop : Nat) (old : Option Envelope) :
      (changeValue (valueStmt e) (editArgs p.key e) k prop (old.map (valueRow k prop))).map
        envelopeOf = if k = p.key ∧ prop = e.property then e.value.map Encoded.canonical else old := by
    rw [value_exactly]
    generalize (if k = p.key ∧ prop = e.property then e.value.map Encoded.canonical else old) = a
    cases a <;> rfl
  have unchanged (slot : Fin 51) (f : Fin 51 → Option Nat) :
      (fun i => if slot = i then f slot else f i) = f := by
    funext i; split <;> simp_all
  cases col : e.legacySlot <;> cases mode : p.dual <;> by_cases hit : k = p.key <;>
    simp [writes, step, setLegacy, setCanonical, edit, editTime, col, hit, slot_exactly, canon,
      dataRow, headerOf, unchanged]

private theorem write_all (p : Patch) (base : Nat) (k : Key) (t : Tx) (es : List Edit) :
    (es.flatMap (writes p.dual)).foldl (step p base k) t =
      if k = p.key then
        { t with pending.live.values := es.foldl (edit p.dual) t.pending.live.values
                 pending.live.header.time :=
                   finalTime p.dual es t.pending.live.values t.pending.live.header.time }
      else t := by
  induction es generalizing t with
  | nil => simp [finalTime]
  | cons e es ih =>
    rw [List.flatMap_cons, List.foldl_append, write_one, ih]
    split <;> rfl

private theorem check_parents (p : Patch) (base : Nat) (k : Key) (t : Tx) (es : List Edit) :
    (es.map Op.parent).foldl (step p base k) t = t := by
  induction es with
  | nil => rfl
  | cons e es ih => exact ih

def execute (p : Patch) (base : Nat) (ops : List Op) (db : Store) : Store :=
  fun k => (db k).map fun r => (ops.foldl (step p base k) ⟨r, r⟩).visible

/-- Effect of executing the entire program. run in Isolation.lean accounts
for the precondition, exhaustion and failures before reaching COMMIT. -/
theorem full_effect (p : Patch) (db : Store) (old : Record) (found : db p.key = some old) :
    execute p old.live.header.version (program p) db = replace db p.key (revised p old) := by
  funext k
  simp only [execute, program_order, List.foldl_append, List.foldl_cons, List.foldl_nil,
    write_all, check_parents, replace]
  by_cases hit : k = p.key
  · subst k
    simp [found, step, snapshot_eq, cas_result, revised]
  · cases h : db k <;> simp [step, hit, cas_result]

end LibraryDomain.Transaction
