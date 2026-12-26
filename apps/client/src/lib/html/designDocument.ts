import agent from './designAgent.js?raw'
import { fitArtifactToFrame } from './artifactDocument'
import { stampNodeIds, type StyleChanges } from './htmlSourceEdit'

export const DESIGN_CHANNEL = 'library-design'

/** What the frame reports about the selected element; `null` means mixed or not in pixels. */
export type DesignSelection = {
  id: number
  tag: string
  x: number | null
  y: number | null
  width: number
  height: number
  color: string
  background: string
  fontSize: number
  fontWeight: string
  textAlign: string
  padding: number | null
  radius: number | null
}

export type DesignCommand = 'undo' | 'redo' | 'duplicate' | 'remove' | 'save'

export type DesignMessage =
  | { kind: 'ready' }
  | { kind: 'scroll'; x: number; y: number }
  | { kind: 'select'; selection: DesignSelection | null }
  | { kind: 'styles'; id: number; styles: StyleChanges }
  | { kind: 'text'; id: number; index: number; before: string; after: string }
  | { kind: 'command'; command: DesignCommand }

const EDITABLE_STYLES = new Set([
  'translate', 'width', 'height', 'display', 'color', 'background-color',
  'font-size', 'font-weight', 'text-align', 'padding', 'border-radius',
])
/** Enough for every value the editor produces, and no `url()` or second declaration. */
const STYLE_VALUE = /^[\w\s#%.()+*/-]{1,200}$/
const COMMANDS = new Set<unknown>(['undo', 'redo', 'duplicate', 'remove', 'save'])

function isStyleChanges(value: unknown): value is StyleChanges {
  return typeof value === 'object' && value !== null && Object.entries(value).every(
    ([name, style]) => EDITABLE_STYLES.has(name)
      && (style === null || (typeof style === 'string' && STYLE_VALUE.test(style) && !/url\s*\(/i.test(style))),
  )
}

/**
 * The artifact's own scripts share the frame with the agent and can post
 * whatever it can, so a message is a request from an untrusted document: only
 * the edits this editor offers get through.
 */
export function parseDesignMessage(data: unknown): DesignMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const message = data as Record<string, unknown>
  if (message.channel !== DESIGN_CHANNEL) return null
  const valid = (() => {
    switch (message.kind) {
      case 'ready':
        return true
      case 'scroll':
        return Number.isFinite(message.x) && Number.isFinite(message.y)
      case 'select': {
        if (message.selection === null) return true
        const selection = message.selection as Partial<DesignSelection> | undefined
        const numeric = (value: unknown) => value === null || Number.isFinite(value)
        return typeof selection === 'object' && Number.isInteger(selection.id)
          && [selection.tag, selection.color, selection.background, selection.fontWeight, selection.textAlign]
            .every((value) => typeof value === 'string')
          && [selection.x, selection.y, selection.width, selection.height, selection.fontSize,
            selection.padding, selection.radius].every(numeric)
      }
      case 'styles':
        return Number.isInteger(message.id) && isStyleChanges(message.styles)
      case 'text':
        return Number.isInteger(message.id) && Number.isInteger(message.index)
          && typeof message.before === 'string' && typeof message.after === 'string'
      case 'command':
        return COMMANDS.has(message.command)
      default:
        return false
    }
  })()
  return valid ? (data as DesignMessage) : null
}

/** The artifact as the Design tab shows it: node ids on, agent in front. */
export function designDocument(source: string): string {
  return fitArtifactToFrame(stampNodeIds(source), { prelude: `<script>${agent}</script>` })
}
