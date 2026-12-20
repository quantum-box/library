/** The desktop, web client and API roll out independently. Retry only the
 * schema-validation error returned before execution on a pre-Member API. */
export function withoutUnsupportedMember(query: string, errors: Array<{ message?: string }>) {
  if (!query.includes('... on MemberValue') || !errors.length ||
    !errors.every(({ message }) => /unknown type ["']?MemberValue\b/i.test(message ?? ''))) return
  return query.replace(/\.\.\. on MemberValue \{ member \}/g, '')
}
