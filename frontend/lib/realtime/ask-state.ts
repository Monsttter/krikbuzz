/** Explicit match routes stay fixed; the global route follows the simulator key. */
export function askTargetMatchKey(fixedMatchKey: string | undefined, currentSimulatorMatchKey: string | null | undefined): string | null {
  return fixedMatchKey ?? currentSimulatorMatchKey ?? null
}
