import Std

/-!
Deletion of a batch of properties from one database. Formula inputs have
already been extracted from a well-formed expression. A rollup's via field
is local; its target may be remote. IDs are the fields.id primary keys.
-/
namespace LibraryDomain.Schema

inductive Kind where
  | plain
  | formula (inputs : List Nat)
  | rollup (via target : Nat)

structure Field where
  tenant : Nat
  db : Nat
  id : Nat
  kind : Kind

structure Removal where
  tenant : Nat
  db : Nat
  ids : List Nat

def drops (c : Removal) (f : Field) : Bool :=
  f.tenant == c.tenant && f.db == c.db && c.ids.contains f.id

def survivors (c : Removal) (schema : List Field) : List Field :=
  schema.filter fun f => !drops c f

/-- Executable check, in the same cases as PropertySchema::validate_removal. -/
def conflicts (c : Removal) (f : Field) : Bool :=
  let sameDb := f.db == c.db
  if f.tenant != c.tenant || (sameDb && c.ids.contains f.id) then false
  else match f.kind with
    | .plain => false
    | .formula inputs => sameDb && inputs.any c.ids.contains
    | .rollup via target => (sameDb && c.ids.contains via) || c.ids.contains target

def allows (c : Removal) (loaded : List Field) : Bool :=
  loaded.all fun f => !conflicts c f

/-- Graph specification, independent of the deletion algorithm. -/
def inputs (f : Field) : List Nat :=
  match f.kind with
  | .plain => []
  | .formula ids => ids
  | .rollup via target => [via, target]

def edge (f : Field) (tenant db id : Nat) : Prop :=
  f.tenant = tenant ∧
    match f.kind with
    | .plain => False
    | .formula ids => f.db = db ∧ id ∈ ids
    | .rollup via target => (f.db = db ∧ id = via) ∨ id = target

def Closed (schema : List Field) : Prop :=
  ∀ f ∈ schema, ∀ id ∈ inputs f,
    ∃ g ∈ schema, g.id = id ∧ edge f g.tenant g.db g.id

theorem conflicts_iff (c : Removal) (f : Field) :
    conflicts c f = true ↔
      drops c f = false ∧ ∃ id ∈ c.ids, edge f c.tenant c.db id := by
  cases h : f.kind <;>
    simp [conflicts, drops, edge, h, List.any_eq_true] <;> grind

theorem allows_iff (c : Removal) (loaded : List Field) :
    allows c loaded = true ↔
      ∀ f ∈ loaded, drops c f = false → ∀ id ∈ c.ids, ¬ edge f c.tenant c.db id := by
  simp only [allows, List.all_eq_true, Bool.not_eq_true']
  simp only [← Bool.not_eq_true, conflicts_iff]
  grind

/-- The storage adapter must supply every dependent of a deleted field.
Unrelated rows need not be loaded or even belong to this database. -/
def Covers (c : Removal) (schema loaded : List Field) : Prop :=
  ∀ f ∈ schema, ∀ g ∈ schema, drops c g = true →
    edge f g.tenant g.db g.id → f ∈ loaded

theorem removal_preserves_closed {c : Removal} {schema loaded : List Field}
    (before : Closed schema) (covers : Covers c schema loaded)
    (accepted : allows c loaded = true) : Closed (survivors c schema) := by
  intro f hf id hi
  obtain ⟨hf, keep⟩ := List.mem_filter.mp hf
  obtain ⟨g, hg, eq, ref⟩ := before f hf id hi
  refine ⟨g, List.mem_filter.mpr ⟨hg, ?_⟩, eq, ref⟩
  by_cases hd : drops c g = true
  · have ok := (allows_iff ..).mp accepted f (covers f hf g hg hd ref) (by simpa using keep)
    simp [drops] at hd
    exact (ok g.id hd.2 (by rw [← hd.1.1, ← hd.1.2]; exact ref)).elim
  · simp [hd]

/-- Conversely, for a batch of actual primary keys in this database, a
rejection cannot be spurious. In particular a removed owner does not block
its own inputs from being removed in the same batch. -/
theorem closed_implies_allowed {c : Removal} {schema loaded : List Field}
    (subset : ∀ f ∈ loaded, f ∈ schema)
    (keys : ∀ g ∈ schema, g.id ∈ c.ids → drops c g = true)
    (after : Closed (survivors c schema)) : allows c loaded = true := by
  apply (allows_iff ..).mpr
  intro f hf keep id hi ref
  have survivor : f ∈ survivors c schema := by
    exact List.mem_filter.mpr ⟨subset f hf, by simp [keep]⟩
  have need : id ∈ inputs f := by
    cases h : f.kind <;> simp [inputs, edge, h] at ref ⊢ <;> grind
  obtain ⟨g, hg, rfl, _⟩ := after f survivor id need
  obtain ⟨mem, stay⟩ := List.mem_filter.mp hg
  simp [keys g mem hi] at stay

/-- Endpoints of a relationships row. A generated inverse has no second row. -/
structure Relation where
  tenant : Nat
  source : Nat
  field : Nat
  target : Nat
  inverse : Option Nat

/-- The schema is read at one snapshot. Every remote rollup follows
an existing forward or inverse relation to the target's database. -/
def Linked (schema : List Field) (rels : List Relation) : Prop :=
  ∀ f ∈ schema, ∀ g ∈ schema, ∀ via,
    f.kind = .rollup via g.id → f.db ≠ g.db →
    ∃ r ∈ rels, r.tenant = f.tenant ∧
      ((r.source = f.db ∧ r.field = via ∧ r.target = g.db) ∨
       (r.target = f.db ∧ r.inverse = some via ∧ r.source = g.db))

/-- Predicate corresponding to the dependent fields query in
PropertyRepositoryImpl::clear_removed_values, after decoding known kinds. -/
def load (c : Removal) (schema : List Field) (rels : List Relation) : List Field :=
  schema.filter fun f =>
    f.tenant == c.tenant &&
    match f.kind with
    | .plain => false
    | .formula _ => f.db == c.db
    | .rollup .. =>
      f.db == c.db || rels.any fun r => r.tenant == c.tenant &&
        ((r.source == f.db && r.target == c.db) ||
         (r.source == c.db && r.target == f.db && r.inverse.isSome))

theorem load_covers {schema : List Field} {rels : List Relation}
    (linked : Linked schema rels) (c : Removal) :
    Covers c schema (load c schema rels) := by
  intro f hf g hg hd ref
  simp [drops] at hd
  refine List.mem_filter.mpr ⟨hf, ?_⟩
  cases h : f.kind with
  | plain => simp [edge, h] at ref
  | formula ids => simp [edge, h] at ref; simp; grind
  | rollup via target =>
    simp [edge, h] at ref
    simp [List.any_eq_true]
    by_cases same : f.db = g.db
    · grind
    · obtain ⟨r, hr, tenant, direction⟩ := linked f hf g hg via (by grind) same
      refine ⟨by grind, Or.inr ⟨r, hr, ?_⟩⟩
      rcases direction with forward | reverse
      · grind
      · simp [reverse.2.1]; grind

/-- For a well-formed snapshot and scoped keys, the two-stage check is
both sufficient and necessary for preserving all known references. -/
theorem removal_iff_closed {c : Removal} {schema : List Field} {rels : List Relation}
    (before : Closed schema) (linked : Linked schema rels)
    (keys : ∀ g ∈ schema, g.id ∈ c.ids → drops c g = true) :
    allows c (load c schema rels) = true ↔ Closed (survivors c schema) := by
  exact ⟨removal_preserves_closed before (load_covers linked c),
    closed_implies_allowed (fun _ hf => (List.mem_filter.mp hf).1) keys⟩

end LibraryDomain.Schema
