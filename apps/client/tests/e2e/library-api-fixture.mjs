import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import { WebSocket, WebSocketServer } from 'ws'
import * as Y from 'yjs'

const host = '127.0.0.1'
const port = Number(process.env.LIBRARY_E2E_API_PORT ?? 50063)
const platformId = 'tn_01j702qf86pc2j35s0kv0gv3gy'
const adoptedPlatformId = 'tn_01adoptedplatform0000000000'

const repositoryTemplate = {
  id: 'repo-1',
  databases: ['db_main'],
  username: 'photon-core',
  name: 'Photon Core',
  description: 'Library E2E repository',
  isPublic: false,
  publicDocsNavigationPropertyId: null,
  policies: [{ userId: 'library-e2e-user', role: 'owner' }],
}

const relationRepositoryTemplate = {
  id: 'repo-people',
  databases: ['db_people'],
  username: 'people',
  name: 'People',
  description: 'Related people records for Library E2E',
  isPublic: false,
  policies: [{ userId: 'library-e2e-user', role: 'owner' }],
}

const option = (prefix, key, name) => ({ id: `${prefix}-${key}`, key, name })

const propertyTemplates = [
  { id: 'prop-identifier', name: 'Identifier', typ: 'Id', meta: { autoGenerate: true } },
  {
    id: 'prop-status',
    name: 'Status',
    typ: 'Select',
    meta: {
      options: [
        option('status', 'backlog', 'Backlog'),
        option('status', 'todo', 'Todo'),
        option('status', 'in_progress', 'In Progress'),
        option('status', 'in_review', 'In Review'),
        option('status', 'done', 'Done'),
        option('status', 'cancelled', 'Cancelled'),
      ],
    },
  },
  {
    id: 'prop-priority',
    name: 'Priority',
    typ: 'Select',
    meta: {
      options: [
        option('priority', 'urgent', 'Urgent'),
        option('priority', 'high', 'High'),
        option('priority', 'medium', 'Medium'),
        option('priority', 'low', 'Low'),
        option('priority', 'none', 'None'),
      ],
    },
  },
  { id: 'prop-assignee', name: 'Assignee', typ: 'String', meta: null },
  { id: 'prop-description', name: 'Body', typ: 'Markdown', meta: null },
]

const clone = (value) => structuredClone(value)

// The templates the API ships, so the gallery is tested with the real ones.
const officialTemplates = ['issue-management', 'crm', 'meetings-and-decisions'].flatMap((name) =>
  ['en', 'ja'].map((language) => JSON.parse(readFileSync(
    new URL(`../../../api/templates/${name}.${language}.json`, import.meta.url), 'utf8',
  ))))

const graphqlPropertyValue = (value = {}) => {
  if (typeof value !== 'object' || Array.isArray(value) || value === null) return { string: String(value ?? '') }
  if ('select' in value) return { optionId: String(value.select) }
  if ('multiSelect' in value) return { optionIds: value.multiSelect.map(String) }
  if ('relation' in value) return { dataIds: value.relation.map(String) }
  if ('integer' in value) return { number: String(value.integer) }
  if ('image' in value) return { url: String(value.image) }
  return clone(value)
}

const propertyDataEntry = (propertyId, value) => ({ propertyId, value })

const inputPropertyDataEntry = (entry) => {
  const propertyId = entry.propertyId ?? entry.property_id
  const value = graphqlPropertyValue(entry.value)
  return propertyDataEntry(
    propertyId,
    propertyId === 'prop-identifier' && value.string !== undefined
      ? { id: value.string }
      : value,
  )
}

const seedData = () => [
  {
    id: 'seed-data-201',
    name: 'Prepare release notes',
    createdAt: '2026-07-15T09:00:00.000Z',
    updatedAt: '2026-07-16T09:00:00.000Z',
    propertyData: [
      propertyDataEntry('prop-identifier', { id: 'DATA-201' }),
      propertyDataEntry('prop-status', { optionId: 'status-todo' }),
      propertyDataEntry('prop-priority', { optionId: 'priority-high' }),
      propertyDataEntry('prop-description', { markdown: 'Seed data for deterministic E2E coverage.' }),
    ],
  },
  {
    id: 'seed-data-202',
    name: 'Review content schema',
    createdAt: '2026-07-14T09:00:00.000Z',
    updatedAt: '2026-07-16T10:00:00.000Z',
    propertyData: [
      propertyDataEntry('prop-identifier', { id: 'DATA-202' }),
      propertyDataEntry('prop-status', { optionId: 'status-in_progress' }),
      propertyDataEntry('prop-priority', { optionId: 'priority-medium' }),
      propertyDataEntry('prop-description', { markdown: 'A second item keeps board and workflow tests meaningful.' }),
    ],
  },
]

const seedRelationData = () => [
  {
    id: 'person-aoi',
    name: 'Aoi Tanaka',
    createdAt: '2026-07-10T09:00:00.000Z',
    updatedAt: '2026-07-10T09:00:00.000Z',
    propertyData: [propertyDataEntry('people-identifier', { id: 'PEOPLE-1' })],
  },
  {
    id: 'person-ren',
    name: 'Ren Sato',
    createdAt: '2026-07-11T09:00:00.000Z',
    updatedAt: '2026-07-11T09:00:00.000Z',
    propertyData: [propertyDataEntry('people-identifier', { id: 'PEOPLE-2' })],
  },
]

let state
const versions = new Map()
const rooms = new Map()
let engineOperations = []
let engineOperationSequences = new Map()
let nextEngineSequence = 1
// The real Photon Worker runs separately in the Live browser suite. Only its
// Library authorization and canonical checkpoint boundary are fixtures here.
let liveEpoch = ''
let liveDecisions = new Map()
let liveCheckpointDelayMs = 0
let liveAuthorizeDelayMs = 0

function roomFor(roomId) {
  const existing = rooms.get(roomId)
  if (existing) return existing

  const room = {
    clients: new Set(),
    doc: new Y.Doc(),
  }
  rooms.set(roomId, room)
  return room
}

function broadcastRoom(room, payload, { except } = {}) {
  for (const client of room.clients) {
    if (client === except || client.readyState !== WebSocket.OPEN) continue
    client.send(payload)
  }
}

function broadcastPresence(room) {
  broadcastRoom(room, JSON.stringify({
    type: 'presence',
    onlineCount: room.clients.size,
  }))
}

function resetRealtimeState() {
  for (const room of rooms.values()) {
    for (const client of room.clients) {
      client.terminate()
    }
    room.clients.clear()
    room.doc.destroy()
  }
  rooms.clear()
}

function resetEngineState() {
  engineOperations = []
  engineOperationSequences = new Map()
  nextEngineSequence = 1
}

function engineCursor(scope, position) {
  return {
    scope,
    remote: 'photon-engine-server',
    position,
    updated_at_ms: Date.now(),
  }
}

function pushEngineOperations(payload = {}) {
  const scope = String(payload.scope ?? '')
  const after = Number(payload.cursor?.position ?? 0)
  const decisions = []
  const requestOperationIds = new Set(
    (payload.operations ?? []).map((operation) => operation?.id).filter(Boolean),
  )

  for (const operation of payload.operations ?? []) {
    if (!operation?.id || operation.key?.scope !== scope) continue

    let remoteSequence = engineOperationSequences.get(operation.id)
    if (remoteSequence === undefined) {
      remoteSequence = nextEngineSequence++
      engineOperationSequences.set(operation.id, remoteSequence)
      engineOperations.push({
        operation: clone(operation),
        remote_sequence: remoteSequence,
      })
    }
    decisions.push({
      type: 'accepted',
      operation_id: operation.id,
      remote_sequence: remoteSequence,
    })
  }

  const synchronizedOperations = engineOperations.filter((entry) => (
    entry.operation.key?.scope === scope && entry.remote_sequence > after
  ))
  const serverOperations = synchronizedOperations.filter(
    (entry) => !requestOperationIds.has(entry.operation.id),
  )
  const cursorPosition = synchronizedOperations.reduce(
    (position, entry) => Math.max(position, entry.remote_sequence),
    after,
  )

  return {
    decisions,
    server_operations: clone(
      serverOperations.map((entry) => entry.operation),
    ),
    cursor: cursorPosition > after
      ? engineCursor(scope, cursorPosition)
      : payload.cursor ? clone(payload.cursor) : null,
  }
}

function pullEngineOperations(payload = {}) {
  const scope = String(payload.scope ?? '')
  const after = Number(payload.cursor?.position ?? 0)
  const operations = engineOperations.filter((entry) => (
    entry.operation.key?.scope === scope && entry.remote_sequence > after
  ))
  const cursorPosition = operations.reduce(
    (position, entry) => Math.max(position, entry.remote_sequence),
    after,
  )

  return {
    operations: clone(operations),
    cursor: engineCursor(scope, cursorPosition),
  }
}

function resetState() {
  versions.clear()
  liveEpoch = randomUUID()
  liveDecisions = new Map()
  state = {
    repository: clone(repositoryTemplate),
    repositoryViews: {},
    relationRepository: clone(relationRepositoryTemplate),
    externalRepositories: [],
    // Repositories installed from a template: { org, repository, properties, data }.
    installedRepositories: [],
    templates: [],
    nextTemplateNumber: 1,
    // Holds back the next install, as a real one that takes seconds would be.
    installDelayMs: 0,
    properties: clone(propertyTemplates),
    relationProperties: [
      { id: 'people-identifier', name: 'Identifier', typ: 'Id', meta: { autoGenerate: true } },
    ],
    data: seedData(),
    relationData: seedRelationData(),
    nextDataNumber: 103,
    nextPropertyNumber: 1,
    nextOptionNumber: 1,
    liveCheckpoints: [],
    dataWrites: [],
    adoptedOrganizationEnabled: false,
    adoptedRepositories: [{ id: 'repo-adopted', username: 'handbook', name: 'Adopted Handbook', description: 'Imported organization repository' }],
    adoptedData: [{ id: 'adopted-data-1', name: 'Imported organization guide', createdAt: '2026-07-15T09:00:00.000Z', updatedAt: '2026-07-16T09:00:00.000Z', propertyData: [] }],
  }
  resetEngineState()
}

resetState()

function repositoryExists(org, repo) {
  return org === 'quantum-box' && repo === state.repository?.username
}

function readableRepository(org, repo) {
  if (state.adoptedOrganizationEnabled && org === 'adopted') {
    const repository = state.adoptedRepositories.find((entry) => entry.username === repo)
    return repository ? { repository, properties: [], data: repo === 'handbook' ? state.adoptedData : [] } : null
  }
  const installed = state.installedRepositories.find((entry) => entry.org === org && entry.repository.username === repo)
  if (installed) return installed
  if (org !== 'quantum-box') return null
  if (repo === state.repository?.username) {
    return { repository: state.repository, properties: state.properties, data: state.data }
  }
  if (repo === state.relationRepository.username) {
    return {
      repository: state.relationRepository,
      properties: state.relationProperties,
      data: state.relationData,
    }
  }
  return null
}

function treePage(readable, parentId, page, pageSize) {
  const ids = new Set(readable.data.map((item) => item.id))
  const properties = readable.properties.filter((property) => wirePropertyType(property.typ) === 'PARENT')
    .sort((a, b) => Number(b.name === 'parent') - Number(a.name === 'parent'))
  const byParent = new Map()
  for (const item of readable.data) {
    const parent = properties.map((property) => item.propertyData.find((entry) => entry.propertyId === property.id)?.value?.dataIds?.[0]).find(Boolean)
    const key = ids.has(parent) ? parent : null
    const siblings = byParent.get(key) ?? []
    siblings.push(item)
    byParent.set(key, siblings)
  }
  const branch = (byParent.get(parentId) ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id))
  return {
    items: branch.slice((page - 1) * pageSize, page * pageSize).map((item) => ({
      item: { ...item, recordVersion: versionHeader(item).recordVersion },
      hasChildren: byParent.has(item.id),
    })),
    paginator: { totalItems: branch.length, totalPages: Math.ceil(branch.length / pageSize) },
  }
}

function publicRepository(repository = state.repository) {
  if (!repository) return null
  return {
    id: repository.id,
    databases: repository.databases,
    backendKind: repository.backend?.kind ?? 'DATABASE',
    username: repository.username,
    name: repository.name,
    description: repository.description,
  }
}

const externalIn = (org) => state.externalRepositories.filter((repo) => repo.org === org)
const installedIn = (org) => state.installedRepositories
  .filter((entry) => entry.org === org)
  .map((entry) => entry.repository)

function restRepository(repository = state.repository) {
  return {
    ...publicRepository(repository),
    backend_kind: repository.backend?.kind.toLowerCase() ?? 'database',
    public_docs_navigation_property_id: repository.publicDocsNavigationPropertyId ?? null,
    organization_id: repository.org === 'aurora' ? 'org-2' : 'org-1',
    org_username: repository.org ?? 'quantum-box',
  }
}

function findData(value, data = state.data) {
  return data.find((item) => {
    const identifier = item.propertyData.find((entry) => entry.propertyId === 'prop-identifier')?.value?.id
    return item.id === value || identifier === value
  })
}

function createData(input = {}) {
  const number = state.nextDataNumber++
  const now = new Date().toISOString()
  const data = {
    id: `data-${number}`,
    name: String(input.dataName ?? input.name ?? `Untitled ${number}`),
    createdAt: now,
    updatedAt: now,
    propertyData: [
      propertyDataEntry('prop-identifier', { id: `DATA-${number}` }),
      ...(input.propertyData ?? input.property_data ?? []).map(inputPropertyDataEntry),
    ],
  }
  state.data.push(data)
  return data
}

// The API treats an empty value as a clear command, which is the only way a
// patch can remove a value.
const isClearedPropertyValue = (value) =>
  Object.values(value ?? {}).every(
    (field) => field === '' || (Array.isArray(field) && field.length === 0),
  )

function updateData(input = {}) {
  const data = findData(input.dataId ?? input.id)
  if (!data) return null
  const history = versions.get(data.id) ?? []
  history.unshift(clone(data))
  versions.set(data.id, history)
  state.dataWrites.push(clone(input))
  if (input.dataName ?? input.name) data.name = String(input.dataName ?? input.name)
  const inputPropertyData = input.propertyData ?? input.property_data
  if (inputPropertyData !== undefined) {
    // updateData is a patch: a Property the payload omits keeps its stored
    // value, so the fixture must not treat the payload as a replacement set.
    for (const entry of inputPropertyData.map(inputPropertyDataEntry)) {
      const index = data.propertyData.findIndex(
        (candidate) => candidate.propertyId === entry.propertyId,
      )
      if (isClearedPropertyValue(entry.value)) {
        if (index >= 0) data.propertyData.splice(index, 1)
        continue
      }
      if (index >= 0) data.propertyData[index] = entry
      else data.propertyData.push(entry)
    }
  }
  data.updatedAt = new Date().toISOString()
  data.record_version = String(BigInt(data.record_version ?? '1') + 1n)
  return data
}

function versionHeader(item) {
  return { recordVersion: item.record_version ?? '1', name: item.name, updatedAt: item.updatedAt }
}

function recordLinks(org, readable, record) {
  const items = []
  for (const repo of [state.repository, state.relationRepository]) {
    const source = readableRepository(org, repo.username)
    if (!source) continue
    for (const field of source.properties) {
      if (!['RELATION', 'PARENT'].includes(wirePropertyType(field.typ))) continue
      const target = [state.repository, state.relationRepository].find((r) =>
        r.databases.includes(field.meta?.databaseId ?? repo.databases[0]))
      if (!target) continue
      const other = readableRepository(org, target.username)
      for (const row of source.data) {
        const ids = row.propertyData.find((v) => v.propertyId === field.id)?.value.dataIds ?? []
        for (const id of ids) {
          const incoming = target === readable.repository && id === record.id
          if (!incoming && row !== record) continue
          const relatedRepo = incoming ? repo : target
          const linked = incoming ? row : findData(id, other.data)
          items.push({
            incoming, propertyId: field.id, propertyLabel: field.displayName ?? field.name,
            databaseId: relatedRepo.databases[0], repo: relatedRepo.username, repoName: relatedRepo.name,
            dataId: linked?.id ?? id, name: linked?.name ?? null,
            recordVersion: linked ? versionHeader(linked).recordVersion : null,
          })
        }
      }
    }
  }
  return { recordVersion: versionHeader(record).recordVersion, items, nextCursor: null }
}

/**
 * Create the record at `dataId`, or patch the one already there.
 *
 * The route the v2 client's record writes go through: it names the record
 * itself, so it cannot tell a first write from an edit and must not be
 * answered with the 404 that `PUT .../data/{id}` gives. See
 * `apps/api/src/handler/data.rs`.
 */
function upsertData(dataId, input = {}) {
  const existing = findData(dataId)
  if (existing) return { data: updateData({ ...input, dataId }), created: false }

  const number = state.nextDataNumber++
  const now = new Date().toISOString()
  const data = {
    id: dataId,
    name: String(input.dataName ?? input.name ?? `Untitled ${number}`),
    createdAt: now,
    updatedAt: now,
    propertyData: [
      propertyDataEntry('prop-identifier', { id: `DATA-${number}` }),
      ...(input.propertyData ?? input.property_data ?? []).map(inputPropertyDataEntry),
    ],
  }
  state.data.push(data)
  return { data, created: true }
}

function deleteData(value) {
  const data = findData(value)
  if (!data) return null
  state.data = state.data.filter((candidate) => candidate !== data)
  return data.id
}

// The production Library API serializes PropertyType as SCREAMING_SNAKE_CASE
// on every surface (GraphQL `typ` and REST `property_type`), so the fixture
// must serve the same wire format to keep E2E coverage honest.
function wirePropertyType(typ) {
  return typ.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()
}

function wireProperties(properties = state.properties) {
  return properties.map((property) => ({
    ...clone(property),
    displayName: property.displayName ?? property.name,
    typ: wirePropertyType(property.typ),
  }))
}

function repositorySettingsProperties() {
  return wireProperties()
}

function propertyMetaFromInput(input, current = []) {
  if (input.propertyType && wirePropertyType(input.propertyType) === 'PARENT') {
    return { databaseId: state.repository.databases[0] }
  }
  const options = input.meta?.select ?? input.meta?.multiSelect
  if (options) {
    return {
      options: options.map((entry) => ({
        id: entry.id ?? current.find((option) => option.key === entry.identifier)?.id
          ?? `option-${state.nextOptionNumber++}`,
        key: entry.identifier,
        name: entry.label,
      })),
    }
  }
  if (input.meta?.json) return { json: input.meta.json }
  if (input.meta?.relation) return { databaseId: input.meta.relation }
  if (typeof input.meta?.id === 'boolean') return { autoGenerate: input.meta.id }
  return null
}

function addProperty(input = {}) {
  const number = state.nextPropertyNumber++
  const property = {
    id: `e2e-property-${number}`,
    name: input.propertyName,
    displayName: input.displayName ?? input.propertyName,
    typ: input.propertyType,
    meta: propertyMetaFromInput(input),
  }
  state.properties.push(property)
  return clone(property)
}

function updateProperty(id, input = {}) {
  const property = state.properties.find((candidate) => candidate.id === id)
  if (!property) return null
  property.name = input.propertyName
  property.displayName = input.displayName ?? input.propertyName
  property.typ = input.propertyType
  property.meta = propertyMetaFromInput(input, property.meta?.options)
  return clone(property)
}

function graphqlResponse(query, variables, authorization) {
  // The client reconciles its active account with "me" on each page load.
  // Match the two identities already used for Live sessions.
  const me = authorization === 'Bearer dev:ren'
    ? { id: 'library-e2e-ren', email: 'ren@local.test' }
    : { id: 'library-e2e-user', email: 'library-e2e@local.test' }
  if (query.includes('LibraryClientCanDeleteData')) {
    return { canDeleteData: true }
  }

  if (query.includes('LibraryClientMeOrganizations')) {
    return {
      me: {
        ...me,
        tenantIdList: ['org-1'],
        organizations: [
          {
            id: 'org-1',
            operatorName: 'quantum-box',
            platformTenantId: platformId,
          },
          // A second organization, with no repositories of its own, so the
          // sidebar has something to be scoped to that the fixture repository
          // is not part of.
          {
            id: 'org-2',
            operatorName: 'aurora',
            platformTenantId: platformId,
          },
          ...(state.adoptedOrganizationEnabled ? [{ id: 'org-adopted', operatorName: 'adopted', platformTenantId: adoptedPlatformId }] : []),
        ],
      },
    }
  }

  if (query.includes('LibraryClientMeTenantList')) {
    return { me: { ...me, tenantIdList: ['org-1'] } }
  }

  if (query.includes('LibraryClientCreateRepository')) {
    const input = variables.input ?? {}
    if (input.backend && input.backend.kind !== 'DATABASE') {
      const repository = {
        id: randomUUID(), username: input.repoUsername, name: input.repoName,
        isPublic: input.isPublic, description: input.description,
        org: input.orgUsername, backend: input.backend, markdown: {}, head: null,
      }
      state.externalRepositories.push(repository)
      return { createRepo: { ...publicRepository(repository), orgUsername: input.orgUsername, isPublic: repository.isPublic } }
    }
    if (state.adoptedOrganizationEnabled && input.orgUsername === 'adopted') {
      const repository = { id: `repo-${Date.now()}`, username: input.repoUsername, name: input.repoName, description: input.description ?? null, isPublic: input.isPublic ?? false }
      state.adoptedRepositories.push(repository)
      return { createRepo: { ...publicRepository(repository), orgUsername: 'adopted', isPublic: repository.isPublic } }
    }
    state.repository = {
      id: `repo-${Date.now()}`,
      username: input.repoUsername,
      name: input.repoName,
      description: input.description ?? null,
      isPublic: input.isPublic ?? false,
      policies: [{ userId: input.userId, role: 'owner' }],
    }
    return {
      createRepo: {
        ...publicRepository(),
        orgUsername: input.orgUsername,
        isPublic: state.repository.isPublic,
      },
    }
  }

  if (query.includes('LibraryClientOrganizationRepos')) {
    if (state.adoptedOrganizationEnabled && variables.org === 'adopted') {
      return { organization: { id: 'org-adopted', name: 'Adopted', username: 'adopted', repos: state.adoptedRepositories.map(publicRepository) } }
    }
    return {
      organization: variables.org === 'quantum-box'
        ? {
            id: 'org-1',
            name: 'Quantum Box',
            username: 'quantum-box',
            repos: [
              ...(state.repository ? [publicRepository()] : []),
              publicRepository(state.relationRepository),
              ...externalIn('quantum-box').map(publicRepository),
              ...installedIn('quantum-box').map(publicRepository),
            ],
          }
        : installedIn(variables.org).length > 0 || externalIn(variables.org).length > 0
          ? { id: 'org-2', name: variables.org, username: variables.org, repos: [...installedIn(variables.org), ...externalIn(variables.org)].map(publicRepository) }
          : null,
    }
  }

  if (query.includes('LibraryClientSidebarPageOrder')) {
    const { repository } = readableRepository(variables.org, variables.repo) ?? {}
    return { repo: repository ? { sidebarPageOrder: repository.sidebarPageOrder ?? '{}' } : null }
  }

  if (query.includes('LibraryClientUpdateSidebarPageOrder')) {
    const { repository } = readableRepository(variables.org, variables.repo) ?? {}
    if (!repository) return { updateRepoSidebarPageOrder: null }
    repository.sidebarPageOrder = variables.orderJson
    return { updateRepoSidebarPageOrder: { id: repository.id, sidebarPageOrder: repository.sidebarPageOrder } }
  }

  if (query.includes('LibraryClientRepositorySettings')) {
    const git = externalIn(variables.orgUsername).find((entry) => entry.username === variables.repoUsername)
    if (git) return { repo: clone(git), properties: [] }
    const exists = repositoryExists(variables.orgUsername, variables.repoUsername)
    const installed = state.installedRepositories.find((entry) =>
      entry.org === variables.orgUsername && entry.repository.username === variables.repoUsername)
    if (installed) return { repo: clone(installed.repository), properties: wireProperties(installed.properties) }
    return {
      repo: exists ? clone(state.repository) : null,
      properties: exists ? repositorySettingsProperties() : [],
    }
  }

  if (query.includes('LibraryClientRepoData') || query.includes('LibraryPublicDocsNavigation')) {
    const readable = readableRepository(variables.org, variables.repo)
    return {
      repo: readable
        ? {
            ...publicRepository(readable.repository),
            dataList: {
              items: readable.data.map((item) => ({ ...clone(item), recordVersion: versionHeader(item).recordVersion })),
              paginator: {
                currentPage: 1,
                itemsPerPage: variables.pageSize ?? 100,
                totalItems: readable.data.length,
                totalPages: 1,
              },
            },
            properties: wireProperties(readable.properties),
          }
        : null,
    }
  }

  if (query.includes('LibraryClientRepoTree')) {
    const readable = readableRepository(variables.org, variables.repo)
    return { repo: readable ? {
      dataTree: treePage(readable, variables.parentId ?? null, variables.page ?? 1, variables.pageSize ?? 100),
      ...(variables.includeProperties ? { properties: wireProperties(readable.properties) } : {}),
    } : null }
  }

  if (query.includes('LibraryClientProperties')) {
    const readable = readableRepository(variables.org, variables.repo)
    return {
      properties: readable ? wireProperties(readable.properties) : [],
    }
  }

  if (query.includes('LibraryClientDataName')) {
    const readable = readableRepository(variables.org, variables.repo)
    const item = readable && findData(variables.dataId, readable.data)
    return { data: item ? { name: item.name } : null }
  }

  if (query.includes('LibraryClientDataRelations')) {
    const readable = readableRepository(variables.org, variables.repo)
    const item = readable && findData(variables.dataId, readable.data)
    return {
      data: item ? {
        id: item.id,
        name: item.name,
        recordVersion: versionHeader(item).recordVersion,
        propertyData: item.propertyData.map(({ propertyId, value }) => ({
          propertyId,
          value: value.dataIds ? { dataIds: value.dataIds } : {},
        })),
      } : null,
    }
  }

  if (query.includes('LibraryClientDataDetail')) {
    const readable = readableRepository(variables.org, variables.repo)
    const item = readable && findData(variables.dataId, readable.data)
    return {
      data: item ? { ...clone(item), recordVersion: item.record_version ?? '1' } : null,
      properties: readable ? wireProperties(readable.properties) : [],
    }
  }

  // Model GraphQL union selection: unrequested numeric fragments must not
  // appear in mutation responses just because the fixture stores their values.
  const mutationResult = (item) => {
    const result = clone(item)
    if (!result) return result
    if (query.includes('recordVersion')) result.recordVersion = versionHeader(item).recordVersion
    for (const entry of result.propertyData) {
      for (const [field, type] of [['decimal', 'DecimalValue'], ['quantity', 'QuantityValue'], ['formula', 'FormulaValue'], ['rollup', 'RollupValue']]) {
        if (entry.value && field in entry.value && !query.includes(`... on ${type}`)) entry.value = {}
      }
    }
    return result
  }

  if (query.includes('LibraryClientAddData')) {
    return {
      addData: repositoryExists(variables.input?.orgUsername, variables.input?.repoUsername)
        ? mutationResult(createData(variables.input))
        : null,
    }
  }

  if (query.includes('LibraryClientUpdateData')) {
    return {
      updateData: repositoryExists(variables.input?.orgUsername, variables.input?.repoUsername)
        ? mutationResult(updateData(variables.input))
        : null,
    }
  }

  if (query.includes('LibraryClientDeleteData')) {
    return {
      deleteData: repositoryExists(variables.org, variables.repo)
        ? deleteData(variables.dataId)
        : null,
    }
  }

  if (query.includes('LibraryClientAddRepositoryProperty')) {
    return {
      addProperty: repositoryExists(variables.input?.orgUsername, variables.input?.repoUsername)
        ? addProperty(variables.input)
        : null,
    }
  }

  if (query.includes('LibraryClientUpdateRepositoryProperty')) {
    return {
      updateProperty: repositoryExists(variables.input?.orgUsername, variables.input?.repoUsername)
        ? updateProperty(variables.id, variables.input)
        : null,
    }
  }

  if (query.includes('LibraryClientDeleteRepositoryProperty')) {
    if (!repositoryExists(variables.orgUsername, variables.repoUsername)) {
      return { deleteProperty: null }
    }
    const before = state.properties.length
    state.properties = state.properties.filter((property) => property.id !== variables.id)
    return { deleteProperty: state.properties.length === before ? null : variables.id }
  }

  if (query.includes('LibraryClientUpdateRepository')) {
    const input = variables.input ?? {}
    if (!repositoryExists(input.orgUsername, input.repoUsername)) return { updateRepo: null }
    if (typeof input.name === 'string') state.repository.name = input.name
    state.repository.description = typeof input.description === 'string' ? input.description : null
    if (typeof input.isPublic === 'boolean') state.repository.isPublic = input.isPublic
    if ('publicDocsNavigationPropertyId' in input) {
      state.repository.publicDocsNavigationPropertyId = input.publicDocsNavigationPropertyId
    }
    return { updateRepo: clone(state.repository) }
  }

  if (query.includes('LibraryClientDeleteRepository')) {
    if (!repositoryExists(variables.orgUsername, variables.repoUsername)) {
      return { deleteRepo: null }
    }
    state.repository = null
    state.properties = []
    state.data = []
    return { deleteRepo: 'ok' }
  }

  return null
}

function templateCard({ id, title, description, category, manifest, revision, publisher = null, updatedAt = '2026-12-01T00:00:00.000Z' }) {
  return { id, title, description, category, revision, publisher, updatedAt, repoNames: manifest.repos.map((repo) => repo.name) }
}

function listTemplates(search) {
  const query = (search.get('q') ?? '').toLowerCase()
  const matches = (template) =>
    (!search.get('category') || template.category === search.get('category')) &&
    (!search.get('org') || template.publisher?.username === search.get('org')) &&
    `${template.title} ${template.description}`.toLowerCase().includes(query)
  const language = search.get('lang')?.startsWith('ja') ? 'ja' : 'en'
  return {
    featured: officialTemplates.filter((template) => template.language === language && matches(template)).map(templateCard),
    items: state.templates.filter(matches).reverse().map(templateCard),
    nextCursor: null,
  }
}

/** The API's export, reduced to what the fixture repositories contain. */
function draftTemplate(slugs) {
  const sources = slugs.map((slug) => readableRepository('quantum-box', slug))
  const warnings = []
  const repos = sources.map((source, repoIndex) => ({
    id: `db_${repoIndex + 1}`,
    name: source.repository.name,
    slug: source.repository.username,
    description: source.repository.description,
    properties: source.properties.flatMap((property, index) => {
      const type = wirePropertyType(property.typ)
      const common = {
        id: `prop_${repoIndex + 1}_${index + 1}`,
        name: property.name,
        displayName: property.displayName ?? property.name,
        type,
      }
      if (type === 'RELATION') {
        const target = sources.findIndex((entry) => entry.repository.databases.includes(property.meta.databaseId))
        if (target >= 0) return [{ ...common, meta: { database_id: `db_${target + 1}` } }]
        warnings.push({
          code: 'relation_outside_selection', message: `${common.displayName} was left out because it points at a repository outside the template`,
          repo: source.repository.username, name: common.displayName, targetRepo: state.relationRepository.username,
        })
        return []
      }
      const items = property.meta?.options?.map(({ key, name }, option) => ({
        id: `op_${repoIndex + 1}_${index + 1}_${option + 1}`, key, name,
      }))
      return [{ ...common, meta: items ? { items } : type === 'ID' ? { auto_generate: true } : null }]
    }),
    views: (state.repositoryViews[source.repository.id] ?? []).map(({ definition: { name, type } }) => ({
      name, type, filters: { options: {}, labels: [] },
    })),
    richTextTemplates: source.repository === state.repository ? [{
      name: 'Weekly report',
      richText: [{ type: 'paragraph', content: [{ type: 'text', text: 'Numbers for the Acme account', styles: {} }], children: [] }],
    }] : [],
  }))
  return { manifest: { schemaVersion: 1, repos }, warnings }
}

function installTemplate(org, template, input) {
  const databases = new Map(input.repos.map((repo) => [repo.id, `db_installed_${randomUUID()}`]))
  const ids = new Map(template.manifest.repos.flatMap((repo) =>
    repo.properties.map((property) => [property.id, `prop-installed-${randomUUID()}`])))
  const remap = (value) => JSON.parse(JSON.stringify(value).replace(/"((?:db|prop)_[\d_]+)"/g, (match, id) =>
    JSON.stringify(databases.get(id) ?? ids.get(id) ?? id)))
  return input.repos.map(({ id, name, slug }) => {
    const source = template.manifest.repos.find((repo) => repo.id === id)
    const repository = {
      id: `repo-installed-${randomUUID()}`, databases: [databases.get(id)], username: slug, name,
      description: source.description ?? null, isPublic: input.isPublic,
      policies: [{ userId: 'library-e2e-user', role: 'owner' }],
    }
    state.installedRepositories.push({
      org,
      repository,
      data: [],
      properties: source.properties.map((property) => ({
        id: ids.get(property.id),
        name: property.name,
        displayName: property.displayName,
        typ: property.meta?.parent ? 'PARENT' : property.type,
        meta: property.meta?.items ? { options: property.meta.items }
          : property.meta?.database_id ? { databaseId: databases.get(property.meta.database_id) } : null,
      })),
    })
    state.repositoryViews[repository.id] = (source.views ?? []).map((view) => ({
      id: randomUUID(), revision: 1, definition: { visibleProperties: [], ...remap(view) },
    }))
    return { templateRepoId: id, id: repository.id, name, username: slug }
  })
}

function templateResponse(method, url, authorization, input) {
  const [, publicId] = url.pathname.match(/^\/v1beta\/templates(?:\/([^/]+))?$/) ?? []
  const find = (id) => [...officialTemplates, ...state.templates].find((template) => template.id === id)
  if (method === 'GET' && [...(url.searchParams.get('q') ?? '')].length > 100) {
    return [400, { message: 'BadRequest: q can have at most 100 characters' }]
  }
  if (method === 'GET' && url.pathname === '/v1beta/templates') return [200, listTemplates(url.searchParams)]
  if (method === 'GET' && publicId) {
    const template = find(publicId)
    return template ? [200, { ...templateCard(template), manifest: template.manifest }] : [404, { message: 'NotFoundError: template' }]
  }

  const [, org, route, id] = url.pathname.match(/^\/v1beta\/orgs\/([^/]+)\/(template-drafts|template-installs|templates)(?:\/([^/]+))?$/) ?? []
  if (!route) return null
  if (authorization !== 'Bearer dev:local') return [401, { message: 'Sign in first' }]
  if (route === 'template-drafts') return [200, draftTemplate(input.repos)]
  if (route === 'template-installs') {
    const template = find(input.templateId)
    if (!template) return [404, { message: 'NotFoundError: template' }]
    if (template.revision !== input.revision) return [409, { message: 'The template changed' }]
    const taken = input.repos.map((repo) => repo.slug).filter((slug) => readableRepository(org, slug))
    if (taken.length > 0) return [409, { message: `Already in use: ${taken.join(', ')}` }]
    return [200, { repos: installTemplate(org, template, input) }]
  }
  if (method === 'POST') {
    const template = {
      ...input, id: `tpl_${state.nextTemplateNumber++}`, revision: 1,
      publisher: { name: 'Quantum Box', username: org }, updatedAt: new Date().toISOString(),
    }
    state.templates.push(template)
    return [200, templateCard(template)]
  }
  const index = state.templates.findIndex((template) => template.id === id)
  if (state.templates[index]?.revision !== Number(url.searchParams.get('revision'))) {
    return [409, { message: 'Conflict: Template changed or no longer available' }]
  }
  if (method === 'DELETE') {
    state.templates.splice(index, 1)
    return [204, null]
  }
  Object.assign(state.templates[index], input, { revision: state.templates[index].revision + 1 })
  return [200, templateCard(state.templates[index])]
}

function restData(item) {
  return {
    id: item.id,
    name: item.name,
    recordVersion: item.record_version ?? '1',
    items: item.propertyData.map((entry) => ({
      property_id: entry.propertyId,
      key: entry.propertyId,
      value: clone(entry.value),
    })),
  }
}

function sendJson(response, status, body) {
  response.writeHead(status, {
    'access-control-allow-headers': 'authorization, content-type, x-operator-id, x-platform-id',
    'access-control-allow-methods': 'DELETE, GET, OPTIONS, POST, PUT',
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'content-type': 'application/json; charset=utf-8',
  })
  response.end(JSON.stringify(body))
}

async function readJson(request) {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

const server = createServer(async (request, response) => {
  try {
    if (request.method === 'OPTIONS') {
      sendJson(response, 204, null)
      return
    }

    const url = new URL(request.url ?? '/', `http://${host}:${port}`)

    if (request.method === 'GET' && url.pathname === '/__e2e/health') {
      sendJson(response, 200, { service: 'library-e2e-api', status: 'ok' })
      return
    }

    if (request.method === 'POST' && url.pathname === '/__e2e/reset') {
      liveCheckpointDelayMs = 0
      liveAuthorizeDelayMs = 0
      resetRealtimeState()
      resetState()
      sendJson(response, 200, { service: 'library-e2e-api', status: 'reset' })
      return
    }

    if (request.method === 'POST' && url.pathname === '/__e2e/live-delay') {
      const input = await readJson(request)
      liveCheckpointDelayMs = Math.min(5000, Math.max(0, Number(input.checkpointMs) || 0))
      liveAuthorizeDelayMs = Math.min(5000, Math.max(0, Number(input.authorizeMs) || 0))
      sendJson(response, 200, { checkpointMs: liveCheckpointDelayMs })
      return
    }

    if (request.method === 'POST' && url.pathname === '/__e2e/adopted-organization') {
      state.adoptedOrganizationEnabled = true
      sendJson(response, 200, { status: 'enabled' })
      return
    }

    if (request.method === 'POST' && url.pathname === '/__e2e/install-delay') {
      state.installDelayMs = Math.min(10_000, Math.max(0, Number((await readJson(request)).ms) || 0))
      sendJson(response, 200, { ms: state.installDelayMs })
      return
    }

    if (request.method === 'GET' && url.pathname === '/__e2e/state') {
      sendJson(response, 200, state)
      return
    }

    if (request.method === 'GET' && url.pathname === '/__e2e/engine') {
      sendJson(response, 200, { operations: clone(engineOperations) })
      return
    }

    if (request.method === 'GET' && url.pathname === '/v1beta/repos') {
      sendJson(response, 200, [
        ...(state.repository ? [restRepository()] : []),
        restRepository(state.relationRepository),
        ...state.externalRepositories.map(restRepository),
        ...installedIn('quantum-box').map(restRepository),
      ])
      return
    }

    if (/^\/v1beta\/(templates|orgs\/[^/]+\/template(s|-drafts|-installs))(\/|$)/.test(url.pathname)) {
      const input = ['POST', 'PUT'].includes(request.method) ? await readJson(request) : null
      if (url.pathname.endsWith('/template-installs')) {
        const delay = state.installDelayMs
        state.installDelayMs = 0
        await new Promise((resolve) => setTimeout(resolve, delay))
      }
      const result = templateResponse(request.method, url, request.headers.authorization, input)
      sendJson(response, ...(result ?? [404, { message: 'Not found' }]))
      return
    }

    if (request.method === 'GET' && url.pathname === '/api/health') {
      sendJson(response, 200, { status: 'ok' })
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/engine/push') {
      sendJson(response, 200, pushEngineOperations(await readJson(request)))
      return
    }

    if (request.method === 'POST' && url.pathname === '/api/engine/pull') {
      sendJson(response, 200, pullEngineOperations(await readJson(request)))
      return
    }

    if (request.method === 'POST' && url.pathname === '/v1/graphql') {
      const { query = '', variables = {} } = await readJson(request)
      if (query.includes('LibraryClientUpdateData') && variables.input?.expectedRecordVersion) {
        const record = findData(variables.input.dataId)
        if (record && versionHeader(record).recordVersion !== variables.input.expectedRecordVersion) {
          sendJson(response, 200, { data: null, errors: [{ message: 'Conflict', extensions: { code: 'CONFLICT' } }] })
          return
        }
      }
      const adoptedRequest = state.adoptedOrganizationEnabled && (
        (query.includes('LibraryClientOrganizationRepos') && variables.org === 'adopted') ||
        (query.includes('LibraryClientRepoData') && variables.org === 'adopted') ||
        (query.includes('LibraryClientRepoTree') && variables.org === 'adopted') ||
        (query.includes('LibraryClientCreateRepository') && variables.input?.orgUsername === 'adopted')
      )
      if (adoptedRequest && (request.headers['x-operator-id'] !== 'org-adopted' || request.headers['x-platform-id'] !== adoptedPlatformId)) {
        sendJson(response, 200, { data: null, errors: [{ message: 'Forbidden: Upstream authorization rejected', extensions: { code: 'FORBIDDEN' } }] })
        return
      }
      const data = graphqlResponse(query, variables, request.headers.authorization)
      if (data === null) {
        sendJson(response, 400, { errors: [{ message: 'Unsupported E2E GraphQL operation' }] })
        return
      }
      sendJson(response, 200, { data })
      return
    }

    const providerRoute = url.pathname.match(/^\/v1beta\/repos\/([^/]+)\/([^/]+)\/(markdown(?:\/file)?|dataset(?:\/preview)?|git\/transfer(?:\/preview)?)$/)
    if (providerRoute) {
      const [, org, slug, route] = providerRoute
      const repository = externalIn(org).find((entry) => entry.username === slug)
      if (!repository) {
        sendJson(response, 404, { message: 'Repository not found' })
        return
      }
      if (route.startsWith('git/transfer') && request.method === 'POST') {
        const input = await readJson(request)
        const preview = route.endsWith('/preview')
        const transfer = preview ? input : input.transfer
        const dest = transfer.destination_org
        if (repository.isPublic || transfer.expected_repo_id !== repository.id
          || transfer.expected_org_id !== restRepository(repository).organization_id
          || transfer.destination_org_id !== (dest === 'aurora' ? 'org-2' : 'org-1')) {
          return sendJson(response, 403, {})
        }
        if (externalIn(dest).some((item) => item.username === transfer.username)) return sendJson(response, 409, {})
        if (preview) return sendJson(response, 200, {
          head: repository.head, markdown_count: Object.keys(repository.markdown).length, notebook_count: 0,
        })
        if (input.expected_head !== repository.head) return sendJson(response, 409, {})
        const moved = transfer.operation === 'move'
        const result = moved ? repository : { ...clone(repository), id: randomUUID(), name: transfer.username }
        result.org = dest
        result.username = transfer.username
        if (!moved) state.externalRepositories.push(result)
        return sendJson(response, 200, { ...restRepository(result), is_public: false })
      }
      if (route === 'markdown' && request.method === 'GET') {
        sendJson(response, 200, { head: repository.head, paths: Object.keys(repository.markdown) })
        return
      }
      if (route === 'markdown/file' && request.method === 'PUT') {
        const input = await readJson(request)
        if (input.expected_head !== repository.head) {
          sendJson(response, 409, { message: 'Git branch changed' })
          return
        }
        repository.markdown[input.path] = input.markdown
        repository.head = randomUUID().replaceAll('-', '') + 'deadbeef'
        sendJson(response, 200, { head: repository.head, markdown: input.markdown })
        return
      }
      if (route === 'markdown/file' && request.method === 'GET') {
        const markdown = repository.markdown[url.searchParams.get('path')]
        sendJson(response, markdown === undefined ? 404 : 200, { head: repository.head, markdown })
        return
      }
      const schema = { columns: [{ name: 'product', type: 'string', nullable: false }] }
      if (route === 'dataset' && request.method === 'GET') {
        sendJson(response, 200, {
          dataset: { id: repository.backend.datasetId, name: 'Product catalogue' },
          version: repository.backend.versionId, row_count: 1, sql_dialect: 'duckdb', schema,
        })
        return
      }
      if (route === 'dataset/preview' && request.method === 'POST') {
        sendJson(response, 200, { schema, rows: [['Green tea']], truncated: false })
        return
      }
    }

    const liveMatch = url.pathname.match(/^\/v1beta\/repos\/([^/]+)\/([^/]+)\/data\/([^/]+)\/live\/(authorize|checkpoint)$/)
    if (request.method === 'POST' && liveMatch) {
      const [, org, repo, dataId, action] = liveMatch
      const actorId = request.headers.authorization === 'Bearer dev:local'
        ? 'library-e2e-user'
        : request.headers.authorization === 'Bearer dev:ren' ? 'library-e2e-ren' : null
      if (!actorId) {
        sendJson(response, 403, { message: 'Live editing is not authorized' })
        return
      }
      const data = findData(dataId)
      if (!repositoryExists(org, repo) || !data) {
        sendJson(response, 404, { message: 'Data not found' })
        return
      }
      const input = await readJson(request)
      if (action === 'checkpoint' && liveCheckpointDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, liveCheckpointDelayMs))
      }
      const property = state.properties.find((entry) => entry.id === input.property_id)
      const propertyType = property && wirePropertyType(property.typ)
      if (propertyType !== 'MARKDOWN' && propertyType !== 'RICH_TEXT') {
        sendJson(response, 404, { message: 'Live document Property not found' })
        return
      }
      const format = propertyType === 'RICH_TEXT' ? 'richText' : 'markdown'
      const body = data.propertyData.find((entry) => entry.propertyId === property.id)?.value[format] ?? ''
      const recordVersion = data.record_version ?? '1'
      if (action === 'authorize') {
        if (liveAuthorizeDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, liveAuthorizeDelayMs))
        sendJson(response, 200, {
          tenant_id: platformId,
          database_id: `fixture-database-${liveEpoch}`,
          data_id: data.id,
          property_id: property.id,
          actor_id: actorId,
          room_id: `${platformId}:fixture-database-${liveEpoch}:${data.id}:${property.id}`,
          format,
          body,
          record_version: recordVersion,
        })
        return
      }
      if (input.format !== format || typeof input.body !== 'string' || typeof input.expected_record_version !== 'string') {
        state.liveCheckpoints.push({ ...input, status: 422 })
        sendJson(response, 422, { message: 'Invalid Live checkpoint payload' })
        return
      }
      const fingerprint = JSON.stringify({ dataId, ...input })
      const prior = liveDecisions.get(input.operation_id)
      if (prior) {
        sendJson(response, prior.fingerprint === fingerprint ? prior.status : 409,
          prior.fingerprint === fingerprint ? prior.result : { message: 'Operation id reused' })
        return
      }
      if (input.expected_record_version !== recordVersion) {
        state.liveCheckpoints.push({ ...input, status: 409, current_version: recordVersion })
        sendJson(response, 409, { message: 'Record changed', record_version: recordVersion })
        return
      }
      updateData({
        dataId,
        propertyData: [{ propertyId: property.id, value: { [format]: input.body } }],
      })
      const result = { record_version: data.record_version }
      state.liveCheckpoints.push({ ...input, status: 200, record_version: data.record_version })
      liveDecisions.set(input.operation_id, { fingerprint, status: 200, result })
      sendJson(response, 200, result)
      return
    }

    const repoMatch = url.pathname.match(/^\/v1beta\/repos\/([^/]+)\/([^/]+)(?:\/(.*))?$/)
    if (repoMatch) {
      const [, encodedOrg, encodedRepo, suffix = ''] = repoMatch
      const org = decodeURIComponent(encodedOrg)
      const repo = decodeURIComponent(encodedRepo)
      const readable = readableRepository(org, repo)
      if (!readable) {
        sendJson(response, 404, { error: 'Repository not found' })
        return
      }

      if (suffix === 'views' || suffix.startsWith('views/')) {
        const token = request.headers.authorization
        if (!['Bearer dev:local', 'Bearer dev:ren', 'Bearer dev:editor'].includes(token)) {
          return sendJson(response, 403, { message: 'Members only' })
        }
        const canEdit = token !== 'Bearer dev:ren'
        const items = state.repositoryViews[readable.repository.id] ??= []
        if (request.method === 'GET' && suffix === 'views') return sendJson(response, 200, { canEdit, items })
        if (!canEdit) return sendJson(response, 403, { message: 'Editors only' })
        if (request.method === 'POST' && suffix === 'views') {
          const item = { id: randomUUID(), revision: 1, definition: await readJson(request) }
          items.push(item)
          return sendJson(response, 200, item)
        }
        const index = items.findIndex((item) => item.id === suffix.slice('views/'.length))
        if (index === -1 || items[index].revision !== Number(url.searchParams.get('revision'))) {
          return sendJson(response, 409, { message: 'View changed' })
        }
        if (request.method === 'DELETE') {
          items.splice(index, 1)
          return sendJson(response, 200, true)
        }
        if (request.method === 'PUT') {
          items[index].definition = await readJson(request)
          items[index].revision += 1
          return sendJson(response, 200, items[index])
        }
      }

      if (request.method === 'GET' && suffix === '') {
        sendJson(response, 200, {
          ...restRepository(readable.repository),
          is_public: readable.repository.isPublic ?? false,
        })
        return
      }

      if (request.method === 'GET' && suffix === 'properties') {
        sendJson(response, 200, readable.properties.map((property) => ({
          id: property.id,
          name: property.name,
          display_name: property.displayName ?? property.name,
          property_type: wirePropertyType(property.typ),
        })))
        return
      }

      if (request.method === 'GET' && suffix === 'data-list') {
        sendJson(response, 200, {
          data: readable.data.map(restData),
          paginator: {
            current_page: 1,
            items_per_page: readable.data.length,
            total_items: readable.data.length,
            total_pages: 1,
          },
        })
        return
      }

      if (request.method === 'GET' && suffix === 'data-tree') {
        const page = Number(url.searchParams.get('page') ?? 1)
        const pageSize = Number(url.searchParams.get('page_size') ?? 20)
        const parentId = url.searchParams.get('parent_id')
        const branch = treePage(readable, parentId, page, pageSize)
        sendJson(response, 200, {
          items: branch.items.map(({ item: { id, name }, hasChildren }) => ({ id, name, hasChildren })),
          paginator: { total_pages: branch.paginator.totalPages },
        })
        return
      }

      if (request.method === 'POST' && suffix === 'data') {
        sendJson(response, 201, restData(createData(await readJson(request))))
        return
      }

      // Matched before the update-only route below, which would otherwise
      // read "{id}/upsert" as the record id and answer 404.
      const upsertMatch = suffix.match(/^data\/(.+)\/upsert$/)
      if (upsertMatch && request.method === 'PUT') {
        const dataId = decodeURIComponent(upsertMatch[1])
        const { data, created } = upsertData(dataId, await readJson(request))
        sendJson(response, created ? 201 : 200, restData(data))
        return
      }

      const context = suffix.match(/^data\/([^/]+)\/(relations|versions)(?:\/(\d+)(\/restore)?)?$/)
      if (context) {
        const [, id, kind, version, restore] = context
        const item = findData(decodeURIComponent(id), readable.data)
        if (!item) return sendJson(response, 404, {})
        if (kind === 'relations') return sendJson(response, 200, recordLinks(org, readable, item))
        const current = versionHeader(item)
        const history = versions.get(item.id) ?? []
        if (!version) return sendJson(response, 200, { current, items: history.map(versionHeader), nextBefore: null })
        const old = history.find((v) => versionHeader(v).recordVersion === version)
        if (!old) return sendJson(response, 404, {})
        if (restore && request.method === 'POST') {
          const { expectedRecordVersion } = await readJson(request)
          if (expectedRecordVersion !== current.recordVersion) return sendJson(response, 409, {})
          const updated = updateData({ dataId: item.id, dataName: old.name })
          updated.propertyData = clone(old.propertyData)
          return sendJson(response, 200, versionHeader(updated))
        }
        const relationNames = {}
        const properties = readable.properties.map((field) => {
          const read = (data) => {
            const stored = data.propertyData.find((v) => v.propertyId === field.id)?.value
            if (stored?.dataIds) {
              const db = field.meta?.databaseId ?? readable.repository.databases[0]
              const repo = [state.repository, state.relationRepository].find((r) => r.databases.includes(db))
              const target = repo && readableRepository(org, repo.username)
              if (target) {
                relationNames[db] ??= {}
                for (const id of stored.dataIds) {
                  const link = findData(id, target.data)
                  if (link) relationNames[db][id] = link.name
                }
              }
              return { database_id: db, data_ids: stored.dataIds }
            }
            return stored ? Object.values(stored)[0] : null
          }
          const value = read(old)
          const currentValue = read(item)
          return {
            propertyId: field.id, label: field.displayName ?? field.name, key: field.name,
            typeKey: wirePropertyType(field.typ).toLowerCase(), value, currentValue,
            changed: JSON.stringify(value) !== JSON.stringify(currentValue),
          }
        })
        return sendJson(response, 200, { current, version: versionHeader(old), properties, relationNames, compatible: true })
      }

      const dataMatch = suffix.match(/^data\/(.+)$/)
      if (dataMatch) {
        const dataId = decodeURIComponent(dataMatch[1])
        if (request.method === 'GET') {
          const data = findData(dataId, readable.data)
          sendJson(response, data ? 200 : 404, data ? restData(data) : { error: 'Data not found' })
          return
        }
        if (request.method === 'PUT') {
          const data = updateData({ ...(await readJson(request)), dataId })
          sendJson(response, data ? 200 : 404, data ? restData(data) : { error: 'Data not found' })
          return
        }
        if (request.method === 'DELETE') {
          const deleted = deleteData(dataId)
          sendJson(response, deleted ? 200 : 404, { id: deleted })
          return
        }
      }
    }

    sendJson(response, 404, { error: 'Not found' })
  } catch (error) {
    sendJson(response, 500, {
      error: error instanceof Error ? error.message : 'E2E fixture failure',
    })
  }
})

const websocketServer = new WebSocketServer({ noServer: true })

websocketServer.on('connection', (client, request) => {
  const url = new URL(request.url ?? '/ws', `http://${host}:${port}`)
  const roomId = url.searchParams.get('room')?.trim() || 'default'
  const room = roomFor(roomId)
  room.clients.add(client)

  client.send(Y.encodeStateAsUpdate(room.doc))
  broadcastPresence(room)

  client.on('message', (payload, isBinary) => {
    if (isBinary) {
      const update = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength)
      try {
        Y.applyUpdate(room.doc, update)
      } catch {
        return
      }
      broadcastRoom(room, payload, { except: client })
      return
    }

    try {
      const message = JSON.parse(payload.toString())
      if (message?.type === 'awareness') {
        broadcastRoom(room, payload.toString(), { except: client })
      }
    } catch {
      // Ignore text outside the fixture's awareness protocol.
    }
  })

  client.on('close', () => {
    if (!room.clients.delete(client)) return
    broadcastPresence(room)
  })
})

server.on('upgrade', (request, socket, head) => {
  const url = new URL(request.url ?? '/', `http://${host}:${port}`)
  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }

  websocketServer.handleUpgrade(request, socket, head, (client) => {
    websocketServer.emit('connection', client, request)
  })
})

server.listen(port, host, () => {
  console.log(`Library E2E API fixture listening on http://${host}:${port}`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    resetRealtimeState()
    websocketServer.close()
    server.close(() => process.exit(0))
  })
}
