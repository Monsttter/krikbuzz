export interface PredictionReconciliationChange { opportunity: boolean; settlement: boolean }

export class PredictionReconciliationBatch {
  private timer: ReturnType<typeof setTimeout> | null = null
  private opportunity = false
  private settlement = false
  private readonly run: (change: PredictionReconciliationChange) => void
  private readonly delayMs: number

  constructor(run: (change: PredictionReconciliationChange) => void, delayMs = 120) {
    this.run = run
    this.delayMs = delayMs
  }

  add(change: PredictionReconciliationChange): void {
    this.opportunity ||= change.opportunity
    this.settlement ||= change.settlement
    if ((!this.opportunity && !this.settlement) || this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      const pending = { opportunity: this.opportunity, settlement: this.settlement }
      this.opportunity = false
      this.settlement = false
      this.run(pending)
    }, this.delayMs)
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.opportunity = false
    this.settlement = false
  }
}
