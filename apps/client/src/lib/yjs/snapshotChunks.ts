/**
 * The relay sends a marker immediately followed by one binary chunk.
 * Between pairs, normal edits and presence can still arrive. Keep the
 * pieces private until they form one complete Yjs update.
 */
export class SnapshotChunks {
  private parts: Uint8Array[] = []
  private received = 0
  private total = 0
  private next = 0

  get incomplete() {
    return this.total !== 0
  }

  get expectingBinary() {
    return this.next !== 0
  }

  mark(offset: unknown, length: unknown, total: unknown): boolean {
    if (
      this.expectingBinary ||
      offset !== this.received ||
      typeof length !== 'number' || !Number.isSafeInteger(length) ||
      length < 1 || length > 96 * 1024 ||
      typeof total !== 'number' || !Number.isSafeInteger(total) ||
      total < this.received + length ||
      (this.incomplete && total !== this.total)
    ) return false
    this.total = total
    this.next = length
    return true
  }

  append(bytes: Uint8Array): Uint8Array | null {
    if (!this.expectingBinary || bytes.length !== this.next) {
      throw new Error('Unexpected snapshot chunk')
    }
    this.next = 0
    this.parts.push(bytes)
    this.received += bytes.length
    if (this.received !== this.total) return null

    // Allocate from the bytes actually received, never an advertised length.
    const update = new Uint8Array(this.received)
    let offset = 0
    for (const part of this.parts) {
      update.set(part, offset)
      offset += part.length
    }
    this.parts = []
    this.received = 0
    this.total = 0
    return update
  }
}
