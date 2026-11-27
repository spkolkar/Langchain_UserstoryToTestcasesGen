import { ModelProfile, ProviderName } from './providerTypes'

export type TaskName = 'test-case-generation'

type Environment = NodeJS.ProcessEnv

export class TaskPolicyResolver {
  private testCaseProfiles?: ModelProfile[]

  constructor(private readonly environment: Environment = process.env) {}

  resolve(task: string): ModelProfile[] {
    if (task !== 'test-case-generation') {
      throw new Error(`Unsupported model task: ${task}`)
    }
    if (!this.testCaseProfiles) {
      this.testCaseProfiles = this.loadTestCaseProfiles()
    }
    return this.testCaseProfiles.map(profile => ({ ...profile }))
  }

  private loadTestCaseProfiles(): ModelProfile[] {
    const primaryProvider = parseProvider(
      this.environment.LLM_TEST_CASE_PRIMARY_PROVIDER ?? 'groq',
      'primary'
    )
    const primaryModel = nonEmpty(
      this.environment.LLM_TEST_CASE_PRIMARY_MODEL
        ?? (primaryProvider === 'groq'
          ? this.environment.groq_MODEL ?? 'llama3-8b-8192'
          : undefined)
    )

    if (!primaryModel) {
      throw new Error(`Primary model is not configured for provider: ${primaryProvider}`)
    }
    if (!hasCredential(primaryProvider, this.environment)) {
      throw new Error(`Primary provider credential is not configured: ${primaryProvider}`)
    }

    const profiles: ModelProfile[] = [{ provider: primaryProvider, model: primaryModel }]
    const fallbackProviderValue = this.environment.LLM_TEST_CASE_FALLBACK_PROVIDER ?? 'openai'
    const fallbackModel = nonEmpty(this.environment.LLM_TEST_CASE_FALLBACK_MODEL)

    if (fallbackModel) {
      const fallbackProvider = parseProvider(fallbackProviderValue, 'fallback')
      const duplicatesPrimary = fallbackProvider === primaryProvider
        && fallbackModel === primaryModel
      if (!duplicatesPrimary && hasCredential(fallbackProvider, this.environment)) {
        profiles.push({ provider: fallbackProvider, model: fallbackModel })
      }
    } else if (this.environment.LLM_TEST_CASE_FALLBACK_PROVIDER) {
      parseProvider(fallbackProviderValue, 'fallback')
    }

    return profiles
  }
}

function parseProvider(value: string, profile: string): ProviderName {
  if (value === 'groq' || value === 'openai') {
    return value
  }
  throw new Error(`Unsupported ${profile} provider: ${value}`)
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

function hasCredential(provider: ProviderName, environment: Environment): boolean {
  return provider === 'groq'
    ? Boolean(nonEmpty(environment.groq_API_KEY))
    : Boolean(nonEmpty(environment.OPENAI_API_KEY))
}
