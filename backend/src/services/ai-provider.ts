/** Minimal provider-neutral contract for a bounded structured AI generation call. */
export interface StructuredAiRequest {
  systemInstruction: string
  userContent: string
  responseSchema: unknown
}

export type StructuredAiResult =
  | { status: 'ok'; value: unknown }
  | { status: 'unavailable' }

export interface StructuredAiProvider {
  generateStructured(request: StructuredAiRequest, signal: AbortSignal): Promise<StructuredAiResult>
}
