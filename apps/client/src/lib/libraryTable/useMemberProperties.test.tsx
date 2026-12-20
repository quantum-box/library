import { act, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fetchOrganizationMembers, type OrganizationMember } from '../recordsApi'
import { I18nProvider, useI18n } from '../../i18n'
import { useMemberProperties } from './useMemberProperties'

vi.mock('../recordsApi', () => ({ fetchOrganizationMembers: vi.fn() }))
const fetchMembers = vi.mocked(fetchOrganizationMembers)
const properties = [
  { id: 'p1', name: 'Reviewer', typ: 'Member' },
  { id: 'p2', name: 'Lead', typ: 'Member' },
  { id: 'p3', name: 'Title', typ: 'String' },
]
const ada = { id: 'us_ada', name: 'Ada', email: 'ada@example.test', role: 'GENERAL' }
const sam = { id: 'us_sam', name: 'Sam', email: 'sam@example.test', role: 'GENERAL' }

describe('organization member fields', () => {
  beforeEach(() => { fetchMembers.mockReset() })

  it('does not query the directory for other field types', () => {
    const plain = properties.slice(-1)
    const { result } = renderHook(() => useMemberProperties(plain, 'acme'))
    expect(result.current).toBe(plain)
    expect(fetchMembers).not.toHaveBeenCalled()
  })

  it('resorts the same directory when the reader switches languages', async () => {
    fetchMembers.mockResolvedValue([{ ...ada, name: '一郎' }, { ...sam, name: '阿部' }])
    const { result } = renderHook(() => ({
      i18n: useI18n(),
      fields: useMemberProperties(properties, 'acme'),
    }), { wrapper: ({ children }) => <I18nProvider initial="en">{children}</I18nProvider> })
    const names = () => result.current.fields[0].meta?.options?.map(({ name }) => name)
    await waitFor(() => expect(names()).toEqual(['一郎', '阿部']))
    act(() => result.current.i18n.setLocale('ja'))
    expect(names()).toEqual(['阿部', '一郎'])
    expect(fetchMembers).toHaveBeenCalledTimes(1)
    act(() => result.current.i18n.resetLocale())
  })

  it('ignores a late response from another organization and refreshes the roster on focus', async () => {
    let finish!: (value: OrganizationMember[]) => void
    fetchMembers.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce([sam])
      .mockResolvedValueOnce([])
    const { result, rerender } = renderHook(
      ({ org }) => useMemberProperties(properties, org, 'tn_' + org),
      { initialProps: { org: 'first' } },
    )
    rerender({ org: 'second' })
    await waitFor(() => expect(result.current[0].meta?.options?.[0].name).toBe('Sam'))
    await act(async () => finish([ada]))
    expect(result.current[1].meta?.options?.[0].id).toBe('us_sam')
    expect(result.current[2]).toBe(properties[2])
    expect(properties[0]).not.toHaveProperty('meta')
    expect(fetchMembers).toHaveBeenCalledTimes(2)
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(result.current[0].meta?.options).toEqual([]))
  })

  it('hides the previous account’s directory while the new account is being checked', async () => {
    let finish!: (value: OrganizationMember[]) => void
    fetchMembers.mockResolvedValueOnce([ada]).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    const { result } = renderHook(() => useMemberProperties(properties, 'acme', 'tn_acme'))
    await waitFor(() => expect(result.current[0].meta?.options?.[0].name).toBe('Ada'))
    act(() => { window.dispatchEvent(new Event('library-auth-change')) })
    expect(result.current[0].meta).toMatchObject({ memberDirectory: 'loading', options: [] })
    await act(async () => finish([sam]))
    expect(result.current[0].meta?.options?.[0].name).toBe('Sam')
  })

  it('disambiguates names, then fails closed when access is lost', async () => {
    fetchMembers.mockResolvedValueOnce([ada, { ...sam, name: 'Ada' }]).mockRejectedValueOnce(new Error('Forbidden'))
    const { result } = renderHook(() => useMemberProperties(properties, 'acme', 'tn_acme'))
    await waitFor(() => expect(result.current[0].meta?.options?.map((option) => option.name))
      .toEqual(['Ada (ada@example.test)', 'Ada (sam@example.test)']))
    await act(async () => { window.dispatchEvent(new Event('focus')) })
    await waitFor(() => expect(result.current[0].meta).toMatchObject({ memberDirectory: 'failed', options: [] }))
  })
})
