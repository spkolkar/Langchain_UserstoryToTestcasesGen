import assert from 'node:assert/strict'
import { once } from 'node:events'
import express from 'express'
import { test } from 'node:test'
import { ModelRouter } from '../llm/modelRouter'
import { ModelProfile, ProviderClient, ProviderResponse } from '../llm/providerTypes'
import { TaskPolicyResolver } from '../llm/taskPolicyResolver'
import { createGenerateRouter } from './generate'

const generatedCases = [{
  id: 'TC-001',
  title: 'Accept a valid story',
  steps: ['Submit the story'],
  expectedResult: 'Test cases are generated',
  category: 'Positive'
}]

async function createTestServer(router: express.Router) {
  const app = express()
  app.use(express.json())
  app.use('/api/generate-tests', router)

  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')

  const address = server.address()
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not bind to a TCP port')
  }

  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
    })
  }
}

function createRoutedTestModel(
  primaryResults: Array<ProviderResponse | Error>,
  fallbackResults: Array<ProviderResponse | Error>,
  exposeSafeDiagnostics = true
) {
  const environment: NodeJS.ProcessEnv = {
    LLM_TEST_CASE_PRIMARY_PROVIDER: 'groq',
    LLM_TEST_CASE_PRIMARY_MODEL: 'configured-groq-model',
    groq_API_KEY: 'test-groq-key',
    LLM_TEST_CASE_FALLBACK_PROVIDER: 'openai',
    LLM_TEST_CASE_FALLBACK_MODEL: 'configured-openai-fallback',
    OPENAI_API_KEY: 'test-openai-key',
    LLM_MODEL_TIMEOUT_MS: '60000',
    LLM_MODEL_MAX_ATTEMPTS: '3',
    LLM_RETRY_MAX_DELAY_MS: '2000'
  }
  const results: Record<string, Array<ProviderResponse | Error>> = {
    groq: [...primaryResults],
    openai: [...fallbackResults]
  }
  const calls: ModelProfile[] = []
  const prompts: Array<{ system: string; user: string }> = []
  const clients = new Map<string, ProviderClient>()
  const modelRouter = new ModelRouter(
    new TaskPolicyResolver(environment),
    {
      get: profile => {
        const key = `${profile.provider}:${profile.model}`
        let client = clients.get(key)
        if (!client) {
          client = {
            generateTests: async (systemPrompt, userPrompt) => {
              calls.push(profile)
              prompts.push({ system: systemPrompt, user: userPrompt })
              const response = results[profile.provider].shift()
              if (!response) {
                throw new Error('No mocked provider response configured')
              }
              if (response instanceof Error) {
                throw response
              }
              return response
            }
          }
          clients.set(key, client)
        }
        return client
      }
    },
    { environment, sleep: async () => {} }
  )

  return {
    router: createGenerateRouter(modelRouter, { exposeSafeDiagnostics }),
    calls,
    prompts
  }
}

function providerResponse(
  content: string,
  model = 'provider-reported-model'
): ProviderResponse {
  return {
    content,
    model,
    promptTokens: 41,
    completionTokens: 19
  }
}

function validOutput(): string {
  return JSON.stringify({
    cases: generatedCases,
    model: 'model-invented-by-llm',
    promptTokens: 999,
    completionTokens: 999
  })
}

function providerError(status: number): Error {
  return Object.assign(new Error('secret provider response body'), { status })
}

test('generation endpoint returns compatible cases and provider usage metadata', async t => {
  const routedModel = createRoutedTestModel(
    [providerResponse(validOutput())],
    [providerResponse(validOutput(), 'fallback-model')]
  )
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyTitle: 'A valid story',
      acceptanceCriteria: 'Generated cases are actionable'
    })
  })

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    cases: generatedCases,
    model: 'provider-reported-model',
    promptTokens: 41,
    completionTokens: 19
  })
  assert.deepEqual(routedModel.calls, [{ provider: 'groq', model: 'configured-groq-model' }])
  assert.equal(routedModel.prompts.length, 1)
  assert.match(routedModel.prompts[0].system, /ONLY valid JSON matching this exact schema/)
  assert.doesNotMatch(routedModel.prompts[0].system, /promptTokens|completionTokens/)
  assert.match(routedModel.prompts[0].user, /Story Title: A valid story/)
  assert.match(routedModel.prompts[0].user, /Generated cases are actionable/)
})

test('generation endpoint rejects invalid input before invoking any provider', async t => {
  const routedModel = createRoutedTestModel([], [])
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ storyTitle: '', acceptanceCriteria: '' })
  })

  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /Validation error/)
  assert.deepEqual(routedModel.calls, [])
})

test('generation endpoint validates model output and maps a fallback success', async t => {
  const routedModel = createRoutedTestModel(
    [{ content: 'not-json', promptTokens: 3, completionTokens: 4 }],
    [providerResponse(JSON.stringify({ cases: generatedCases }), 'configured-openai-fallback')]
  )
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyTitle: 'A valid story',
      acceptanceCriteria: 'Generated cases are actionable'
    })
  })

  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    cases: generatedCases,
    model: 'configured-openai-fallback',
    promptTokens: 41,
    completionTokens: 19
  })
  assert.deepEqual(routedModel.calls, [
    { provider: 'groq', model: 'configured-groq-model' },
    { provider: 'openai', model: 'configured-openai-fallback' }
  ])
})

test('generation endpoint returns a sanitized 502 when all providers are exhausted', async t => {
  const routedModel = createRoutedTestModel(
    [providerError(503), providerError(503)],
    [providerError(503)]
  )
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyTitle: 'A valid story',
      acceptanceCriteria: 'Generated cases are actionable'
    })
  })

  assert.equal(response.status, 502)
  const body = await response.text()
  assert.deepEqual(JSON.parse(body), {
    error: 'Failed to generate tests from LLM service (category=transient, status=503, providerCode=none, model=configured-openai-fallback, attempts=3)'
  })
  assert.doesNotMatch(body, /secret provider response body/)
  assert.deepEqual(routedModel.calls, [
    { provider: 'groq', model: 'configured-groq-model' },
    { provider: 'groq', model: 'configured-groq-model' },
    { provider: 'openai', model: 'configured-openai-fallback' }
  ])
})

test('generation endpoint does not fallback on authentication errors', async t => {
  const routedModel = createRoutedTestModel(
    [providerError(401)],
    [providerResponse(validOutput(), 'fallback-model')]
  )
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyTitle: 'A valid story',
      acceptanceCriteria: 'Generated cases are actionable'
    })
  })

  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    error: 'Failed to generate tests from LLM service (category=authentication, status=401, providerCode=none, model=configured-groq-model, attempts=1)'
  })
  assert.deepEqual(routedModel.calls, [{ provider: 'groq', model: 'configured-groq-model' }])
})

test('generation endpoint omits safe diagnostics when disabled', async t => {
  const routedModel = createRoutedTestModel(
    [providerError(401)],
    [providerResponse(validOutput())],
    false
  )
  const server = await createTestServer(routedModel.router)
  t.after(() => server.close())

  const response = await fetch(`${server.url}/api/generate-tests`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storyTitle: 'A valid story',
      acceptanceCriteria: 'Generated cases are actionable'
    })
  })

  assert.equal(response.status, 502)
  assert.deepEqual(await response.json(), {
    error: 'Failed to generate tests from LLM service'
  })
})
