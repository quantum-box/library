import Std

/-!
The SQL fragment used by RecordUnitOfWork::patch_atomically and the query
for dependent fields. SqlSource includes the actual SQLx binding order.
IDs and payloads are equality tokens after normalization by the database.
Comparisons in the patch use NOT NULL keys. DependencySql handles nullable tags.
-/
namespace LibraryDomain.Sql

inductive Column where
  | tenant_id | object_id | id | record_version | name | updated_at
  | database_id | data_id | property_id | slot | property_count
  | type_key | type_version | value_encoding_version | value
  | property_key | display_name | value_digest
  deriving DecidableEq, Repr

inductive Param where
  | tenant | database | record | property | previous | next | name | time
  | typeKey | typeVersion | encoding | payload | legacy | null | count
  | propertyKey | displayName | digest
  deriving DecidableEq, Repr

abbrev Bind := Column × Param

inductive Statement where
  | lockData (filters : List Bind)
  | updateData (assignments filters : List Bind)
  | lockValue (filters : List Bind)
  | upsertValue (insert : List Bind) (overwrite : List (Column × Column))
  | deleteValue (filters : List Bind)
  | readHistory (filters : List Bind) (join : List (Column × Column))
  deriving DecidableEq, Repr

inductive Stage where
  | validate | beginTx | relations | fields | lockRow | readVersion | checkExpected
  | increment | archive | updateRow | checkCount | changes | parents | commit
  deriving DecidableEq, Repr

inductive Scope where
  | tenant | database

inductive Endpoint where
  | source | target

inductive Tag where
  | formula | rollup | other
  deriving DecidableEq

/-- Positive predicates in the SELECT used by clear_removed_values. -/
inductive FieldFilter where
  | tenant (arg : Scope)
  | database (arg : Scope)
  | legacy (tag : Tag)
  | canonical (tag : Tag)
  | member (project : Endpoint) (tenantArg : Scope) (filter : Endpoint)
      (dbArg : Scope) (inverseRequired : Bool)
  | both (left right : FieldFilter)
  | either (left right : FieldFilter)

end LibraryDomain.Sql
