import LibraryDomain.Transaction

/-!
The two batches following the record_versions header and the LEFT JOIN in
archived_properties. A digest is an opaque DB key. An absent reference and
a non-null reference to a missing value both give a null right-hand side,
but the property column distinguishes them for the caller's integrity check.
-/
namespace LibraryDomain.HistorySql
open Sql

structure Property where
  id : Nat
  key : Nat
  label : Nat
  typeKey : Nat
  typeVersion : Nat
  digest : Option Nat

def revision (k : Key) (version : Nat) : Args
  | .previous => some version
  | other => keyArgs k other

def saveProperty (k : Key) (version : Nat) (p : Property) : Cells :=
  let args : Args := fun
    | .property => some p.id
    | .propertyKey => some p.key
    | .displayName => some p.label
    | .typeKey => some p.typeKey
    | .typeVersion => some p.typeVersion
    | .digest => p.digest
    | other => revision k version other
  write Source.archiveProperty args (fun _ => none)

theorem property_row (k : Key) (version : Nat) (p : Property) :
    saveProperty k version p = fun
      | .tenant_id => some k.tenant
      | .database_id => some k.database
      | .data_id => some k.record
      | .record_version => some version
      | .property_id => some p.id
      | .property_key => some p.key
      | .display_name => some p.label
      | .type_key => some p.typeKey
      | .type_version => some p.typeVersion
      | .value_digest => p.digest
      | _ => none := by
  funext c; cases c <;> rfl

def saveValue (k : Key) (digest : Nat) (v : Envelope) : Cells :=
  let args : Args := fun
    | .digest => some digest
    | .typeKey => some v.typeKey
    | .typeVersion => some v.typeVersion
    | .encoding => some v.encoding
    | .payload => some v.payload
    | other => keyArgs k other
  write Source.archiveValue args (fun _ => none)

theorem value_row (k : Key) (d : Nat) (v : Envelope) :
    saveValue k d v = fun
      | .tenant_id => some k.tenant
      | .database_id => some k.database
      | .data_id => some k.record
      | .value_digest => some d
      | .type_key => some v.typeKey
      | .type_version => some v.typeVersion
      | .value_encoding_version => some v.encoding
      | .value => some v.payload
      | _ => none := by
  funext c; cases c <;> rfl

def selected (target : Key) (version : Nat) (prop : Cells) : Bool :=
  match Source.archivedRows with
  | .readHistory filters _ => accepts filters (revision target version) prop
  | _ => false

def matchesValue (prop value : Cells) : Bool :=
  match Source.archivedRows with
  | .readHistory _ pairs =>
    pairs.all fun (v, p) => (value v).isSome && value v == prop p
  | _ => false

theorem selected_iff (target k : Key) (requested version : Nat) (p : Property) :
    selected target requested (saveProperty k version p) = true ↔
      k = target ∧ version = requested := by
  simp [selected, Source.archivedRows, accepts, property_row, revision, keyArgs, key_eq, and_assoc]

theorem join_iff (k j : Key) (version d : Nat) (p : Property) (v : Envelope) :
    matchesValue (saveProperty k version p) (saveValue j d v) = true ↔
      j = k ∧ p.digest = some d := by
  simp [matchesValue, Source.archivedRows, property_row, value_row, key_eq, and_assoc]
  grind

/-- The only unique index on record_version_values is the scoped digest. -/
abbrev Values := Key → Nat → Option Envelope

/-- The extractor checks the exact self-assignment on duplicate key.
An existing value is shared with older revisions and is never overwritten. -/
def persist (db : Values) (k : Key) (d : Nat) (v : Envelope) : Values := fun j q =>
  let row := saveValue k d v
  if some j.tenant = row .tenant_id ∧ some j.database = row .database_id ∧
      some j.record = row .data_id ∧ some q = row .value_digest then
    some ((db j q).getD (Transaction.envelopeOf row))
  else db j q

theorem value_effect (db : Values) (k j : Key) (d q : Nat) (v : Envelope) :
    persist db k d v j q =
      if j = k ∧ q = d then some ((db j q).getD v) else db j q := by
  simp [persist, value_row, Transaction.envelopeOf, key_eq, and_assoc]

def linked (db : Values) (prop : Cells) (v : Envelope) : Prop :=
  ∃ j d, db j d = some v ∧ matchesValue prop (saveValue j d v) = true

/-- Relational semantics of a single left row, including the null extension. -/
def reads (target : Key) (requested : Nat) (prop : Cells) (db : Values)
    (out : Option Envelope) : Prop :=
  selected target requested prop = true ∧
    match out with
    | some v => linked db prop v
    | none => ¬ ∃ v, linked db prop v

theorem read_back (target k : Key) (requested version : Nat) (p : Property)
    (db : Values) (out : Option Envelope) :
    reads target requested (saveProperty k version p) db out ↔
      k = target ∧ version = requested ∧ out = p.digest.bind (db k) := by
  have link (v : Envelope) :
      linked db (saveProperty k version p) v ↔ p.digest.bind (db k) = some v := by
    cases h : p.digest <;> simp [linked, join_iff, h]
  cases out <;> cases h : p.digest.bind (db k) <;>
    simp [reads, selected_iff, link, h, and_assoc] <;> grind

/-- The only assumption about sharing is local to this record and value.
No relationship between digest keys of different records is required. -/
theorem round_trip (db : Values) (k : Key) (version d : Nat) (p : Property) (v : Envelope)
    (points : p.digest = some d) (compatible : ∀ old, db k d = some old → old = v) :
    reads k version (saveProperty k version p) (persist db k d v) (some v) := by
  rw [read_back, points]
  cases h : db k d <;> simp [value_effect, h] <;> grind

end LibraryDomain.HistorySql
