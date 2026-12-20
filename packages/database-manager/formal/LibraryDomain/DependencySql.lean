import LibraryDomain.SqlSource
import LibraryDomain.Schema

/-!
SQL for PropertyRepositoryImpl::clear_removed_values. Stored types are
abstracted after successful decoding. Their two representations can disagree.
The legacy read mode uses datatype. Canonical mode falls back if type_key
is NULL. A query may therefore load *more* than the decoded graph needs.
-/
namespace LibraryDomain.DependencySql
open Schema Sql

structure Stored where
  tenant : Nat
  db : Nat
  id : Nat
  legacy : Kind
  canonical : Option Kind

def project (canonicalFirst : Bool) (row : Stored) : Field :=
  ⟨row.tenant, row.db, row.id,
   if canonicalFirst then row.canonical.getD row.legacy else row.legacy⟩

def tag : Kind → Tag
  | .formula _ => .formula
  | .rollup .. => .rollup
  | .plain => .other

def arg (c : Removal) : Scope → Nat
  | .tenant => c.tenant
  | .database => c.db

def endpoint (r : Relation) : Endpoint → Nat
  | .source => r.source
  | .target => r.target

/-- Only TRUE passes WHERE. For this positive fragment, AND and OR on
"is TRUE" are exact even if type_key is NULL. Endpoints are NOT NULL. -/
def passes (c : Removal) (rels : List Relation) (row : Stored) : FieldFilter → Bool
  | .tenant a => row.tenant == arg c a
  | .database a => row.db == arg c a
  | .legacy t => tag row.legacy == t
  | .canonical t => row.canonical.map tag == some t
  | .member col t filterCol d requireInverse =>
    rels.any fun r => row.db == endpoint r col && r.tenant == arg c t &&
      endpoint r filterCol == arg c d && (!requireInverse || r.inverse.isSome)
  | .both l r => passes c rels row l && passes c rels row r
  | .either l r => passes c rels row l || passes c rels row r

def selected (c : Removal) (rels : List Relation) (canonicalFirst : Bool)
    (rows : List Stored) : List Field :=
  (rows.filter fun row => passes c rels row Source.dependents).map (project canonicalFirst)

def marked (row : Stored) (t : Tag) : Prop :=
  tag row.legacy = t ∨ row.canonical.map tag = some t

/-- Exact scope, both IN projections, and the guard on the inverse arm. -/
theorem predicate (c : Removal) (rels : List Relation) (row : Stored) :
    passes c rels row Source.dependents = true ↔
      row.tenant = c.tenant ∧ (
        (row.db = c.db ∧ marked row .formula) ∨
        (marked row .rollup ∧ (row.db = c.db ∨ ∃ r ∈ rels, r.tenant = c.tenant ∧
          ((r.source = row.db ∧ r.target = c.db) ∨
           (r.source = c.db ∧ r.target = row.db ∧ r.inverse.isSome))))) := by
  simp [Source.dependents, passes, arg, endpoint, List.any_eq_true, marked]
  grind

private theorem active_marked (mode : Bool) (row : Stored) :
    marked row (tag (project mode row).kind) := by
  cases mode <;> cases h : row.canonical <;> simp [marked, project, h]

theorem contains_dependencies (c : Removal) (rels : List Relation) (mode : Bool)
    (rows : List Stored) :
    load c (rows.map (project mode)) rels ⊆ selected c rels mode rows := by
  intro f hf
  obtain ⟨mem, active⟩ := List.mem_filter.mp hf
  obtain ⟨row, hr, rfl⟩ := List.mem_map.mp mem
  refine List.mem_map.mpr ⟨row, List.mem_filter.mpr ⟨hr, (predicate ..).mpr ?_⟩, rfl⟩
  have m := active_marked mode row
  cases h : (project mode row).kind <;>
    simp only [h, tag, Bool.and_eq_true, Bool.or_eq_true, List.any_eq_true, beq_iff_eq] at active m
  all_goals simp [project] at active
  all_goals grind

/-- Extra fields selected because of an inactive tag cannot turn a safe
deletion into a graph conflict. Linked supplies the relationship rows. -/
theorem removal (c : Removal) (rels : List Relation) (mode : Bool) (rows : List Stored)
    (before : Closed (rows.map (project mode)))
    (linked : Linked (rows.map (project mode)) rels)
    (keys : ∀ g ∈ rows.map (project mode), g.id ∈ c.ids → drops c g = true) :
    allows c (selected c rels mode rows) = true ↔
      Closed (survivors c (rows.map (project mode))) := by
  constructor
  · apply removal_preserves_closed before
    intro f hf g hg hd ref
    exact contains_dependencies c rels mode rows (load_covers linked c f hf g hg hd ref)
  · apply closed_implies_allowed _ keys
    intro f hf
    obtain ⟨row, hr, rfl⟩ := List.mem_map.mp hf
    exact List.mem_map.mpr ⟨row, (List.mem_filter.mp hr).1, rfl⟩

end LibraryDomain.DependencySql
