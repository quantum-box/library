import type { ViewCondition } from './databaseViews/types'
import { withoutUnsupportedMember } from './memberQuery'
import type { RestListResult, RestResource } from '@quantum-box/photon'

import { appKitConfig } from '../app/kitConfig.js'
import type { NotebookCellEdit, NotebookContents } from './notebook'
import { type DatabaseRecord, type Priority, type Status } from '../data/mock'
import {
  propertyValueList,
  propertyValueText,
} from './libraryTable/libraryPropertyFormat'
import { mergeLibraryDataProperty } from './libraryTable/libraryPropertyInput'
import {
  deleteAndPushClientEngineRecord,
  deleteClientEngineRecord,
  ingestClientEngineRecords,
  listClientEngineRecords,
  newClientEngineRecordId,
  patchAndPushClientEngineRecord,
  patchClientEngineRecord,
  pendingClientEngineRecordIds,
  subscribeClientEngineSettlements,
  upsertAndPushClientEngineRecord,
  upsertClientEngineRecord,
  type ClientEngineWriteResult,
} from './photonEngine/client'
import {
  knownLibraryRepositories,
  LEGACY_LIBRARY_RECORDS_COLLECTION,
  LIBRARY_REPOSITORIES_COLLECTION,
  type LibraryRecordsRepository,
  libraryRecordsCollection,
  libraryRecordsDatabaseId,
  libraryRepositoryByName,
  rememberLibraryRepositories,
  setLibraryRecordsResourceFactory,
} from './photonEngine/libraryCollections'
import {
  carryLegacyLibraryRecords,
  legacyRecordsCollectionPending,
} from './photonEngine/recordsCollectionMigration'
import {
  canReuseRecords,
  changedRecordIds,
  hasComputedProperty,
  MAX_DELTA_RECORDS,
  readRecordSyncState,
  recordSchemaSignature,
  writeRecordSyncState,
  type RecordStamp,
  type RecordSyncState,
} from './recordDelta'
import {
  getValidAuthTokens,
  loadAuthTokens,
  loadStoredAuthIdentity,
  storeAuthTokens,
} from './auth'
import { t } from '../i18n'
import type { DateFormat, TimeFormat } from './propertyDateFormat'
import { notifyDataTreeChanged, notifySidebarPageOrderChanged } from './ui/workspaceEvents'
import { legacySelectOptions } from './legacySelectOptions'
import { withTimeout } from './withTimeout'

export { getLibraryDataPropertyValue, propertyValueText } from './libraryTable/libraryPropertyFormat'

export interface ServerRecord {
  id: string
  identifier?: string
  title: string
  description?: string
  status?: string
  priority?: string
  assignee?: string | null
  labels?: string[] | string | null
  project?: string
  created_at?: string
  updated_at?: string
}

export interface ServerRecordListResponse {
  records: ServerRecord[]
  total: number
}

type LibraryPropertyType =
  | 'String'
  | 'Integer'
  | 'Html'
  | 'Markdown'
  | 'Relation'
  | 'Parent'
  | 'Select'
  | 'MultiSelect'
  | 'Member'
  | 'Id'
  | 'Location'
  | 'Date'
  | 'Image'
  | 'RichText'
  | 'Boolean'
  | string

export interface LibrarySelectOption {
  id: string
  key?: string | null
  name?: string | null
}

export interface LibraryProperty {
  id: string
  name: string
  displayName?: string
  typ: LibraryPropertyType
  /**
   * The parts of a Property definition a listing carries.
   *
   * `autoGenerate` and `databaseId` are here because the Property mutation
   * replaces the whole definition: renaming an Id column without its
   * `autoGenerate` would silently switch generation off, and renaming a
   * Relation without its target is rejected outright.
   */
  meta?: {
    json?: string
    options?: LibrarySelectOption[]
    /** View-only state. The directory is never written into the schema or cache. */
    memberDirectory?: 'loading' | 'ready' | 'failed'
    autoGenerate?: boolean
    databaseId?: string
    includeTime?: boolean
    dateFormat?: DateFormat
    timeFormat?: TimeFormat
  } | null
}

/**
 * The Library API serializes PropertyType as SCREAMING_SNAKE_CASE on both
 * GraphQL (`MARKDOWN`, `MULTI_SELECT`, …) and REST (`property_type`).
 * This client compares against PascalCase (`Markdown`, `MultiSelect`, …), so
 * every Property ingestion path must normalize through this map.
 */
const libraryPropertyTypeByWireValue: Record<string, LibraryPropertyType> = {
  STRING: 'String',
  INTEGER: 'Integer',
  HTML: 'Html',
  MARKDOWN: 'Markdown',
  RELATION: 'Relation',
  PARENT: 'Parent',
  SELECT: 'Select',
  MULTI_SELECT: 'MultiSelect',
  MEMBER: 'Member',
  ID: 'Id',
  LOCATION: 'Location',
  DATE: 'Date',
  IMAGE: 'Image',
  RICH_TEXT: 'RichText',
  BOOLEAN: 'Boolean',
  DECIMAL: 'Decimal', QUANTITY: 'Quantity', FORMULA: 'Formula', ROLLUP: 'Rollup',
}

export function normalizeLibraryPropertyType(typ: string): LibraryPropertyType {
  return libraryPropertyTypeByWireValue[typ.toUpperCase()] ?? typ
}

/**
 * The wire spelling of a Property type, for the mutations that write one back.
 *
 * A listing hands types over normalized to PascalCase, and the Property
 * mutations take the API's own SCREAMING_SNAKE, so anything that edits a
 * Property it read from a listing has to travel back through here.
 */
export function libraryPropertyTypeWireValue(typ: string): string {
  const upper = typ.toUpperCase()
  if (libraryPropertyTypeByWireValue[upper]) return upper
  const match = Object.entries(libraryPropertyTypeByWireValue).find(
    ([, pascal]) => pascal === typ,
  )
  return match ? match[0] : upper
}

function normalizeLibraryProperty(property: LibraryProperty): LibraryProperty {
  const typ = normalizeLibraryPropertyType(property.typ)
  const options = !property.meta?.options && (typ === 'Select' || typ === 'MultiSelect')
    ? legacySelectOptions(property.meta?.json)
    : undefined
  return { ...property, typ, ...(options ? { meta: { ...property.meta, options } } : {}) }
}

/** A capped rendering of a body, in place of the body itself. */
export interface LibraryTextPreview {
  text: string
  truncated: boolean
}

export type ComputedPropertyValue = { status: 'ready'; value: string } | { status: 'null' | 'pending' } | { status: 'error'; code: string }

export interface LibraryPropertyDataValue {
  decimal?: string
  quantity?: string | { value: string; unit: string }
  formula?: string | ComputedPropertyValue
  rollup?: string | ComputedPropertyValue
  __typename?: string
  string?: string
  number?: string
  html?: string
  markdown?: string
  /**
   * The block document as JSON text. Authoritative for RichText.
   *
   * Listings do not carry it -- they carry `preview` instead -- so anything
   * that edits a document must load the record on its own rather than take
   * the row it was listed in.
   */
  richText?: string
  /**
   * What a listing carries in place of a RichText body: enough text for a
   * cell, and never the whole document.
   */
  preview?: LibraryTextPreview
  date?: string
  url?: string
  id?: string
  member?: string
  optionId?: string
  optionIds?: string[]
  dataIds?: string[]
  databaseId?: string
  latitude?: number
  longitude?: number
  boolean?: boolean
}

export interface LibraryDataItem {
  id: string
  name: string
  createdAt?: string
  updatedAt?: string
  /** Decimal record version, when the response carried one. */
  recordVersion?: string
  propertyData: Array<{
    propertyId: string
    value: LibraryPropertyDataValue
  }>
}

export interface LibraryDataTreeEntry {
  id: string
  name: string
  hasChildren: boolean
  createdAt?: string
}

export interface LibraryDataTreeRow {
  item: LibraryDataItem
  hasChildren: boolean
}

interface LibraryRepoDataResponse {
  repo?: {
    id: string
    databases?: string[]
    name: string
    dataList: {
      items: LibraryDataItem[]
      resolved?: string[][]
      paginator?: LibraryGraphqlPaginator
    }
    properties: LibraryProperty[]
  } | null
}

interface LibraryPropertiesResponse {
  properties?: LibraryProperty[]
}

interface LibraryGraphqlPaginator {
  currentPage: number
  itemsPerPage: number
  totalItems: number
  totalPages: number
}

interface LibraryDataResponse {
  data?: LibraryDataItem | null
  properties?: LibraryProperty[]
}

export type LibraryRepoBackendKind = 'DATABASE' | 'CLOUDFLARE_ARTIFACTS' | 'DATA_PLATFORM'
export type LibraryRepoBackendInput =
  | { kind: 'DATABASE' | 'CLOUDFLARE_ARTIFACTS' }
  | { kind: 'DATA_PLATFORM'; datasetId: string; versionId: string }

export interface LibraryRepository {
  backendKind?: LibraryRepoBackendKind
  id: string
  databases?: string[]
  username: string
  name: string
  description?: string | null
  orgUsername?: string
  operatorId?: string
  platformTenantId?: string
}

interface LibraryRestRepository {
  backend_kind?: 'database' | 'cloudflare_artifacts' | 'data_platform'
  id: string
  databases?: string[]
  username: string
  name: string
  description?: string | null
  organization_id?: string
  organizationId?: string
  org_username?: string
  orgUsername?: string
}

interface LibraryOrganizationReposResponse {
  organization?: {
    id: string
    name: string
    username: string
    repos: LibraryRepository[]
  } | null
}

export interface LibraryOrganization {
  id: string
  operatorName: string
  platformTenantId: string
  repos: LibraryRepository[]
  isPersonalSpace?: boolean
}

interface LibraryMeOrganizationsResponse {
  me?: {
    id: string
    email?: string | null
    tenantIdList?: string[]
    personalSpace?: {
      id: string
      name: string
      username: string
    } | null
    organizations: LibraryOrganization[]
  } | null
}

interface LibraryMeTenantListResponse {
  me?: {
    id: string
    email?: string | null
    tenantIdList: string[]
  } | null
}

export interface CreateLibraryOrganizationInput {
  name: string
  username: string
}

export interface CreatedLibraryOrganization {
  id: string
  name: string
  username: string
}

export interface CreatedLibraryPersonalSpace extends CreatedLibraryOrganization {
  isPersonalSpace: true
}

interface LibraryCreateOrganizationResponse {
  createOrganization: CreatedLibraryOrganization
}

interface LibraryCreatePersonalSpaceResponse {
  createPersonalSpace: CreatedLibraryOrganization
}

/**
 * A Tachyon tenant the signed-in user belongs to, annotated with whether it is
 * already usable as a Library organization. Tenant membership alone does not
 * grant Library access, so these are the candidates for `seedLibraryTenant`.
 */
export interface LibraryAccessibleTenant {
  tenantId: string
  name: string
  username: string
  /**
   * Members of the tenant, or `null` when the API could not count them —
   * listing a tenant's users needs permission inside that tenant, which
   * belonging to it does not by itself grant. Never render a missing count
   * as `0`; the two mean different things to someone sizing up an import.
   */
  staffCount: number | null
  hasLibraryOrg: boolean
  canImportToLibrary: boolean
}

interface LibraryAccessibleTenantsResponse {
  accessibleTenants?: LibraryAccessibleTenant[] | null
}

interface LibrarySeedTenantResponse {
  seedLibraryTenant: {
    organization: CreatedLibraryOrganization
    seeded: boolean
    staffCount: number
  }
}

export interface CreateLibraryRepositoryInput {
  backend?: LibraryRepoBackendInput
  orgUsername: string
  operatorId: string
  platformTenantId?: string
  name: string
  username: string
  description?: string
  isPublic: boolean
}

export interface CreatedLibraryRepository {
  backendKind?: LibraryRepoBackendKind
  id: string
  name: string
  username: string
  description?: string | null
  orgUsername: string
  isPublic: boolean
}

interface LibraryCreateRepositoryResponse {
  createRepo: CreatedLibraryRepository
}

interface TachyonOperatorResponse {
  id: string
  name?: string
  operatorName?: string
  platformId?: string
}

interface LibraryRestPropertyData {
  property_id: string
  key: string
  value?: Record<string, unknown> | string | number | string[] | null
}

interface LibraryRestDataResponse {
  id: string
  name: string
  recordVersion?: string
  items: LibraryRestPropertyData[]
}

interface LibraryRestDataListResponse {
  data: LibraryRestDataResponse[]
  paginator?: {
    current_page: number
    items_per_page: number
    total_items: number
    total_pages: number
  }
}

interface LibraryRestPropertyResponse {
  id: string
  name: string
  display_name?: string
  property_type: string
  config?: Record<string, unknown>
  auto_generate?: boolean
  database_id?: string
  options?: LibrarySelectOption[]
  include_time?: boolean
  date_format?: DateFormat
  time_format?: TimeFormat
}

export interface LibraryListFilter {
  propertyId: string
  value: string
}

export interface LibraryListView {
  conditions?: ViewCondition[]
  matchAny?: boolean
  search?: string
  orderBy?: string
  locale?: string
  descending?: boolean
  offsetMinutes?: number
  memberOrder?: string[]
  memberMatches?: string[]
}

export interface LibraryRepoTableData {
  /** One entry for each condition, evaluated for this reader on this page. */
  resolved?: string[][]
  /** Older servers return unfiltered pages. Keep paging with the same scope. */
  localFiltersOnly?: boolean
  items: LibraryDataItem[]
  properties: LibraryProperty[]
  repoName: string
  /**
   * The repository's canonical Library id, when the response carried one.
   *
   * This is what names the collection the rows are cached in, so it is read
   * here rather than looked up separately. Optional because the REST fallback
   * asks for it on a request of its own, which is allowed to fail.
   */
  repoId?: string
  /** Backing Database ID used by Relation properties, distinct from repoId. */
  databaseId?: string
  /** Whether the repository holds records beyond the ones returned. */
  hasMore: boolean
  /** The page to ask for next, when `hasMore`. */
  nextPage?: number
  /** Total records in the repository, when the response reported it. */
  totalItems?: number
}

export interface ServerCreateRecordData {
  title: string
  status?: Status
  priority?: Priority
  assignee?: string | null
  description?: string
  labels?: string[]
  project?: string
  orgUsername?: string
  repoUsername?: string
  operatorId?: string
}

export interface ServerUpdateRecordData {
  title?: string
  status?: Status
  priority?: Priority
  assignee?: string | null
  description?: string
  labels?: string[]
  project?: string
  orgUsername?: string
  repoUsername?: string
  operatorId?: string
}

const statuses: Status[] = [
  'backlog',
  'todo',
  'in_progress',
  'in_review',
  'done',
  'cancelled',
]
const priorities: Priority[] = ['urgent', 'high', 'medium', 'low', 'none']
const statusAliases: Record<string, Status> = {
  backlog: 'backlog',
  todo: 'todo',
  open: 'todo',
  doing: 'in_progress',
  inprogress: 'in_progress',
  progress: 'in_progress',
  review: 'in_review',
  inreview: 'in_review',
  done: 'done',
  closed: 'done',
  complete: 'done',
  completed: 'done',
  cancelled: 'cancelled',
  canceled: 'cancelled',
}
const priorityAliases: Record<string, Priority> = {
  urgent: 'urgent',
  high: 'high',
  medium: 'medium',
  normal: 'medium',
  low: 'low',
  none: 'none',
}

/**
 * How much of a RichText body a listing carries.
 *
 * A table cell shows one line; the API walks only this far into the
 * document, so a repository of long records costs the same as a repository
 * of short ones.
 */
const RICH_TEXT_PREVIEW_LIMIT = 200

const libraryListingItemFields = `
  id
  name
  recordVersion
  createdAt
  updatedAt
  propertyData {
    propertyId
    value {
      ... on StringValue { string }
      ... on IntegerValue { number }
      ... on HtmlValue { html }
      ... on MarkdownValue { markdown }
      ... on RichTextValue {
        preview(limit: ${RICH_TEXT_PREVIEW_LIMIT}) { text truncated }
      }
      ... on DateValue { date }
      ... on ImageValue { url }
      ... on DecimalValue { decimal }
      ... on QuantityValue { quantity }
      ... on FormulaValue { formula }
      ... on RollupValue { rollup }
      ... on BooleanValue { boolean }
      ... on MemberValue { member }
      ... on IdValue { id }
      ... on RelationValue { dataIds databaseId }
      ... on SelectValue { optionId }
      ... on MultiSelectValue { optionIds }
      ... on LocationValue { latitude longitude }
    }
  }
`

const libraryListingPropertyFields = `
  id
  name
  displayName
  typ
  meta {
    ... on JsonType { json }
    ... on IdType { autoGenerate }
    ... on DateType { includeTime dateFormat timeFormat }
    ... on RelationType { databaseId }
    ... on SelectType {
      options { id key name }
    }
    ... on MultiSelectType {
      options { id key name }
    }
  }
`

export interface LibraryRelatedCount {
  recordId: string
  total: number
  counts: { optionId: string, count: number }[]
}

export interface LibraryIncomingRelation {
  databaseId: string
  repo: string
  name: string
  relationId: string
  label: string
  groups: LibraryProperty[]
  records: LibraryRelatedCount[]
}

export async function fetchIncomingRelations(target: LibraryRepoTarget, selection?: {
  databaseId: string, relationId: string, groupId?: string, recordIds: string[]
}): Promise<LibraryIncomingRelation[]> {
  const query = `query LibraryClientIncomingRelations($org: String!, $repo: String!, $selection: RelationSummaryInput) {
    repo(orgUsername: $org, repoUsername: $repo) {
      incomingRelations(selection: $selection) {
        databaseId repo name relationId label
        groups { ${libraryListingPropertyFields} }
        records { recordId total counts { optionId count } }
      }
    }
  }`
  const result = await requestLibraryGraphQL<{ repo: { incomingRelations: LibraryIncomingRelation[] } }>(
    query,
    { org: target.org, repo: target.repo, selection },
    { operatorId: target.operatorId, anonymous: target.anonymous },
  )
  return result.repo.incomingRelations.map((r) => ({ ...r, groups: r.groups.map(normalizeLibraryProperty) }))
}

const libraryRepoDataQuery = (filtered: boolean, withView: boolean) => `
  query LibraryClientRepoData($org: String!, $repo: String!, $pageSize: Int, $page: Int${filtered ? ', $filters: [DataListFilterInput!]' : ''}${withView ? ', $view: DataListViewInput' : ''}) {
    repo(orgUsername: $org, repoUsername: $repo) {
      id
      databases
      name
      dataList(pageSize: $pageSize, page: $page${filtered ? ', filters: $filters' : ''}${withView ? ', view: $view' : ''}) {
        ${withView ? 'resolved' : ''}
        items {
          ${libraryListingItemFields}
        }
        paginator {
          currentPage
          itemsPerPage
          totalItems
          totalPages
        }
      }
      properties {
        ${libraryListingPropertyFields}
      }
    }
  }
`

const libraryPublicDocsNavigationQuery = `
  query LibraryPublicDocsNavigation($org: String!, $repo: String!, $pageSize: Int, $page: Int) {
    repo(orgUsername: $org, repoUsername: $repo) {
      id
      name
      dataList(pageSize: $pageSize, page: $page) {
        items {
          id
          name
          propertyData {
            propertyId
            value {
              ... on SelectValue { optionId }
              ... on MultiSelectValue { optionIds }
              ... on RelationValue { dataIds }
            }
          }
        }
        paginator { totalPages totalItems }
      }
      properties { ${libraryListingPropertyFields} }
    }
  }
`

const libraryRepoTreeQuery = `
  query LibraryClientRepoTree($org: String!, $repo: String!, $parentId: String, $pageSize: Int, $page: Int, $includeProperties: Boolean!) {
    repo(orgUsername: $org, repoUsername: $repo) {
      dataTree(parentId: $parentId, pageSize: $pageSize, page: $page) {
        items {
          hasChildren
          item { ${libraryListingItemFields} }
        }
        paginator { totalPages totalItems }
      }
      properties @include(if: $includeProperties) {
        ${libraryListingPropertyFields}
      }
    }
  }
`

const librarySidebarPageOrderQuery = `
  query LibraryClientSidebarPageOrder($org: String!, $repo: String!) {
    repo(orgUsername: $org, repoUsername: $repo) {
      sidebarPageOrder
    }
  }
`

const updateLibrarySidebarPageOrderMutation = `
  mutation LibraryClientUpdateSidebarPageOrder($org: String!, $repo: String!, $orderJson: String!) {
    updateRepoSidebarPageOrder(
      orgUsername: $org
      repoUsername: $repo
      orderJson: $orderJson
    ) {
      id
      sidebarPageOrder
    }
  }
`

const libraryPropertiesQuery = `
  query LibraryClientProperties($org: String!, $repo: String!) {
    properties(orgUsername: $org, repoUsername: $repo) {
      id
      name
      displayName
      typ
      meta {
        ... on JsonType { json }
        ... on DateType { includeTime dateFormat timeFormat }
        ... on SelectType {
          options { id key name }
        }
        ... on MultiSelectType {
          options { id key name }
        }
      }
    }
  }
`

const libraryOrganizationReposQuery = `
  query LibraryClientOrganizationRepos($org: String!) {
    organization(username: $org) {
      id
      name
      username
      repos {
        id
        databases
        backendKind
        username
        name
        description
      }
    }
  }
`

const libraryMeOrganizationsQuery = `
  query LibraryClientMeOrganizations {
    me {
      id
      email
      tenantIdList
      personalSpace {
        id
        name
        username
      }
      organizations {
        id
        operatorName
        platformTenantId
      }
    }
  }
`

const libraryMeTenantListQuery = `
  query LibraryClientMeTenantList {
    me {
      id
      email
      tenantIdList
    }
  }
`

const libraryCreateOrganizationMutation = `
  mutation LibraryClientCreateOrganization($input: CreateOrganizationInput!) {
    createOrganization(input: $input) {
      id
      name
      username
    }
  }
`

const libraryCreatePersonalSpaceMutation = `
  mutation LibraryClientCreatePersonalSpace {
    createPersonalSpace {
      id
      name
      username
    }
  }
`

const libraryAccessibleTenantsQuery = `
  query LibraryClientAccessibleTenants {
    accessibleTenants {
      tenantId
      name
      username
      staffCount
      hasLibraryOrg
      canImportToLibrary
    }
  }
`

const librarySeedTenantMutation = `
  mutation LibraryClientSeedLibraryTenant($tenantId: String!) {
    seedLibraryTenant(tenantId: $tenantId) {
      organization {
        id
        name
        username
      }
      seeded
      staffCount
    }
  }
`

const libraryCreateRepositoryMutation = `
  mutation LibraryClientCreateRepository($input: CreateRepoInput!) {
    createRepo(input: $input) {
      id
      backendKind
      name
      username
      description
      orgUsername
      isPublic
    }
  }
`

const libraryDataDetailQuery = `
  query LibraryClientDataDetail($org: String!, $repo: String!, $dataId: String!) {
    data(orgUsername: $org, repoUsername: $repo, dataId: $dataId) {
      id
      name
      recordVersion
      createdAt
      updatedAt
      propertyData {
        propertyId
        value {
          ... on StringValue { string }
          ... on IntegerValue { number }
          ... on HtmlValue { html }
          ... on MarkdownValue { markdown }
          ... on RichTextValue { richText }
          ... on DateValue { date }
          ... on ImageValue { url }
          ... on DecimalValue { decimal }
          ... on QuantityValue { quantity }
          ... on FormulaValue { formula }
          ... on RollupValue { rollup }
          ... on BooleanValue { boolean }
          ... on MemberValue { member }
          ... on IdValue { id }
          ... on RelationValue { dataIds databaseId }
          ... on SelectValue { optionId }
          ... on MultiSelectValue { optionIds }
          ... on LocationValue { latitude longitude }
        }
      }
    }
    properties(orgUsername: $org, repoUsername: $repo) {
      ${libraryListingPropertyFields}
    }
  }
`

const libraryDataNameQuery = `
  query LibraryClientDataName($org: String!, $repo: String!, $dataId: String!) {
    data(orgUsername: $org, repoUsername: $repo, dataId: $dataId) { name }
  }
`

const libraryDataRelationsQuery = `
  query LibraryClientDataRelations($org: String!, $repo: String!, $dataId: String!) {
    data(orgUsername: $org, repoUsername: $repo, dataId: $dataId) {
      id
      name
      recordVersion
      propertyData {
        propertyId
        value {
          ... on RelationValue { dataIds }
        }
      }
    }
  }
`

const libraryCanDeleteDataQuery = `
  query LibraryClientCanDeleteData {
    canDeleteData
  }
`

export type RecordApiFailureKind =
  | 'transport'
  | 'endpoint-unavailable'
  | 'http'
  | 'graphql'
  | 'invalid-response'
  | 'mapping'

export type LibraryFallbackOperation = 'read' | 'create' | 'update' | 'delete'

export class RecordApiError extends Error {
  readonly status: number
  readonly kind: RecordApiFailureKind

  constructor(message: string, status: number, kind: RecordApiFailureKind = 'http') {
    super(message)
    this.name = 'RecordApiError'
    this.status = status
    this.kind = kind
  }
}

export class RecordPropertyMappingError extends RecordApiError {
  readonly field: keyof ServerCreateRecordData

  constructor(field: keyof ServerCreateRecordData, message: string) {
    super(message, 422, 'mapping')
    this.name = 'RecordPropertyMappingError'
    this.field = field
  }
}

const unavailableGraphqlStatuses = new Set([404, 405, 501])

let graphqlAvailability: 'unknown' | 'available' | 'unavailable' = 'unknown'

/**
 * Whether this API has answered that it serves GraphQL at all, as learned
 * from any GraphQL request so far. A save that must outlive the page picks
 * its transport from this: it cannot wait to find out.
 */
export function libraryGraphqlAvailability(): 'unknown' | 'available' | 'unavailable' {
  return graphqlAvailability
}

export function noteLibraryGraphqlResponse(status: number): void {
  graphqlAvailability = unavailableGraphqlStatuses.has(status) ? 'unavailable' : 'available'
}

export function shouldFallbackLibraryRequest(
  error: unknown,
  operation: LibraryFallbackOperation
): boolean {
  if (!(error instanceof RecordApiError)) return false
  if (error.kind === 'endpoint-unavailable') return true
  // A create whose response is lost may already have committed. Without an
  // idempotency key in AddDataInputData, retrying it through REST can duplicate
  // the record, so an ambiguous transport failure must be surfaced instead.
  return error.kind === 'transport' && operation !== 'create'
}

export function libraryApiConfigured(): boolean {
  return Boolean(import.meta.env.VITE_LIBRARY_ORG && import.meta.env.VITE_LIBRARY_REPO)
}

export function libraryOrgConfigured(): boolean {
  return Boolean(import.meta.env.VITE_LIBRARY_ORG)
}

function normalizeStatus(value: string | undefined): Status {
  return canonicalStatus(value) ?? 'backlog'
}

function normalizePriority(value: string | undefined): Priority {
  return canonicalPriority(value) ?? 'none'
}

function normalizeLabels(value: ServerRecord['labels']): string[] {
  if (Array.isArray(value)) {
    return value.filter((label): label is string => typeof label === 'string')
  }

  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value) as unknown
      if (Array.isArray(parsed)) {
        return parsed.filter((label): label is string => typeof label === 'string')
      }
    } catch {
      return []
    }
  }

  return []
}

export function configuredLibraryApiBaseUrl(): string {
  return (
    import.meta.env.VITE_LIBRARY_API_BASE_URL ??
    import.meta.env.VITE_BACKEND_API_URL ??
    appKitConfig.server.apiBaseUrl ??
    'http://localhost:50053'
  ).replace(/\/+$/, '')
}

function configuredPlatformId(): string {
  return import.meta.env.VITE_LIBRARY_PLATFORM_ID ?? import.meta.env.VITE_PLATFORM_ID ?? 'tn_01j702qf86pc2j35s0kv0gv3gy'
}

function configuredTachyonApiBaseUrl(): string {
  return (import.meta.env.VITE_TACHYON_API_BASE_URL ?? 'https://api.n1.tachy.one').replace(/\/+$/, '')
}

function configuredLibraryActor(): string {
  const actorId = loadStoredAuthIdentity()?.userId
  if (actorId) return actorId

  return (
    import.meta.env.VITE_LIBRARY_ACTOR_ID ??
    import.meta.env.VITE_LIBRARY_OPERATOR_ID ??
    configuredPlatformId()
  )
}

async function validLibraryAccessToken(): Promise<string | undefined> {
  return (
    import.meta.env.VITE_LIBRARY_ACCESS_TOKEN ||
    (await getValidAuthTokens())?.accessToken
  )
}

/**
 * `anonymous` sends the request with no Authorization header even when a
 * session exists. The public read-only view is the only caller: a page that
 * claims to show what a signed-out visitor sees has to actually ask as one,
 * or an owner previewing their own repository would be shown their own
 * privileged read.
 */
interface LibraryRequestOptions {
  anonymous?: boolean
}

// Organization discovery supplies the platform that owns each operator.
// Keep it available to repository views, which normally carry only operatorId.
const operatorPlatforms = new Map<string, string>()

function rememberOperatorPlatform(operatorId: string, platformId?: string) {
  if (operatorId && platformId) operatorPlatforms.set(operatorId, platformId)
}

function platformForOperator(operatorId?: string): string {
  return (operatorId && operatorPlatforms.get(operatorId)) || configuredPlatformId()
}

async function libraryRestHeaders(
  operatorId?: string,
  options?: LibraryRequestOptions
): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-platform-id': platformForOperator(operatorId),
    'x-operator-id': operatorId ?? import.meta.env.VITE_LIBRARY_OPERATOR_ID ?? configuredPlatformId(),
  }
  if (options?.anonymous) return headers

  const token = await validLibraryAccessToken()
  if (token) headers.Authorization = `Bearer ${token}`
  return headers
}

function updateStoredAuthFromLibraryUser(user: { id: string; email?: string | null } | null | undefined) {
  if (!user) return

  const parsed = loadAuthTokens()
  if (!parsed) return
  try {
    const next = {
      ...parsed,
      userId: user.id,
      email: user.email ?? parsed.email ?? '',
    }
    if (next.userId !== parsed.userId || next.email !== parsed.email) {
      storeAuthTokens(next)
    }
  } catch {
    // Auth storage is best-effort; API reads can continue without mutating it.
  }
}

async function requestLibraryGraphQL<TData>(
  query: string,
  variables: Record<string, unknown>,
  options?: LibraryRequestOptions & { operatorId?: string; signal?: AbortSignal }
): Promise<TData> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'x-platform-id': platformForOperator(options?.operatorId),
    'x-operator-id': options?.operatorId ?? import.meta.env.VITE_LIBRARY_OPERATOR_ID ?? configuredPlatformId(),
  }
  if (!options?.anonymous) {
    const token = await validLibraryAccessToken()
    if (token) headers.Authorization = `Bearer ${token}`
  }

  let response: Response
  try {
    response = await fetch(`${configuredLibraryApiBaseUrl()}/v1/graphql`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, variables }),
      ...(options?.signal ? { signal: options.signal } : {}),
    })
  } catch (error: unknown) {
    const detail = error instanceof Error ? `: ${error.message}` : ''
    throw new RecordApiError(
      `Library GraphQL transport unavailable${detail}`,
      0,
      'transport'
    )
  }
  noteLibraryGraphqlResponse(response.status)
  if (!response.ok) {
    throw new RecordApiError(
      `Library GraphQL request failed: ${response.status}`,
      response.status,
      unavailableGraphqlStatuses.has(response.status) ? 'endpoint-unavailable' : 'http'
    )
  }

  let payload: { data?: TData; errors?: Array<{ message?: string }> }
  try {
    payload = await response.json() as typeof payload
  } catch {
    throw new RecordApiError(
      'Library GraphQL returned an invalid JSON response',
      response.status,
      'invalid-response'
    )
  }
  if (payload.errors?.length) {
    const legacy = !payload.data && withoutUnsupportedMember(query, payload.errors)
    if (legacy) return requestLibraryGraphQL<TData>(legacy, variables, options)
    throw new RecordApiError(
      payload.errors[0]?.message ?? 'Library GraphQL request failed',
      400,
      'graphql'
    )
  }
  if (payload.data == null) {
    throw new RecordApiError(
      'Library GraphQL returned no data',
      response.status,
      'invalid-response'
    )
  }
  return payload.data
}

function normalizedPropertyName(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, '')
}

function canonicalStatus(value: string | undefined): Status | undefined {
  if (!value) return undefined
  const normalized = normalizedPropertyName(value)
  return statusAliases[normalized] ?? (
    statuses.includes(value as Status) ? value as Status : undefined
  )
}

function canonicalPriority(value: string | undefined): Priority | undefined {
  if (!value) return undefined
  const normalized = normalizedPropertyName(value)
  return priorityAliases[normalized] ?? (
    priorities.includes(value as Priority) ? value as Priority : undefined
  )
}

type StandardRecordPropertyField =
  | 'status'
  | 'priority'
  | 'assignee'
  | 'labels'
  | 'description'
  | 'project'

const standardPropertySpecs: Record<
  StandardRecordPropertyField,
  { aliases: string[]; supportedTypes: string[] }
> = {
  status: { aliases: ['status', 'state'], supportedTypes: ['Select', 'String'] },
  priority: { aliases: ['priority'], supportedTypes: ['Select', 'String'] },
  assignee: { aliases: ['assignee', 'owner', '担当'], supportedTypes: ['Select', 'String'] },
  labels: { aliases: ['labels', 'tags', 'tag'], supportedTypes: ['MultiSelect', 'String'] },
  description: {
    aliases: ['description', 'body', 'content', 'markdown', 'html'],
    supportedTypes: ['Markdown', 'Html', 'String'],
  },
  project: { aliases: ['project', 'repo', 'repository'], supportedTypes: ['Select', 'String'] },
}

function standardFieldNeedsProperty(
  field: StandardRecordPropertyField,
  value: ServerCreateRecordData[StandardRecordPropertyField]
): boolean {
  if (field === 'project') return false
  if (field === 'status' || field === 'priority') return value !== undefined
  if (Array.isArray(value)) return value.length > 0
  return typeof value === 'string' && value.length > 0
}

function findStandardProperty(
  properties: LibraryProperty[],
  field: StandardRecordPropertyField,
  value: ServerCreateRecordData[StandardRecordPropertyField],
  options?: { requireProperty?: boolean }
): LibraryProperty | undefined {
  const spec = standardPropertySpecs[field]
  const aliases = new Set(spec.aliases.map(normalizedPropertyName))
  const candidates = properties.filter((property) => aliases.has(normalizedPropertyName(property.name)))

  if (candidates.length === 0) {
    if (!standardFieldNeedsProperty(field, value)) return undefined
    // Skipped rather than refused when the caller is a `RestResource`. What it
    // holds is a whole `DatabaseRecord`, where `status` and `priority` are
    // always set — a record carries them whether or not anyone asked for one —
    // so their presence there is not evidence of a request the repository has
    // to honour. `assertRecordFieldsMappable` has already refused the fields
    // the caller really did supply, at the point the edit was made; by here
    // the only thing left to drop is a default nobody chose.
    if (options?.requireProperty === false) return undefined
    throw new RecordPropertyMappingError(
      field,
      `Repository schema has no Property for ${field}; expected one of: ${spec.aliases.join(', ')}`
    )
  }

  const property = candidates.find((candidate) => spec.supportedTypes.includes(candidate.typ))
  if (!property) {
    throw new RecordPropertyMappingError(
      field,
      `Repository Property for ${field} has incompatible type ${candidates[0].typ}; expected ${spec.supportedTypes.join(' or ')}`
    )
  }
  return property
}

function optionMatchesStandardField(
  field: StandardRecordPropertyField,
  candidate: string,
  desired: string
): boolean {
  if (normalizedPropertyName(candidate) === normalizedPropertyName(desired)) return true
  if (field === 'status') return canonicalStatus(candidate) === canonicalStatus(desired)
  if (field === 'priority') return canonicalPriority(candidate) === canonicalPriority(desired)
  return false
}

function resolveSelectOptionId(
  field: StandardRecordPropertyField,
  property: LibraryProperty,
  desired: string
): string {
  if (!desired) return ''
  const option = property.meta?.options?.find((candidate) =>
    [candidate.id, candidate.key, candidate.name]
      .filter((value): value is string => typeof value === 'string')
      .some((value) => optionMatchesStandardField(field, value, desired))
  )
  if (!option) {
    throw new RecordPropertyMappingError(
      field,
      `Repository Select Property "${property.name}" has no option matching "${desired}"`
    )
  }
  return option.id
}

function standardPropertyValue(
  field: StandardRecordPropertyField,
  property: LibraryProperty,
  value: ServerCreateRecordData[StandardRecordPropertyField]
): LibraryPropertyDataValue {
  switch (field) {
    case 'status':
    case 'priority': {
      const scalar = String(value)
      return property.typ === 'Select'
        ? { optionId: resolveSelectOptionId(field, property, scalar) }
        : { string: scalar }
    }
    case 'assignee': {
      const scalar = typeof value === 'string' ? value : ''
      return property.typ === 'Select'
        ? { optionId: resolveSelectOptionId(field, property, scalar) }
        : { string: scalar }
    }
    case 'labels': {
      const labels = Array.isArray(value) ? value : []
      return property.typ === 'MultiSelect'
        ? { optionIds: labels.map((label) => resolveSelectOptionId(field, property, label)) }
        : { string: labels.join(', ') }
    }
    case 'description': {
      const scalar = typeof value === 'string' ? value : ''
      if (property.typ === 'Markdown') return { markdown: scalar }
      if (property.typ === 'Html') return { html: scalar }
      return { string: scalar }
    }
    case 'project': {
      const scalar = typeof value === 'string' ? value : ''
      return property.typ === 'Select'
        ? { optionId: resolveSelectOptionId(field, property, scalar) }
        : { string: scalar }
    }
  }
}

/**
 * The canonical record fields, as this repository's Properties.
 *
 * `requireProperty: false` is for a caller holding a whole `DatabaseRecord`
 * rather than the fields someone typed — the `RestResource`, which is handed
 * the record Photon stored. A record always has a `status` and a `priority`,
 * so refusing a repository that defines neither would reject every create
 * against it, including the ones that never mentioned either field. The strict
 * check still runs, once, in `assertRecordFieldsMappable`, against what the
 * caller actually supplied.
 *
 * A Property that exists but has no matching option still throws in both
 * modes: that is a value going missing, not a default being dropped.
 */
function standardRecordPropertyData(
  properties: LibraryProperty[],
  data: ServerCreateRecordData | ServerUpdateRecordData,
  options?: { requireProperty?: boolean }
): LibraryDataItem['propertyData'] {
  const fields: StandardRecordPropertyField[] = [
    'status',
    'priority',
    'assignee',
    'labels',
    'description',
    'project',
  ]
  return fields.flatMap((field) => {
    const value = data[field]
    if (value === undefined) return []
    const property = findStandardProperty(properties, field, value, options)
    if (!property) return []
    return [{ propertyId: property.id, value: standardPropertyValue(field, property, value) }]
  })
}

function restPropertyValue(property: LibraryProperty, value: LibraryPropertyDataValue): unknown {
  switch (property.typ) {
    case 'Decimal': return { decimal: value.decimal ?? '' }
    case 'Quantity': return { quantity: value.quantity === '' ? null : typeof value.quantity === 'string' ? JSON.parse(value.quantity) : value.quantity }
    case 'String':
      return value.string ?? ''
    case 'Id':
      return value.id ?? ''
    case 'Integer': {
      const parsed = Number(value.number)
      if (!Number.isInteger(parsed) || parsed < -2_147_483_648 || parsed > 2_147_483_647) {
        throw new RecordApiError(
          `REST fallback cannot safely encode Integer Property "${property.name}"`,
          422,
          'mapping'
        )
      }
      return parsed
    }
    case 'Html':
      return { html: value.html ?? '' }
    case 'Markdown':
      return { markdown: value.markdown ?? '' }
    case 'RichText':
      // The tagged object is load-bearing: a bare string would reach the
      // API's String input arm and be rejected against a RichText property.
      return { richText: value.richText ?? '' }
    case 'Parent':
      return { relation: value.dataIds ?? [] }
    case 'Member':
      return { member: value.member ?? '' }
    case 'Select':
      // Tagged, unlike the bare array MultiSelect sends just below. The API
      // reads the JSON without knowing which Property it is for, so a bare
      // string would land in its `String` arm and be rejected against a
      // Select Property. An array of strings is unambiguous enough to stay
      // bare; a single string is not. An empty option id clears the value.
      return { optionId: value.optionId ?? '' }
    case 'MultiSelect':
      return value.optionIds ?? []
    default:
      throw new RecordApiError(
        `REST fallback cannot safely encode ${property.typ} Property "${property.name}"`,
        422,
        'mapping'
      )
  }
}

function restPropertyData(
  properties: LibraryProperty[],
  propertyData: LibraryDataItem['propertyData']
) {
  const propertyById = new Map(properties.map((property) => [property.id, property]))
  return propertyData.flatMap((entry) => {
    const property = propertyById.get(entry.propertyId)
    if (!property || ['Formula', 'Rollup'].includes(property.typ)) return []
    return [{ property_id: entry.propertyId, value: restPropertyValue(property, entry.value) }]
  })
}

export function libraryDataToRecord(
  item: LibraryDataItem,
  properties: LibraryProperty[],
  repoName: string,
  source?: { orgUsername?: string; repoUsername?: string; operatorId?: string }
): DatabaseRecord {
  const byName = new Map<string, string | string[]>()
  const propertyById = new Map(properties.map((property) => [property.id, property]))

  for (const propertyData of item.propertyData) {
    const property = propertyById.get(propertyData.propertyId)
    if (!property) continue
    const name = normalizedPropertyName(property.name)
    byName.set(name, propertyValueList(property, propertyData.value) ?? propertyValueText(property, propertyData.value) ?? '')
  }

  const textValue = (...names: string[]) => {
    for (const name of names) {
      const value = byName.get(normalizedPropertyName(name))
      if (typeof value === 'string' && value) return value
      if (Array.isArray(value) && value.length > 0) return value.join(', ')
    }
    return undefined
  }

  const listValue = (...names: string[]) => {
    for (const name of names) {
      const value = byName.get(normalizedPropertyName(name))
      if (Array.isArray(value)) return value
      if (typeof value === 'string' && value) {
        return value.split(',').map((item) => item.trim()).filter(Boolean)
      }
    }
    return []
  }

  const status = textValue('status', 'state')

  return {
    id: item.id,
    identifier: textValue('identifier', 'id', 'slug') ?? item.id,
    title: item.name,
    status: normalizeStatus(status),
    statusKnown: canonicalStatus(status) !== undefined,
    priority: normalizePriority(textValue('priority')),
    assignee: textValue('assignee', 'owner', '担当') ?? null,
    labels: listValue('labels', 'tags', 'tag'),
    project: textValue('project', 'repo', 'repository') ?? repoName,
    createdAt: item.createdAt ?? new Date().toISOString(),
    updatedAt: item.updatedAt ?? item.createdAt ?? new Date().toISOString(),
    description: textValue('description', 'body', 'content', 'markdown', 'html') ?? '',
    orgUsername: source?.orgUsername,
    repoUsername: source?.repoUsername,
    operatorId: source?.operatorId,
  }
}

interface LibraryRepoTarget {
  org: string
  repo: string
  operatorId?: string
  repoName?: string
  anonymous?: boolean
  /** The repository's canonical Library id, where the caller knows it. */
  databaseId?: string
}

/**
 * Image formats the API stores. Refusing here keeps the editor's error
 * message specific instead of surfacing a bare 400 from the round trip.
 */
const UPLOADABLE_IMAGE_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/avif',
])

/**
 * Stores an image in the repository and returns the URL to embed in a body.
 *
 * The URL is a plain API address, not a presigned one, so it keeps working
 * after the signature that fetched it first would have expired.
 */
export async function uploadLibraryImage(
  target: { org: string; repo: string; operatorId?: string },
  file: File,
): Promise<string> {
  if (!UPLOADABLE_IMAGE_TYPES.has(file.type)) {
    throw new RecordApiError(
      `Unsupported image type: ${file.type || 'unknown'}`,
      415,
    )
  }

  const headers = await libraryRestHeaders(target.operatorId)
  headers['content-type'] = file.type
  const query = `?filename=${encodeURIComponent(file.name)}`
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/images${query}`,
    { method: 'POST', headers, body: file, signal: AbortSignal.timeout(60_000) },
  )
  if (!response.ok) {
    throw new RecordApiError(`Library image upload failed: ${response.status}`, response.status)
  }

  const payload = await response.json() as { url?: unknown }
  if (typeof payload.url !== 'string' || !payload.url) {
    throw new RecordApiError(t('errors.imageUploadNoUrl'), response.status)
  }
  return payload.url
}

/**
 * How many records one listing page holds.
 *
 * Exported so a caller that has to place an offset -- a table continuing
 * after rows were deleted, say -- can derive the page rather than guess it.
 */
export function libraryPageSize(): number {
  return configuredLibraryPageSize()
}

/** Roots or the direct children of one page, without the record bodies. */
export async function fetchLibraryDataTree(
  target: LibraryRepoTarget,
  parentId: string | undefined,
  page: number,
  signal: AbortSignal,
): Promise<{ items: LibraryDataTreeEntry[]; nextPage?: number }> {
  const params = new URLSearchParams({ page: String(page), page_size: '50' })
  if (parentId !== undefined) params.set('parent_id', parentId)
  const org = encodeURIComponent(target.org)
  const repo = encodeURIComponent(target.repo)
  const headers = await libraryRestHeaders(target.operatorId, target)
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${org}/${repo}/data-tree?${params}`,
    { headers, signal },
  )
  if (!response.ok) {
    throw new RecordApiError(`Library data tree failed: ${response.status}`, response.status)
  }
  const payload = await response.json() as { items: LibraryDataTreeEntry[]; paginator: { total_pages: number } }
  return { items: payload.items, nextPage: page < payload.paginator.total_pages ? page + 1 : undefined }
}

export type LibrarySidebarPageOrder = Record<string, string[]>

function parseLibrarySidebarPageOrder(value: string | null | undefined): LibrarySidebarPageOrder {
  try {
    const parsed = JSON.parse(value ?? 'null') as Record<string, unknown> | null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).flatMap(([key, ids]) =>
      Array.isArray(ids) ? [[key, ids.filter((id): id is string => typeof id === 'string')]] : [],
    ))
  } catch {
    return {}
  }
}

export async function fetchLibrarySidebarPageOrder(
  target: LibraryRepoTarget,
  signal?: AbortSignal,
): Promise<LibrarySidebarPageOrder> {
  const payload = await requestLibraryGraphQL<{
    repo?: { sidebarPageOrder?: string | null } | null
  }>(librarySidebarPageOrderQuery, {
    org: target.org,
    repo: target.repo,
  }, { operatorId: target.operatorId, signal })
  if (!payload.repo) throw new RecordApiError(t('errors.dataNotFound'), 404)
  return parseLibrarySidebarPageOrder(payload.repo.sidebarPageOrder)
}

export async function updateLibrarySidebarPageOrder(
  target: LibraryRepoTarget,
  order: LibrarySidebarPageOrder,
): Promise<void> {
  const orderJson = JSON.stringify(order)
  const payload = await requestLibraryGraphQL<{
    updateRepoSidebarPageOrder?: { id: string; sidebarPageOrder?: string | null } | null
  }>(updateLibrarySidebarPageOrderMutation, {
    org: target.org,
    repo: target.repo,
    orderJson,
  }, { operatorId: target.operatorId })
  if (!payload.updateRepoSidebarPageOrder) {
    throw new RecordApiError('Library API did not confirm the sidebar page order.', 200, 'invalid-response')
  }
  notifySidebarPageOrderChanged({ ...target, order })
}

/** One branch of table rows, with the same property values as the flat list. */
export async function fetchLibraryRepoTreeData(
  target: LibraryRepoTarget,
  parentId: string | null,
  page: number,
  signal: AbortSignal,
): Promise<{ items: LibraryDataTreeRow[]; properties?: LibraryProperty[]; nextPage?: number }> {
  const payload = await requestLibraryGraphQL<{
    repo: {
      dataTree: { items: LibraryDataTreeRow[]; paginator: Pick<LibraryGraphqlPaginator, 'totalPages'> }
      properties?: LibraryProperty[]
    } | null
  }>(libraryRepoTreeQuery, {
    org: target.org,
    repo: target.repo,
    parentId,
    pageSize: libraryPageSize(),
    page,
    includeProperties: parentId === null && page === 1,
  }, { operatorId: target.operatorId, signal })
  if (!payload.repo) throw new RecordApiError(t('errors.dataNotFound'), 404)
  const { dataTree, properties } = payload.repo
  return {
    items: dataTree.items,
    properties: properties?.map(normalizeLibraryProperty),
    nextPage: page < dataTree.paginator.totalPages ? page + 1 : undefined,
  }
}

function configuredLibraryPageSize(): number {
  const configured = Number(import.meta.env.VITE_LIBRARY_PAGE_SIZE ?? 100)
  if (!Number.isInteger(configured) || configured < 1) return 100
  return Math.min(configured, 100)
}

async function fetchLibraryGraphqlRepoTableData(
  target: LibraryRepoTarget,
  page: number,
  query: string,
  signal: AbortSignal,
  filters?: readonly LibraryListFilter[],
  view?: LibraryListView,
): Promise<LibraryRepoTableData> {
  const repoName = target.repoName ?? target.repo
  const payload = await requestLibraryGraphQL<LibraryRepoDataResponse>(
    query,
    {
      org: target.org,
      repo: target.repo,
      pageSize: configuredLibraryPageSize(),
      page,
      ...(filters?.length ? { filters } : {}),
      ...(view ? { view } : {}),
    },
    { operatorId: target.operatorId, anonymous: target.anonymous, signal }
  )
  const repoData = payload.repo
  if (!repoData) {
    return { items: [], properties: [], repoName, hasMore: false }
  }
  const repoId = repoData.id || target.databaseId
  const paginator = repoData.dataList.paginator
  return {
    items: repoData.dataList.items,
    ...(repoData.dataList.resolved ? { resolved: repoData.dataList.resolved } : {}),
    properties: repoData.properties.map(normalizeLibraryProperty),
    repoName: target.repoName ?? repoData.name,
    ...(repoId ? { repoId } : {}),
    ...(repoData.databases?.[0] ? { databaseId: repoData.databases[0] } : {}),
    ...paginationTail(page, paginator?.totalPages, paginator?.totalItems),
  }
}

/**
 * The part of a listing result that says whether more is waiting.
 *
 * Kept in one place because the GraphQL and REST paths name the same two
 * numbers differently and would otherwise disagree about `hasMore`.
 */
function paginationTail(
  page: number,
  totalPages: number | undefined,
  totalItems: number | undefined
): Pick<LibraryRepoTableData, 'hasMore' | 'nextPage' | 'totalItems'> {
  const hasMore = totalPages != null && page < totalPages
  return {
    hasMore,
    ...(hasMore ? { nextPage: page + 1 } : {}),
    ...(totalItems != null ? { totalItems } : {}),
  }
}

interface TablePageOptions {
  view?: LibraryListView
  navigationOnly?: boolean
  filters?: readonly LibraryListFilter[]
}

/**
 * One page of a repository's records.
 *
 * One page, not all of them: this used to loop until the paginator ran
 * out, so opening a table downloaded every record in the repository before
 * drawing a single row. The caller asks for the next page when the reader
 * asks for it.
 */
export function fetchLibraryRepoTableData(
  target: LibraryRepoTarget,
  page = 1,
  options: TablePageOptions = {},
): Promise<LibraryRepoTableData> {
  return pageRead((signal) => loadTablePage(target, page, options, signal))
}

async function loadTablePage(
  target: LibraryRepoTarget,
  page: number,
  { navigationOnly = false, filters, view }: TablePageOptions,
  signal: AbortSignal,
): Promise<LibraryRepoTableData> {
  const filtered = !navigationOnly && Boolean(filters?.length)
  try {
    return await fetchLibraryGraphqlRepoTableData(
      target, page, navigationOnly ? libraryPublicDocsNavigationQuery : libraryRepoDataQuery(filtered, Boolean(view)),
      signal,
      filtered ? filters : undefined,
      navigationOnly ? undefined : view,
    )
  } catch (error: unknown) {
    // Never silently substitute an unconstrained page for a saved view.
    if (signal.aborted || (!navigationOnly && view)) throw error
    if (filtered) {
      // An unfiltered page 2 has different offsets. Only pick the legacy
      // path on page 1, and never interpret a denial as missing support.
      if (page !== 1 || !(error instanceof RecordApiError)) throw error
      if (error.kind === 'graphql' && /unknown (?:argument [`"']?filters\b|type [`"']?DataListFilterInput\b)/i.test(error.message)) {
        return { ...await loadTablePage(target, page, {}, signal), localFiltersOnly: true }
      }
      if (error.kind !== 'endpoint-unavailable') throw error
      return { ...await fetchLibraryRestRepoTableData(target, page, signal), localFiltersOnly: true }
    }
    if (!shouldFallbackLibraryRequest(error, 'read')) throw error
    return fetchLibraryRestRepoTableData(target, page, signal)
  }
}

/**
 * Every record in a repository, paged until the paginator runs out.
 *
 * For the callers that need the whole collection rather than a screenful:
 * a partial listing reported as complete lets the cache reconcile every
 * record it did not see as deleted. A table view wants
 * `fetchLibraryRepoTableData` instead -- this walks the entire repository.
 */
export async function fetchAllLibraryRepoTableData(
  target: LibraryRepoTarget,
  options?: { navigationOnly?: boolean },
): Promise<LibraryRepoTableData> {
  const first = await fetchLibraryRepoTableData(target, 1, options)
  const items = [...first.items]
  let page = first.nextPage
  // A page that reports itself as having more but hands back nothing would
  // otherwise spin forever; stopping on an empty page keeps this bounded by
  // the repository rather than by the server's honesty.
  while (page !== undefined) {
    const next = await fetchLibraryRepoTableData(target, page, options)
    if (next.items.length === 0) break
    items.push(...next.items)
    page = next.nextPage
  }
  return { ...first, items, hasMore: false, nextPage: undefined }
}

export interface LibraryRepositoryProfile {
  backendKind?: LibraryRepoBackendKind
  id: string
  name: string
  username: string
  orgUsername: string
  description: string | null
  isPublic: boolean
  publicDocsNavigationPropertyId?: string
}

interface LibraryRestRepoResponse {
  backend_kind?: LibraryRestRepository['backend_kind']
  id: string
  name: string
  username: string
  description?: string | null
  is_public: boolean
  public_docs_navigation_property_id?: string | null
  organization_id: string
  org_username: string
}

/**
 * Repository metadata, read over REST rather than GraphQL on purpose: the
 * public view has to tell "this repository is private" (403) from "no such
 * repository" (404), and the GraphQL transport collapses every field error
 * into one 400-with-message.
 */
export async function fetchLibraryRepositoryProfile(
  target: LibraryRepoTarget
): Promise<LibraryRepositoryProfile> {
  const org = encodeURIComponent(target.org)
  const repo = encodeURIComponent(target.repo)
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${org}/${repo}`,
    { headers: await libraryRestHeaders(target.operatorId, { anonymous: target.anonymous }) }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library repository request failed: ${response.status}`,
      response.status
    )
  }

  const payload = await response.json() as LibraryRestRepoResponse
  if (!payload || typeof payload.id !== 'string' || typeof payload.is_public !== 'boolean') {
    throw new RecordApiError(
      'Library repository returned an invalid response',
      response.status,
      'invalid-response'
    )
  }
  return {
    id: payload.id,
    name: payload.name,
    username: payload.username,
    orgUsername: payload.org_username,
    description: payload.description ?? null,
    isPublic: payload.is_public,
    ...(payload.public_docs_navigation_property_id
      ? { publicDocsNavigationPropertyId: payload.public_docs_navigation_property_id }
      : {}),
    ...(payload.backend_kind ? { backendKind: payload.backend_kind.toUpperCase() as LibraryRepoBackendKind } : {}),
  }
}

const repositoryListsInFlight = new Map<string, Promise<LibraryRepository[]>>()

// One deadline covers headers, the response body and any REST fallback.
// A token refresh can stall before fetch even starts, so also release the
// caller (and its shared promise) if the read cannot yet observe the abort.
async function pageRead<T>(read: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  try {
    return await withTimeout(read(controller.signal), 15_000, () =>
      new RecordApiError(t('workspace.dataLoadFailed'), 408)
    )
  } catch (error) {
    // Also stop sibling requests if one part of a listing failed first.
    controller.abort()
    throw error
  }
}

type OrganizationListener = (organization: LibraryOrganization) => void

function repositoriesIn(organization: LibraryOrganization): LibraryRepository[] {
  return organization.repos.map((repo) => ({
    ...repo,
    orgUsername: organization.operatorName,
    operatorId: organization.id,
    platformTenantId: organization.platformTenantId,
  }))
}

export async function fetchLibraryRepositories(onOrganization?: OrganizationListener): Promise<LibraryRepository[]> {
  const org = import.meta.env.VITE_LIBRARY_ORG
  if (!org) {
    const organizations = await fetchLibraryOrganizations(
      onOrganization && ((listed) => onOrganization({ ...listed, repos: repositoriesIn(listed) }))
    )
    return organizations.flatMap(repositoriesIn)
  }

  const configuredRepo = import.meta.env.VITE_LIBRARY_REPO
  const requestKey = `${loadStoredAuthIdentity()?.userId ?? 'anonymous'}:${org}:${configuredRepo ?? ''}`
  const pending = repositoryListsInFlight.get(requestKey)
  if (pending) return pending

  const request = loadConfiguredLibraryRepositories(org, configuredRepo)
  repositoryListsInFlight.set(requestKey, request)
  try {
    return await request
  } finally {
    if (repositoryListsInFlight.get(requestKey) === request) {
      repositoryListsInFlight.delete(requestKey)
    }
  }
}

async function loadConfiguredLibraryRepositories(
  org: string,
  configuredRepo: string | undefined,
): Promise<LibraryRepository[]> {
  const payload = await pageRead((signal) => requestLibraryGraphQL<LibraryOrganizationReposResponse>(
    libraryOrganizationReposQuery, { org }, { signal },
  ))
  const operatorId = import.meta.env.VITE_LIBRARY_OPERATOR_ID ?? payload.organization?.id
  const platformTenantId = configuredPlatformId()
  const repos = (payload.organization?.repos ?? []).map((repo) => ({
    ...repo,
    orgUsername: org,
    operatorId,
    platformTenantId,
  }))
  if (!configuredRepo || repos.some((repo) => repo.username === configuredRepo)) {
    return repos
  }

  return [
    ...repos,
    {
      id: configuredRepo,
      username: configuredRepo,
      name: configuredRepo,
      orgUsername: org,
      operatorId,
      platformTenantId,
    },
  ]
}

const organizationListsInFlight = new Map<string, {
  request: Promise<LibraryOrganization[]>
  listeners: Set<OrganizationListener>
  listed: LibraryOrganization[]
}>()

export async function fetchLibraryOrganizations(onOrganization?: OrganizationListener): Promise<LibraryOrganization[]> {
  // Repository discovery is scoped to the signed-in user's organizations. Without a
  // token there is nothing of the caller's own to show, and listing whatever the API
  // hands back would surface other people's repositories on the home screen.
  const token = await pageRead(validLibraryAccessToken)
  if (!token) return []

  // The shell and record hydration both discover repositories at startup.
  // Share the same in-flight organization request so they don't each fan out
  // to the REST listing, GraphQL organization list, and every organization.
  const requestKey = `${loadStoredAuthIdentity()?.userId ?? 'unknown'}:${token}`
  const pending = organizationListsInFlight.get(requestKey)
  if (pending) {
    if (onOrganization) {
      pending.listeners.add(onOrganization)
      pending.listed.forEach(onOrganization)
    }
    return pending.request
  }

  // A link only needs the organization it names. Other callers (especially
  // record reconciliation) must continue to receive a complete snapshot.
  const listed: LibraryOrganization[] = []
  const listeners = new Set<OrganizationListener>()
  if (onOrganization) listeners.add(onOrganization)
  const request = pageRead((signal) => loadLibraryOrganizations(token, signal, (organization) => {
    if (signal.aborted) return
    listed.push(organization)
    for (const listener of listeners) listener(organization)
  }))
  organizationListsInFlight.set(requestKey, { request, listeners, listed })
  try {
    return await request
  } finally {
    if (organizationListsInFlight.get(requestKey)?.request === request) {
      organizationListsInFlight.delete(requestKey)
    }
  }
}

async function loadLibraryOrganizations(
  token: string,
  signal: AbortSignal,
  onOrganization: OrganizationListener,
): Promise<LibraryOrganization[]> {
  // This is a fallback, shared by all organizations that need it. A slow
  // listing must not hold up discovery of the user's organizations.
  let rest: Promise<LibraryRestRepository[] | null> | undefined
  const restListing = () => rest ??= fetchLibraryRestRepositories(token, signal)

  try {
    const payload = await requestLibraryGraphQL<LibraryMeOrganizationsResponse>(
      libraryMeOrganizationsQuery, {}, { signal }
    )
    updateStoredAuthFromLibraryUser(payload.me)
    // The API already returns only what Library treats as an organization.
    // Narrowing it again by platform here dropped every tenant adopted from
    // Tachyon, because an adopted tenant keeps the platform it came from.
    const personalSpaceId = payload.me?.personalSpace?.id
    const organizations = (payload.me?.organizations ?? []).map((organization) => ({
      ...organization,
      isPersonalSpace: Boolean(personalSpaceId && organization.id === personalSpaceId),
    }))

    organizations.forEach((organization) => rememberOperatorPlatform(organization.id, organization.platformTenantId))

    return Promise.all(
      organizations.map(async (organization) => {
        const repos = await fetchLibraryOrganizationRepos(organization, signal).catch((error: unknown) => {
          if (signal.aborted) throw error
          return shouldFallbackLibraryRequest(error, 'read') ? null : []
        })
        const fallback = repos?.length ? null : await restListing()
        // The account request can succeed just before connectivity drops.
        // Neither listing answered, so there is nothing to reconcile against.
        if (repos === null && fallback === null) {
          throw new RecordApiError(t('errors.loadRepositories'), 0, 'transport')
        }
        const listed = {
          ...organization,
          repos: repos?.length ? repos : reposFromRestForOrganization(fallback ?? [], organization),
        }
        onOrganization(listed)
        return listed
      })
    )
  } catch (error: unknown) {
    if (signal.aborted) throw error
    try {
      const payload = await requestLibraryGraphQL<LibraryMeTenantListResponse>(
        libraryMeTenantListQuery, {}, { signal }
      )
      updateStoredAuthFromLibraryUser(payload.me)
      const restRepos = await restListing()
      if (restRepos === null) throw new RecordApiError(t('errors.loadRepositories'), 0, 'transport')
      return Promise.all(
        (payload.me?.tenantIdList ?? []).map(async (tenantId) => {
          const operator = await fetchTachyonOperator(tenantId, signal)
          const organization = {
            id: tenantId,
            operatorName: operator?.operatorName ?? tenantId,
            platformTenantId: operator?.platformId ?? configuredPlatformId(),
          }
          rememberOperatorPlatform(organization.id, organization.platformTenantId)
          const listed = {
            ...organization,
            repos: reposFromRestForOrganization(restRepos, organization),
          }
          onOrganization(listed)
          return listed
        })
      )
    } catch (error: unknown) {
      if (signal.aborted) throw error
      // Neither GraphQL answer arrived, so the REST listing is the only word
      // on what the caller has. If it did not answer either, the API was not
      // reached at all: "no organizations" would be a claim nobody made, and
      // the workspace acts on it by emptying itself -- the sidebar, the
      // remembered lists, and every cached record the records projection
      // reconciles against it. Failing lets each fall back to what it has.
      // An empty listing that did answer is a real answer, and stands.
      const restRepos = await restListing()
      if (restRepos === null) throw error
      return hydrateOrganizationsFromRestRepositories(restRepos, signal)
    }
  }
}

export async function createLibraryOrganization(
  input: CreateLibraryOrganizationInput
): Promise<CreatedLibraryOrganization> {
  const payload = await requestLibraryGraphQL<LibraryCreateOrganizationResponse>(
    libraryCreateOrganizationMutation,
    {
      input: {
        name: input.name.trim(),
        username: input.username.trim(),
      },
    }
  )
  return payload.createOrganization
}

export async function createLibraryPersonalSpace(): Promise<CreatedLibraryPersonalSpace> {
  const payload = await requestLibraryGraphQL<LibraryCreatePersonalSpaceResponse>(
    libraryCreatePersonalSpaceMutation,
    {}
  )
  return { ...payload.createPersonalSpace, isPersonalSpace: true }
}

export async function fetchLibraryAccessibleTenants(): Promise<LibraryAccessibleTenant[]> {
  const payload = await requestLibraryGraphQL<LibraryAccessibleTenantsResponse>(
    libraryAccessibleTenantsQuery,
    {}
  )
  return payload.accessibleTenants ?? []
}

/**
 * Registers an existing Tachyon tenant as a Library organization and grants the
 * Library policies to everyone already in that tenant. Safe to call twice: the
 * API returns the existing organization instead of failing.
 */
export async function importLibraryTenant(
  tenantId: string
): Promise<CreatedLibraryOrganization> {
  const payload = await requestLibraryGraphQL<LibrarySeedTenantResponse>(
    librarySeedTenantMutation,
    { tenantId: tenantId.trim() }
  )
  return payload.seedLibraryTenant.organization
}

export async function createLibraryRepository(
  input: CreateLibraryRepositoryInput
): Promise<CreatedLibraryRepository> {
  rememberOperatorPlatform(input.operatorId, input.platformTenantId)
  const payload = await requestLibraryGraphQL<LibraryCreateRepositoryResponse>(
    libraryCreateRepositoryMutation,
    {
      input: {
        orgUsername: input.orgUsername.trim(),
        repoName: input.name.trim(),
        repoUsername: input.username.trim(),
        userId: configuredLibraryActor(),
        isPublic: input.isPublic,
        description: input.description?.trim() || null,
        ...(input.backend ? { backend: input.backend } : {}),
      },
    },
    { operatorId: input.operatorId },
  )
  return payload.createRepo
}

async function fetchTachyonOperator(tenantId: string, signal: AbortSignal): Promise<TachyonOperatorResponse | null> {
  const token = await validLibraryAccessToken()
  if (!token) return null

  try {
    const response = await fetch(`${configuredTachyonApiBaseUrl()}/v1/auth/operators/${tenantId}`, {
      signal,
      headers: {
        'x-platform-id': configuredPlatformId(),
        'x-operator-id': tenantId,
        Authorization: `Bearer ${token}`,
      },
    })
    if (!response.ok) return null
    return await response.json() as TachyonOperatorResponse
  } catch (error: unknown) {
    if (signal.aborted) throw error
    return null
  }
}

/** The REST repository listing, or null when no Library API base URL answered it. */
async function fetchLibraryRestRepositories(
  token: string,
  signal: AbortSignal,
): Promise<LibraryRestRepository[] | null> {
  const headers = {
    'x-platform-id': configuredPlatformId(),
    'x-operator-id': import.meta.env.VITE_LIBRARY_OPERATOR_ID ?? configuredPlatformId(),
    Authorization: `Bearer ${token}`,
  }
  const baseUrls = [
    configuredLibraryApiBaseUrl(),
    'https://library-api.txcloud.app',
  ].filter((url, index, urls) => urls.indexOf(url) === index)

  for (const baseUrl of baseUrls) {
    try {
      const response = await fetch(`${baseUrl}/v1beta/repos`, { headers, signal })
      if (!response.ok) continue
      const payload = await response.json()
      if (Array.isArray(payload)) return payload as LibraryRestRepository[]
    } catch (error: unknown) {
      if (signal.aborted) throw error
      // Try the next known Library API base URL.
    }
  }
  // Nothing answered -- which is not the same as an empty listing.
  return null
}

function restRepoOrganizationId(repo: LibraryRestRepository): string | undefined {
  return repo.organization_id ?? repo.organizationId
}

function restRepoOrgUsername(repo: LibraryRestRepository): string | undefined {
  return repo.org_username ?? repo.orgUsername
}

function restRepoToLibraryRepository(
  repo: LibraryRestRepository,
  organization: Pick<LibraryOrganization, 'id' | 'operatorName' | 'platformTenantId'>
): LibraryRepository {
  return {
    id: repo.id,
    username: repo.username,
    name: repo.name,
    description: repo.description,
    ...(repo.backend_kind ? { backendKind: repo.backend_kind.toUpperCase() as LibraryRepoBackendKind } : {}),
    ...(repo.databases?.length ? { databases: repo.databases } : {}),
    orgUsername: restRepoOrgUsername(repo) ?? organization.operatorName,
    operatorId: organization.id,
    platformTenantId: organization.platformTenantId,
  }
}

function restValueToLibraryPropertyDataValue(
  value: LibraryRestPropertyData['value']
): LibraryPropertyDataValue {
  if (value == null) return {}
  if (typeof value === 'string') return { string: value }
  if (typeof value === 'number') return { number: String(value) }
  if (typeof value === 'boolean') return { boolean: value }
  if (Array.isArray(value)) {
    return { optionIds: value.map((item) => String(item)) }
  }
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>
    if (typeof record.decimal === 'string') return { decimal: record.decimal }
    if (record.quantity) return { quantity: JSON.stringify(record.quantity) }
    if (record.formula) return { formula: JSON.stringify(record.formula) }
    if (record.rollup) return { rollup: JSON.stringify(record.rollup) }
    if (typeof record.boolean === 'boolean') return { boolean: record.boolean }
    if (typeof record.string === 'string') return { string: record.string }
    if (typeof record.integer === 'string' || typeof record.integer === 'number') {
      return { number: String(record.integer) }
    }
    if (typeof record.number === 'string' || typeof record.number === 'number') {
      return { number: String(record.number) }
    }
    if (typeof record.html === 'string') return { html: record.html }
    if (typeof record.markdown === 'string') return { markdown: record.markdown }
    if (typeof record.richText === 'string') return { richText: record.richText }
    if (typeof record.rich_text === 'string') return { richText: record.rich_text }
    // What a list response carries in place of the document. Deliberately
    // not mapped onto `richText`: an editor seeded with a preview would
    // save the preview over the body.
    const preview = record.richTextPreview ?? record.rich_text_preview
    if (preview && typeof preview === 'object') {
      const shape = preview as { text?: unknown; truncated?: unknown }
      return {
        preview: {
          text: typeof shape.text === 'string' ? shape.text : '',
          truncated: shape.truncated === true,
        },
      }
    }
    if (typeof record.date === 'string') return { date: record.date }
    if (typeof record.image === 'string') return { url: record.image }
    if (typeof record.url === 'string') return { url: record.url }
    if (typeof record.id === 'string') return { id: record.id }
    if (typeof record.member === 'string') return { member: record.member }
    if (typeof record.select === 'string') return { optionId: record.select }
    if (typeof record.optionId === 'string') return { optionId: record.optionId }
    if (typeof record.option_id === 'string') return { optionId: record.option_id }
    if (Array.isArray(record.multiSelect)) {
      return { optionIds: record.multiSelect.map((item) => String(item)) }
    }
    if (Array.isArray(record.optionIds)) {
      return { optionIds: record.optionIds.map((item) => String(item)) }
    }
    if (Array.isArray(record.option_ids)) {
      return { optionIds: record.option_ids.map((item) => String(item)) }
    }
    if (Array.isArray(record.dataIds)) {
      return { dataIds: record.dataIds.map((item) => String(item)) }
    }
    if (record.relation && typeof record.relation === 'object') {
      const relation = record.relation as Record<string, unknown>
      const ids = Array.isArray(relation.data_id)
        ? relation.data_id.map((item) => String(item))
        : []
      return {
        dataIds: ids,
        databaseId: typeof relation.database_id === 'string' ? relation.database_id : undefined,
      }
    }
    if (record.location && typeof record.location === 'object') {
      const location = record.location as Record<string, unknown>
      if (typeof location.latitude === 'number' && typeof location.longitude === 'number') {
        return { latitude: location.latitude, longitude: location.longitude }
      }
    }
    if (typeof record.latitude === 'number' && typeof record.longitude === 'number') {
      return { latitude: record.latitude, longitude: record.longitude }
    }
    const candidate = Object.values(record)[0]
    if (typeof candidate === 'string') return { string: candidate }
    if (typeof candidate === 'number') return { number: String(candidate) }
  }
  return {}
}

function restDataToLibraryDataItem(item: LibraryRestDataResponse): LibraryDataItem {
  return {
    id: item.id,
    name: item.name,
    ...(item.recordVersion ? { recordVersion: item.recordVersion } : {}),
    propertyData: item.items.map((propertyData) => ({
      propertyId: propertyData.property_id,
      value: restValueToLibraryPropertyDataValue(propertyData.value),
    })),
  }
}

function restPropertyToLibraryProperty(property: LibraryRestPropertyResponse): LibraryProperty {
  const meta = {
    ...(property.config ? { json: JSON.stringify(property.config) } : {}),
    ...(property.options ? { options: property.options } : {}),
    ...(typeof property.auto_generate === 'boolean'
      ? { autoGenerate: property.auto_generate }
      : {}),
    ...(typeof property.database_id === 'string'
      ? { databaseId: property.database_id }
      : {}),
    ...(typeof property.include_time === 'boolean'
      ? { includeTime: property.include_time }
      : {}),
    ...(typeof property.date_format === 'string'
      ? { dateFormat: property.date_format as DateFormat }
      : {}),
    ...(typeof property.time_format === 'string'
      ? { timeFormat: property.time_format as TimeFormat }
      : {}),
  }
  return {
    id: property.id,
    name: property.name,
    displayName: property.display_name ?? property.name,
    typ: normalizeLibraryPropertyType(property.property_type),
    // The GraphQL path already carries type metadata. Preserve its REST
    // equivalents too: Select labels, Id generation, and Relation editing
    // all depend on these fields rather than the bare Property type.
    meta: Object.keys(meta).length > 0 ? meta : null,
  }
}

async function fetchLibraryRestProperties(target: LibraryRepoTarget, signal?: AbortSignal): Promise<LibraryProperty[]> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/properties`,
    { headers: await libraryRestHeaders(target.operatorId, { anonymous: target.anonymous }), signal }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library REST properties request failed: ${response.status}`,
      response.status
    )
  }
  const payload = await response.json() as LibraryRestPropertyResponse[]
  if (!Array.isArray(payload)) {
    throw new RecordApiError(
      'Library REST properties returned an invalid response',
      response.status,
      'invalid-response'
    )
  }
  return payload.map(restPropertyToLibraryProperty)
}

export async function fetchLibraryRepoProperties(
  target: LibraryRepoTarget
): Promise<LibraryProperty[]> {
  try {
    const payload = await requestLibraryGraphQL<LibraryPropertiesResponse>(
      libraryPropertiesQuery,
      { org: target.org, repo: target.repo },
      { operatorId: target.operatorId, anonymous: target.anonymous }
    )
    if (!Array.isArray(payload.properties)) {
      throw new RecordApiError(
        'Library GraphQL returned no Property definitions',
        200,
        'invalid-response'
      )
    }
    return payload.properties.map(normalizeLibraryProperty)
  } catch (error: unknown) {
    if (!shouldFallbackLibraryRequest(error, 'read')) throw error
    return fetchLibraryRestProperties(target)
  }
}

async function fetchLibraryRestRepoTableData(
  target: LibraryRepoTarget,
  page: number,
  signal: AbortSignal,
): Promise<LibraryRepoTableData> {
  const pageSize = configuredLibraryPageSize()
  const headers = await libraryRestHeaders(target.operatorId, { anonymous: target.anonymous })
  const baseUrl = configuredLibraryApiBaseUrl()
  const repoUrl = `${baseUrl}/v1beta/repos/${target.org}/${target.repo}`
  // Asked for alongside the data because the id names the collection these
  // rows are cached in, and GraphQL — which returns it for free — is by
  // definition unavailable on this path. Rejections are swallowed: a missing
  // id costs the local cache, not the listing.
  const repoResponsePromise = target.databaseId
    ? null
    : fetch(repoUrl, { headers, signal }).catch(() => null)
  const [propertiesResponse, dataResponse] = await Promise.all([
    fetch(`${repoUrl}/properties`, { headers, signal }),
    fetch(`${repoUrl}/data-list?page=${page}&page_size=${pageSize}`, { headers, signal }),
  ])
  if (!dataResponse.ok) {
    throw new RecordApiError(`Library REST data list failed: ${dataResponse.status}`, dataResponse.status)
  }
  const dataPayload = await dataResponse.json() as LibraryRestDataListResponse
  const items = (dataPayload.data ?? []).map(restDataToLibraryDataItem)

  let properties: LibraryProperty[] = []
  if (propertiesResponse.ok) {
    const propertiesPayload = await propertiesResponse.json() as LibraryRestPropertyResponse[]
    properties = (Array.isArray(propertiesPayload) ? propertiesPayload : []).map(restPropertyToLibraryProperty)
  }
  const repoId = target.databaseId ?? await readRestRepositoryId(repoResponsePromise)
  return {
    items,
    properties,
    repoName: target.repoName ?? target.repo,
    ...(repoId ? { repoId } : {}),
    ...paginationTail(
      page,
      dataPayload.paginator?.total_pages,
      dataPayload.paginator?.total_items
    ),
  }
}

/** The id from a `GET /repos/{org}/{repo}` that was allowed to fail. */
async function readRestRepositoryId(
  response: Promise<Response | null> | null
): Promise<string | undefined> {
  const settled = await response
  if (!settled?.ok) return undefined
  try {
    const payload = await settled.json() as { id?: unknown }
    return typeof payload.id === 'string' && payload.id ? payload.id : undefined
  } catch {
    return undefined
  }
}

async function createLibraryRestData(
  data: ServerCreateRecordData,
  target: LibraryRepoTarget,
  properties: LibraryProperty[],
  propertyData: LibraryDataItem['propertyData']
): Promise<LibraryDataItem> {
  const response = await fetch(`${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data`, {
    method: 'POST',
    headers: await libraryRestHeaders(target.operatorId),
    body: JSON.stringify({
      name: data.title,
      property_data: restPropertyData(properties, propertyData),
    }),
  })
  if (!response.ok) throw new RecordApiError(`Library REST data create failed: ${response.status}`, response.status)
  const payload = await response.json() as LibraryRestDataResponse
  return restDataToLibraryDataItem(payload)
}

async function updateLibraryRestData(
  dataId: string,
  dataName: string,
  target: LibraryRepoTarget,
  properties: LibraryProperty[],
  propertyData: LibraryDataItem['propertyData']
): Promise<LibraryDataItem> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}`,
    {
      method: 'PUT',
      headers: await libraryRestHeaders(target.operatorId),
      body: JSON.stringify({
        name: dataName,
        property_data: restPropertyData(properties, propertyData),
      }),
    }
  )
  if (!response.ok) {
    throw new RecordApiError(`Library REST data update failed: ${response.status}`, response.status)
  }
  return restDataToLibraryDataItem(await response.json() as LibraryRestDataResponse)
}

/**
 * Create the record at `dataId`, or apply the payload to the one already there.
 *
 * `PUT .../data/{id}` is update-only and answers 404 for an id the server has
 * never seen, which is the wrong answer for a caller that assigned the id
 * itself. `.../upsert` is the route that creates instead. See
 * `apps/api/src/handler/data.rs`.
 */
export async function upsertLibraryRestData(
  dataId: string,
  dataName: string,
  target: LibraryRepoTarget,
  properties: LibraryProperty[],
  propertyData: LibraryDataItem['propertyData'],
  appendChildPageBlock = true
): Promise<LibraryDataItem> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}/upsert`,
    {
      method: 'PUT',
      headers: await libraryRestHeaders(target.operatorId),
      body: JSON.stringify({
        name: dataName,
        property_data: restPropertyData(properties, propertyData),
        append_child_page_block: appendChildPageBlock,
      }),
    }
  )
  if (!response.ok) {
    throw new RecordApiError(`Library REST data upsert failed: ${response.status}`, response.status)
  }
  const item = restDataToLibraryDataItem(await response.json() as LibraryRestDataResponse)
  notifyDataTreeChanged(target)
  return item
}

async function deleteLibraryRestData(
  dataId: string,
  target: LibraryRepoTarget
): Promise<void> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}`,
    { method: 'DELETE', headers: await libraryRestHeaders(target.operatorId) }
  )
  // A record that is already gone is the outcome the caller wanted. Raising
  // here would turn a retried delete into a rejection.
  if (!response.ok && response.status !== 404) {
    throw new RecordApiError(`Library REST data delete failed: ${response.status}`, response.status)
  }
}

function reposFromRestForOrganization(
  repos: LibraryRestRepository[],
  organization: Pick<LibraryOrganization, 'id' | 'operatorName' | 'platformTenantId'>
): LibraryRepository[] {
  return repos
    .filter((repo) => restRepoOrganizationId(repo) === organization.id)
    .map((repo) => restRepoToLibraryRepository(repo, organization))
}

async function hydrateOrganizationsFromRestRepositories(
  repos: LibraryRestRepository[],
  signal: AbortSignal,
): Promise<LibraryOrganization[]> {
  const organizations = new Map<string, LibraryOrganization>()
  repos.forEach((repo) => {
    const organizationId = restRepoOrganizationId(repo)
    if (!organizationId) return
    const orgUsername = restRepoOrgUsername(repo)
    const organization = organizations.get(organizationId) ?? {
      id: organizationId,
      operatorName: orgUsername ?? organizationId,
      platformTenantId: configuredPlatformId(),
      repos: [],
    }
    if (orgUsername && organization.operatorName === organizationId) {
      organization.operatorName = orgUsername
    }
    organization.repos.push(restRepoToLibraryRepository(repo, organization))
    organizations.set(organizationId, organization)
  })
  return Promise.all(
    [...organizations.values()].map(async (organization) => {
      const operator = await fetchTachyonOperator(organization.id, signal)
      if (!operator?.operatorName) return organization
      const operatorName = organization.operatorName === organization.id
        ? operator.operatorName
        : organization.operatorName
      const nextOrganization = {
        ...organization,
        operatorName,
        platformTenantId: operator.platformId ?? organization.platformTenantId,
      }
      rememberOperatorPlatform(nextOrganization.id, nextOrganization.platformTenantId)
      return {
        ...nextOrganization,
        repos: organization.repos.map((repo) => ({
          ...repo,
          orgUsername: nextOrganization.operatorName,
          platformTenantId: nextOrganization.platformTenantId,
        })),
      }
    })
  )
}

async function fetchLibraryOrganizationRepos(
  organization: Omit<LibraryOrganization, 'repos'> | LibraryOrganization,
  signal: AbortSignal,
): Promise<LibraryRepository[]> {
  const payload = await requestLibraryGraphQL<LibraryOrganizationReposResponse>(
    libraryOrganizationReposQuery,
    { org: organization.operatorName },
    { operatorId: organization.id, signal }
  )
  return (payload.organization?.repos ?? []).map((repo) => ({
    ...repo,
    orgUsername: organization.operatorName,
    operatorId: organization.id,
    platformTenantId: organization.platformTenantId,
  }))
}

async function fetchLibraryRestDataDetail(
  dataId: string,
  target: LibraryRepoTarget,
  signal?: AbortSignal,
): Promise<{ item: LibraryDataItem; properties: LibraryProperty[] }> {
  const headers = await libraryRestHeaders(target.operatorId, { anonymous: target.anonymous })
  const baseUrl = configuredLibraryApiBaseUrl()
  const [dataResponse, properties] = await Promise.all([
    fetch(`${baseUrl}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}`, { headers, signal }),
    fetchLibraryRestProperties(target, signal),
  ])
  if (!dataResponse.ok) {
    throw new RecordApiError(
      `Library REST data detail failed: ${dataResponse.status}`,
      dataResponse.status
    )
  }
  const payload = await dataResponse.json() as LibraryRestDataResponse
  return { item: restDataToLibraryDataItem(payload), properties }
}

export async function fetchLibraryDataDetail(dataId: string, target?: Partial<LibraryRepoTarget>): Promise<{
  item: LibraryDataItem
  properties: LibraryProperty[]
}> {
  const org = target?.org ?? import.meta.env.VITE_LIBRARY_ORG
  const repo = target?.repo ?? import.meta.env.VITE_LIBRARY_REPO
  if (!org || !repo) throw new RecordApiError(t('errors.apiNotConfigured'), 400)

  const resolvedTarget = { org, repo, operatorId: target?.operatorId, anonymous: target?.anonymous }
  return pageRead((signal) => loadDataDetail(dataId, resolvedTarget, signal))
}

async function loadDataDetail(dataId: string, target: LibraryRepoTarget, signal: AbortSignal) {
  const { org, repo, operatorId, anonymous } = target
  try {
    const payload = await requestLibraryGraphQL<LibraryDataResponse>(
      libraryDataDetailQuery,
      { org, repo, dataId },
      { operatorId, anonymous, signal }
    )
    if (!payload.data) throw new RecordApiError(t('errors.dataNotFound'), 404)
    if (!Array.isArray(payload.properties)) {
      throw new RecordApiError(
        'Library GraphQL returned no Property definitions',
        200,
        'invalid-response'
      )
    }
    return {
      item: payload.data,
      properties: payload.properties.map(normalizeLibraryProperty),
    }
  } catch (error: unknown) {
    if (signal.aborted || !shouldFallbackLibraryRequest(error, 'read')) throw error
    return fetchLibraryRestDataDetail(dataId, target, signal)
  }
}

/** A reference needs the current title without downloading the referenced body. */
export async function fetchLibraryDataName(dataId: string, target: LibraryRepoTarget): Promise<string | undefined> {
  const { org, repo, operatorId, anonymous } = target
  try {
    const payload = await requestLibraryGraphQL<{ data?: { name: string } | null }>(
      libraryDataNameQuery, { org, repo, dataId }, { operatorId, anonymous },
    )
    return payload.data?.name
  } catch (error: unknown) {
    if (!shouldFallbackLibraryRequest(error, 'read')) throw error
    return (await fetchLibraryRestDataDetail(dataId, target)).item.name
  }
}

export async function fetchLibraryDataRelations(dataId: string, target: LibraryRepoTarget): Promise<LibraryDataItem | null> {
  const { org, repo, operatorId, anonymous } = target
  try {
    const payload = await requestLibraryGraphQL<{ data?: LibraryDataItem | null }>(
      libraryDataRelationsQuery, { org, repo, dataId }, { operatorId, anonymous },
    )
    return payload.data ?? null
  } catch (error: unknown) {
    if (!shouldFallbackLibraryRequest(error, 'read')) throw error
    return (await fetchLibraryRestDataDetail(dataId, target)).item
  }
}

/**
 * Ask the same policy action that the delete mutation enforces. Keep the UI
 * fail-closed while the decision is unavailable, and never infer this from a
 * display role or from the ability to read the record.
 */
export async function canDeleteLibraryData(operatorId?: string): Promise<boolean> {
  try {
    const payload = await requestLibraryGraphQL<{ canDeleteData?: boolean }>(
      libraryCanDeleteDataQuery,
      {},
      { operatorId }
    )
    return payload.canDeleteData === true
  } catch {
    return false
  }
}

/**
 * One read-only share link, as its owner sees it.
 *
 * There is no token here on purpose: library-api stores only the token's
 * SHA-256, so a link's secret exists exactly once, in the response that
 * created it. Losing it means minting a new link and revoking this one.
 */
export interface LibraryShareLink {
  id: string
  name: string | null
  dataId: string
  createdBy: string | null
  createdAt: string
  revokedAt: string | null
  /** Whether the link still opens the document. */
  active: boolean
}

export interface CreatedLibraryShareLink extends LibraryShareLink {
  token: string
  /** The address to hand out. Points at this client's `/s/$token` route. */
  url: string
}

/**
 * What a share token resolves to: exactly one document, and nothing else.
 *
 * No organization or repository name: those belong to the private
 * repository the document lives in, and the token shared the document,
 * not the collection.
 */
export interface SharedLibraryData {
  item: LibraryDataItem
  properties: LibraryProperty[]
}

interface LibraryRestShareLinkResponse {
  id: string
  name?: string | null
  dataId: string
  createdBy?: string | null
  createdAt: string
  revokedAt?: string | null
  active: boolean
}

function restShareLinkToLibraryShareLink(
  link: LibraryRestShareLinkResponse
): LibraryShareLink {
  return {
    id: link.id,
    name: link.name ?? null,
    dataId: link.dataId,
    createdBy: link.createdBy ?? null,
    createdAt: link.createdAt,
    revokedAt: link.revokedAt ?? null,
    active: link.active,
  }
}

/**
 * Mint a read-only link to one document.
 *
 * REST only: sharing is not in the GraphQL schema, and adding a fallback
 * would mean two authorization paths for the one operation that hands a
 * private document to people outside the tenant.
 */
export async function createLibraryShareLink(
  dataId: string,
  target: LibraryRepoTarget,
  name?: string
): Promise<CreatedLibraryShareLink> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}/share-links`,
    {
      method: 'POST',
      headers: await libraryRestHeaders(target.operatorId),
      body: JSON.stringify({ name: name ?? null }),
    }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library share link creation failed: ${response.status}`,
      response.status
    )
  }
  const payload = await response.json() as LibraryRestShareLinkResponse & {
    token: string
    url: string
  }
  return {
    ...restShareLinkToLibraryShareLink(payload),
    token: payload.token,
    url: payload.url,
  }
}

export async function fetchLibraryShareLinks(
  dataId: string,
  target: LibraryRepoTarget
): Promise<LibraryShareLink[]> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/data/${dataId}/share-links`,
    { headers: await libraryRestHeaders(target.operatorId) }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library share link listing failed: ${response.status}`,
      response.status
    )
  }
  const payload = await response.json() as {
    share_links?: LibraryRestShareLinkResponse[]
  }
  return (payload.share_links ?? []).map(restShareLinkToLibraryShareLink)
}

export async function revokeLibraryShareLink(
  shareLinkId: string,
  target: LibraryRepoTarget
): Promise<LibraryShareLink> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/repos/${target.org}/${target.repo}/share-links/${shareLinkId}`,
    { method: 'DELETE', headers: await libraryRestHeaders(target.operatorId) }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library share link revocation failed: ${response.status}`,
      response.status
    )
  }
  return restShareLinkToLibraryShareLink(
    await response.json() as LibraryRestShareLinkResponse
  )
}

/**
 * Redeem a share token.
 *
 * Sent with no Authorization, no operator and no platform header: the token
 * is the whole credential, and a signed-in owner opening their own link has
 * to see what the recipient sees rather than their privileged read.
 */
export async function fetchSharedLibraryData(
  token: string
): Promise<SharedLibraryData> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/share/${encodeURIComponent(token)}`,
    { headers: { accept: 'application/json' } }
  )
  if (!response.ok) {
    throw new RecordApiError(
      `Library shared document request failed: ${response.status}`,
      response.status
    )
  }
  const payload = await response.json() as {
    data: LibraryRestDataResponse
    properties: LibraryRestPropertyResponse[]
  }
  return {
    item: restDataToLibraryDataItem(payload.data),
    properties: (payload.properties ?? []).map(restPropertyToLibraryProperty),
  }
}

export function toRecord(serverRecord: ServerRecord): DatabaseRecord {
  return {
    id: serverRecord.id,
    identifier: serverRecord.identifier ?? serverRecord.id,
    title: serverRecord.title,
    status: normalizeStatus(serverRecord.status),
    statusKnown: canonicalStatus(serverRecord.status) !== undefined,
    priority: normalizePriority(serverRecord.priority),
    assignee: serverRecord.assignee || null,
    labels: normalizeLabels(serverRecord.labels),
    project: serverRecord.project ?? appKitConfig.records.defaultProject,
    createdAt: serverRecord.created_at ?? new Date().toISOString(),
    updatedAt: serverRecord.updated_at ?? serverRecord.created_at ?? new Date().toISOString(),
    description: serverRecord.description ?? '',
  }
}

function withoutUndefined<T extends object>(payload: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(payload).filter(([, value]) => value !== undefined)
  ) as Partial<T>
}

function randomRecordId() {
  return globalThis.crypto?.randomUUID?.() ?? `record-${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function nextIdentifier(records: DatabaseRecord[]) {
  const prefix = appKitConfig.records.identifierPrefix
  const maxNumber = records.reduce((max, record) => {
    const match = record.identifier?.match(new RegExp(`^${prefix}-(\\d+)$`))
    return match ? Math.max(max, Number(match[1])) : max
  }, 100)
  return `${prefix}-${maxNumber + 1}`
}

/**
 * Cache one repository's records, in that repository's own collection.
 *
 * `ingest` rather than `upsert`: the Library API owns these rows, so storing
 * one is not a local edit and must not enter the push queue. Writing them as
 * operations meant every cached row became pending, and the pending set is
 * scope-wide — so the next `documents` save tried to push the whole cache at
 * the Engine.
 */
async function cacheLibraryRecords(
  repository: LibraryRecordsRepository,
  records: readonly DatabaseRecord[]
): Promise<void> {
  await ingestClientEngineRecords(
    libraryRecordsCollection(repository.databaseId),
    records.map((record) => ({ recordId: record.id, value: record }))
  )
}

/** The one repository this build is pinned to, where it is pinned to one. */
function configuredRepoTarget(): LibraryRepoTarget | undefined {
  const org = import.meta.env.VITE_LIBRARY_ORG
  const repo = import.meta.env.VITE_LIBRARY_REPO
  if (!org || !repo) return undefined
  return { org, repo, operatorId: import.meta.env.VITE_LIBRARY_OPERATOR_ID }
}

function repoTargetFor(repository: LibraryRecordsRepository): LibraryRepoTarget {
  return {
    org: repository.org,
    repo: repository.repo,
    operatorId: repository.operatorId,
    repoName: repository.repoName,
    databaseId: repository.databaseId,
  }
}

/**
 * Learn a set of repositories — for this session, and for the next start.
 *
 * The in-memory half is what `resolveCollection` reads when it is asked what
 * a `data:` collection is. The stored half is what an offline start reads:
 * the collections are named after repositories, and without the names there
 * is no way to reach cached rows that are sitting right there on disk.
 */
async function rememberRepositories(
  known: readonly LibraryRecordsRepository[]
): Promise<void> {
  const changed = rememberLibraryRepositories(known)
  if (changed.length === 0) return
  await ingestClientEngineRecords(
    LIBRARY_REPOSITORIES_COLLECTION,
    changed.map((repository) => ({ recordId: repository.databaseId, value: repository }))
  )
}

/**
 * The repository a target names, with its canonical id resolved.
 *
 * The id is what the collection is named for, so a target without one has no
 * local home. The registry answers without a request every time but the first
 * sight of a repository; that one costs a `GET /repos/{org}/{repo}` and is
 * allowed to fail, because only the local cache depends on it.
 */
async function repositoryFor(
  target: LibraryRepoTarget
): Promise<LibraryRecordsRepository | undefined> {
  const known = target.databaseId
    ? {
        databaseId: target.databaseId,
        org: target.org,
        repo: target.repo,
        operatorId: target.operatorId,
        repoName: target.repoName,
      }
    : libraryRepositoryByName(target.org, target.repo)
  if (known) {
    await rememberRepositories([known])
    return known
  }

  try {
    const profile = await fetchLibraryRepositoryProfile(target)
    const learned: LibraryRecordsRepository = {
      databaseId: profile.id,
      org: target.org,
      repo: target.repo,
      operatorId: target.operatorId,
      repoName: target.repoName ?? profile.name,
    }
    await rememberRepositories([learned])
    return learned
  } catch {
    return undefined
  }
}

/**
 * The repository that owns a record: the one whose collection holds it.
 *
 * This is the whole point of naming collections after repositories. A write
 * used to rebuild its destination from `orgUsername` on the value, falling
 * back to a cached copy of the same value and then to the build's environment;
 * three guesses at something the key already knew. Here the answer is
 * structural — the record is in exactly one collection, and that collection
 * *is* a repository.
 */
async function repositoryOwning(
  recordId: string
): Promise<{ repository: LibraryRecordsRepository; record: DatabaseRecord } | undefined> {
  for (const repository of knownLibraryRepositories()) {
    const held = (
      await listClientEngineRecords<DatabaseRecord>(
        libraryRecordsCollection(repository.databaseId)
      )
    ).find((record) => record.recordId === recordId)
    if (held) return { repository, record: held.value }
  }
  return undefined
}

/** Every record this device has cached, across the repositories it knows. */
async function cachedLibraryRecords(): Promise<DatabaseRecord[]> {
  const collections = knownLibraryRepositories().map((repository) =>
    libraryRecordsCollection(repository.databaseId)
  )
  // On the one start after the collections were renamed, and only then, the
  // rows are still under the name every repository used to share.
  if (legacyRecordsCollectionPending()) {
    collections.push(LEGACY_LIBRARY_RECORDS_COLLECTION)
  }

  const byId = new Map<string, DatabaseRecord>()
  for (const collection of collections) {
    for (const cached of await listClientEngineRecords<DatabaseRecord>(collection)) {
      byId.set(cached.recordId, cached.value)
    }
  }
  return [...byId.values()]
}

/** The PGlite snapshot to draw while a fresh server listing is requested. */
export function readCachedLibraryRecords(): Promise<DatabaseRecord[]> {
  return validLibraryAccessToken().then((token) => token ? cachedLibraryRecords() : [])
}

/**
 * Read each repository's records into its own collection.
 *
 * Reading several repositories is the home screen wanting every repository,
 * not one listing that has to work out what it covers: each collection is
 * fetched, cached and reconciled on its own, and its `list()` is complete by
 * construction.
 */
type StoredTarget = LibraryRepoTarget & { databaseId: string }

interface RepositoryStampsResponse {
  id: string
  name: string
  recordStamps: RecordStamp[]
  properties: LibraryProperty[]
}

/** Repositories named in one stamp request, to keep its server work bounded. */
const STAMP_REPOSITORIES_PER_REQUEST = 10
/**
 * Records named in one request. The API caps a document at 500 selected fields
 * and each record selects about 31.
 */
const CHANGED_RECORDS_PER_REQUEST = 12

const libraryRepoStampsQuery = (count: number) => `
  query LibraryClientRecordStamps(${Array.from({ length: count }, (_, i) => `$org${i}: String!, $repo${i}: String!`).join(', ')}) {
    ${Array.from({ length: count }, (_, i) => `
    r${i}: repo(orgUsername: $org${i}, repoUsername: $repo${i}) {
      id
      name
      recordStamps { id updatedAt }
      properties { ${libraryListingPropertyFields} }
    }`).join('')}
  }
`

const libraryChangedDataQuery = (count: number) => `
  query LibraryClientChangedData($org: String!, $repo: String!, ${Array.from({ length: count }, (_, i) => `$id${i}: String!`).join(', ')}) {
    ${Array.from({ length: count }, (_, i) => `
    d${i}: data(orgUsername: $org, repoUsername: $repo, dataId: $id${i}) { ${libraryListingItemFields} }`).join('')}
  }
`

async function fetchRepositoryStamps(
  targets: readonly StoredTarget[],
): Promise<Array<[StoredTarget, RepositoryStampsResponse]>> {
  const byOperator = new Map<string | undefined, StoredTarget[]>()
  for (const target of targets) {
    byOperator.set(target.operatorId, [...(byOperator.get(target.operatorId) ?? []), target])
  }
  const chunks = [...byOperator.values()].flatMap((group) =>
    Array.from({ length: Math.ceil(group.length / STAMP_REPOSITORIES_PER_REQUEST) }, (_, i) =>
      group.slice(i * STAMP_REPOSITORIES_PER_REQUEST, (i + 1) * STAMP_REPOSITORIES_PER_REQUEST))
  )
  const answered = await Promise.all(chunks.map(async (chunk) => {
    try {
      const payload = await pageRead((signal) => requestLibraryGraphQL<Record<string, RepositoryStampsResponse | null>>(
        libraryRepoStampsQuery(chunk.length),
        Object.fromEntries(chunk.flatMap((target, i) => [[`org${i}`, target.org], [`repo${i}`, target.repo]])),
        { operatorId: chunk[0].operatorId, signal },
      ))
      return chunk.flatMap((target, i): Array<[StoredTarget, RepositoryStampsResponse]> => {
        const repo = payload[`r${i}`]
        return Array.isArray(repo?.recordStamps) ? [[target, repo]] : []
      })
    } catch (error) {
      // An API without stamps, or one unreadable repository in the chunk:
      // each of these is listed in full, which reports its own error.
      console.warn('Failed to compare Library records, listing them in full', error)
      return []
    }
  }))
  return answered.flat()
}

async function syncRepositoryDelta(
  target: StoredTarget,
  listed: RepositoryStampsResponse,
  state: RecordSyncState,
): Promise<DatabaseRecord[] | undefined> {
  const properties = listed.properties.map(normalizeLibraryProperty)
  const repoName = target.repoName ?? listed.name
  if (hasComputedProperty(properties)) return undefined
  if (!canReuseRecords(state, recordSchemaSignature(repoName, properties), Date.now())) return undefined

  const collection = libraryRecordsCollection(target.databaseId)
  const local = new Map(
    (await listClientEngineRecords<DatabaseRecord>(collection))
      .map((record) => [record.value.id, record.value])
  )
  const changed = changedRecordIds(listed.recordStamps, local)
  if (changed.length > MAX_DELTA_RECORDS) return undefined

  for (let offset = 0; offset < changed.length; offset += CHANGED_RECORDS_PER_REQUEST) {
    const ids = changed.slice(offset, offset + CHANGED_RECORDS_PER_REQUEST)
    const payload = await pageRead((signal) => requestLibraryGraphQL<Record<string, LibraryDataItem>>(
      libraryChangedDataQuery(ids.length),
      {
        org: target.org,
        repo: target.repo,
        ...Object.fromEntries(ids.map((id, i) => [`id${i}`, id])),
      },
      { operatorId: target.operatorId, signal },
    ))
    const fetched = ids.map((_, i) => libraryDataToRecord(payload[`d${i}`], properties, repoName, {
      orgUsername: target.org,
      repoUsername: target.repo,
      operatorId: target.operatorId,
    }))
    for (const record of fetched) local.set(record.id, record)
    await ingestClientEngineRecords(
      collection,
      fetched.map((record) => ({ recordId: record.id, value: record })),
    )
  }

  // Listed order, and only listed records: a deleted one drops out here.
  return listed.recordStamps.flatMap((stamp) => local.get(stamp.id) ?? [])
}

/**
 * The repositories that can be brought up to date from the local copy.
 * Anything missing from the result has to be listed in full.
 */
async function reuseRepositoryRecords(
  targets: readonly LibraryRepoTarget[],
): Promise<Map<string, DatabaseRecord[]>> {
  const states = new Map<LibraryRepoTarget, RecordSyncState>()
  const stored = targets.flatMap((target): StoredTarget[] => {
    // A build pinned to one repository names it without an id.
    const databaseId = target.databaseId ?? libraryRepositoryByName(target.org, target.repo)?.databaseId
    const state = databaseId ? readRecordSyncState(databaseId) : undefined
    if (!databaseId || !state) return []
    const resolved = { ...target, databaseId }
    states.set(resolved, state)
    return [resolved]
  })
  const reused = new Map<string, DatabaseRecord[]>()
  if (stored.length === 0) return reused

  const listed = await fetchRepositoryStamps(stored)
  await Promise.all(listed.map(async ([target, repo]) => {
    try {
      const records = await syncRepositoryDelta(target, repo, states.get(target)!)
      if (records) reused.set(`${target.org}/${target.repo}`, records)
    } catch (error) {
      console.warn(`Failed to sync ${target.org}/${target.repo} incrementally`, error)
    }
  }))
  return reused
}

async function fetchRepositoryRecords(
  targets: readonly LibraryRepoTarget[],
  onFirstPage?: (records: DatabaseRecord[]) => void,
): Promise<DatabaseRecord[]> {
  // One repository the caller cannot read must not take every other one down
  // with it: an organization whose upstream scope is refused (a 403 for that
  // repository alone) used to fail the whole home screen. Each repository
  // settles on its own, and only when none can be read does the error stand.
  const reused = await reuseRepositoryRecords(targets)
  const fullListings = new Map<string, RecordSyncState>()
  const settled = await Promise.allSettled(
    targets.map(async (target) => {
      const unchanged = reused.get(`${target.org}/${target.repo}`)
      if (unchanged) {
        if (unchanged.length > 0) onFirstPage?.(unchanged)
        return { repository: undefined, records: unchanged }
      }
      const firstPage = await fetchLibraryRepoTableData(target)
      const mapRecords = (items: readonly LibraryDataItem[]) => items.map((item) =>
        libraryDataToRecord(item, firstPage.properties, firstPage.repoName, {
          orgUsername: target.org,
          repoUsername: target.repo,
          operatorId: target.operatorId,
        })
      )
      const firstPageRecords = mapRecords(firstPage.items)
      if (firstPageRecords.length > 0) {
        try {
          onFirstPage?.(firstPageRecords)
        } catch (error) {
          console.warn('Failed to show the first page of Library records', error)
        }
      }

      // Get the first page onto the screen as soon as it arrives, then keep
      // walking the repository for the complete snapshot used to reconcile
      // deletions and cache the full collection.
      const items = [...firstPage.items]
      let nextPage = firstPage.nextPage
      while (nextPage !== undefined) {
        const page = await fetchLibraryRepoTableData(target, nextPage)
        if (page.items.length === 0) break
        items.push(...page.items)
        nextPage = page.nextPage
      }
      const table = { ...firstPage, items, hasMore: false, nextPage: undefined }
      const records = mapRecords(table.items)
      if (table.repoId && !hasComputedProperty(table.properties)) {
        fullListings.set(table.repoId, {
          schema: recordSchemaSignature(table.repoName, table.properties),
          fullAt: Date.now(),
        })
      }
      const repository: LibraryRecordsRepository | undefined = table.repoId
        ? {
            databaseId: table.repoId,
            org: target.org,
            repo: target.repo,
            operatorId: target.operatorId,
            repoName: table.repoName,
          }
        : undefined
      return { repository, records }
    })
  )

  const failures = settled.flatMap((result, index) =>
    result.status === 'rejected' ? [{ target: targets[index], reason: result.reason }] : []
  )
  if (failures.length > 0 && failures.length === settled.length) throw failures[0].reason
  const fetched = settled.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
  // A repository that failed keeps what this device last read of it, so the
  // reconcile that follows does not erase its rows from the screen.
  const kept: DatabaseRecord[] = []
  for (const { target, reason } of failures) {
    console.warn(`Failed to load Library repository ${target.org}/${target.repo}`, reason)
    if (!target.databaseId) continue
    try {
      const cached = await listClientEngineRecords<DatabaseRecord>(
        libraryRecordsCollection(target.databaseId)
      )
      kept.push(...cached.map((record) => record.value))
    } catch (error) {
      console.warn(`Failed to read the local copy of ${target.org}/${target.repo}`, error)
    }
  }

  const repositories = fetched
    .map((entry) => entry.repository)
    .filter((repository): repository is LibraryRecordsRepository => repository != null)
  // The local store is a cache. On a device that cannot open it (a 2 GB iPad
  // whose WebView refuses PGlite's WebAssembly memory with "Out of memory"),
  // failing here would throw away a listing the server already answered.
  try {
    await rememberRepositories(repositories)
    // Only now can the old shared collection be split up: routing its rows
    // needs the repositories they belong to, and this is where those become
    // known.
    await carryLegacyLibraryRecords(knownLibraryRepositories())

    for (const entry of fetched) {
      if (!entry.repository) continue
      await cacheLibraryRecords(entry.repository, entry.records)
      // Only a copy that was actually written can be compared against later.
      writeRecordSyncState(entry.repository.databaseId, fullListings.get(entry.repository.databaseId))
    }
  } catch (error) {
    console.warn('Failed to cache Library records on this device', error)
  }
  return [...fetched.flatMap((entry) => entry.records), ...kept]
}

export async function fetchServerRecords(options: {
  /** Draw each repository's first page before fetching its remaining pages. */
  onFirstPage?: (records: DatabaseRecord[]) => void
} = {}): Promise<DatabaseRecord[]> {
  const configured = configuredRepoTarget()
  if (configured) {
    try {
      return await fetchRepositoryRecords([configured], options.onFirstPage)
    } catch (error) {
      // A cache that cannot be read must not replace the server's error.
      const cached = await cachedLibraryRecords().catch(() => [])
      if (cached.length > 0) return cached
      throw error
    }
  }

  if (await pageRead(validLibraryAccessToken)) {
    try {
      const repositories = await fetchLibraryRepositories()
      return await fetchRepositoryRecords(
        repositories.flatMap((repository) =>
          repository.orgUsername && (!repository.backendKind || repository.backendKind === 'DATABASE')
            ? [{
                org: repository.orgUsername,
                repo: repository.username,
                operatorId: repository.operatorId,
                repoName: `${repository.orgUsername} / ${repository.name || repository.username}`,
                databaseId: repository.id,
              }]
            : []
        ),
        options.onFirstPage,
      )
    } catch (error) {
      // A cache that cannot be read must not replace the server's error.
      const cached = await cachedLibraryRecords().catch(() => [])
      if (cached.length > 0) return cached
      throw error
    }
  }

  const records = await listClientEngineRecords<DatabaseRecord>('records')
  if (import.meta.env.MODE === 'test') {
    return records.map((record) => record.value)
  }
  return []
}

/**
 * Check a write against the repository's schema before it enters the queue.
 *
 * This is the same mapping the resource runs at push time, run early. Without
 * it a record whose status has no Property to live in is accepted on screen,
 * queued, and only rejected once the push reaches the server — and the message
 * that explains what is wrong with the repository's schema arrives detached
 * from the edit that caused it. `RecordPropertyMappingError` is a 422, so
 * Photon would roll the write back correctly; it is *where* the user hears
 * about it that this fixes.
 *
 * Best-effort on purpose. When the Properties cannot be read the write is
 * still queued: "the network is down" must not become "you may not edit this
 * record", which is the case this stage exists to serve.
 */
async function assertRecordFieldsMappable(
  target: LibraryRepoTarget,
  data: ServerCreateRecordData | ServerUpdateRecordData
): Promise<void> {
  let properties: LibraryProperty[]
  try {
    properties = await fetchLibraryRepoProperties(target)
  } catch {
    return
  }
  restPropertyData(properties, standardRecordPropertyData(properties, data))
}

/**
 * What became of a write that this module reported as kept.
 *
 * `settleRecordWrite` turns a verdict that arrives *inside* the call into a
 * thrown `RecordApiError`, which is how the caller learns to undo what it drew.
 * A queued write has none to throw: it is decided a sync cycle later, once the
 * network is back, and by then the call that made it has long returned.
 *
 * No record travels with it, on purpose — see `ClientEngineSettlement`. What
 * the engine holds for the record at this moment is not necessarily what its
 * authority holds, so the only sound reconciliation is to go and read the
 * authority.
 */
export interface RecordSettlement {
  status: 'accepted' | 'rejected' | 'conflict'
  recordId: string
  reason?: string
}

/**
 * Hear what a queued write settled as.
 *
 * Scoped to the records collections, because that is what these callers hold.
 * A settlement in `documents` or `attachments` belongs to a different
 * projection and is not this listener's to reconcile.
 */
export function subscribeRecordSettlements(
  listener: (settlement: RecordSettlement) => void
): () => void {
  return subscribeClientEngineSettlements((settlement) => {
    if (libraryRecordsDatabaseId(settlement.collection) == null) return
    listener({
      status: settlement.status,
      recordId: settlement.recordId,
      ...(settlement.reason === undefined ? {} : { reason: settlement.reason }),
    })
  })
}

/**
 * Every record holding a local write the server has not acknowledged.
 *
 * `fetchServerRecords` reads the Library API, which cannot mention a record
 * that has never reached it, so reconciling a projection against that listing
 * deletes a create made offline. These are the ids that listing is not
 * entitled to remove.
 */
export async function pendingLibraryRecordIds(): Promise<string[]> {
  const ids = await Promise.all(
    knownLibraryRepositories().map((repository) =>
      pendingClientEngineRecordIds(libraryRecordsCollection(repository.databaseId))
        .catch(() => [] as string[])
    )
  )
  return ids.flat()
}

/**
 * Turn Photon's verdict into what this module's callers already expect.
 *
 * `queued` is deliberately not an error. The operation is durable, the record
 * is on screen, and the push will go out when the network comes back — that is
 * the whole reason records moved onto the engine.
 *
 * `conflict` is. Photon has put the record back to the server's value and kept
 * the local one on a conflict row, so returning it would hand the caller a
 * record that is not what it asked for while its mutation error was cleared —
 * the UI would show a successful save of a change that is not there. Until
 * there is a resolution flow to send the user to, saying so is the honest
 * answer, and the row is still on `listClientEngineConflicts` for one.
 */
function settleRecordWrite(
  outcome: ClientEngineWriteResult<DatabaseRecord>,
  fallback: DatabaseRecord
): DatabaseRecord {
  if (outcome.status === 'rejected') {
    throw new RecordApiError(
      outcome.reason ?? 'The server rejected this change',
      422,
      'http'
    )
  }
  if (outcome.status === 'conflict') {
    throw new RecordApiError(
      outcome.reason ?? 'This record changed elsewhere while you were editing it',
      409,
      'http'
    )
  }
  return outcome.record?.value ?? fallback
}

/**
 * Put a record the projection has never held where a patch can merge into it.
 *
 * Photon's `patch` merges into the local value, so an absent base would push a
 * record made of nothing but the changed fields. A caller can legitimately
 * reach an id the projection does not have — a deep link, a lazy collection
 * nothing has queried, a tool acting on an id it was handed — so read it once
 * and ingest it rather than refusing the edit.
 *
 * Returns `undefined` when the record cannot be read at all, which the caller
 * reports as the 404 it is.
 */
async function seedLibraryRecord(
  recordId: string,
  repository: LibraryRecordsRepository,
  target: LibraryRepoTarget
): Promise<DatabaseRecord | undefined> {
  let detail: { item: LibraryDataItem; properties: LibraryProperty[] }
  try {
    detail = await fetchLibraryDataDetail(recordId, target)
  } catch {
    return undefined
  }
  const record = libraryDataToRecord(
    detail.item,
    detail.properties,
    target.repoName ?? target.repo,
    {
      orgUsername: target.org,
      repoUsername: target.repo,
      operatorId: target.operatorId,
    }
  )
  await cacheLibraryRecords(repository, [record])
  return record
}

/**
 * Create a record by naming it first and telling the server second.
 *
 * The id is minted here, not by the API, which is what makes this work offline
 * and makes the created record navigable in the same tick. `data_` is not
 * decoration: library-api parses a `DataId` by its prefix and rejects anything
 * else. The write goes out as an `upsert` operation so Photon routes it to
 * `PUT .../data/{id}/upsert` — the create-or-update route — rather than
 * guessing create-vs-update from a projection that already holds the
 * optimistic value.
 *
 * A create names its own destination: the screen it was made from knows which
 * repository it is showing. The environment only stands in for a build pinned
 * to a single repository.
 */
export async function createServerRecordWithDelivery(
  data: ServerCreateRecordData
): Promise<CreatedServerRecord> {
  const requested: LibraryRepoTarget | undefined =
    data.orgUsername && data.repoUsername
      ? { org: data.orgUsername, repo: data.repoUsername, operatorId: data.operatorId }
      : undefined
  const destination = requested ?? configuredRepoTarget()
  const repository =
    destination && (libraryApiConfigured() || (await validLibraryAccessToken()))
      ? await repositoryFor({ ...destination, repoName: data.project ?? destination.repo })
      : undefined

  if (destination && repository) {
    const target: LibraryRepoTarget = {
      ...repoTargetFor(repository),
      repoName: data.project ?? repository.repoName ?? destination.repo,
    }
    await assertRecordFieldsMappable(target, data)

    const recordId = newClientEngineRecordId('data')
    const now = new Date().toISOString()
    const record: DatabaseRecord = {
      id: recordId,
      // The server derives this from an Id Property when the repository has
      // one, and otherwise echoes the record id back. The pull at the end of
      // the push replaces this with whatever it assigned.
      identifier: recordId,
      title: data.title,
      status: data.status ?? 'todo',
      statusKnown: data.status !== undefined,
      priority: data.priority ?? 'none',
      assignee: data.assignee ?? null,
      labels: data.labels ?? [],
      project: data.project ?? target.repoName ?? target.repo,
      createdAt: now,
      updatedAt: now,
      description: data.description ?? '',
      orgUsername: target.org,
      repoUsername: target.repo,
      operatorId: target.operatorId,
    }

    const outcome = await upsertAndPushClientEngineRecord<DatabaseRecord>(
      libraryRecordsCollection(repository.databaseId),
      recordId,
      record
    )
    return {
      record: settleRecordWrite(outcome, record),
      delivered: outcome.status === 'accepted',
    }
  }

  const records = (await listClientEngineRecords<DatabaseRecord>('records')).map((record) => record.value)
  const now = new Date().toISOString()
  const record: DatabaseRecord = {
    id: randomRecordId(),
    identifier: nextIdentifier(records),
    title: data.title,
    status: data.status ?? 'todo',
    statusKnown: data.status !== undefined,
    priority: data.priority ?? 'none',
    assignee: data.assignee ?? null,
    labels: data.labels ?? [],
    project: data.project ?? appKitConfig.records.defaultProject,
    createdAt: now,
    updatedAt: now,
    description: data.description ?? '',
    orgUsername: data.orgUsername,
    repoUsername: data.repoUsername,
    operatorId: data.operatorId,
  }
  const storedRecord = await upsertClientEngineRecord('records', record.id, record)
  return { record: storedRecord.value, delivered: false }
}

export interface CreatedServerRecord {
  record: DatabaseRecord
  /**
   * Whether library-api has accepted the record. A create made offline is
   * kept and queued, so it is on screen but not yet something the API can
   * answer for -- a page that reads the record from the API has to wait.
   */
  delivered: boolean
}

/** {@link createServerRecordWithDelivery}, for callers that only need the record. */
export async function createServerRecord(data: ServerCreateRecordData): Promise<DatabaseRecord> {
  return (await createServerRecordWithDelivery(data)).record
}

/**
 * Edit a record optimistically, then push the edit.
 *
 * A `patch` operation, so only the fields that changed travel; the resource
 * re-reads the record and merges before it PUTs, because library-api's update
 * body carries the whole name and Property set.
 *
 * The repository comes from the collection holding the record, not from a
 * fallback chain over the value — that is what #285 moved up into the key.
 */
export async function updateServerRecord(
  recordId: string,
  data: ServerUpdateRecordData
): Promise<DatabaseRecord> {
  const owner = await repositoryOwning(recordId)
  const destination = owner ? repoTargetFor(owner.repository) : configuredRepoTarget()
  const repository =
    destination && (libraryApiConfigured() || (await validLibraryAccessToken()))
      ? owner?.repository ?? (await repositoryFor(destination))
      : undefined

  if (destination && repository) {
    const target: LibraryRepoTarget = {
      ...repoTargetFor(repository),
      repoName: data.project ?? owner?.record.project ?? repository.repoName ?? destination.repo,
    }
    const collection = libraryRecordsCollection(repository.databaseId)
    const existing =
      owner?.record ?? (await seedLibraryRecord(recordId, repository, target))
    if (!existing) {
      throw new RecordApiError(t('errors.recordNotFound'), 404)
    }

    await assertRecordFieldsMappable(target, data)

    const fields: Partial<DatabaseRecord> = {
      ...withoutUndefined(data),
      ...(data.status === undefined ? {} : { statusKnown: true }),
      ...(data.assignee === undefined ? {} : { assignee: data.assignee }),
      ...(data.labels === undefined ? {} : { labels: data.labels }),
      updatedAt: new Date().toISOString(),
    }
    return settleRecordWrite(
      await patchAndPushClientEngineRecord<DatabaseRecord>(collection, recordId, fields),
      { ...existing, ...fields }
    )
  }

  const existing = (await listClientEngineRecords<DatabaseRecord>('records'))
    .find((record) => record.recordId === recordId)?.value
  if (!existing) {
    throw new RecordApiError(t('errors.recordNotFound'), 404)
  }

  const record: DatabaseRecord = {
    ...existing,
    ...withoutUndefined(data),
    statusKnown: data.status !== undefined || existing.statusKnown,
    assignee: data.assignee === undefined ? existing.assignee : data.assignee,
    labels: data.labels ?? existing.labels,
    updatedAt: new Date().toISOString(),
  }
  const storedRecord = await patchClientEngineRecord<DatabaseRecord>('records', recordId, record)
  if (!storedRecord) throw new RecordApiError(t('errors.recordNotFound'), 404)
  return storedRecord.value
}

/**
 * Delete a record through the engine.
 *
 * A `delete` operation rather than an API call plus a tombstone: the operation
 * *is* the DELETE, queued like any other write, so a delete made offline
 * survives and a delete the server refuses comes back.
 */
export async function deleteServerRecord(recordId: string): Promise<void> {
  const owner = await repositoryOwning(recordId)
  const destination = owner ? repoTargetFor(owner.repository) : configuredRepoTarget()
  const repository =
    destination && (libraryApiConfigured() || (await validLibraryAccessToken()))
      ? owner?.repository ?? (await repositoryFor(destination))
      : undefined

  if (destination && repository) {
    const collection = libraryRecordsCollection(repository.databaseId)
    if (!owner) {
      // Nothing local to delete. Seed it so the operation has a record to
      // remove, and so a rejection has something to roll back to.
      const seeded = await seedLibraryRecord(recordId, repository, repoTargetFor(repository))
      if (!seeded) return
    }
    const outcome = await deleteAndPushClientEngineRecord<DatabaseRecord>(collection, recordId)
    if (outcome.status === 'rejected') {
      throw new RecordApiError(
        outcome.reason ?? 'The server rejected this deletion',
        422,
        'http'
      )
    }
    if (outcome.status === 'conflict') {
      throw new RecordApiError(
        outcome.reason ?? 'This record changed elsewhere while you were deleting it',
        409,
        'http'
      )
    }
    return
  }

  await deleteClientEngineRecord('records', recordId)
}

/**
 * The records collection as a Photon `rest-backed` resource.
 *
 * Every method goes through the same base URL, auth headers and
 * `RecordApiError` the rest of this module uses, which is what makes the
 * adapter useful: `RecordApiError.status` is the one field Photon's
 * `decisionForError` reads, so a 400 becomes a rejection and a 409 a conflict
 * without anything here knowing about the engine.
 *
 * `upsert` is the reason this exists. Photon cannot tell a first write from an
 * edit — it writes the optimistic value into the projection before the push
 * runs, so both look identical from its side — and a resource without `upsert`
 * relies on the backend tolerating an update to an id it has never seen.
 * library-api does not: `PUT .../data/{id}` is update-only and 404s, which
 * `decisionForError` maps to `rejected`, dropping the user's new record. With
 * `upsert` present Photon routes upsert operations here and skips the guess.
 */
export interface LibraryRecordsResource extends RestResource<DatabaseRecord> {
  list(): Promise<RestListResult<DatabaseRecord>>
  create(value: DatabaseRecord): Promise<DatabaseRecord>
  /**
   * Required here, optional on `RestResource`. Photon leaves it optional
   * because a backend may not have PUT-style semantics; library-api does, so
   * a caller of this resource never has to check.
   */
  upsert(recordId: string, value: DatabaseRecord): Promise<DatabaseRecord>
  update(recordId: string, fields: Partial<DatabaseRecord>): Promise<DatabaseRecord>
  /**
   * Declared without the operation context Photon passes (0.4+), like the
   * methods above: the Library API needs none of it, so a caller of this
   * resource does not have to invent one.
   */
  remove(recordId: string): Promise<void>
}

/**
 * Hand `photonEngine` the builder for a repository's records collection.
 *
 * One resource per collection, closing over the one repository it is named
 * for. That is what makes `list()` unambiguous — it is a repository's data
 * list, not a search across every repository for rows that claim to belong
 * here — and what leaves a write with no destination to work out.
 *
 * The cast is the erasure Photon's `CollectionConfig` uses: `RestResource<never>`
 * is how it holds resources of collections whose value types it cannot name.
 */
setLibraryRecordsResourceFactory((repository) =>
  createLibraryRecordsResource(
    repoTargetFor(repository)
  ) as unknown as RestResource<never>
)

export function createLibraryRecordsResource(
  target: LibraryRepoTarget
): LibraryRecordsResource {
  const toDatabaseRecord = (
    item: LibraryDataItem,
    properties: LibraryProperty[]
  ): DatabaseRecord =>
    libraryDataToRecord(item, properties, target.repoName ?? target.repo, {
      orgUsername: target.org,
      repoUsername: target.repo,
      operatorId: target.operatorId,
    })

  return {
    async list(): Promise<RestListResult<DatabaseRecord>> {
      // GraphQL first, REST as the fallback — the same read the rest of this
      // module does, and not an inconsistency with the `rest-backed` mode.
      // Photon's contract for a resource is "the application's own HTTP calls,
      // wrapped"; it is the *writes* that have to be REST, because that is
      // where the operation log, the rollback and the conflict row live.
      //
      // Reading over REST alone is in fact wrong here. `GET .../properties`
      // returns a Property's id, name and type but not its Select options, so
      // an option id in a record cannot be resolved to the option — and every
      // record comes back with the default status and priority instead of the
      // ones it has. The GraphQL `properties` query carries the options.
      //
      // `complete` is what lets Photon delete records that are gone upstream,
      // so it may only be true for the whole collection. Both paths page until
      // the paginator runs out, so it is.
      const table = await fetchAllLibraryRepoTableData(target)
      return {
        items: table.items.map((item) =>
          libraryDataToRecord(item, table.properties, table.repoName, {
            orgUsername: target.org,
            repoUsername: target.repo,
            operatorId: target.operatorId,
          })
        ),
        complete: true,
      }
    },

    async create(value: DatabaseRecord): Promise<DatabaseRecord> {
      const properties = await fetchLibraryRepoProperties(target)
      const created = await createLibraryRestData(
        value,
        target,
        properties,
        standardRecordPropertyData(properties, value, { requireProperty: false })
      )
      notifyDataTreeChanged(target)
      // The id comes back different from the local one: `POST /data` mints its
      // own. Returning the item is what lets Photon record the alias.
      return toDatabaseRecord(created, properties)
    },

    async upsert(recordId: string, value: DatabaseRecord): Promise<DatabaseRecord> {
      const properties = await fetchLibraryRepoProperties(target)
      const stored = await upsertLibraryRestData(
        recordId,
        value.title,
        target,
        properties,
        standardRecordPropertyData(properties, value, { requireProperty: false })
      )
      return toDatabaseRecord(stored, properties)
    },

    async update(
      recordId: string,
      fields: Partial<DatabaseRecord>
    ): Promise<DatabaseRecord> {
      // Read first for the same reason `updateServerRecord` does: the PUT body
      // carries the whole name and the merged property set, neither of which a
      // patch of arbitrary fields contains. This is not a create-or-update
      // guess — a missing record still 404s here, and it must, so Photon can
      // reject the write and let the next pull reconcile.
      const existing = await fetchLibraryDataDetail(recordId, target)
      const propertyData = standardRecordPropertyData(
        existing.properties,
        fields,
        { requireProperty: false }
      ).reduce(
        (item, entry) => mergeLibraryDataProperty(item, entry.propertyId, entry.value),
        existing.item
      ).propertyData
      const updated = await updateLibraryRestData(
        recordId,
        fields.title ?? existing.item.name,
        target,
        existing.properties,
        propertyData
      )
      if (updated.name !== existing.item.name) notifyDataTreeChanged(target)
      return toDatabaseRecord(updated, existing.properties)
    },

    async remove(recordId: string): Promise<void> {
      await deleteLibraryRestData(recordId, target)
      notifyDataTreeChanged(target)
    },

    /**
     * Where a server-assigned id becomes the record's identity.
     *
     * `create` returns the record under the id library-api minted, not the one
     * the client wrote optimistically, and this is the only place Photon learns
     * that — the returned `recordId` is what it stores as `aliasRecordId`. Keying
     * off anything but `item.id` would leave the alias pointing at the local id
     * and the next pull would insert the server's row as a second record.
     */
    toRecord(item: DatabaseRecord) {
      return { recordId: item.id, value: item }
    },
  }
}


export interface OrganizationMember {
  id: string
  name?: string | null
  email?: string | null
  image?: string | null
  role: string
}

export async function fetchOrganizationMembers(
  username: string,
  operatorId?: string,
): Promise<OrganizationMember[]> {
  const payload = await requestLibraryGraphQL<{
    organization?: { users: OrganizationMember[] } | null
  }>(`
    query LibraryClientOrganizationMembers($username: String!) {
      organization(username: $username) {
        users { id name email image role }
      }
    }
  `, { username }, { operatorId })
  if (!payload.organization || !Array.isArray(payload.organization.users)) {
    throw new Error('Organization members were not returned')
  }
  return payload.organization.users
}

export interface RepositoryMarkdownTree {
  head: string | null
  paths: string[]
  notebooks?: string[]
}

export interface RepositoryNotebookFile {
  head: string
  notebook: NotebookContents
  can_edit?: boolean
}

export interface RepositoryNotebookCommit {
  path: string
  expected_head: string
  message: string
  cells: NotebookCellEdit[]
}

export interface RepositoryMarkdownFile {
  head: string
  markdown: string
}

export interface RepositoryDatasetColumn {
  name: string
  type: string
  nullable: boolean
  description?: string | null
}

export interface RepositoryDataset {
  dataset: { id: string; name: string; description?: string | null }
  version: string
  row_count?: number | null
  schema: { columns: RepositoryDatasetColumn[] }
  sql_dialect?: unknown
}

export interface RepositoryDatasetPreview {
  schema: { columns: RepositoryDatasetColumn[] }
  rows: unknown[][]
  truncated: boolean
}

/** `path` follows `/v1beta/`. An empty answer (204) resolves to undefined. */
export async function requestLibraryRest<T>(
  path: string,
  init?: RequestInit,
  options?: LibraryRequestOptions & { operatorId?: string },
): Promise<T> {
  const response = await fetch(
    `${configuredLibraryApiBaseUrl()}/v1beta/${path}`,
    { ...init, headers: await libraryRestHeaders(options?.operatorId, options) },
  )
  if (!response.ok) {
    const details = await response.json().catch(() => null) as { message?: unknown } | null
    throw new RecordApiError(
      typeof details?.message === 'string' ? details.message : `Library API: ${response.status}`,
      response.status,
    )
  }
  if (response.status === 204) return undefined as T
  return await response.json() as T
}

export function requestRepoBackend<T>(
  target: LibraryRepoTarget,
  subpath: string,
  init?: RequestInit,
): Promise<T> {
  const org = encodeURIComponent(target.org)
  const repo = encodeURIComponent(target.repo)
  return requestLibraryRest<T>(`repos/${org}/${repo}/${subpath}`, init, target)
}

export interface RecordLink {
  incoming: boolean
  propertyId: string
  propertyLabel: string
  databaseId: string
  repo: string
  repoName: string
  dataId: string
  name: string | null
  recordVersion: string | null
  /** Present when the request asked for details. */
  details?: RecordLinkDetails
}

export interface RecordLinkRef {
  dataId: string
  name: string
}

export interface RecordLinkStatus {
  key: string
  name: string
  index: number
}

export interface RecordLinkDetails {
  status: RecordLinkStatus | null
  parent: RecordLinkRef | null
  blockedBy: RecordLinkRef[]
  dependency: 'blockedBy' | 'blocks' | null
}

export interface RecordLinks {
  recordVersion: string
  items: RecordLink[]
  nextCursor: string | null
}

/** Record versions are opaque decimal strings, including beyond MAX_SAFE_INTEGER. */
export interface RecordVersionHeader {
  recordVersion: string
  name: string
  updatedAt: string
  proposal?: { repo: string; branchId: string; title: string }
}

export interface RecordVersions {
  current: RecordVersionHeader
  items: RecordVersionHeader[]
  nextBefore: string | null
}

export interface RecordVersionDetail {
  version: RecordVersionHeader
  current: RecordVersionHeader
  relationNames: Record<string, Record<string, string>>
  properties: Array<{
    propertyId: string
    key: string
    label: string
    typeKey: string
    value: unknown
    currentValue: unknown
    changed: boolean
  }>
  compatible: boolean
}

export function fetchRecordLinks(
  target: LibraryRepoTarget, dataId: string, cursor?: string, signal?: AbortSignal, details = false,
) {
  const params = new URLSearchParams()
  if (cursor) params.set('cursor', cursor)
  if (details) params.set('details', 'true')
  const query = params.size ? `?${params}` : ''
  return requestRepoBackend<RecordLinks>(target, `data/${encodeURIComponent(dataId)}/relations${query}`, { signal })
}

/** Features released to the organization that owns `target`. */
export function fetchRepoFeatures(target: LibraryRepoTarget, signal?: AbortSignal) {
  return requestRepoBackend<{ linkedRecords: boolean }>(target, 'features', { signal })
}

export function fetchRecordVersions(
  target: LibraryRepoTarget, dataId: string, before?: string, signal?: AbortSignal,
) {
  const query = before ? `?before=${encodeURIComponent(before)}` : ''
  return requestRepoBackend<RecordVersions>(target, `data/${encodeURIComponent(dataId)}/versions${query}`, { signal })
}

export function fetchRecordVersion(
  target: LibraryRepoTarget, dataId: string, version: string, signal?: AbortSignal,
) {
  return requestRepoBackend<RecordVersionDetail>(
    target, `data/${encodeURIComponent(dataId)}/versions/${encodeURIComponent(version)}`, { signal },
  )
}

export async function restoreRecordVersion(
  target: LibraryRepoTarget, dataId: string, version: string, expectedRecordVersion: string,
) {
  const result = await requestRepoBackend<RecordVersionHeader>(
    target, `data/${encodeURIComponent(dataId)}/versions/${encodeURIComponent(version)}/restore`,
    { method: 'POST', body: JSON.stringify({ expectedRecordVersion }) },
  )
  notifyDataTreeChanged(target)
  return result
}

export function listRepositoryMarkdown(target: LibraryRepoTarget, signal?: AbortSignal) {
  const path = target.anonymous ? 'markdown' : 'markdown?include_notebooks=true'
  return requestRepoBackend<RepositoryMarkdownTree>(target, path, { signal, cache: 'no-store' })
}

export function readRepositoryMarkdown(target: LibraryRepoTarget, path: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ path })
  return requestRepoBackend<RepositoryMarkdownFile>(target, `markdown/file?${query}`, { signal })
}

export async function readRepositoryNotebook(target: LibraryRepoTarget, path: string, signal?: AbortSignal) {
  if (target.anonymous) throw new RecordApiError('Sign in to read notebooks', 401)
  const query = new URLSearchParams({ path })
  return requestRepoBackend<RepositoryNotebookFile>(target, `notebook?${query}`, { signal, cache: 'no-store' })
}

export async function saveRepositoryNotebook(target: LibraryRepoTarget, input: RepositoryNotebookCommit) {
  if (target.anonymous) throw new RecordApiError('Sign in to edit notebooks', 401)
  return requestRepoBackend<RepositoryNotebookFile>(target, 'notebook', {
    method: 'PUT',
    cache: 'no-store',
    body: JSON.stringify(input),
  })
}

export function saveRepositoryMarkdown(target: LibraryRepoTarget, input: {
  path: string
  markdown: string
  expected_head: string | null
  create: boolean
}) {
  return requestRepoBackend<RepositoryMarkdownFile>(target, 'markdown/file', {
    method: 'PUT',
    body: JSON.stringify(input),
  })
}

export function describeRepositoryDataset(target: LibraryRepoTarget, signal?: AbortSignal) {
  return requestRepoBackend<RepositoryDataset>(target, 'dataset', { signal })
}

export function previewRepositoryDataset(target: LibraryRepoTarget, signal?: AbortSignal) {
  return requestRepoBackend<RepositoryDatasetPreview>(target, 'dataset/preview', { method: 'POST', signal })
}
