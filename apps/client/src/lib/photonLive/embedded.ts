import { LiveBodySession } from './liveBody'
import type { LiveBodyMode, LiveBodyView } from './liveBody'

/** What the page tells the native app that embeds it (apps/ios) about Live. */
export interface EmbeddedLiveReport {
  mode: LiveBodyMode
  /** A room is reachable right now. */
  connected: boolean
  /** Something typed here is not known to be durable yet. */
  dirty: boolean
  /** The version the room last saved or saw. Empty while no room carries the body. */
  recordVersion: string
  /** The names of the others in the room. */
  peers: string[]
}

export interface EmbeddedLiveOptions {
  session: LiveBodySession
  report: (report: EmbeddedLiveReport) => void
  composing: () => boolean
  debounceMs?: number
  /** How long a person who left the room is still shown: a reconnect is not a departure. */
  peerLingerMs?: number
}

const wait = (ms: number) => new Promise<void>((resolve) => { globalThis.setTimeout(resolve, ms) })

/** Whether the room has taken everything handed to it. */
function acknowledged({ mode, provider, holding }: LiveBodyView): boolean {
  return mode === 'live' && provider !== null && !holding && !provider.hasUnackedChanges
    && (provider.saveStatus === 'idle' || provider.saveStatus === 'saved')
}

/**
 * Runs a Live body in a page whose native app owns the screen: the app draws
 * the save state, keeps unsaved text on the device and is suspended without
 * the page events a browser would send, so it asks for each step by name.
 */
export class EmbeddedLiveBody {
  private readonly options: EmbeddedLiveOptions
  private dirty = false
  private pending: string | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private peers: string[] = []
  private peerTimer: ReturnType<typeof setTimeout> | null = null
  private saves = new Set<Promise<unknown>>()
  private last = ''

  constructor(options: EmbeddedLiveOptions) {
    this.options = options
  }

  start(): void {
    this.options.session.subscribe(() => this.report())
    this.options.session.start()
  }

  /** The document changed. `mine` tells an edit made here from a peer's. */
  edited(body: string, mine: boolean): void {
    this.dirty ||= mine
    this.pending = body
    // Committing during a composition would re-render the text being composed.
    if (!this.options.composing()) this.schedule()
  }

  compositionEnded(): void {
    if (this.pending !== null) this.schedule()
    this.options.session.compositionEnded()
  }

  /** Follows an ordinary save the session asked the app for. */
  track(body: string, save: Promise<boolean>): Promise<boolean> {
    const tracked = save.catch(() => false).then((saved) => {
      if (saved && this.pending === null && body === this.last) this.dirty = false
      return saved
    })
    this.saves.add(tracked)
    void tracked.then(() => {
      this.saves.delete(tracked)
      this.report()
    })
    return tracked
  }

  setPeers(names: string[]): void {
    if (this.peerTimer !== null) globalThis.clearTimeout(this.peerTimer)
    this.peerTimer = null
    const apply = () => {
      if (names.join('\n') === this.peers.join('\n')) return
      this.peers = names
      this.report()
    }
    if (names.length < this.peers.length) {
      this.peerTimer = globalThis.setTimeout(apply, this.options.peerLingerMs ?? 4_000)
    } else apply()
  }

  /** Sends what is unsaved now and waits for the answer, up to `timeoutMs`. */
  async flush(reason: 'hidden' | 'leaving', timeoutMs = 3_000): Promise<void> {
    this.commit()
    this.options.session.flush({ reason })
    const deadline = Date.now() + timeoutMs
    while (this.dirty && Date.now() < deadline) {
      const { mode } = this.options.session.getView()
      if (mode === 'conflict' || (mode !== 'live' && this.saves.size === 0)) return
      await wait(50)
      this.settle()
    }
  }

  /** Ends the session once the room or the app has the last body. */
  async close(): Promise<void> {
    await this.flush('leaving')
    if (this.timer !== null) globalThis.clearTimeout(this.timer)
    if (this.peerTimer !== null) globalThis.clearTimeout(this.peerTimer)
    this.options.session.destroy()
    await Promise.race([Promise.all(this.saves), wait(5_000)])
  }

  private schedule(): void {
    if (this.timer !== null) globalThis.clearTimeout(this.timer)
    this.timer = globalThis.setTimeout(() => this.commit(), this.options.debounceMs ?? 500)
  }

  private commit(): void {
    if (this.timer !== null) globalThis.clearTimeout(this.timer)
    this.timer = null
    const body = this.pending
    if (body === null) return
    this.pending = null
    this.last = body
    this.options.session.commit(body)
    this.report()
  }

  private settle(): void {
    if (this.pending === null && acknowledged(this.options.session.getView())) this.dirty = false
  }

  private report(): void {
    this.settle()
    const { mode, provider } = this.options.session.getView()
    const live = mode === 'live' ? provider : null
    this.options.report({
      mode,
      connected: live?.status === 'connected',
      dirty: this.dirty,
      recordVersion: live?.recordVersion ?? '',
      peers: this.peers,
    })
  }
}
