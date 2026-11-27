# LangChain Model-Switching Architecture

## Purpose

Enhance the existing User Story-to-Test Case Generator with LangChain-powered model selection and bounded fallback across configured providers/models. Preserve the existing browser workflow and `POST /api/generate-tests` response contract while keeping provider credentials and routing policy on the backend.

## Current application baseline

- The frontend is React/Vite. `frontend/src/App.tsx` submits story details through `frontend/src/api.ts`.
- The Express API validates requests in `backend/src/routes/generate.ts`, creates prompts in `backend/src/prompt.ts`, and calls a new `GroqClient` directly for each request.
- `backend/src/llm/groqClient.ts` sends a raw HTTP request to the Groq-compatible chat completions endpoint. Provider choice and model choice are currently fixed to environment settings and there is no fallback.
- `backend/src/schemas.ts` defines the current request and response schemas. The current model-produced JSON is required to include token fields even though token usage is separately returned by the provider client.
- Backend output is compiled as CommonJS, while `node-fetch` v3 is ESM-only. Resolve and verify module-format compatibility when integrating LangChain; do not assume the current emitted format works with every provider package.

## Target architecture

```text
Express generate route
  ├─ validate request (existing Zod request schema)
  ├─ build prompt (existing prompt builder)
  └─ ModelRouter.invoke(task, prompt)
       ├─ TaskPolicyResolver -> ordered model profile(s)
       ├─ ProviderRegistry -> LangChain chat-model instance
       │    ├─ Groq adapter (existing provider)
       │    └─ OpenAI adapter (initial second provider)
       ├─ bounded retry / classified fallback
       └─ normalized result: structured cases + model/provider/usage metadata
  └─ validate cases and build the existing API response
```

### Component responsibilities

- **Provider adapters**: construct LangChain chat models from validated server configuration. Initial providers are Groq and OpenAI; add other LangChain provider integrations through the same registry when their credentials and operational requirements are approved.
- **Task policy resolver**: maps a server-defined task identifier (initially `test-case-generation`) to an ordered primary/fallback profile. Each profile specifies provider, model, and any allowed model options.
- **Model router**: selects the configured model for the task, invokes it, and applies the bounded retry/fallback policy. It must not accept arbitrary provider names, model identifiers, or credentials from the browser.
- **Structured output boundary**: use a Zod-backed LangChain structured-output capability where supported; otherwise parse and validate the model content with the existing Zod validation layer. The model output schema should describe generated cases only. The server attaches model and token metadata from LangChain/provider response metadata rather than asking the LLM to invent token counts.
- **API response mapper**: preserve the existing `GenerateResponse` shape (`cases`, optional `model`, `promptTokens`, `completionTokens`) unless a separately approved API version changes it. Preserve numeric token fields; use measured usage when supplied and retain the current documented unavailable-usage behavior.
- **Configuration loader**: parse and validate provider/model profiles once during backend startup. Fail startup with a clear configuration error when a required primary profile is invalid; optional fallback profiles may be disabled only through explicit configuration.

## Configuration model

Keep configuration and secrets backend-only. Define a typed configuration schema for:

- enabled providers and their credential environment-variable names;
- task-to-profile mappings;
- ordered primary and fallback provider/model profiles;
- bounded same-provider retry count, maximum total attempts, request timeout, and retry delay limits.

Use the existing Groq settings as a migration input and document any normalized replacement names. Add the second provider's API key only to the backend environment. Do not log secret values, request prompts, or full upstream response bodies. Log provider/model identifiers and sanitized error categories only.

Task selection is based on server-side task policy, not user-supplied free-form model names. If a future UI offers model choice, expose only administrator-approved profile IDs and validate them against this same policy.

## Failure classification and fallback policy

1. **Rate limit (HTTP 429)**: honor a valid `Retry-After` only when it fits within the configured request budget. Permit a small bounded retry for the same profile, then move to the next configured fallback.
2. **Availability/transient failure**: classify provider timeout, connection failure, selected-model unavailability, and retryable 5xx errors. Apply bounded retry and then try the next configured profile.
3. **Non-retryable configuration/auth errors**: do not repeatedly retry invalid credentials, permission errors, malformed configuration, or invalid request input. Return a sanitized service error and log a diagnostic category.
4. **Output errors**: malformed or schema-invalid model output may use the next configured profile within the total-attempt limit. Validate each candidate response before accepting it.
5. **Exhausted candidates**: stop after the configured attempt budget and return the existing generic upstream-failure response (HTTP 502). Do not silently return partial or success-shaped output.

Normalize provider-specific errors into an internal discriminated error type containing provider, model, category, retryability, and optional retry delay. Preserve the original cause for server-side diagnostics without exposing provider response bodies or credentials to clients.

## Delivery phases

### Phase 1 — Confirm requirements and establish a baseline

- Confirm supported providers for the first release, acceptable fallback order, task requirements, and whether live-provider tests are permitted in CI.
- Record the current endpoint request/response and error behavior; capture a baseline test for the existing generation flow.
- Define the initial task policy (`test-case-generation`), configuration names, attempt/time budgets, and token-usage behavior.
- Decide the backend module format based on the selected LangChain package exports and the existing CommonJS build.

**Exit criteria:** provider list, routing policy, response compatibility, retry limits, and runtime/module-format decision are written down; baseline behavior is captured.

#### Phase 1 completion record — 2026-11-25

- **Providers and order:** Groq is the primary provider; OpenAI is the configured fallback. OpenAI fallback is disabled unless its model and credentials are configured. Model IDs remain configuration values, not code constants.
- **Task policy:** the initial server-defined task is `test-case-generation`. The frontend cannot choose arbitrary providers or model IDs.
- **Configuration names:** retain `groq_API_KEY`, `groq_API_BASE`, and `groq_MODEL` for compatibility. Add `LLM_TEST_CASE_PRIMARY_PROVIDER`, `LLM_TEST_CASE_PRIMARY_MODEL`, `LLM_TEST_CASE_FALLBACK_PROVIDER`, `LLM_TEST_CASE_FALLBACK_MODEL`, `OPENAI_API_KEY`, `LLM_MODEL_TIMEOUT_MS`, `LLM_MODEL_MAX_ATTEMPTS`, and `LLM_RETRY_MAX_DELAY_MS`. If a fallback profile is not fully configured, it is not eligible.
- **Initial resilience budget:** 60 seconds per provider attempt; at most 3 provider calls total; at most 1 retry of the same provider; honor `Retry-After` only when it fits within a 2-second retry-delay limit, then proceed to the configured fallback. These are configuration defaults to validate during implementation, not unbounded retry rules.
- **Usage and API compatibility:** retain the current numeric `promptTokens` and `completionTokens` fields. Populate them from provider metadata; use the existing zero value when a provider does not supply usage, and do not require the model-generated cases JSON to invent usage fields.
- **Test policy:** automated CI uses mocked/fake provider calls and does not require credentials or live provider availability. Live provider checks remain opt-in.
- **Runtime/module format:** keep the backend CommonJS format. Package metadata inspected for `@langchain/core` 1.5.1 and `@langchain/groq` 1.3.2 exposes CommonJS entrypoints and requires Node >=20; `@langchain/openai` 1.8.5 exposes a CommonJS entrypoint and requires Node >=22. The verified environment is Node 22.20.0, so set the backend minimum to Node 22 when adding the provider packages. Remove the direct `node-fetch` dependency when its raw HTTP client is replaced.
- **Baseline API contract:** `POST /api/generate-tests` accepts `storyTitle` and `acceptanceCriteria` as non-empty strings plus optional `description` and `additionalInfo`. Success returns `cases` (each with `id`, `title`, `steps`, optional `testData`, `expectedResult`, and `category`), optional `model`, and numeric `promptTokens`/`completionTokens`. Invalid input returns 400; invalid model JSON/schema and provider failures return 502; unexpected route errors return 500; unknown routes return 404.
- **Baseline evidence:** `backend/src/routes/generate.test.ts` now covers a successful generation response/prompt handoff and invalid-request rejection before provider invocation. Both tests pass using the existing `tsx` dependency. Backend build and typecheck also pass before LangChain integration.

### Phase 2 — Integrate LangChain provider adapters

- Add compatible, mutually supported versions of `@langchain/core`, `@langchain/groq`, and `@langchain/openai` to the backend workspace; update the lockfile through the package manager.
- Replace direct HTTP request construction in `GroqClient` with a LangChain-backed provider adapter. Keep provider construction behind a small typed registry/factory.
- Add the OpenAI adapter as the initial alternate provider; configure model identifiers and options through backend configuration.
- Resolve ESM/CommonJS compatibility and remove `node-fetch` if it is no longer needed. Keep the module/runtime configuration consistent across development, build, and start commands.
- Remove API-key and prompt/body logging from the old provider path.

**Exit criteria:** both configured provider adapters can be instantiated from valid backend configuration; backend typecheck and production build pass; no secret values or prompts are logged.

### Phase 3 — Add task-based model selection and switching

- Implement `TaskPolicyResolver` and `ModelRouter` under `backend/src/llm/`.
- Resolve the initial generation task to the configured primary profile and ordered fallback profiles.
- Construct/reuse configured LangChain model instances rather than creating a raw client for every request.
- Keep model selection server-side and prevent arbitrary client-supplied provider/model values from bypassing the allowlist.
- Return the selected model and normalized usage metadata to the API mapper.

**Exit criteria:** configuration can select at least two provider/model profiles; the same route selects the correct primary for the configured task; primary success does not invoke fallback.

#### Phase 3 implementation record — 2026-11-26

- Added `TaskPolicyResolver` for the server-owned `test-case-generation` task. It validates provider identifiers, requires a configured primary model and credential, and includes the optional fallback only when its model and credential are present.
- Added `ProviderRegistry` and `ModelRouter`. Provider clients are cached by provider/model profile; the router uses only the configured primary in this phase and returns provider, selected model, and normalized token usage.
- The generation route now invokes the task router and preserves the existing response fields. Tests cover configured primary selection, ordered profile resolution, missing fallback credentials, provider instance reuse, and no fallback call after primary success.
- The resolved policy is initialized and cached once after `.env` loading, before the server begins listening. Retry and fallback execution are implemented in Phase 4.

### Phase 4 — Implement resilience and structured output

- Add provider-error normalization, bounded retries, timeout handling, `Retry-After` handling, and ordered fallback for configured rate-limit and availability errors.
- Enforce a single total-attempt budget so same-provider retries and cross-provider fallback cannot create an unbounded loop.
- Do not fallback on authentication/configuration errors or invalid client requests.
- Use a generated-cases-only structured-output schema; validate every result and attach provider-supplied model/usage metadata on the server.
- Keep the outward response compatible with the current API and return a clear sanitized 502 response when all candidates fail.

**Exit criteria:** mocked 429, unavailable-model, timeout, transient 5xx, invalid-auth, malformed-output, and exhausted-fallback scenarios produce the documented selection and HTTP outcomes.

#### Phase 4 implementation record — 2026-11-26

- Added normalized provider errors with provider/model, category, retryability, retry delay, attempt count, and original cause. HTTP status, SDK headers, nested causes, connection failures, and timeouts are classified without logging upstream bodies.
- Added retry limits: a validated `LLM_MODEL_MAX_ATTEMPTS` capped at 3, at most one same-provider retry, a validated per-attempt `LLM_MODEL_TIMEOUT_MS` capped at 60 seconds, and a `LLM_RETRY_MAX_DELAY_MS` capped at 2 seconds. Valid `Retry-After` values are honored only when they fit both delay and per-request budgets.
- Retryable rate-limit, availability, and transient failures proceed through the configured fallback order; authentication/configuration errors stop immediately. Invalid JSON or schema-invalid cases proceed to the next eligible profile without same-provider retry.
- Added a generated-cases-only Zod schema. The server attaches model and token usage from provider metadata and retains the existing numeric API fields and sanitized generic HTTP 502 response.
- Resilience configuration, task profiles, and eligible adapters are validated/initialized after `.env` loading and before the server listens. Mocked tests cover retry recovery, fallback, timeout, auth stop, invalid output, attempt exhaustion, and sanitized failures.

### Phase 5 — Integrate the API and user experience

- Replace direct `GroqClient` creation in `backend/src/routes/generate.ts` with the task-based router while retaining current request validation and prompt construction.
- Keep `/api/generate-tests` as the browser-facing endpoint. Preserve response fields and existing error categories where practical.
- Continue displaying the selected model using the existing `model` response field. Add provider display only through a backward-compatible optional field if the UI needs it.
- Keep API keys, provider selection rules, retry policy, and raw provider error details out of frontend code and responses. Development responses may include only sanitized error category, HTTP status, and an allowlisted provider code.

**Exit criteria:** the existing form works through the new routing layer; successful response and error shapes remain compatible; the UI presents the selected model without exposing provider credentials.

#### Phase 5 implementation record — 2026-11-26

- The generation route uses `ModelRouter` for the server-owned task and retains the existing request validation, prompt builder, `POST /api/generate-tests` endpoint, success fields, and sanitized 502 response.
- The frontend continues to submit only story fields and displays the returned model and usage metadata; it has no provider, model-selection, retry-policy, or credential controls.
- Aligned the frontend's default API URL with the backend default port (`8080`). `VITE_API_BASE_URL` remains available for deployments with a different backend port; the existing local `.env` override remains in effect.
- Route tests cover configured OpenAI primary selection, API response compatibility, invalid-input 400, and sanitized provider-failure 502.

### Phase 6 — Test, verify, and roll out

- Unit-test task-policy resolution, provider registry selection, retry limits, error classification, fallback order, and usage normalization with fake LangChain chat models.
- Add route-level tests for request validation, structured output validation, success mapping, and exhausted-provider HTTP 502 behavior.
- Add deterministic mocked cases for: primary success; primary 429 then recovery; primary 429 then fallback; model unavailable; timeout/5xx; invalid credentials without retries; invalid model output; all profiles exhausted; and task-specific profile selection.
- Run backend and workspace typechecks, backend production build, frontend production build, and all test suites.
- Keep live-provider smoke tests opt-in and credential-gated; do not make standard CI depend on provider availability or consume paid tokens.
- Roll out with the current Groq profile as primary and the alternate provider enabled only after configuration is validated. Monitor sanitized provider/model, attempt count, latency, fallback reason, and success/failure metrics.

**Exit criteria:** automated tests prove deterministic switching and no-fallback cases; builds/typechecks pass; an opt-in smoke test confirms each configured provider can generate schema-valid cases; rollout diagnostics contain no prompt or credential data.

#### Phase 6 implementation record

- Added injectable `createGenerateRouter` so route behavior can be tested against a deterministic fake model router without changing the production endpoint or initialization flow.
- Expanded route tests for success and provider-metadata mapping, invalid requests, invalid primary output followed by fallback success, exhausted-provider sanitized 502, and authentication failure without fallback.
- Added telemetry for sanitized provider/model identifiers, failure category, attempt count, elapsed latency, fallback reason, upstream HTTP status, and allowlisted provider error code. Identifiers are control-character sanitized; prompts, credentials, provider response bodies, and generated content are excluded. Fallback reason is recorded only when the attempt budget permits moving to another profile.
- Development-mode 502 responses can surface only sanitized category, HTTP status, allowlisted provider code, configured model ID, and attempt count to distinguish provider failures. Production responses remain generic.
- Added deterministic checks for telemetry privacy and invalid usage normalization. Existing tests also cover bounded retry, timeout, model-unavailable, output-validation, fallback ordering, and total-attempt exhaustion.
- The local `.env` keeps GPT-OSS 120B as the primary model. The configured GPT-OSS 20B fallback returned HTTP 404, so it was removed; add a fallback only after confirming that model ID is available to the Groq account. No credential values were changed.
- Verification passed: `npm test --workspace=backend` (31 tests), workspace typecheck, backend production build, and frontend production build.
- Live-provider smoke checks were not run; they remain opt-in and require deployment credentials. Do not treat this as provider-availability evidence.

## Test strategy and acceptance checklist

- [x] Existing request and successful response remain compatible with the frontend.
- [x] A configured task policy chooses its primary provider/model deterministically.
- [x] A 429 observes bounded retry behavior and uses fallback when configured.
- [x] Model unavailability and transient provider failures switch to the next eligible profile.
- [x] Invalid credentials/configuration and invalid user input do not trigger repeated fallback attempts.
- [x] Fallback attempts are ordered, bounded, and stop after the total-attempt limit.
- [x] Invalid model output is rejected or retried through an eligible fallback; it is never returned as success.
- [x] Token counts come from provider/LangChain metadata, not generated model text.
- [x] No provider secret, full prompt, or upstream response body is logged or returned to the browser.
- [x] Tests use mocks by default; live-provider checks are explicitly opt-in.
- [ ] Optional credential-gated smoke check for each configured live provider (not run in this workspace).

## Constraints and open decisions

- Groq-primary/OpenAI-fallback is the approved initial provider order; model IDs and credentials remain deployment configuration, and fallback is only active when fully configured.
- Provider packages may differ in structured-output and usage-metadata support. Each adapter must normalize those differences and retain schema validation as the final boundary.
- Provider model identifiers and availability change over time; keep them configurable rather than embedding them in route logic.
- Current backend dependency ranges are `@langchain/core` `^1.5.1`, `@langchain/groq` `^1.3.2`, and `@langchain/openai` `^1.8.5`, with the lockfile committed and the backend requiring Node >=22.
