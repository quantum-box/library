import { loadStoredAuthIdentity } from '../lib/auth'
import type { MessageKey } from '../i18n'

export type DeploymentMode = 'local' | 'cloud' | 'onprem'
export type FrontendWorkerRuntime = 'cloudflare-workers' | 'workerd'
// Photon Live backend: realtime collaborative UX transport for Yjs rooms,
// presence, awareness, and reconnect behavior. Durable mutations belong to
// Photon Engine and are synced through REST/RPC push/pull endpoints.
export type SyncBackend = 'rust-server' | 'cloudflare-durable-object'
export type AppServerBackend = 'rust-server' | 'external-api'
export type ChatStreamMode = 'mock' | 'backend'
export type ChatStreamTransport = 'sse' | 'websocket'
export type WorkflowStageKind = 'start' | 'work' | 'review' | 'end' | 'terminal'
export type WorkflowTransitionKind = 'primary' | 'exception'

export interface WorkflowStageDefinition {
  id: string
  label: string
  description: string
  kind: WorkflowStageKind
}

export interface WorkflowTransitionDefinition {
  id: string
  source: string
  target: string
  label?: string
  kind: WorkflowTransitionKind
}

export interface WorkflowDefinition {
  id: string
  name: string
  description: string
  stages: WorkflowStageDefinition[]
  transitions: WorkflowTransitionDefinition[]
}

export interface RecordDefaultsConfig {
  identifierPrefix: string
  defaultProject: string
}

export interface TenantWorkspaceOption {
  tenantId: string
  tenantName: string
  workspaceId: string
  workspaceName: string
  workspaceInitial: string
}

/**
 * The record-body Photon Live adapter is opt-in.  Its URL is deliberately
 * separate from the workspace sync URL: Live sessions are authorized for one
 * data/property pair and the ticket is scoped to the room returned by the
 * Library API.
 */
export interface DataLiveConfig {
  baseUrl?: string
  sessionPath: string
  websocketPath: string
  fragmentName: string
  requestTimeoutMs: number
  checkpointDebounceMs: number
}

export interface AppKitConfig {
  app: {
    id: string
    displayName: string
    storageNamespace: string
    /**
     * Where this deployment answers from, for links handed to someone else.
     * The desktop and mobile shells serve the app from `tauri://localhost`,
     * which no one outside the app can open, so a link out of them is built
     * on this instead.
     */
    publicOrigin: string
  }
  tenant: {
    id: string
    name: string
  }
  tenancy: {
    availableWorkspaces: TenantWorkspaceOption[]
    selectionStorageKey: string
  }
  workspace: {
    id: string
    scope: string
    name: string
    initial: string
    primaryNav: Array<{ id: string; label: string; icon: string }>
    projects: Array<{ id: string; label: string }>
    users: string[]
  }
  records: RecordDefaultsConfig
  dataLive: DataLiveConfig
  workflows: {
    defaultWorkflowId: string
    pgliteDataDir: string
    definitions: WorkflowDefinition[]
  }
  chat: {
    productName: string
    /** Message key for the assistant disclaimer, resolved at render time. */
    disclaimerKey: MessageKey
    stream: {
      mode: ChatStreamMode
      transport: ChatStreamTransport
      endpoint: string
      websocketUrl?: string
      authToken?: string
      toolResultPath?: string
    }
  }
  /**
   * Only the data directory survives the removal of the Documents feature:
   * `chatHistoryStorageKey` derives the chat history key from it, and
   * changing it would orphan every stored conversation.
   */
  docs: {
    pgliteDataDir: string
  }
  engine: {
    pgliteDataDir: string
  }
  attachments: {
    yjsArrayName: string
    acceptedTypes: string
    maxPreviewBytes: number
    webStorageProvider: 'web-object-storage'
    tauriStorageProvider: 'tauri-local-file-cache'
  }
  sync: {
    /**
     * Photon Live configuration.
     *
     * This controls realtime collaborative UX only: Yjs room transport,
     * presence, awareness, local IndexedDB hydration, and reconnect behavior.
     * It is intentionally separate from Photon Engine durable mutation sync.
     */
    backend: SyncBackend
    tenantId: string
    workspaceId: string
    workspaceScope: string
    /**
     * The signed-in user's own records room
     * (`tenant:{t}:workspace:{w}:user:{actor}:records`), or `undefined` when
     * no one is signed in. The relay only admits a user to their own room.
     */
    recordsRoomId?: string
    yjsArrayName: string
    databasesArrayName: string
    databaseViewsArrayName: string
    workflowCanvasesMapName: string
    persistenceKey: string
    websocketPath?: string
    websocketUrl?: string
    websocketBaseUrl?: string
    roomParam: string
    /** Trades the caller's bearer token for a one-time `/ws` ticket. */
    ticketPath: string
  }
  server: {
    backend: AppServerBackend
    apiBaseUrl?: string
    recordsPath: string
  }
  desktop: {
    jupyterPort: number
  }
  frontendWorker: {
    enabled: true
    runtime: FrontendWorkerRuntime
    healthPath: string
    websocketPath?: string
    role: 'frontend-edge-companion'
  }
  storage: {
    themeKey: string
    localeKey: string
    /** Personal view settings use the same account and workspace as the views. */
    tableLayoutKeyPrefix: string
    databaseViewDraftKeyPrefix: string
    pagePropertiesKeyPrefix: string
    /** The organization the sidebar was last narrowed to (or "all"). */
    selectedOrganizationKey: string
    workspaceModeKeyPrefix: string
    sidebarPreferencesKeyPrefix: string
  }
}

function isDeploymentMode(value: string | undefined): value is DeploymentMode {
  return value === 'local' || value === 'cloud' || value === 'onprem'
}

function isSyncBackend(value: string | undefined): value is SyncBackend {
  return value === 'rust-server' || value === 'cloudflare-durable-object'
}

function isAppServerBackend(value: string | undefined): value is AppServerBackend {
  return value === 'rust-server' || value === 'external-api'
}

function isChatStreamMode(value: string | undefined): value is ChatStreamMode {
  return value === 'mock' || value === 'backend'
}

function isChatStreamTransport(value: string | undefined): value is ChatStreamTransport {
  return value === 'sse' || value === 'websocket'
}

export function resolveDeploymentMode(value: string | undefined): DeploymentMode {
  return isDeploymentMode(value) ? value : 'local'
}

export function resolveFrontendWorkerRuntime(
  deploymentMode: DeploymentMode,
  value: string | undefined
): FrontendWorkerRuntime {
  if (value === 'workerd' || value === 'cloudflare-workers') return value
  return deploymentMode === 'onprem' ? 'workerd' : 'cloudflare-workers'
}

export function resolveSyncBackend(
  deploymentMode: DeploymentMode,
  value: string | undefined
): SyncBackend {
  if (isSyncBackend(value)) return value
  return deploymentMode === 'cloud' ? 'cloudflare-durable-object' : 'rust-server'
}

export function resolveAppServerBackend(value: string | undefined): AppServerBackend {
  return isAppServerBackend(value) ? value : 'rust-server'
}

export function resolveChatStreamMode(
  _deploymentMode: DeploymentMode,
  value: string | undefined
): ChatStreamMode {
  if (isChatStreamMode(value)) return value
  return 'mock'
}

export function resolveChatStreamTransport(value: string | undefined): ChatStreamTransport {
  return isChatStreamTransport(value) ? value : 'sse'
}

/** Only absolute HTTP(S) origins are accepted for the opt-in Live adapter. */
export function resolveDataLiveBaseUrl(value: string | undefined): string | undefined {
  const raw = value?.trim()
  if (!raw) return undefined

  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
    return raw.replace(/\/+$/, '')
  } catch {
    return undefined
  }
}

export function namespacedKey(namespace: string, suffix: string): string {
  return `${namespace}-${suffix}`
}

/**
 * Build a tenant-scoped workspace id for durable Photon Engine records and
 * realtime Photon Live rooms.
 */
export function buildWorkspaceScope(tenantId: string, workspaceId: string): string {
  return `tenant:${tenantId}:workspace:${workspaceId}`
}

function namespacedDataDir(base: string, workspaceScope: string): string {
  return `${base}-${workspaceScope.replace(/[^a-zA-Z0-9_-]/g, '-')}`
}

/**
 * Keep local-first databases and the realtime records room separate per
 * signed-in user. IndexedDB and PGlite keys include the actor so one account
 * cannot hydrate another account's offline cache, and the records room uses
 * the same scope (see `buildRecordsRoomId`).
 */
export function buildUserStorageScope(
  workspaceScope: string,
  actorId: string | undefined,
): string {
  const normalizedActor = actorId?.trim().replace(/[^a-zA-Z0-9_-]/g, '-')
  return normalizedActor ? `${workspaceScope}:user:${normalizedActor}` : workspaceScope
}

function browserAuthActorId(): string | undefined {
  return loadStoredAuthIdentity()?.userId || undefined
}

/**
 * Build a sync relay room id following the multi-tenant convention
 * `tenant:{tenantId}:workspace:{workspaceId}:{surface}`.
 *
 * `surface` is the in-workspace collection name. For composite surfaces such
 * as `doc:{docId}` or `chat:{threadId}`, callers pass the full segment, e.g.
 * `buildRoomId(scope, 'doc:42')`.
 */
export function buildRoomId(workspaceScope: string, surface: string): string {
  return `${workspaceScope}:${surface}`
}

/**
 * The signed-in user's records room. It used to be one room per workspace,
 * shared by every account in it; the relay now admits each user only to the
 * room named after them, so there is no room without a signed-in user.
 */
export function buildRecordsRoomId(
  workspaceScope: string,
  actorId: string | undefined,
): string | undefined {
  const userScope = buildUserStorageScope(workspaceScope, actorId)
  return userScope === workspaceScope ? undefined : buildRoomId(userScope, 'records')
}

/**
 * The `POST` endpoint that issues one-time `/ws` tickets, next to the socket
 * itself: `wss://host/ws?room=x` becomes `https://host/ws/ticket`.
 */
export function buildSyncTicketUrl(websocketUrl: string, ticketPath = '/ws/ticket'): string {
  const url = new URL(websocketUrl)
  url.protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
  url.pathname = ticketPath
  url.search = ''
  url.hash = ''
  return url.toString()
}

/** Adds a `/ws` ticket to a room's socket URL. */
export function appendSyncTicket(websocketUrl: string, ticket: string): string {
  const url = new URL(websocketUrl)
  url.searchParams.set('ticket', ticket)
  return url.toString()
}

function appendRoomQuery(base: string, roomId: string): string {
  const separator = base.includes('?') ? '&' : '?'
  return `${base}${separator}room=${roomId}`
}

function normalizeInitial(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  if (trimmed) return trimmed.slice(0, 1).toUpperCase()
  return fallback.slice(0, 1).toUpperCase() || 'P'
}

function normalizeTenantWorkspaceOption(
  value: Partial<TenantWorkspaceOption>,
  fallback: TenantWorkspaceOption
): TenantWorkspaceOption {
  const tenantId = value.tenantId?.trim() || fallback.tenantId
  const workspaceId = value.workspaceId?.trim() || fallback.workspaceId
  const tenantName = value.tenantName?.trim() || tenantId
  const workspaceName = value.workspaceName?.trim() || workspaceId
  return {
    tenantId,
    tenantName,
    workspaceId,
    workspaceName,
    workspaceInitial: normalizeInitial(value.workspaceInitial, workspaceName),
  }
}

export function resolveTenantWorkspaceOptions(
  rawValue: string | undefined,
  fallback: TenantWorkspaceOption
): TenantWorkspaceOption[] {
  if (!rawValue?.trim()) return [fallback]

  try {
    const parsed = JSON.parse(rawValue) as unknown
    if (!Array.isArray(parsed)) return [fallback]
    const options = parsed
      .filter((value): value is Partial<TenantWorkspaceOption> =>
        Boolean(value && typeof value === 'object')
      )
      .map((value) => normalizeTenantWorkspaceOption(value, fallback))
    return options.length > 0 ? options : [fallback]
  } catch {
    return [fallback]
  }
}

export function resolveTenantWorkspaceSelection(
  options: TenantWorkspaceOption[],
  tenantId: string | undefined,
  workspaceId: string | undefined
): TenantWorkspaceOption {
  const fallback = options[0]
  return options.find((option) =>
    option.tenantId === tenantId && option.workspaceId === workspaceId
  ) ?? fallback
}

function browserSelection(storageKey: string): { tenantId?: string; workspaceId?: string } {
  if (typeof window === 'undefined') return {}

  const url = new URL(window.location.href)
  const fromUrl = {
    tenantId: url.searchParams.get('tenant_id') ?? undefined,
    workspaceId: url.searchParams.get('workspace_id') ?? undefined,
  }
  if (fromUrl.tenantId || fromUrl.workspaceId) return fromUrl

  try {
    const stored = window.localStorage.getItem(storageKey)
    if (!stored) return {}
    const parsed = JSON.parse(stored) as { tenantId?: string; workspaceId?: string }
    return {
      tenantId: parsed.tenantId,
      workspaceId: parsed.workspaceId,
    }
  } catch {
    return {}
  }
}

export function switchTenantWorkspace(option: TenantWorkspaceOption): void {
  if (typeof window === 'undefined') return

  window.localStorage.setItem(
    appKitConfig.tenancy.selectionStorageKey,
    JSON.stringify({ tenantId: option.tenantId, workspaceId: option.workspaceId })
  )
  const url = new URL(window.location.href)
  url.searchParams.set('tenant_id', option.tenantId)
  url.searchParams.set('workspace_id', option.workspaceId)
  window.location.assign(url)
}

export function buildSyncWebsocketPath(roomId: string): string {
  return appendRoomQuery('/ws', roomId)
}

export function buildConfiguredSyncWebsocketUrl(roomId: string | undefined): string | undefined {
  return websocketBaseUrl && roomId ? appendRoomQuery(websocketBaseUrl, roomId) : undefined
}

/**
 * Resolve the browser-facing Photon Live URL.
 *
 * Hosted deployments can provide an explicit WebSocket origin. Local and
 * on-prem web builds default to the current origin so Vite or the serving
 * ingress can route the configured `/ws` path alongside the application.
 */
export function resolveBrowserSyncWebsocketUrl(
  configuredUrl: string | undefined,
  websocketPath: string | undefined,
  location: Pick<Location, 'protocol' | 'host'> | undefined =
    typeof window === 'undefined' ? undefined : window.location,
): string | undefined {
  if (configuredUrl) return configuredUrl
  if (!websocketPath || !location?.host) return undefined

  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  return `${protocol}//${location.host}${websocketPath}`
}

const viteEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {}
const deploymentMode = resolveDeploymentMode(
  viteEnv.VITE_LIBRARY_DEPLOYMENT_MODE ?? viteEnv.VITE_PHOTON_DEPLOYMENT_MODE
)
const syncBackend = resolveSyncBackend(
  deploymentMode,
  viteEnv.VITE_LIBRARY_SYNC_BACKEND ?? viteEnv.VITE_PHOTON_SYNC_BACKEND
)
const frontendWorkerRuntime = resolveFrontendWorkerRuntime(
  deploymentMode,
  viteEnv.VITE_LIBRARY_FRONTEND_WORKER_RUNTIME ?? viteEnv.VITE_PHOTON_FRONTEND_WORKER_RUNTIME
)
const appProfile = {
  id: 'library-client',
  displayName: 'Library',
  storageNamespace: 'library-client',
  publicOrigin: (
    viteEnv.VITE_LIBRARY_CLIENT_ORIGIN ?? 'https://planetlibrary.txcloud.app'
  ).replace(/\/+$/, ''),
} as const
const DEFAULT_TENANT_ID = 'library'
const DEFAULT_WORKSPACE_ID = 'library-default'
const tenantSelectionStorageKey = namespacedKey(appProfile.storageNamespace, 'tenant-workspace')
const defaultTenantWorkspace = normalizeTenantWorkspaceOption(
  {
    tenantId: viteEnv.VITE_LIBRARY_TENANT_ID ?? viteEnv.VITE_PHOTON_TENANT_ID ?? DEFAULT_TENANT_ID,
    tenantName: viteEnv.VITE_LIBRARY_TENANT_NAME ?? viteEnv.VITE_PHOTON_TENANT_NAME ?? 'Library',
    workspaceId: viteEnv.VITE_LIBRARY_WORKSPACE_ID ?? viteEnv.VITE_PHOTON_WORKSPACE_ID ?? DEFAULT_WORKSPACE_ID,
    workspaceName: viteEnv.VITE_LIBRARY_WORKSPACE_NAME ?? viteEnv.VITE_PHOTON_WORKSPACE_NAME ?? 'Library',
    workspaceInitial: viteEnv.VITE_LIBRARY_WORKSPACE_INITIAL ?? viteEnv.VITE_PHOTON_WORKSPACE_INITIAL,
  },
  {
    tenantId: DEFAULT_TENANT_ID,
    tenantName: 'Library',
    workspaceId: DEFAULT_WORKSPACE_ID,
    workspaceName: 'Library',
    workspaceInitial: 'L',
  }
)
const availableTenantWorkspaces = resolveTenantWorkspaceOptions(
  viteEnv.VITE_LIBRARY_TENANT_WORKSPACES ?? viteEnv.VITE_PHOTON_TENANT_WORKSPACES,
  defaultTenantWorkspace
)
const requestedTenantWorkspace = browserSelection(tenantSelectionStorageKey)
const selectedTenantWorkspace = resolveTenantWorkspaceSelection(
  availableTenantWorkspaces,
  requestedTenantWorkspace.tenantId,
  requestedTenantWorkspace.workspaceId
)
const tenantId = selectedTenantWorkspace.tenantId
const tenantName = selectedTenantWorkspace.tenantName
const workspaceId = selectedTenantWorkspace.workspaceId
const workspaceName = selectedTenantWorkspace.workspaceName
const workspaceScope = buildWorkspaceScope(tenantId, workspaceId)
const syncActorId = browserAuthActorId()
const userStorageScope = buildUserStorageScope(workspaceScope, syncActorId)
const recordsRoomId = buildRecordsRoomId(workspaceScope, syncActorId)
const recordsPersistenceKey = buildRoomId(userStorageScope, 'records')
const syncWebsocketPath = recordsRoomId ? buildSyncWebsocketPath(recordsRoomId) : undefined
const websocketBaseUrl = viteEnv.VITE_LIBRARY_SYNC_WS_URL ?? viteEnv.VITE_PHOTON_SYNC_WS_URL
const dataLiveBaseUrl = resolveDataLiveBaseUrl(viteEnv.VITE_LIBRARY_DATA_LIVE_URL)
const chatStreamEndpoint =
  viteEnv.VITE_LIBRARY_AGENT_STREAM_URL ?? viteEnv.VITE_PHOTON_AGENT_STREAM_URL ?? '/api/agent/chat/stream'

export const appKitConfig: AppKitConfig = {
  app: appProfile,
  tenant: {
    id: tenantId,
    name: tenantName,
  },
  tenancy: {
    availableWorkspaces: availableTenantWorkspaces,
    selectionStorageKey: tenantSelectionStorageKey,
  },
  workspace: {
    id: workspaceId,
    scope: workspaceScope,
    name: workspaceName,
    initial: selectedTenantWorkspace.workspaceInitial,
    primaryNav: [
      { id: 'data', label: 'Data', icon: '▦' },
      { id: 'sync', label: 'Sync', icon: '↻' },
    ],
    projects: [
      { id: 'documents', label: 'Documents' },
      { id: 'knowledge-base', label: 'Knowledge Base' },
      { id: 'cms-content', label: 'CMS Content' },
      { id: 'structured-data', label: 'Structured Data' },
    ],
    users: ['田中太郎', '鈴木花子', '佐藤健', '山田美咲', '高橋翔'],
  },
  records: {
    identifierPrefix: 'DATA',
    defaultProject: 'Documents',
  },
  dataLive: {
    baseUrl: dataLiveBaseUrl,
    sessionPath: '/live/session',
    websocketPath: '/live/ws',
    fragmentName: 'prosemirror',
    requestTimeoutMs: 10_000,
    checkpointDebounceMs: 500,
  },
  workflows: {
    defaultWorkflowId: 'default-data-workflow',
    pgliteDataDir: namespacedDataDir('idb://library-workflows', userStorageScope),
    definitions: [
      {
        id: 'default-data-workflow',
        name: 'Default Data Workflow',
        description: 'Default Library data publishing flow.',
        stages: [
          {
            id: 'intake',
            label: 'Intake',
            description: 'Capture and triage incoming work.',
            kind: 'start',
          },
          {
            id: 'ready',
            label: 'Ready',
            description: 'Work that is ready to start.',
            kind: 'work',
          },
          {
            id: 'execution',
            label: 'Execution',
            description: 'Active implementation or investigation.',
            kind: 'work',
          },
          {
            id: 'validation',
            label: 'Validation',
            description: 'Review, QA, and acceptance checks.',
            kind: 'review',
          },
          {
            id: 'completed',
            label: 'Completed',
            description: 'Work that has shipped or been accepted.',
            kind: 'end',
          },
          {
            id: 'cancelled',
            label: 'Cancelled',
            description: 'Work intentionally stopped or superseded.',
            kind: 'terminal',
          },
        ],
        transitions: [
          { id: 'intake-ready', source: 'intake', target: 'ready', kind: 'primary' },
          { id: 'ready-execution', source: 'ready', target: 'execution', kind: 'primary' },
          { id: 'execution-validation', source: 'execution', target: 'validation', kind: 'primary' },
          { id: 'validation-completed', source: 'validation', target: 'completed', kind: 'primary' },
          { id: 'ready-cancelled', source: 'ready', target: 'cancelled', label: 'Stop', kind: 'exception' },
          { id: 'execution-cancelled', source: 'execution', target: 'cancelled', label: 'Stop', kind: 'exception' },
          { id: 'validation-cancelled', source: 'validation', target: 'cancelled', label: 'Stop', kind: 'exception' },
        ],
      },
    ],
  },
  chat: {
    productName: 'Library Chat',
    disclaimerKey: 'chat.disclaimer',
    stream: {
      mode: resolveChatStreamMode(
        deploymentMode,
        viteEnv.VITE_LIBRARY_CHAT_STREAM_MODE ?? viteEnv.VITE_PHOTON_CHAT_STREAM_MODE
      ),
      transport: resolveChatStreamTransport(
        viteEnv.VITE_LIBRARY_CHAT_STREAM_TRANSPORT ?? viteEnv.VITE_PHOTON_CHAT_STREAM_TRANSPORT
      ),
      endpoint: chatStreamEndpoint,
      websocketUrl: viteEnv.VITE_LIBRARY_AGENT_WS_URL ?? viteEnv.VITE_PHOTON_AGENT_WS_URL,
      authToken: viteEnv.VITE_LIBRARY_AGENT_AUTH_TOKEN ?? viteEnv.VITE_PHOTON_AGENT_AUTH_TOKEN,
      toolResultPath:
        viteEnv.VITE_LIBRARY_AGENT_TOOL_RESULT_PATH ??
        viteEnv.VITE_PHOTON_AGENT_TOOL_RESULT_PATH ??
        '/api/agent/tool-results',
    },
  },
  docs: {
    pgliteDataDir: namespacedDataDir('idb://library-docs', userStorageScope),
  },
  engine: {
    pgliteDataDir: namespacedDataDir('idb://library-engine', userStorageScope),
  },
  attachments: {
    yjsArrayName: 'attachments',
    acceptedTypes: '.pdf,.xlsx,.xls,.csv,.docx,.pptx',
    maxPreviewBytes: 25 * 1024 * 1024,
    webStorageProvider: 'web-object-storage',
    tauriStorageProvider: 'tauri-local-file-cache',
  },
  sync: {
    backend: syncBackend,
    tenantId,
    workspaceId,
    workspaceScope,
    recordsRoomId,
    yjsArrayName: 'records',
    databasesArrayName: 'databases',
    databaseViewsArrayName: 'databaseViews',
    workflowCanvasesMapName: 'workflowCanvases',
    persistenceKey: recordsPersistenceKey,
    websocketPath: syncWebsocketPath,
    websocketUrl: buildConfiguredSyncWebsocketUrl(recordsRoomId),
    websocketBaseUrl,
    roomParam: 'room',
    ticketPath: '/ws/ticket',
  },
  server: {
    backend: resolveAppServerBackend(
      viteEnv.VITE_LIBRARY_APP_SERVER_BACKEND ?? viteEnv.VITE_PHOTON_APP_SERVER_BACKEND
    ),
    apiBaseUrl: viteEnv.VITE_LIBRARY_API_BASE_URL ?? viteEnv.VITE_BACKEND_API_URL ?? viteEnv.VITE_PHOTON_API_BASE_URL,
    recordsPath: '/api/records',
  },
  desktop: {
    jupyterPort: 8888,
  },
  frontendWorker: {
    enabled: true,
    runtime: frontendWorkerRuntime,
    healthPath: '/api/health',
    websocketPath: syncWebsocketPath,
    role: 'frontend-edge-companion',
  },
  storage: {
    themeKey: namespacedKey(appProfile.storageNamespace, 'theme'),
    localeKey: namespacedKey(appProfile.storageNamespace, 'locale'),
    tableLayoutKeyPrefix: namespacedKey(appProfile.storageNamespace, `${userStorageScope}:table-layout`),
    databaseViewDraftKeyPrefix: namespacedKey(appProfile.storageNamespace, `${userStorageScope}:view-draft`),
    pagePropertiesKeyPrefix: namespacedKey(appProfile.storageNamespace, 'page-properties'),
    selectedOrganizationKey: namespacedKey(appProfile.storageNamespace, 'selected-organization'),
    workspaceModeKeyPrefix: namespacedKey(appProfile.storageNamespace, 'workspace-mode'),
    sidebarPreferencesKeyPrefix: namespacedKey(appProfile.storageNamespace, 'sidebar'),
  },
}
