// Editing the body together with others. The app signs in and saves; this page
// only holds the room. It never sees the app's token: the app opens each
// session itself and hands back the server's answer.
import * as Y from 'yjs'
import { ySyncPluginKey } from 'y-prosemirror'
import {
  liveBodyEditorPort, seedUpdate, serializeBlocks, type BodyEditor,
} from '../src/components/blocknote/liveBinding'
import { EmbeddedLiveBody } from '../src/lib/photonLive/embedded'
import {
  LiveBodySession, createPhotonLiveProvider,
  type PhotonLiveFormat, type PhotonLiveProvider,
} from '../src/lib/photonLive'

export interface LiveTarget {
  org: string
  repo: string
  dataId: string
  propertyId: string
  baseUrl: string
  user: string
}

/** The largest Yjs update the sync worker takes in one frame. */
const MAX_UPDATE_BYTES = 126_976
const FRAGMENT = 'prosemirror'

type Post = (message: Record<string, unknown>) => void
type Ask = (message: Record<string, unknown>) => Promise<unknown>

/** Null when this body cannot be shared; it is then saved the ordinary way. */
export function createLive(target: LiveTarget, savedBody: string, format: PhotonLiveFormat, post: Post, ask: Ask) {
  const doc = new Y.Doc()
  try {
    const seed = seedUpdate(savedBody, format)
    if (seed.byteLength > MAX_UPDATE_BYTES) return null
    Y.applyUpdate(doc, seed)
  } catch {
    return null
  }
  const fragment = doc.getXmlFragment(FRAGMENT)
  const user = { name: target.user || 'iOS', color: '#5b5bf7' }
  const { org, repo, dataId, propertyId } = target
  const openSession: typeof fetch = async () => {
    const { status, body } = await ask({ type: 'session' }) as { status: number; body: string }
    return new Response(body, { status })
  }
  // The session saves through `live`, which is made from the session.
  const save: { live?: EmbeddedLiveBody } = {}
  const session = new LiveBodySession({
    draft: fragment,
    createProvider: () => createPhotonLiveProvider({
      target: { org, repo, dataId, propertyId },
      format,
      seedUpdate,
      fetchImpl: openSession,
      user,
      config: {
        baseUrl: target.baseUrl,
        sessionPath: '/live/session',
        websocketPath: '/live/ws',
        fragmentName: FRAGMENT,
        requestTimeoutMs: 10_000,
        checkpointDebounceMs: 500,
      },
    }),
    commitRest: (body) =>
      save.live!.track(body, ask({ type: 'commitBody', body }).then((saved) => saved === true)),
    checkpointOutlivingPage: (body, version) => ask({ type: 'checkpoint', body, version }),
  })

  /** Joins the editor, made on `fragment`, to the session and opens a room. */
  function attach(editor: BodyEditor, unsaved: string | null, changed: (body: string, mine: boolean) => void) {
    let quiet = false
    let composing = false
    let leave = () => {}
    const live = new EmbeddedLiveBody({
      session,
      report: (report) => post({ type: 'live', ...report }),
      composing: () => composing,
    })
    save.live = live
    const watchPeers = (provider: PhotonLiveProvider) => {
      leave()
      const { awareness } = provider
      const update = () => {
        const names = [...awareness.getStates()].flatMap(([id, state]) =>
          id === awareness.clientID ? [] : [(state.user as { name?: string } | undefined)?.name || '名前のない人'])
        live.setPeers([...new Set(names)].sort())
      }
      awareness.on('change', update)
      leave = () => awareness.off('change', update)
      update()
    }
    const port = liveBodyEditorPort(editor, format, {
      rebinding: (rebind, provider) => {
        quiet = true
        try {
          rebind()
        } finally {
          quiet = false
        }
        watchPeers(provider)
        // Joining is not an edit, but the app keeps the text on screen.
        changed(port.serializeFragment(provider.fragment), false)
      },
      composing: () => composing || editor.prosemirrorView?.composing === true,
    })
    session.setEditor(port)
    if (unsaved !== null) {
      const unsavedDoc = new Y.Doc()
      Y.applyUpdate(unsavedDoc, seedUpdate(unsaved, format))
      port.writeInto(fragment, unsavedDoc.getXmlFragment(FRAGMENT))
      unsavedDoc.destroy()
      live.edited(unsaved, true)
    }

    const edited = ({ transaction }: { transaction: { getMeta: (key: typeof ySyncPluginKey) => unknown } }) => {
      if (quiet) return
      const sync = transaction.getMeta(ySyncPluginKey) as { isUndoRedoOperation?: boolean } | undefined
      const mine = !sync || sync.isUndoRedoOperation === true
      const body = serializeBlocks(editor, editor.document, format)
      changed(body, mine)
      live.edited(body, mine)
    }
    const compose = () => { composing = true }
    const composed = () => {
      composing = false
      live.compositionEnded()
    }
    editor._tiptapEditor.on('update', edited)
    document.addEventListener('compositionstart', compose, true)
    document.addEventListener('compositionend', composed, true)
    live.start()
    return {
      flush: () => live.flush('hidden'),
      /** The system stops the page without telling it, so leave the room first. */
      suspend: async () => {
        await live.flush('hidden')
        window.dispatchEvent(new Event('offline'))
      },
      resume: () => { window.dispatchEvent(new Event('online')) },
      close: () => live.close(),
    }
  }

  return { fragment, user, attach }
}
