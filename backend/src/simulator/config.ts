export interface SimulatorConfig {
  enabled: boolean
  deliveryIntervalMs: number
  inningsBreakMs: number
  matchBreakMs: number
  maxConsecutiveIllegal: number
}

function readBounded(value: string | undefined, fallback: number, name: string, min: number, max: number): number {
  if (value === undefined || value === '') return fallback
  if (!/^\d+$/.test(value)) throw new Error(`${name} must be an integer`)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be between ${min} and ${max}`)
  return parsed
}

export function loadSimulatorConfig(env: NodeJS.ProcessEnv = process.env): SimulatorConfig {
  return {
    enabled: env.SIMULATOR_ENABLED?.toLowerCase() === 'true',
    deliveryIntervalMs: readBounded(env.SIMULATOR_DELIVERY_INTERVAL_MS, 2_000, 'SIMULATOR_DELIVERY_INTERVAL_MS', 250, 60_000),
    inningsBreakMs: readBounded(env.SIMULATOR_INNINGS_BREAK_MS, 3_000, 'SIMULATOR_INNINGS_BREAK_MS', 0, 60_000),
    matchBreakMs: readBounded(env.SIMULATOR_MATCH_BREAK_MS, 5_000, 'SIMULATOR_MATCH_BREAK_MS', 0, 60_000),
    maxConsecutiveIllegal: readBounded(env.SIMULATOR_MAX_CONSECUTIVE_ILLEGAL, 4, 'SIMULATOR_MAX_CONSECUTIVE_ILLEGAL', 1, 20),
  }
}
