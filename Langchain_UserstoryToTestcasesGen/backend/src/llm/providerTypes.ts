export type ProviderName = 'groq' | 'openai'

export interface ModelProfile {
  provider: ProviderName
  model: string
}

export interface ProviderResponse {
  content: string
  model?: string
  promptTokens: number
  completionTokens: number
}

export interface ProviderClient {
  generateTests(systemPrompt: string, userPrompt: string, timeoutMs: number): Promise<ProviderResponse>
}
