export const OPEN_CREATE_DATA_EVENT = 'library-open-create-data'
export const OPEN_COMMAND_PALETTE_EVENT = 'library-open-command-palette'
export const OPEN_CREATE_REPOSITORY_EVENT = 'library-open-create-repository'
export const DATA_TREE_CHANGED_EVENT = 'library-data-tree-changed'
export const SIDEBAR_PAGE_ORDER_CHANGED_EVENT = 'library-sidebar-page-order-changed'

export function notifyDataTreeChanged({ org, repo }: { org: string; repo: string }) {
  globalThis.window?.dispatchEvent(new CustomEvent(DATA_TREE_CHANGED_EVENT, { detail: { org, repo } }))
}

export function notifySidebarPageOrderChanged({ org, repo, order }: {
  org: string
  repo: string
  order: Record<string, string[]>
}) {
  globalThis.window?.dispatchEvent(new CustomEvent(SIDEBAR_PAGE_ORDER_CHANGED_EVENT, {
    detail: { org, repo, order },
  }))
}

export function openCreateData() {
  window.dispatchEvent(new CustomEvent(OPEN_CREATE_DATA_EVENT))
}

export function openCommandPalette() {
  window.dispatchEvent(new CustomEvent(OPEN_COMMAND_PALETTE_EVENT))
}

export function openCreateRepository(organizationId?: string) {
  window.dispatchEvent(new CustomEvent(OPEN_CREATE_REPOSITORY_EVENT, {
    detail: { organizationId },
  }))
}
