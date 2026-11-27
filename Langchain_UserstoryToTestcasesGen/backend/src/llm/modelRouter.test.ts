import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ModelRouter } from './modelRouter'
import { ProviderRegistry } from './providerRegistry'
import { ProviderClient, ProviderResponse } from './providerTypes'
import { TaskPolicyResolver } from './taskPolicyResolver'
import { ModelRoutingError, parseRetryAfter } from './modelErrors'

const validModelOutput = JSON.stringify({
  cases: [{
    id: 'TC-001',
    title: 'Validate generated case',
    steps: ['Submit request'],
    expectedResult: 'Request succeeds',
    category: 'Positive'
  }]
})

test('task policy resolves configured primary and eligible fallback in order', () => {
  const resolver = new TaskPolicyResolver({
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'groq',
    LLM_TEST_CASE_PRIMARY_MODEL: 'groq-prod',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_PROVIDER: 'openai',
    LLM_TEST_CASE_FALLBACK_MODEL: 'openai-backup',
    OPENAI_API_KEY: 'test-openai-key'
  })

  assert.deepEqual(resolver.resolve('test-case-generation'), [
    { provider: 'groq', model: 'groq-prod' },
    { provider: 'openai', model: 'openai-backup' }
  ])
})

test('task policy excludes fallback when its credentials are missing', () => {
  const resolver = new TaskPolicyResolver({
    LLM_TEST_CASE_PRIMARY_MODEL: 'groq-prod',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_MODEL: 'openai-backup'
  })

  assert.deepEqual(resolver.resolve('test-case-generation'), [
    { provider: 'groq', model: 'groq-prod' }
  ])
})

test('task policy keeps the validated profile stable after first resolution', () => {
  const environment: NodeJS.ProcessEnv = {
    LLM_TEST_CASE_PRIMARY_MODEL: 'groq-prod',
    groq_API_KEY: 'test-groq-key'
  }
  const resolver = new TaskPolicyResolver(environment)
  const initialProfiles = resolver.resolve('test-case-generation')
  environment.LLM_TEST_CASE_PRIMARY_MODEL = 'changed-after-initialization'

  assert.deepEqual(resolver.resolve('test-case-generation'), initialProfiles)
})

test('task policy rejects unknown tasks and unsupported provider names', () => {
  const resolver = new TaskPolicyResolver({
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'unapproved',
    LLM_TEST_CASE_PRIMARY_MODEL: 'model',
    groq_API_KEY: 'test-groq-key'
  })

  assert.throws(() => resolver.resolve('unknown-task'), /Unsupported model task/)
  assert.throws(() => resolver.resolve('test-case-generation'), /Unsupported primary provider/)
})

test('router initialization rejects a missing primary credential before provider construction', () => {
  let factoryCalls = 0
  const router = new ModelRouter(
    new TaskPolicyResolver({
      LLM_TEST_CASE_PRIMARY_MODEL: 'groq-prod'
    }),
    {
      get: () => {
        factoryCalls += 1
        return { generateTests: async () => success() }
      }
    },
    { environment: {} }
  )

  assert.throws(() => router.initialize(), /Primary provider credential is not configured/)
  assert.equal(factoryCalls, 0)
})

test('router invokes only the configured primary and returns normalized metadata', async () => {
  const invokedProfiles: Array<{ provider: string; model: string }> = []
  const constructedProfiles: Array<{ provider: string; model: string }> = []
  const environment: NodeJS.ProcessEnv = {
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'groq',
    LLM_TEST_CASE_PRIMARY_MODEL: 'groq-configured-model',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_PROVIDER: 'openai',
    LLM_TEST_CASE_FALLBACK_MODEL: 'openai-backup',
    OPENAI_API_KEY: 'test-openai-key'
  }
  const response: ProviderResponse = {
    content: '{"cases":[]}',
    model: 'groq-reported-model',
    promptTokens: 17,
    completionTokens: 9
  }
  const clients = new Map<string, ProviderClient>()
  const router = new ModelRouter(
    new TaskPolicyResolver(environment),
    {
      get: profile => {
        const key = `${profile.provider}:${profile.model}`
        let client = clients.get(key)
        if (!client) {
          constructedProfiles.push(profile)
          client = {
            generateTests: async () => {
              invokedProfiles.push(profile)
              return response
            }
          }
          clients.set(key, client)
        }
        return client
      }
    },
    { environment }
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.deepEqual(invokedProfiles, [{ provider: 'groq', model: 'groq-configured-model' }])
  assert.deepEqual(constructedProfiles, [
    { provider: 'groq', model: 'groq-configured-model' },
    { provider: 'openai', model: 'openai-backup' }
  ])
  assert.deepEqual(result, {
    cases: [],
    provider: 'groq',
    model: 'groq-reported-model',
    promptTokens: 17,
    completionTokens: 9
  })
})

test('router normalizes unavailable and invalid provider token counts to zero', async () => {
  const { router } = createTestRouter([
    {
      content: '{"cases":[]}',
      model: 'reported-model',
      promptTokens: Number.NaN,
      completionTokens: -5
    }
  ], [])

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.promptTokens, 0)
  assert.equal(result.completionTokens, 0)
})

test('provider registry reuses instances by provider and configured model', () => {
  const created: string[] = []
  const createClient = (provider: string) => (model: string): ProviderClient => {
    created.push(`${provider}:${model}`)
    return { generateTests: async () => ({
      content: '',
      model,
      promptTokens: 0,
      completionTokens: 0
    }) }
  }
  const registry = new ProviderRegistry({
    groq: createClient('groq'),
    openai: createClient('openai')
  })
  const groqProfile = { provider: 'groq', model: 'groq-v1' } as const
  const openAiProfile = { provider: 'openai', model: 'openai-v2' } as const

  assert.equal(registry.get(groqProfile), registry.get(groqProfile))
  assert.notEqual(registry.get(groqProfile), registry.get(openAiProfile))
  assert.deepEqual(created, ['groq:groq-v1', 'openai:openai-v2'])
})

test('router retries a rate-limited primary once and honors an in-budget Retry-After', async () => {
  const { router, calls, delays } = createTestRouter(
    [providerError(429, { 'Retry-After': '1' }), success()],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'groq')
  assert.deepEqual(calls, ['groq', 'groq'])
  assert.deepEqual(delays, [1000])
})

test('router classifies wrapped provider errors and reads their retry headers', async () => {
  const wrappedError = Object.assign(new Error('LangChain wrapper'), {
    cause: providerError(429, { 'Retry-After': '1' })
  })
  const { router, calls, delays } = createTestRouter(
    [wrappedError, success()],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'groq')
  assert.deepEqual(calls, ['groq', 'groq'])
  assert.deepEqual(delays, [1000])
})

test('router moves from a twice-rate-limited primary to its configured fallback', async () => {
  const { router, calls } = createTestRouter(
    [providerError(429), providerError(429)],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
})

test('router falls back to another configured model on the same provider', async () => {
  const environment: NodeJS.ProcessEnv = {
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'groq',
    LLM_TEST_CASE_PRIMARY_MODEL: 'openai/gpt-oss-120b',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_PROVIDER: 'groq',
    LLM_TEST_CASE_FALLBACK_MODEL: 'openai/gpt-oss-20b'
  }
  const calls: ModelProfile[] = []
  const results: Record<string, Array<ProviderResponse | Error>> = {
    'openai/gpt-oss-120b': [providerError(404), providerError(404)],
    'openai/gpt-oss-20b': [success()]
  }
  const router = new ModelRouter(
    new TaskPolicyResolver(environment),
    {
      get: profile => ({
        generateTests: async () => {
          calls.push(profile)
          const result = results[profile.model].shift()
          if (!result) {
            throw new Error('Test provider result was not configured')
          }
          if (result instanceof Error) {
            throw result
          }
          return result
        }
      })
    },
    { environment, sleep: async () => {} }
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.model, 'provider-reported-model')
  assert.deepEqual(calls, [
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'groq', model: 'openai/gpt-oss-120b' },
    { provider: 'groq', model: 'openai/gpt-oss-20b' }
  ])
})

test('router reports sanitized fallback reason, attempts, and latency', async () => {
  const { router } = createTestRouter(
    [providerError(429, undefined, 'rate_limit'), providerError(429, undefined, 'rate_limit')],
    [success()]
  )
  const originalInfo = console.info
  const originalWarn = console.warn
  const logLines: string[] = []
  console.info = (...values: unknown[]) => { logLines.push(values.join(' ')) }
  console.warn = (...values: unknown[]) => { logLines.push(values.join(' ')) }

  try {
    await router.invoke('test-case-generation', 'sensitive prompt', 'sensitive story')
  } finally {
    console.info = originalInfo
    console.warn = originalWarn
  }

  const logs = logLines.join('\n')
  assert.match(logs, /Model generation success .*attempts=3/)
  assert.match(logs, /latencyMs=\d+/)
  assert.match(logs, /fallbackReason=rate_limit/)
  assert.match(logs, /status=429, providerCode=rate_limit/)
  assert.doesNotMatch(
    logs,
    /sensitive prompt|sensitive story|upstream response body|test-groq-key|test-openai-key/
  )
})

test('router falls back after a bounded model-unavailable retry', async () => {
  const { router, calls } = createTestRouter(
    [
      providerError(404, undefined, 'model_not_found'),
      providerError(404, undefined, 'model_not_found')
    ],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
})

test('router retries a transient provider failure once before fallback', async () => {
  const { router, calls, delays } = createTestRouter(
    [providerError(503), providerError(503)],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
  assert.deepEqual(delays, [100])
})

test('router retries timed-out provider calls before trying fallback', async () => {
  const timeoutError = Object.assign(new Error('request timeout'), { name: 'TimeoutError' })
  const { router, calls } = createTestRouter(
    [timeoutError, timeoutError],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
})

test('router retries provider connection failures before trying fallback', async () => {
  const connectionError = Object.assign(new Error('connection failed'), { name: 'APIConnectionError' })
  const { router, calls } = createTestRouter(
    [connectionError, connectionError],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
})

test('router does not retry or fallback on authentication errors', async () => {
  const { router, calls } = createTestRouter(
    [providerError(401)],
    [success()]
  )

  const originalWarn = console.warn
  const logLines: string[] = []
  console.warn = (...values: unknown[]) => { logLines.push(values.join(' ')) }
  try {
    await assert.rejects(
      router.invoke('test-case-generation', 'system', 'user'),
      error => error instanceof ModelRoutingError
        && error.category === 'authentication'
        && error.attempts === 1
    )
  } finally {
    console.warn = originalWarn
  }

  assert.deepEqual(calls, ['groq'])
  assert.doesNotMatch(logLines.join('\n'), /upstream response body/)
})

test('router uses fallback when primary output is malformed', async () => {
  const { router, calls } = createTestRouter(
    [{ content: 'not-json', promptTokens: 1, completionTokens: 1 }],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'openai'])
  assert.equal(result.cases[0].id, 'TC-001')
})

test('router uses fallback when primary output fails schema validation', async () => {
  const { router, calls } = createTestRouter(
    [{ content: '{"cases":[{"id":"missing-required-fields"}]}', promptTokens: 1, completionTokens: 1 }],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'openai'])
})

test('router stops after the total attempt budget is exhausted', async () => {
  const { router, calls } = createTestRouter(
    [providerError(503), providerError(503)],
    [providerError(503)]
  )

  await assert.rejects(
    router.invoke('test-case-generation', 'system', 'user'),
    error => error instanceof ModelRoutingError
      && error.category === 'transient'
      && error.attempts === 3
  )
  assert.deepEqual(calls, ['groq', 'groq', 'openai'])
})

test('router skips same-profile retry when Retry-After exceeds the delay budget', async () => {
  const { router, calls, delays } = createTestRouter(
    [providerError(429, { 'Retry-After': '3' })],
    [success()]
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'openai'])
  assert.deepEqual(delays, [])
})

test('router skips Retry-After when it exceeds the per-request budget', async () => {
  const { router, calls, delays } = createTestRouter(
    [providerError(429, { 'Retry-After': '1' })],
    [success()],
    { LLM_MODEL_TIMEOUT_MS: '500' }
  )

  const result = await router.invoke('test-case-generation', 'system', 'user')

  assert.equal(result.provider, 'openai')
  assert.deepEqual(calls, ['groq', 'openai'])
  assert.deepEqual(delays, [])
})

test('router rejects invalid resilience configuration before any provider call', async () => {
  const { router, calls } = createTestRouter(
    [success()],
    [success()],
    { LLM_MODEL_MAX_ATTEMPTS: '4' }
  )

  await assert.rejects(
    router.invoke('test-case-generation', 'system', 'user'),
    /Invalid LLM_MODEL_MAX_ATTEMPTS configuration/
  )
  assert.deepEqual(calls, [])
})

test('Retry-After parser accepts seconds and HTTP dates and rejects invalid values', () => {
  const now = Date.parse('2026-11-26T14:00:00.000Z')

  assert.equal(parseRetryAfter('1', now), 1000)
  assert.equal(parseRetryAfter('1.25', now), undefined)
  assert.equal(parseRetryAfter('Thu, 26 Nov 2026 14:00:02 GMT', now), 2000)
  assert.equal(parseRetryAfter('not-a-date', now), undefined)
  assert.equal(parseRetryAfter('-1', now), undefined)
})

function createTestRouter(
  primaryResults: Array<ProviderResponse | Error>,
  fallbackResults: Array<ProviderResponse | Error>,
  settings: NodeJS.ProcessEnv = {}
) {
  const environment: NodeJS.ProcessEnv = {
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'groq',
    LLM_TEST_CASE_PRIMARY_MODEL: 'groq-primary',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_PROVIDER: 'openai',
    LLM_TEST_CASE_FALLBACK_MODEL: 'openai-fallback',
    OPENAI_API_KEY: 'test-openai-key',
    ...settings
  }
  const results: Record<string, Array<ProviderResponse | Error>> = {
    groq: [...primaryResults],
    openai: [...fallbackResults]
  }
  const calls: string[] = []
  const delays: number[] = []
  const router = new ModelRouter(
    new TaskPolicyResolver(environment),
    {
      get: profile => ({
        generateTests: async () => {
          calls.push(profile.provider)
          const result = results[profile.provider].shift()
          if (!result) {
            throw new Error('Test provider result was not configured')
          }
          if (result instanceof Error) {
            throw result
          }
          return result
        }
      })
    },
    {
      environment,
      sleep: async delayMs => { delays.push(delayMs) }
    }
  )

  return { router, calls, delays }
}

function success(): ProviderResponse {
  return {
    content: validModelOutput,
    model: 'provider-reported-model',
    promptTokens: 5,
    completionTokens: 11
  }
}

function providerError(
  status: number,
  headers?: Record<string, string>,
  code?: string
): Error {
  return Object.assign(new Error('upstream response body must not be logged'), {
    status,
    headers: headers ? new Headers(headers) : undefined,
    code
  })
}
