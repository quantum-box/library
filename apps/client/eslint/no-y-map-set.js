const MESSAGE =
  'Y.Map.set records a history entry even when the value is unchanged, which bloats the shared room. Use setIfChanged from src/lib/yjs/setIfChanged.ts.'

function normalizedFilename(filename) {
  return filename.replaceAll('\\', '/')
}

export function isExemptYMapFile(filename) {
  const normalized = normalizedFilename(filename)
  return (
    normalized.endsWith('/src/lib/yjs/setIfChanged.ts')
    || /\.(test|spec|stories)\.[cm]?[jt]sx?$/.test(normalized)
  )
}

function declarationIsYjsMap(symbol) {
  const name = symbol.getName()
  if (name !== 'Map' && name !== 'YMap') return false
  return (symbol.getDeclarations() ?? []).some((declaration) =>
    declaration.getSourceFile().fileName.replaceAll('\\', '/').includes('/yjs/'),
  )
}

function typeIsYMap(type, checker, seen) {
  if (!type || seen.has(type)) return false
  seen.add(type)
  if (type.isUnion?.() || type.isIntersection?.()) {
    return type.types.some((part) => typeIsYMap(part, checker, seen))
  }
  const symbol = type.getSymbol?.() ?? type.aliasSymbol
  const matched = Boolean(symbol) && declarationIsYjsMap(symbol)
  if (matched) return matched
  const apparent = checker.getApparentType(type)
  if (apparent !== type) return typeIsYMap(apparent, checker, seen)
  return false
}

export const noYMapSet = {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow Y.Map.set outside setIfChanged',
    },
    schema: [],
    messages: {
      useSetIfChanged: MESSAGE,
      needsTypes:
        'library/no-y-map-set needs TypeScript type information. Set parserOptions.projectService for this file.',
    },
  },
  create(context) {
    if (isExemptYMapFile(context.filename ?? '')) return {}
    const services = context.sourceCode?.parserServices
    if (!services?.program || !services.esTreeNodeToTSNodeMap) {
      return {
        Program(node) {
          context.report({ node, messageId: 'needsTypes' })
        },
      }
    }
    const checker = services.program.getTypeChecker()
    return {
      CallExpression(node) {
        const callee = node.callee
        if (callee.type !== 'MemberExpression' || callee.computed) return
        if (callee.property.type !== 'Identifier' || callee.property.name !== 'set') return
        const tsNode = services.esTreeNodeToTSNodeMap.get(callee.object)
        if (!tsNode) return
        const type = checker.getTypeAtLocation(tsNode)
        if (!typeIsYMap(type, checker, new Set())) return
        context.report({ node, messageId: 'useSetIfChanged' })
      },
    }
  },
}
