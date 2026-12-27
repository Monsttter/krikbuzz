export class NonOverlappingTick {
  private busy = false

  get isRunning(): boolean { return this.busy }

  async run(task: () => Promise<void>): Promise<boolean> {
    if (this.busy) return false
    this.busy = true
    try { await task(); return true }
    finally { this.busy = false }
  }
}
