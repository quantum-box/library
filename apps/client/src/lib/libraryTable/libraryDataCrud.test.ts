import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  addLibraryData,
  checkpointLiveBodyOutlivingPage,
  deleteLibraryData,
  updateLibraryData,
} from './libraryDataCrud'
import { noteLibraryGraphqlResponse, type LibraryDataItem } from '../recordsApi'

describe('libraryDataCrud', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('creates data via GraphQL addData', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({
        data: {
          addData: {
            id: 'data-new',
            name: 'New row',
            propertyData: [],
          },
        },
      })
    ))

    await expect(
      addLibraryData(
        { org: 'acme', repo: 'docs' },
        [],
        { name: 'New row' }
      )
    ).resolves.toMatchObject({ id: 'data-new', name: 'New row' })

    expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/v1/graphql'),
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('addData'),
      })
    )
  })

  it('retries an older GraphQL schema only when it rejected MemberValue before execution', async () => {
    const transport = vi.fn()
      .mockResolvedValueOnce(Response.json({ errors: [{ message: 'Unknown type "MemberValue"' }] }))
      .mockResolvedValueOnce(Response.json({ data: { addData: { id: 'data-a', name: 'A', propertyData: [] } } }))
    vi.stubGlobal('fetch', transport)
    await expect(addLibraryData({ org: 'acme', repo: 'docs' }, [], { name: 'A' })).resolves.toMatchObject({ id: 'data-a' })
    expect(transport).toHaveBeenCalledTimes(2)
    expect(transport.mock.calls[0][1].body).toContain('... on MemberValue')
    expect(transport.mock.calls[1][1].body).not.toContain('... on MemberValue')
  })

  it('updates data via GraphQL updateData', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({
        data: {
          updateData: {
            id: 'data-1',
            name: 'Updated',
            propertyData: [{ propertyId: 'prop-1', value: { string: 'Beta' } }],
          },
        },
      })
    ))

    await expect(
      updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [{ id: 'prop-1', name: 'Title', typ: 'String' }],
        {
          id: 'data-1',
          name: 'Updated',
          propertyData: [{ propertyId: 'prop-1', value: { string: 'Beta' } }],
        }
      )
    ).resolves.toMatchObject({ name: 'Updated' })
  })

  it('passes the version guard through GraphQL and the REST Relation fallback', async () => {
    const expectedRecordVersion = '9007199254740993'
    const requests = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({
        id: 'record', name: 'Notes', recordVersion: '9007199254740994',
        items: [{ property_id: 'owner', value: { relation: { database_id: 'people', data_id: ['one'] } } }],
      }))
    vi.stubGlobal('fetch', requests)
    const updated = await updateLibraryData({ org: 'acme', repo: 'docs' },
      [{ id: 'owner', name: 'Owner', typ: 'Relation' }],
      { id: 'record', name: 'Notes', propertyData: [{ propertyId: 'owner', value: { dataIds: ['one'] } }] },
      { expectedRecordVersion })
    expect(JSON.parse(String(requests.mock.calls[0][1]?.body)).variables.input.expectedRecordVersion).toBe(expectedRecordVersion)
    expect(JSON.parse(String(requests.mock.calls[1][1]?.body))).toEqual({
      name: 'Notes', expected_record_version: expectedRecordVersion,
      property_data: [{ property_id: 'owner', value: { relation: ['one'] } }],
    })
    expect(updated.recordVersion).toBe('9007199254740994')
    expect(updated.propertyData[0].value).toEqual({ dataIds: ['one'], databaseId: 'people' })
  })

  it('never falls back to an unguarded write after a GraphQL conflict', async () => {
    const requests = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({
      errors: [{ message: 'Concurrent change', extensions: { code: 'CONFLICT' } }],
    }))
    vi.stubGlobal('fetch', requests)
    await expect(updateLibraryData({ org: 'acme', repo: 'docs' }, [],
      { id: 'r', name: 'Notes', propertyData: [], recordVersion: '4' },
    )).rejects.toMatchObject({ status: 409 })
    expect(requests).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(requests.mock.calls[0][1]?.body)).variables.input.expectedRecordVersion).toBe('4')
  })

  it('keeps numeric and computed values across creation and consecutive GraphQL saves', async () => {
    const properties = [
      { id: 'decimal', name: 'Cost', typ: 'Decimal' },
      { id: 'quantity', name: 'Amount', typ: 'Quantity' },
      { id: 'formula', name: 'Portion', typ: 'Formula' },
      { id: 'rollup', name: 'Total', typ: 'Rollup' },
      { id: 'empty', name: 'Optional', typ: 'String' },
    ]
    const stored = {
      id: 'data-1', name: 'Recipe', propertyData: [
        { propertyId: 'decimal', value: { decimal: '0.1' } },
        { propertyId: 'quantity', value: { quantity: '{"value":"1.5","unit":"kg"}' } },
        { propertyId: 'formula', value: { formula: '{"status":"ready","value":"0.1"}' } },
        { propertyId: 'rollup', value: { rollup: '{"status":"ready","value":"0.3"}' } },
        { propertyId: 'empty', value: null },
      ],
    }
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const { query, variables } = JSON.parse(String(init?.body))
      for (const [type, field] of [['DecimalValue', 'decimal'], ['QuantityValue', 'quantity'], ['FormulaValue', 'formula'], ['RollupValue', 'rollup']]) {
        expect(query).toContain(`... on ${type} { ${field} }`)
      }
      expect(variables.input.propertyData.map((entry: { propertyId: string }) => entry.propertyId))
        .not.toEqual(expect.arrayContaining(['formula', 'rollup']))
      return Response.json({ data: { [query.includes('mutation LibraryClientAddData') ? 'addData' : 'updateData']: stored } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const created = await addLibraryData({ org: 'acme', repo: 'docs' }, properties, { name: 'Recipe' })
    expect(created.propertyData.at(-1)?.value).toEqual({})
    const saved = await updateLibraryData({ org: 'acme', repo: 'docs' }, properties, created)
    expect(saved.propertyData[0].value).toEqual({ decimal: '0.1' })
    expect(saved.propertyData[1].value).toEqual({ quantity: '{"value":"1.5","unit":"kg"}' })
    await expect(updateLibraryData({ org: 'acme', repo: 'docs' }, properties, saved)).resolves.toEqual(saved)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('round-trips numeric REST saves without writing computed properties', async () => {
    const properties = [
      { id: 'decimal', name: 'Cost', typ: 'Decimal' },
      { id: 'quantity', name: 'Amount', typ: 'Quantity' },
      { id: 'formula', name: 'Portion', typ: 'Formula' },
      { id: 'rollup', name: 'Total', typ: 'Rollup' },
    ]
    const item: LibraryDataItem = { id: 'data-1', name: 'Recipe', propertyData: [
      { propertyId: 'decimal', value: { decimal: '0.100000000001' } },
      { propertyId: 'quantity', value: { quantity: { value: '1.5', unit: 'kg' } } },
      { propertyId: 'formula', value: { formula: '{"status":"null"}' } },
      { propertyId: 'rollup', value: { rollup: '{"status":"null"}' } },
    ] }
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/v1/graphql')) return new Response('missing', { status: 404 })
      const body = JSON.parse(String(init?.body))
      expect(body.property_data).toEqual([
        { property_id: 'decimal', value: { decimal: '0.100000000001' } },
        { property_id: 'quantity', value: { quantity: { value: '1.5', unit: 'kg' } } },
      ])
      return Response.json({ id: item.id, name: item.name, items: [
        ...body.property_data,
        { property_id: 'formula', value: { formula: { status: 'null' } } },
        { property_id: 'rollup', value: { rollup: { status: 'null' } } },
      ] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const saved = await updateLibraryData({ org: 'acme', repo: 'docs' }, properties, item)
    expect(saved.propertyData[1].value).toEqual({ quantity: '{"value":"1.5","unit":"kg"}' })
    await expect(updateLibraryData({ org: 'acme', repo: 'docs' }, properties, saved)).resolves.toEqual(saved)
  })

  describe('saving while the page goes away', () => {
    const properties = [{ id: 'prop-1', name: 'Body', typ: 'String' }] as const
    const updated = () => Response.json({
      data: { updateData: { id: 'data-1', name: 'Doc', propertyData: [] } },
    })
    const save = (value: string) => updateLibraryData(
      { org: 'acme', repo: 'docs' },
      [...properties],
      { id: 'data-1', name: 'Doc', propertyData: [{ propertyId: 'prop-1', value: { string: value } }] },
      { keepalive: true },
    )

    // GraphQL answered before (the page loaded through it).
    beforeEach(() => noteLibraryGraphqlResponse(200))

    it('sends the save in a request that outlives the page', async () => {
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => updated())
      vi.stubGlobal('fetch', fetchMock)
      await save('last edit')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(true)
    })

    it('sends a body too large for keepalive as an ordinary request', async () => {
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => updated())
      vi.stubGlobal('fetch', fetchMock)
      await save('x'.repeat(70 * 1024))
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBeFalsy()
    })

    it('starts with the current token instead of waiting for a refresh', async () => {
      // Two minutes left: inside the window where a refresh is due.
      localStorage.setItem('library_auth', JSON.stringify({
        accessToken: 'still-valid',
        refreshToken: 'refresh',
        expiresAt: Date.now() / 1000 + 120,
        userId: 'user-1',
        email: 'aoi@example.test',
        username: 'aoi',
      }))
      vi.stubEnv('VITE_COGNITO_CLIENT_ID', 'cognito-client-id')
      // The refresh never answers: the page may be gone before it would.
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>((url) =>
        String(url).includes('cognito-idp') ? new Promise<Response>(() => {}) : Promise.resolve(updated()))
      vi.stubGlobal('fetch', fetchMock)
      await save('last edit')
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/graphql')
      expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({ Authorization: 'Bearer still-valid' })
    })

    it('goes straight to REST while GraphQL is not known to be there, when REST can carry it', async () => {
      vi.resetModules()
      const crud = await import('./libraryDataCrud')
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
        Response.json({ id: 'data-1', name: 'Doc', items: [] }))
      vi.stubGlobal('fetch', fetchMock)
      await crud.updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [...properties],
        { id: 'data-1', name: 'Doc', propertyData: [{ propertyId: 'prop-1', value: { string: 'last edit' } }] },
        { keepalive: true },
      )
      expect(fetchMock).toHaveBeenCalledTimes(1)
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1beta/repos/acme/docs/data/data-1')
      expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(true)
    })

    it('keeps GraphQL for a value REST cannot carry while availability is unknown', async () => {
      vi.resetModules()
      const crud = await import('./libraryDataCrud')
      const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
        Response.json({ data: { updateData: { id: 'data-1', name: 'Doc', propertyData: [] } } }))
      vi.stubGlobal('fetch', fetchMock)
      await crud.updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [{ id: 'status', name: 'Status', typ: 'Select', meta: { options: [{ id: 'done', name: 'Done' }] } }],
        { id: 'data-1', name: 'Doc', propertyData: [{ propertyId: 'status', value: { optionId: 'done' } }] },
        { keepalive: true },
      )
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1/graphql')
    })

    it('sends a keepalive request the browser refuses again as an ordinary one', async () => {
      // Over the quota shared with the page's other keepalive requests.
      const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
        if (init?.keepalive) throw new TypeError('Failed to fetch')
        return updated()
      })
      vi.stubGlobal('fetch', fetchMock)
      await expect(save('last edit')).resolves.toMatchObject({ id: 'data-1' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[1]?.[1]?.keepalive).toBeFalsy()
      expect(fetchMock.mock.calls[1]?.[1]?.body).toBe(fetchMock.mock.calls[0]?.[1]?.body)
    })
  })

  it('checkpoints a Live body only on the version it last saw, outliving the page', async () => {
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () =>
      new Response('{}', { status: 409 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(checkpointLiveBodyOutlivingPage(
      { org: 'acme', repo: 'docs', dataId: 'data-1' },
      { propertyId: 'body', expectedRecordVersion: '7', format: 'markdown', body: '# Last edit' },
    )).resolves.toBeNull()
    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toContain('/v1beta/repos/acme/docs/data/data-1/live/checkpoint')
    expect(init?.method).toBe('POST')
    expect(init?.keepalive).toBe(true)
    expect(JSON.parse(String(init?.body))).toMatchObject({
      property_id: 'body',
      expected_record_version: '7',
      format: 'markdown',
      body: '# Last edit',
      operation_id: expect.any(String),
    })
  })

  it('reports the record version an accepted Live checkpoint produced', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ record_version: '8' })))
    await expect(checkpointLiveBodyOutlivingPage(
      { org: 'acme', repo: 'docs', dataId: 'data-1' },
      { propertyId: 'body', expectedRecordVersion: '7', format: 'markdown', body: '# Last edit' },
    )).resolves.toBe('8')
  })

  it('sends an unloading save straight to REST once GraphQL update is known to be absent', async () => {
    vi.resetModules()
    const crud = await import('./libraryDataCrud')
    const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async (url) =>
      String(url).endsWith('/v1/graphql')
        ? new Response('not found', { status: 404 })
        : Response.json({ id: 'data-1', name: 'Doc', recordVersion: '5', items: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const item = { id: 'data-1', name: 'Doc', propertyData: [] }
    await expect(crud.updateLibraryData({ org: 'acme', repo: 'docs' }, [], item))
      .resolves.toMatchObject({ recordVersion: '5' })
    fetchMock.mockClear()

    // The page may not live to run a fallback after a GraphQL answer.
    await crud.updateLibraryData({ org: 'acme', repo: 'docs' }, [], item, { keepalive: true })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/v1beta/repos/acme/docs/data/data-1')
    expect(fetchMock.mock.calls[0]?.[1]?.keepalive).toBe(true)
  })

  it('deletes data via GraphQL deleteData', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      Response.json({
        data: { deleteData: 'data-1' },
      })
    ))

    await expect(deleteLibraryData({ org: 'acme', repo: 'docs' }, 'data-1')).resolves.toBeUndefined()
  })

  it('does not retry an authorization failure through REST', async () => {
    const fetchMock = vi.fn(async () => new Response('forbidden', { status: 403 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      addLibraryData({ org: 'acme', repo: 'docs' }, [], { name: 'Denied' })
    ).rejects.toMatchObject({ status: 403, kind: 'http' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not retry GraphQL validation errors through REST', async () => {
    const fetchMock = vi.fn(async () => Response.json({
      data: null,
      errors: [{ message: 'property value input does not match Property' }],
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [{ id: 'prop-1', name: 'Status', typ: 'String' }],
        {
          id: 'data-1',
          name: 'Invalid',
          propertyData: [{ propertyId: 'prop-1', value: { string: 'todo' } }],
        }
      )
    ).rejects.toMatchObject({ kind: 'graphql' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('falls back to REST only when the GraphQL endpoint is absent', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).endsWith('/v1/graphql')) {
        return new Response('not found', { status: 404 })
      }
      return Response.json({ id: 'data-rest', name: 'REST row', items: [] })
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      addLibraryData({ org: 'acme', repo: 'docs' }, [], { name: 'REST row' })
    ).resolves.toMatchObject({ id: 'data-rest', name: 'REST row' })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('/v1beta/repos/acme/docs/data')
  })

  it('does not retry create after an ambiguous transport failure', async () => {
    const fetchMock = vi.fn(async () => {
      throw new TypeError('connection reset')
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      addLibraryData({ org: 'acme', repo: 'docs' }, [], { name: 'Maybe created' })
    ).rejects.toMatchObject({ kind: 'transport' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('can retry an idempotent update after a transport failure', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('connection refused'))
      .mockResolvedValueOnce(Response.json({
        id: 'data-1',
        name: 'Updated over REST',
        items: [{ property_id: 'prop-1', key: 'Body', value: { string: 'Beta' } }],
      }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [{ id: 'prop-1', name: 'Body', typ: 'String' }],
        {
          id: 'data-1',
          name: 'Updated over REST',
          propertyData: [{ propertyId: 'prop-1', value: { string: 'Beta' } }],
        }
      )
    ).resolves.toMatchObject({
      id: 'data-1',
      propertyData: [{ propertyId: 'prop-1', value: { string: 'Beta' } }],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('surfaces an explicit error when REST cannot preserve a typed Property', async () => {
    const fetchMock = vi.fn(async () => new Response('not found', { status: 404 }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(
      updateLibraryData(
        { org: 'acme', repo: 'docs' },
        [{
          id: 'status',
          name: 'Status',
          typ: 'Select',
          meta: { options: [{ id: 'done', name: 'Done' }] },
        }],
        {
          id: 'data-1',
          name: 'Done item',
          propertyData: [{ propertyId: 'status', value: { optionId: 'done' } }],
        }
      )
    ).rejects.toMatchObject({ status: 422, kind: 'mapping' })
    // The only network call was GraphQL. No lossy REST mutation was sent.
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('omits unknown Properties from update patches instead of clearing them', async () => {
    const fetchMock = vi.fn(async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      void input
      void init
      return Response.json({
        data: {
          updateData: {
            id: 'data-1',
            name: 'Updated',
            propertyData: [{ propertyId: 'known', value: { string: 'new' } }],
          },
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    await updateLibraryData(
      { org: 'acme', repo: 'docs' },
      [{ id: 'known', name: 'Body', typ: 'String' }],
      {
        id: 'data-1',
        name: 'Updated',
        propertyData: [
          { propertyId: 'known', value: { string: 'new' } },
          { propertyId: 'future', value: { string: 'keep on server' } },
        ],
      }
    )

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      variables: { input: { propertyData: Array<{ propertyId: string }> } }
    }
    expect(request.variables.input.propertyData).toEqual([
      { propertyId: 'known', value: { string: 'new' } },
    ])
  })

  /**
   * A row that came out of a listing holds a preview of its body, not the
   * body. Sending it would save the preview over the document, so editing
   * any other cell on that row would truncate it.
   */
  it('omits a listing preview from update patches instead of saving it', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({
        data: {
          updateData: {
            id: 'data-1',
            name: 'Updated',
            propertyData: [],
          },
        },
      })
    )
    vi.stubGlobal('fetch', fetchMock)

    await updateLibraryData(
      { org: 'acme', repo: 'docs' },
      [
        { id: 'status', name: 'Status', typ: 'String' },
        { id: 'body', name: 'Content', typ: 'RichText' },
      ],
      {
        id: 'data-1',
        name: 'Updated',
        propertyData: [
          { propertyId: 'status', value: { string: 'done' } },
          {
            propertyId: 'body',
            value: { preview: { text: 'The opening line', truncated: true } },
          },
        ],
      }
    )

    const request = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      variables: { input: { propertyData: Array<{ propertyId: string }> } }
    }
    expect(request.variables.input.propertyData).toEqual([
      { propertyId: 'status', value: { string: 'done' } },
    ])
  })
})
