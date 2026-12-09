const MESSAGE =
  'An anchor with target="_blank" does nothing in the desktop webview. Set onClick to handleExternalLinkClick from src/lib/desktop/openExternalUrl.ts.'

function attributeName(attribute) {
  return attribute.name?.type === 'JSXIdentifier' ? attribute.name.name : ''
}

function literalValue(node) {
  if (!node) return undefined
  if (node.type === 'Literal') return node.value
  if (node.type === 'JSXExpressionContainer') return literalValue(node.expression)
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked
  }
  return undefined
}

function isBlankTarget(attribute) {
  return attributeName(attribute) === 'target' && literalValue(attribute.value) === '_blank'
}

function containsIdentifier(node, name, seen = new Set()) {
  if (!node || typeof node !== 'object' || seen.has(node)) return false
  seen.add(node)
  if (node.type === 'Identifier') return node.name === name
  for (const key of Object.keys(node)) {
    if (key === 'parent') continue
    const child = node[key]
    const found = Array.isArray(child)
      ? child.some((item) => containsIdentifier(item, name, seen))
      : Boolean(child) && typeof child.type === 'string' && containsIdentifier(child, name, seen)
    if (found) return found
  }
  return false
}

function usesExternalHandler(opening) {
  const onClick = opening.attributes.find(
    (attribute) => attribute.type === 'JSXAttribute' && attributeName(attribute) === 'onClick',
  )
  if (!onClick) return false
  return containsIdentifier(onClick.value, 'handleExternalLinkClick')
}

export const externalBlankTarget = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Require handleExternalLinkClick on target="_blank" anchors',
    },
    schema: [],
    messages: {
      useHandler: MESSAGE,
    },
  },
  create(context) {
    return {
      JSXOpeningElement(node) {
        if (node.name.type !== 'JSXIdentifier' || node.name.name !== 'a') return
        const blank = node.attributes.some(
          (attribute) => attribute.type === 'JSXAttribute' && isBlankTarget(attribute),
        )
        if (blank && !usesExternalHandler(node)) {
          context.report({ node, messageId: 'useHandler' })
        }
      },
    }
  },
}
