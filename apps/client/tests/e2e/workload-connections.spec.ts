import { expect, test } from './test-fixtures'

test('connects a GitHub repository without an API key and removes it', async ({ page }, testInfo) => {
  let connections: Record<string, unknown>[] = []
  await page.route('**/v1/graphql', async (route) => {
    const { query = '', variables } = route.request().postDataJSON() as {
      query?: string
      variables?: { input?: Record<string, unknown> }
    }
    if (query.includes('ClientCreateWorkloadConnection')) {
      expect(variables?.input).toEqual({
        organizationUsername: 'quantum-box',
        role: 'WRITER',
        trust: { github: { repository: 'acme/website', branch: 'main' } },
      })
      const created = {
        id: 'library-wif-writer-0123456789abcdef0123456789abcdef',
        tenantId: 'tn_01j702qf86pc2j35s0kv0gv3gy',
        environment: 'library',
        role: 'WRITER',
        enabled: true,
        issuer: 'https://token.actions.githubusercontent.com',
        audience: 'tachyon-api/workload-identity',
        subject: 'repo:*',
        githubRepository: 'acme/website',
        githubBranch: 'main',
        createdAt: '2026-12-26T00:00:00Z',
      }
      connections = [created]
      await route.fulfill({ json: { data: { createWorkloadConnection: created } } })
    } else if (query.includes('ClientRemoveWorkloadConnection')) {
      connections = []
      await route.fulfill({ json: { data: { removeWorkloadConnection: true } } })
    } else if (query.includes('ClientWorkloadConnections')) {
      await route.fulfill({ json: { data: { workloadConnections: connections } } })
    } else if (query.includes('ClientApiKeys')) {
      await route.fulfill({ json: { data: { apiKeys: [] } } })
    } else {
      await route.continue()
    }
  })

  await page.goto('/quantum-box/issues/api')
  await expect(page.getByText('No keyless connections yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Add a keyless connection' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('GitHub repository').fill('acme/website')
  await dialog.getByLabel('Access').click()
  await page.getByRole('option', { name: 'Writer' }).click()
  await page.screenshot({ path: testInfo.outputPath('create.png') })
  await dialog.getByRole('button', { name: 'Create' }).click()

  await expect(dialog.getByText('id-token: write')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('setup.png') })
  await dialog.getByRole('button', { name: 'Done' }).click()

  const list = page.getByTestId('workload-connection-list')
  await expect(list.getByText('acme/website')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('list.png') })
  await list.getByRole('button', { name: 'Remove acme/website' }).click()
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(page.getByText('Removed acme/website.')).toBeVisible()
  await expect(list).toHaveCount(0)
})

test('connects a Cloudflare Worker from the claims of its token', async ({ page }, testInfo) => {
  const issuer = 'https://oidc.cloudflare.com/accounts/0123456789abcdef0123456789abcdef'
  let connections: Record<string, unknown>[] = []
  await page.route('**/v1/graphql', async (route) => {
    const { query = '', variables } = route.request().postDataJSON() as {
      query?: string
      variables?: { input?: Record<string, unknown> }
    }
    if (query.includes('ClientCreateWorkloadConnection')) {
      expect(variables?.input).toEqual({
        organizationUsername: 'quantum-box',
        role: 'READER',
        trust: { cloudflareWorker: { accountId: issuer, workerId: 'worker:fedcba98' } },
      })
      const created = {
        id: 'library-wif-reader-0123456789abcdef0123456789abcdef',
        tenantId: 'tn_01j702qf86pc2j35s0kv0gv3gy',
        environment: 'library',
        role: 'READER',
        enabled: true,
        issuer,
        audience: 'tachyon-api/workload-identity',
        subject: 'worker:fedcba98',
        githubRepository: null,
        githubBranch: null,
        createdAt: '2026-12-27T00:00:00Z',
      }
      connections = [created]
      await route.fulfill({ json: { data: { createWorkloadConnection: created } } })
    } else if (query.includes('ClientWorkloadConnections')) {
      await route.fulfill({ json: { data: { workloadConnections: connections } } })
    } else if (query.includes('ClientApiKeys')) {
      await route.fulfill({ json: { data: { apiKeys: [] } } })
    } else {
      await route.continue()
    }
  })

  await page.goto('/quantum-box/issues/api')
  await page.getByRole('button', { name: 'Add a keyless connection' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Connects from').click()
  await page.getByRole('option', { name: 'Cloudflare Worker' }).click()
  await page.screenshot({ path: testInfo.outputPath('worker-create.png') })
  await dialog.getByText('How to find these IDs').click()
  await expect(dialog.getByText('return Response.json({ iss, sub })')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('worker-ids.png') })
  await dialog.getByLabel('Cloudflare account ID').fill(issuer)
  await dialog.getByLabel('Worker ID').fill('worker:fedcba98')
  await dialog.getByRole('button', { name: 'Create' }).click()

  await expect(dialog.getByText('async function libraryFetch')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('worker-setup.png') })
  // Taller than the window, so its end has to be reachable.
  await dialog.getByRole('button', { name: 'Done' }).click()
  const list = page.getByTestId('workload-connection-list')
  await expect(list.getByText('worker:fedcba98')).toBeVisible()
  await expect(list.getByText('Cloudflare Worker')).toBeVisible()
})
