import { useEffect, useMemo, useState } from 'react'
import { collator, useI18n } from '../../i18n'
import { fetchOrganizationMembers, type LibraryProperty, type LibrarySelectOption, type OrganizationMember } from '../recordsApi'

interface Directory {
  org: string
  operatorId?: string
  options: LibrarySelectOption[]
  failed?: boolean
}

function memberOptions(members: OrganizationMember[]): LibrarySelectOption[] {
  const names = members.map(({ name, email, id }) => name?.trim() || email || id)
  const duplicate = new Set<string>()
  const seen = new Set<string>()
  for (const name of names) {
    if (seen.has(name)) duplicate.add(name)
    seen.add(name)
  }
  return members.map(({ id, email }, index) => ({
    id,
    name: duplicate.has(names[index]) ? `${names[index]} (${email || id})` : names[index],
    key: [email, id].filter(Boolean).join(' '),
  }))
}

/** One directory lookup per view. Never write the resolved roster to a record,
 * a saved view, or the repository's persisted Property definitions. */
export function useMemberProperties(properties: LibraryProperty[], org: string, operatorId?: string) {
  const { locale } = useI18n()
  const enabled = properties.some(({ typ }) => typ === 'Member')
  const [directory, setDirectory] = useState<Directory>()
  useEffect(() => {
    if (!enabled || !org) return
    let sequence = 0
    const load = () => {
      const request = ++sequence
      void fetchOrganizationMembers(org, operatorId).then((members) => {
        if (request === sequence) setDirectory({ org, operatorId, options: memberOptions(members) })
      }).catch(() => {
        if (request === sequence) setDirectory({ org, operatorId, options: [], failed: true })
      })
    }
    const changeAccount = () => {
      setDirectory(undefined)
      load()
    }
    load()
    window.addEventListener('focus', load)
    window.addEventListener('library-auth-change', changeAccount)
    return () => {
      ++sequence
      window.removeEventListener('focus', load)
      window.removeEventListener('library-auth-change', changeAccount)
    }
  }, [enabled, org, operatorId])

  const current = directory?.org === org && directory.operatorId === operatorId ? directory : undefined
  const options = useMemo(() => {
    if (!current?.options.length) return []
    const compare = collator(locale).compare
    return [...current.options].sort((a, b) => compare(a.name ?? a.id, b.name ?? b.id))
  }, [current, locale])

  return useMemo(() => {
    if (!enabled) return properties
    return properties.map((property): LibraryProperty => property.typ !== 'Member' ? property : {
      ...property,
      meta: {
        ...property.meta,
        options,
        memberDirectory: !current ? 'loading' : current.failed ? 'failed' : 'ready',
      },
    })
  }, [current, enabled, options, properties])
}
