# Existing Technology Stack

## Languages and runtime requirements

- TypeScript for backend and frontend source.
- Backend TypeScript targets ES2022 and compiles as CommonJS. Frontend TypeScript targets ES2020 and uses ESNext modules with Vite bundler resolution.
- No Node.js `engines` version is declared in the root or workspace package manifests. `@types/node` is pinned through the lockfile at 20.19.13, which is a type package and does not declare the actual runtime.
- The backend package uses `node-fetch` 3.3.2 while its TypeScript output format is CommonJS. `node-fetch` v3 is ESM-only; the current CommonJS build/runtime pairing is a compatibility point to verify.

## Frameworks and tools

- Frontend: React 18, React DOM 18, Vite 5, and `@vitejs/plugin-react`.
- Backend: Express 4 with CORS middleware, dotenv configuration loading, Zod request/response validation, and `node-fetch` for the upstream API request.
- Workspace scripts: `concurrently` for local development; `tsx` watch mode for the backend development server.
- TypeScript compiler: 5.9.2 resolved in `package-lock.json`.
- No ORM, database driver, message broker, or authentication framework was found.

## Direct dependencies

Versions below distinguish the declared semver range from the version resolved in `package-lock.json`.

### Workspace root

| Package | Declared | Locked |
|---|---:|---:|
| `concurrently` | `^8.2.2` | 8.2.2 |

### Backend

| Package | Declared | Locked |
|---|---:|---:|
| `express` | `^4.18.2` | 4.21.2 |
| `cors` | `^2.8.5` | 2.8.5 |
| `dotenv` | `^16.4.5` | 16.6.1 |
| `node-fetch` | `^3.3.2` | 3.3.2 |
| `zod` | `^3.22.4` | 3.25.76 |
| `@types/express` | `^4.17.21` | 4.17.23 |
| `@types/cors` | `^2.8.17` | 2.8.19 |
| `@types/node` | `^20.11.30` | 20.19.13 |
| `tsx` | `^4.7.1` | 4.20.5 |
| `typescript` | `^5.4.2` | 5.9.2 |

### Frontend

| Package | Declared | Locked |
|---|---:|---:|
| `react` | `^18.2.0` | 18.3.1 |
| `react-dom` | `^18.2.0` | 18.3.1 |
| `@types/react` | `^18.2.66` | 18.3.24 |
| `@types/react-dom` | `^18.2.22` | 18.3.7 |
| `@vitejs/plugin-react` | `^4.2.1` | 4.7.0 |
| `typescript` | `^5.2.2` | 5.9.2 |
| `vite` | `^5.2.0` | 5.4.20 |

## Runtime configuration

- Backend: `PORT` (default 8080), `CORS_ORIGIN` (default `http://localhost:5173`), `groq_API_KEY`, `groq_API_BASE` (default Groq OpenAI-compatible API URL), and `groq_MODEL` (default `llama3-8b-8192`).
- Backend loads the root `.env` relative to the server module.
- Frontend: `VITE_API_BASE_URL` (fallback `http://localhost:8081/api`).
- The root `.env` currently configures the backend port as 8090, which differs from the frontend fallback port.

