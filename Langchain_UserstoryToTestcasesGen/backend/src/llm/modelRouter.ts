import { GeneratedCasesSchema, TestCase } from '../schemas'
import { ModelRoutingError, normalizeProviderError, outputFailure } from './modelErrors'
import { ProviderRegistry } from './providerRegistry'
import { ModelProfile, ProviderClient } from './providerTypes'
import { TaskName, TaskPolicyResolver } from './taskPolicyResolver'

export interface ModelResult {
  cases: TestCase[]
  provider: ModelProfile['provider']
  model: string
  promptTokens: number
  completionTokens: number
}

interface ModelProviderRegistry {
  get(profile: ModelProfile): ProviderClient
}

export interface ModelRouterOptions {
  environment?: NodeJS.ProcessEnv
  sleep?: (delayMs: number) => Promise<void>
}

interface ResilienceSettings {
  requestTimeoutMs: number
  maxAttempts: number
  retryMaxDelayMs: number
}

const MAX_TOTAL_ATTEMPTS = 3
const MAX_SAME_PROVIDER_RETRIES = 1

export class ModelRouter {
  private readonly environment: NodeJS.ProcessEnv
  private readonly sleep: (delayMs: number) => Promise<void>
  private settings?: ResilienceSettings

  constructor(
    private readonly policies = new TaskPolicyResolver(),
    private readonly providers: ModelProviderRegistry = new ProviderRegistry(),
    options: ModelRouterOptions = {}
  ) {
    this.environment = options.environment ?? process.env
    this.sleep = options.sleep ?? delay
  }

  async invoke(
    task: TaskName,
    systemPrompt: string,
    userPrompt: string
  ): Promise<ModelResult> {
    const requestStartedAt = Date.now()
    const profiles = this.policies.resolve(task)
    const settings = this.initializeProfiles(profiles)
    let attempts = 0
    let lastFailure: ModelRoutingError | undefined
    let fallbackReason: string | undefined
    const sameProviderRetries = new Map<ModelProfile['provider'], number>()

    for (const [profileIndex, profile] of profiles.entries()) {
      while (attempts < settings.maxAttempts) {
        attempts += 1
        const attemptStartedAt = Date.now()

        try {
          const response = await this.providers
            .get(profile)
            .generateTests(systemPrompt, userPrompt, settings.requestTimeoutMs)
          const cases = parseCases(response.content, profile, attempts)

          const result = {
            cases,
            provider: profile.provider,
            model: response.model ?? profile.model,
            promptTokens: normalizeTokenCount(response.promptTokens),
            completionTokens: normalizeTokenCount(response.completionTokens)
          }
          logOutcome(
            'success',
            profile,
            'none',
            attempts,
            Date.now() - requestStartedAt,
            fallbackReason
          )
          return result
        } catch (error) {
          const failure = error instanceof ModelRoutingError
            ? error
            : normalizeProviderError(error, profile, attempts)
          lastFailure = failure
          logFailure(failure, Date.now() - attemptStartedAt)

          if (failure.category === 'output') {
            break
          }
          if (!failure.retryable) {
            logOutcome(
              'failure',
              profile,
              failure.category,
              attempts,
              Date.now() - requestStartedAt,
              fallbackReason
            )
            throw failure
          }

          const providerRetries = sameProviderRetries.get(profile.provider) ?? 0
          const retryDelayMs = getRetryDelay(failure, providerRetries, settings)
          const retryAllowed = providerRetries < MAX_SAME_PROVIDER_RETRIES
            && attempts < settings.maxAttempts
            && retryDelayMs <= Math.min(settings.retryMaxDelayMs, settings.requestTimeoutMs)

          if (!retryAllowed) {
            break
          }

          sameProviderRetries.set(profile.provider, providerRetries + 1)
          await this.sleep(retryDelayMs)
        }
      }

      if (profileIndex < profiles.length - 1 && attempts < settings.maxAttempts && lastFailure) {
        fallbackReason = lastFailure.category
      }

      if (attempts >= settings.maxAttempts) {
        break
      }
    }

    if (lastFailure) {
      logOutcome(
        'failure',
        { provider: lastFailure.provider, model: lastFailure.model },
        lastFailure.category,
        attempts,
        Date.now() - requestStartedAt,
        fallbackReason
      )
      throw lastFailure
    }

    const finalProfile = profiles[profiles.length - 1]
    throw new ModelRoutingError(
      finalProfile.provider,
      finalProfile.model,
      'unknown',
      false,
      undefined,
      attempts
    )
  }

  initialize(task: TaskName = 'test-case-generation'): void {
    this.initializeProfiles(this.policies.resolve(task))
  }

  private initializeProfiles(profiles: ModelProfile[]): ResilienceSettings {
    if (this.settings) {
      return this.settings
    }

    const settings = loadSettings(this.environment)
    for (const profile of profiles) {
      this.providers.get(profile)
    }
    this.settings = settings
    return settings
  }
}

function parseCases(content: string, profile: ModelProfile, attempts: number): TestCase[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(content)
  } catch (error) {
    throw outputFailure(profile, attempts, error)
  }

  const validation = GeneratedCasesSchema.safeParse(parsed)
  if (!validation.success) {
    throw outputFailure(profile, attempts, new Error('Generated cases failed schema validation'))
  }
  return validation.data.cases
}

function loadSettings(environment: NodeJS.ProcessEnv): ResilienceSettings {
  return {
    requestTimeoutMs: readIntegerSetting(environment, 'LLM_MODEL_TIMEOUT_MS', 60_000, 1, 60_000),
    maxAttempts: readIntegerSetting(environment, 'LLM_MODEL_MAX_ATTEMPTS', 3, 1, MAX_TOTAL_ATTEMPTS),
    retryMaxDelayMs: readIntegerSetting(environment, 'LLM_RETRY_MAX_DELAY_MS', 2_000, 0, 2_000)
  }
}

function readIntegerSetting(
  environment: NodeJS.ProcessEnv,
  name: string,
  defaultValue: number,
  minimum: number,
  maximum: number
): number {
  const value = environment[name]
  if (value === undefined || value.trim() === '') {
    return defaultValue
  }

  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Invalid ${name} configuration`)
  }
  return parsed
}

function getRetryDelay(
  failure: ModelRoutingError,
  previousRetries: number,
  settings: ResilienceSettings
): number {
  const maximumAllowedDelayMs = Math.min(
    settings.retryMaxDelayMs,
    settings.requestTimeoutMs
  )

  if (
    failure.category === 'rate_limit'
    && failure.retryAfterMs !== undefined
    && failure.retryAfterMs > maximumAllowedDelayMs
  ) {
    return maximumAllowedDelayMs + 1
  }

  if (failure.category === 'rate_limit' && failure.retryAfterMs !== undefined) {
    return failure.retryAfterMs
  }

  return Math.min(100 * (2 ** previousRetries), maximumAllowedDelayMs)
}

function normalizeTokenCount(value: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0
}

function logFailure(failure: ModelRoutingError, latencyMs: number): void {
  const model = failure.model.replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 100)
  console.warn(
    `Model attempt failed (provider=${failure.provider}, model=${model}, category=${failure.category}, attempt=${failure.attempts}, latencyMs=${latencyMs}, status=${failure.statusCode ?? 'none'}, providerCode=${failure.providerCode ?? 'none'})`
  )
}

function logOutcome(
  status: 'success' | 'failure',
  profile: ModelProfile,
  category: string,
  attempts: number,
  latencyMs: number,
  fallbackReason: string | undefined
): void {
  const model = profile.model.replace(/[\u0000-\u001f\u007f]/g, '_').slice(0, 100)
  console.info(
    `Model generation ${status} (provider=${profile.provider}, model=${model}, category=${category}, attempts=${attempts}, latencyMs=${latencyMs}, fallbackReason=${fallbackReason ?? 'none'})`
  )
}

function delay(delayMs: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, delayMs))
}
