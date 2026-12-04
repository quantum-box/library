export function legacySelectOptions(json: string | undefined) {
  if (!json) return
  try {
    const config: unknown = JSON.parse(json)
    if (!config || typeof config !== 'object' || !('items' in config) || !Array.isArray(config.items)) return
    return config.items.filter((item): item is { id: string; key: string; name: string } =>
      item != null && typeof item.id === 'string' && typeof item.key === 'string' && typeof item.name === 'string',
    )
  } catch {
    return undefined
  }
}
