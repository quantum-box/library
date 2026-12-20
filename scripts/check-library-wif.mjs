// Read-only release check. Never request an access token or print CLI output.
import { deepStrictEqual, equal } from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

const { operatorId, audience, workloads } = JSON.parse(
  readFileSync(new URL('../.tachyon/library-wif.json', import.meta.url), 'utf8'),
)

function read(...args) {
  const output = spawnSync('tachyon', [...args, '--tenant-id', operatorId, '--json'], {
    encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'ignore'],
  })
  if (output.status !== 0) throw new Error(`Could not run tachyon ${args.join(' ')}. Check your CLI profile.`)
  try {
    const values = JSON.parse(output.stdout)
    if (Array.isArray(values)) return values
  } catch {
    // Do not echo a response that could include sensitive fields.
  }
  throw new Error(`Unexpected response to tachyon ${args.join(' ')}`)
}

const bindings = read('auth', 'wif', 'list')
const providers = read('auth', 'wif', 'provider', 'list')
for (const expected of workloads) {
  const { appId, environment, serviceAccountId, issuer, subjectPattern, claimConditions, allowedActions } = expected
  const label = `${appId} (${environment})`
  const matches = (item) => item.operatorId === operatorId && item.appId === appId && item.environment === environment
  const bound = bindings.filter(matches)
  const trusted = providers.filter(matches)
  equal(bound.length, 1, `${label} must have exactly one binding`)
  equal(trusted.length, 1, `${label} must have exactly one provider`)
  equal(bound[0].enabled, true)
  equal(bound[0].serviceAccountId, serviceAccountId)
  deepStrictEqual([...bound[0].allowedActions].sort(), allowedActions)
  equal(trusted[0].enabled, true)
  equal(trusted[0].issuer, issuer)
  equal(trusted[0].audience, audience)
  equal(trusted[0].subjectPattern, subjectPattern)
  deepStrictEqual(trusted[0].claimConditions, claimConditions)
  equal(trusted[0].replayProtectionMode, 'required')
  equal(read('org', 'service-accounts', 'api-keys', serviceAccountId).length, 0, `${label} must be keyless`)
  console.log(`${label} verified ${allowedActions.length} allowed operation${allowedActions.length === 1 ? '' : 's'}, required replay protection, no API keys`)
}
