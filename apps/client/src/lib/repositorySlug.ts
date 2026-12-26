export function normalizeRepositorySlug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** The API's `Identifier` rule, which repository slugs and option keys share. */
export function isLibraryIdentifier(value: string) {
  return /^[a-zA-Z0-9](?:[a-zA-Z0-9_-]{1,38})[a-zA-Z0-9]$/.test(value) && !/--|__/.test(value)
}
