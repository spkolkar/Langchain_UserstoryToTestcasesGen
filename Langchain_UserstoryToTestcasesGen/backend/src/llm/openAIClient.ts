import { AIMessage } from '@langchain/core/messages'
import { ChatOpenAI } from '@langchain/openai'
import { ProviderResponse } from './providerTypes'

export class OpenAIClient {
  private readonly model: ChatOpenAI
  private readonly modelName: string

  constructor(modelName: string) {
    this.modelName = modelName
    this.model = new ChatOpenAI({
      apiKey: process.env.OPENAI_API_KEY,
      model: this.modelName,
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
      throw new Error('No content received from OpenAI')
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

function parsePositiveNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}
