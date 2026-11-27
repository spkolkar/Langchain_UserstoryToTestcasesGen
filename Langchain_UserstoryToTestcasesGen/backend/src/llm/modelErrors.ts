import { ModelProfile } from './providerTypes'

export type ModelErrorCategory =
  | 'rate_limit'
  | 'availability'
  | 'transient'
  | 'authentication'
  | 'configuration'
  | 'output'
  | 'unknown'

export class ModelRoutingError extends Error {
  constructor(
    readonly provider: ModelProfile['provider'],
    readonly model: string,
    readonly category: ModelErrorCategory,
    readonly retryable: boolean,
    readonly retryAfterMs: number | undefined,
    readonly attempts: number,
    cause?: unknown,
    readonly statusCode?: number,
    readonly providerCode?: string
  ) {
    super(`Model request failed: ${category}`, { cause })
    this.name = 'ModelRoutingError'
  }
}

export function normalizeProviderError(
  cause: unknown,
  profile: ModelProfile,
  attempts: number
): ModelRoutingError {
  const errors = getErrorChain(cause)
  const status = errors.map(readStatus).find(value => value !== undefined)
  const code = errors.map(readErrorCode).find(value => value !== undefined)
  const hasName = (pattern: RegExp): boolean => errors.some(error =>
    typeof error.name === 'string' && pattern.test(error.name)
  )
  const networkCode = errors
    .map(error => error.code)
    .find(value => typeof value === 'string')
  const routingError = (
    category: ModelErrorCategory,
    retryable: boolean,
    retryAfterMs?: number
  ): ModelRoutingError => new ModelRoutingError(
    profile.provider,
    profile.model,
    category,
    retryable,
    retryAfterMs,
    attempts,
    cause,
    status,
    sanitizeProviderCode(code ?? networkCode)
  )

  if (status === 401 || status === 403 || hasName(/authentication|permissiondenied/i)) {
    return routingError('authentication', false)
  }

  if (
    code
    && /model_not_found|model_unavailable|model_decommissioned|deployment_not_found|unknown_model|unsupported_model/i.test(code)
  ) {
    return routingError('availability', true)
  }

  if (status === 429) {
    return routingError(
      'rate_limit',
      true,
      errors.map(readRetryAfter).find(value => value !== undefined)
    )
  }

  if (status === 404) {
    return routingError('availability', true)
  }

  if (status === 408 || (status !== undefined && status >= 500 && status <= 599)) {
    return routingError('transient', true)
  }

  if (status === 400 || status === 422) {
    return routingError('configuration', false)
  }

  if (
    hasName(/timeout|abort|connection|network/i)
    || (typeof networkCode === 'string'
      && (
        ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ECONNABORTED', 'EAI_AGAIN', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE']
          .includes(networkCode)
        || /^UND_ERR_(CONNECT_TIMEOUT|SOCKET|HEADERS_TIMEOUT|BODY_TIMEOUT)$/.test(networkCode)
      ))
  ) {
    return routingError('transient', true)
  }

  return routingError('unknown', false)
}

export function outputFailure(
  profile: ModelProfile,
  attempts: number,
  cause: unknown
): ModelRoutingError {
  return new ModelRoutingError(profile.provider, profile.model, 'output', true, undefined, attempts, cause)
}

function readStatus(error: Record<string, unknown> | undefined): number | undefined {
  const response = asRecord(error?.response)
  const status = typeof error?.status === 'number'
    ? error.status
    : typeof error?.statusCode === 'number'
      ? error.statusCode
      : typeof response?.status === 'number'
        ? response.status
        : undefined
  return Number.isInteger(status) ? status : undefined
}

function readErrorCode(error: Record<string, unknown> | undefined): string | undefined {
  const nestedError = asRecord(error?.error)
  const code = typeof error?.code === 'string'
    ? error.code
    : typeof nestedError?.code === 'string'
      ? nestedError.code
      : typeof nestedError?.type === 'string'
        ? nestedError.type
        : undefined
  return code
}

function getErrorChain(error: unknown): Record<string, unknown>[] {
  const chain: Record<string, unknown>[] = []
  const visited = new Set<object>()
  let current = error

  while (current && typeof current === 'object' && !visited.has(current)) {
    visited.add(current)
    const record = asRecord(current)
    if (!record) break
    chain.push(record)
    current = record.cause
  }
  return chain
}

function readRetryAfter(error: Record<string, unknown> | undefined): number | undefined {
  const response = asRecord(error?.response)
  const headers = error?.headers ?? response?.headers
  let value: string | null | undefined

  if (headers && typeof headers === 'object' && 'get' in headers && typeof headers.get === 'function') {
    const headerValue = headers.get.call(headers, 'retry-after')
    value = typeof headerValue === 'string' ? headerValue : undefined
  } else {
    const headerRecord = asRecord(headers)
    const header = headerRecord?.['retry-after'] ?? headerRecord?.['Retry-After']
    value = typeof header === 'string' ? header : undefined
  }

  return value ? parseRetryAfter(value) : undefined
}

export function parseRetryAfter(value: string, now = Date.now()): number | undefined {
  const trimmed = value.trim()
  if (!trimmed) return undefined

  if (/^\d+$/.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1000
    return Number.isSafeInteger(milliseconds) ? milliseconds : Number.MAX_SAFE_INTEGER
  }

  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return undefined
  }

  const date = Date.parse(trimmed)
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object'
    ? value as Record<string, unknown>
    : undefined
}

function sanitizeProviderCode(value: string | undefined): string | undefined {
  return value && /^[A-Za-z0-9_.-]{1,64}$/.test(value) ? value : undefined
}
