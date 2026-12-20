import { describe, expect, it } from 'vitest'
import { libraryPageTarget } from './childPageLink'

const web = 'https://planetlibrary.txcloud.app/acme/docs/data/data-1'
const desktop = 'tauri://localhost/acme/docs/data/data-1'

describe('libraryPageTarget', () => {
  it('reads a record path in any repository', () => {
    expect(libraryPageTarget('/bernard-square/knowledge/data/data_01', web))
      .toEqual({ org: 'bernard-square', repo: 'knowledge', dataId: 'data_01' })
    expect(libraryPageTarget('/acme/my%20docs/data/data_01/', web))
      .toEqual({ org: 'acme', repo: 'my docs', dataId: 'data_01' })
  })

  it('reads the web address of a record, also from the desktop shell', () => {
    const href = 'https://planetlibrary.txcloud.app/bernard-square/knowledge/data/data_01'
    expect(libraryPageTarget(href, web)).toEqual({ org: 'bernard-square', repo: 'knowledge', dataId: 'data_01' })
    expect(libraryPageTarget(href, desktop)).toEqual({ org: 'bernard-square', repo: 'knowledge', dataId: 'data_01' })
  })

  it('leaves other hosts, credentials and non-record paths alone', () => {
    expect(libraryPageTarget('https://example.com/acme/docs/data/data_01', web)).toBeUndefined()
    expect(libraryPageTarget('//example.com/acme/docs/data/data_01', web)).toBeUndefined()
    expect(libraryPageTarget('https://user:pw@planetlibrary.txcloud.app/acme/docs/data/data_01', web)).toBeUndefined()
    expect(libraryPageTarget('/acme/docs/settings', web)).toBeUndefined()
    expect(libraryPageTarget('/public/acme/docs/data_01', web)).toBeUndefined()
    expect(libraryPageTarget('mailto:a@example.com', web)).toBeUndefined()
    expect(libraryPageTarget(undefined, web)).toBeUndefined()
  })
})
