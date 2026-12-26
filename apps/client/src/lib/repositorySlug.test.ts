import { describe, expect, it } from 'vitest'
import { isLibraryIdentifier, normalizeRepositorySlug } from './repositorySlug'

describe('repository slugs', () => {
  it('makes a slug from a name', () => {
    expect(normalizeRepositorySlug('  Research Library! ')).toBe('research-library')
  })

  it.each(['abc', 'team-issues', 'in_review', 'A1b', 'a'.repeat(40)])('accepts %s', (value) => {
    expect(isLibraryIdentifier(value)).toBe(true)
  })

  it.each(['', 'ab', '-abc', 'abc_', 'a--b', 'a__b', '課題管理', 'a b c', 'a'.repeat(41)])('rejects "%s"', (value) => {
    expect(isLibraryIdentifier(value)).toBe(false)
  })
})
