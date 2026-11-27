# Project Structure

## Classification

Full-stack TypeScript application organized as an npm-workspaces monorepo with two deployable/runtime areas: a Vite/React browser client and an Express API.

## Modules and layers

| Area | Responsibility | File count |
|---|---|---:|
| Workspace root | npm workspace scripts and shared dependency lock | 3 files |
| `backend/` | Express API and Groq integration | 7 files |
| `backend/src/` | Backend TypeScript implementation | 5 files: 3 root, 1 route, 1 LLM client |
| `backend/src/routes/` | HTTP endpoint handling and request/response validation orchestration | 1 file |
| `backend/src/llm/` | External Groq API client | 1 file |
| `frontend/` | React/Vite browser client and build configuration | 10 files |
| `frontend/src/` | Browser entrypoint, page, API client, and client-side types | 5 files |

The project inventory contains 21 non-generated files, excluding `.env`, OS metadata, dependency directories, and build output. There are 10 TypeScript/TSX source files and no test/spec files found.

## Functional areas

- **Story-to-test generation UI**: one React page collects a story title, acceptance criteria, optional description, and additional information; renders generated cases and expandable steps.
- **Generation API**: validates input, creates the LLM prompt, calls Groq, validates generated JSON, and returns test cases plus usage metadata.
- **Health API**: returns an OK status and current timestamp.
- **External LLM integration**: Groq-compatible `/chat/completions` request using environment-driven configuration.

There is no persistence, authentication, user/account domain, or database access in the inspected source.

## Entrypoints and configuration

- `frontend/index.html` loads `frontend/src/main.tsx` into `#root`.
- `frontend/src/main.tsx` mounts `App` using React Strict Mode.
- `frontend/vite.config.ts` enables the React plugin and configures the Vite dev server on port 5173.
- `backend/src/server.ts` loads the root `.env`, configures Express middleware, registers `/api/health` and the generation router, and starts the server.
- `backend/src/routes/generate.ts` handles `POST /api/generate-tests`.
- Root `package.json` declares the `frontend` and `backend` npm workspaces and provides concurrent development and workspace typecheck scripts.
- `backend/tsconfig.json`, `frontend/tsconfig.json`, and `frontend/tsconfig.node.json` define compiler settings.
- Root `.gitignore` excludes environment files, node_modules, build outputs, IDE/OS files, and logs.

## Runtime flow

1. The browser loads the React page and keeps form, loading, error, result, and expanded-case state in the page component.
2. Submitting the form calls the frontend API helper, which posts JSON to the configured API base URL.
3. Express validates the request with Zod, builds a prompt, calls Groq, parses and validates the model response, then returns cases and model/token metadata.
4. The UI displays errors or a table of results; selecting a case expands its steps.

## Configuration and integration observations

- The checked-in root `.env` sets `PORT=8090`; the backend reads this value. The frontend API helper defaults to `http://localhost:8081/api`, and no frontend-local `.env` is present in the project inventory. Unless `VITE_API_BASE_URL` is supplied to the Vite process, the default browser URL therefore does not match the backend's configured port.
- The Groq client logs a fragment of the API key when issuing requests. The key value itself is intentionally not recorded in these artifacts.
- The generation route validates the LLM-produced JSON against a schema that requires `promptTokens` and `completionTokens` before it merges the usage values returned separately by Groq. Those fields therefore have to appear in both the generated content and the upstream usage metadata path.
- The browser request and API server are separate runtime boundaries; CORS defaults to allowing `http://localhost:5173`.

