import { AIMessage } from '@langchain/core/messages'
import { ChatGroq } from '@langchain/groq'
import { ProviderResponse } from './providerTypes'

export class GroqClient {
  private readonly model: ChatGroq
  private readonly modelName: string

  constructor(
    modelName = process.env.LLM_TEST_CASE_PRIMARY_MODEL
      || process.env.groq_MODEL
      || 'llama3-8b-8192'
  ) {
    this.modelName = modelName
    this.model = new ChatGroq({
      apiKey: process.env.groq_API_KEY,
      baseUrl: normalizeGroqBaseUrl(process.env.groq_API_BASE),
      model: modelName,
      temperature: 0.2,
      timeout: parsePositiveNumber(process.env.LLM_MODEL_TIMEOUT_MS, 60_000),
      maxRetries: 0
    })
  }

  async generateTests(
    systemPrompt: string,
    userPrompt: string,
    timeoutMs: number
  ): Promise<ProviderResponse> {
    const response = await this.model.invoke([
      ['system', systemPrompt],
      ['human', userPrompt]
    ], {
      signal: AbortSignal.timeout(timeoutMs)
    }) as AIMessage

    const content = typeof response.content === 'string'
      ? response.content
      : JSON.stringify(response.content)

    if (!content) {
      throw new Error('No content received from Groq')
    }

    const metadata = response.response_metadata as Record<string, unknown>
    const model = typeof metadata?.model_name === 'string'
      ? metadata.model_name
      : typeof metadata?.model === 'string'
        ? metadata.model
        : this.modelName

    return {
      content,
      model,
      promptTokens: response.usage_metadata?.input_tokens ?? 0,
      completionTokens: response.usage_metadata?.output_tokens ?? 0
    }
  }
}

export function normalizeGroqBaseUrl(baseUrl: string | undefined): string {
  const configuredBaseUrl = (baseUrl || 'https://api.groq.com/openai/v1').replace(/\/+$/, '')
  return configuredBaseUrl.replace(/\/openai\/v1$/i, '')
}

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}
