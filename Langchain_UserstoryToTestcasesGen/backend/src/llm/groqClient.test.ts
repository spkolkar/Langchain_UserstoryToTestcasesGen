import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeGroqBaseUrl } from './groqClient'

test('normalizes the standard Groq API base URL for the SDK endpoint paths', () => {
  assert.equal(
    normalizeGroqBaseUrl('https://api.groq.com/openai/v1'),
    'https://api.groq.com'
  )
})

test('normalizes trailing slashes while preserving custom proxy path prefixes', () => {
  assert.equal(
    normalizeGroqBaseUrl('https://proxy.example/groq/openai/v1/'),
    'https://proxy.example/groq'
  )
  assert.equal(
    normalizeGroqBaseUrl('https://proxy.example/groq/'),
    'https://proxy.example/groq'
  )
})

test('uses the Groq API default when no base URL is configured', () => {
  assert.equal(normalizeGroqBaseUrl(undefined), 'https://api.groq.com')
})
