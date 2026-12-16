import { beforeEach, describe, expect, it, vi } from 'vitest'

const pglite = vi.hoisted(() => ({ create: vi.fn() }))

vi.mock('@electric-sql/pglite', () => ({ PGlite: { create: pglite.create } }))

function fakeDb() {
  return {
    exec: vi.fn(async () => undefined),
    query: vi.fn(async () => ({ rows: [] })),
    close: vi.fn(async () => undefined),
  }
}

describe('workflowDb', () => {
  beforeEach(() => {
    vi.resetModules()
    pglite.create.mockReset()
    pglite.create.mockImplementation(async () => fakeDb())
  })

  it('does not open PGlite when the module is only imported', async () => {
    await import('./workflowDb')

    expect(pglite.create).not.toHaveBeenCalled()
  })

  it('opens PGlite once for concurrent and later calls', async () => {
    const { getWorkflowCanvas } = await import('./workflowDb')

    await Promise.all([getWorkflowCanvas('a'), getWorkflowCanvas('b')])
    await getWorkflowCanvas('c')

    expect(pglite.create).toHaveBeenCalledTimes(1)
  })

  it('retries on the next call after opening fails', async () => {
    pglite.create.mockRejectedValueOnce(new Error('wasm fetch failed'))
    const { getWorkflowCanvas } = await import('./workflowDb')

    await expect(getWorkflowCanvas('a')).rejects.toThrow('wasm fetch failed')
    await expect(getWorkflowCanvas('a')).resolves.toBeNull()

    expect(pglite.create).toHaveBeenCalledTimes(2)
  })

  it('closes the database and retries when the schema setup fails', async () => {
    const broken = fakeDb()
    broken.exec.mockRejectedValueOnce(new Error('schema failed'))
    pglite.create.mockResolvedValueOnce(broken)
    const { getWorkflowCanvas } = await import('./workflowDb')

    await expect(getWorkflowCanvas('a')).rejects.toThrow('schema failed')
    expect(broken.close).toHaveBeenCalledTimes(1)
    await expect(getWorkflowCanvas('a')).resolves.toBeNull()

    expect(pglite.create).toHaveBeenCalledTimes(2)
  })
})
