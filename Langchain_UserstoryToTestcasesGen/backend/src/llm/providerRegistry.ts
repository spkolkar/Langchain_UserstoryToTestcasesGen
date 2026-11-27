import { GroqClient } from './groqClient'
import { OpenAIClient } from './openAIClient'
import { ModelProfile, ProviderClient, ProviderName } from './providerTypes'

type ProviderFactories = Record<ProviderName, (model: string) => ProviderClient>

export class ProviderRegistry {
  private readonly clients = new Map<string, ProviderClient>()

  constructor(
    private readonly factories: ProviderFactories = {
      groq: model => new GroqClient(model),
      openai: model => new OpenAIClient(model)
    }
  ) {}

  get(profile: ModelProfile): ProviderClient {
    const key = `${profile.provider}:${profile.model}`
    let client = this.clients.get(key)

    if (!client) {
      client = this.factories[profile.provider](profile.model)
      this.clients.set(key, client)
    }

    return client
  }
}
