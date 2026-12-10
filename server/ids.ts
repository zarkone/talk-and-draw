import fs from 'node:fs'
import path from 'node:path'

/**
 * Two-way map between tldraw ids ("shape:Xk3...") and short ids ("s12").
 *
 * Short ids are never reused and never evicted: Claude's conversation history
 * refers to them, so "s12" must mean the same shape for the life of the board,
 * even after the shape is deleted.
 */
export class IdMap {
  private toShort = new Map<string, string>()
  private toLong = new Map<string, string>()
  private next = 1
  private file: string
  private saveTimer: NodeJS.Timeout | undefined

  constructor(file: string) {
    this.file = file
    if (fs.existsSync(file)) {
      const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { next: number; map: [string, string][] }
      this.next = data.next
      for (const [long, short] of data.map) this.set(long, short)
    }
  }

  private set(long: string, short: string) {
    this.toShort.set(long, short)
    this.toLong.set(short, long)
  }

  short(long: string): string {
    let s = this.toShort.get(long)
    if (!s) {
      s = `s${this.next++}`
      this.set(long, s)
      this.scheduleSave()
    }
    return s
  }

  /** Resolve a short id. Returns undefined if unknown. */
  long(short: string): string | undefined {
    return this.toLong.get(short)
  }

  private scheduleSave() {
    clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => {
      fs.mkdirSync(path.dirname(this.file), { recursive: true })
      fs.writeFileSync(this.file, JSON.stringify({ next: this.next, map: [...this.toShort] }))
    }, 200)
  }
}
