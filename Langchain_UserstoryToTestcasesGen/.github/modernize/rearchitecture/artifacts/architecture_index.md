# Architecture Index

## Implementation Guide

This index is not the full contract. Do not implement from this file alone; follow the artifact paths below.

### Global artifacts

- `unit_graph.yaml`
  - Who reads: all implementation workers.
  - Use for: externally triggered units, source anchors, signatures, dependencies, and shared references.
  - How to consume: locate the assigned unit and preserve its declared entrypoint and dependencies.
- `wire_contracts.yaml`
  - Who reads: workers changing API behavior.
  - Use for: current REST request/response/error shapes.
  - How to consume: read rows matching the assigned unit; these record existing contracts because no migration target was requested.
- `shared_modules.yaml`
  - Who reads: workers touching the backend HTTP bootstrap.
  - Use for: shared Express app/listener fields and their consumers.
  - How to consume: filter `used_by_units` for the assigned unit.
- `cross_unit_state.yaml`
  - Who reads: all implementation workers.
  - Use for: implicit state transfer between units.
  - How to consume: currently `flows` is empty; reassess if sessions, persistence, or shared state are introduced.
- `project-structure.md`
  - Who reads: all implementation workers.
  - Use for: module boundaries, layer roles, entrypoints, and observed integration/configuration behavior.
- `tech-stack.md`
  - Who reads: all implementation workers.
  - Use for: existing runtime, compiler, frameworks, and locked dependency versions.

No `migration_boundary.yaml`, `seams.yaml`, or `data-model.md` is produced: no rewrite target or declared partial-migration cut was specified, and the source contains no persistence/entity model.

### Unit: `story-to-tests-page`

- External trigger: browser navigation to the root page.
- Must read:
  - `units/story-to-tests-page/behavior.yaml` — page validation, loading, error, result, and expansion behavior.
  - `units/story-to-tests-page/bindings.yaml` — HTML/React bootstrap and API base URL configuration.
  - `units/story-to-tests-page/unit_decomposition.yaml` — advisory split candidates only (`commit: false`).
- Relevant global rows:
  - `wire_contracts.yaml`: generation API contract via `depends_on`.
  - `shared_modules.yaml`: none.
  - `cross_unit_state.yaml`: flows touching the page (currently none).
- Before DONE report: artifact paths read, preserved branches/side effects, unresolved contracts, and verification evidence.

### Unit: `generate-test-cases`

- External trigger: `POST /api/generate-tests`.
- Must read:
  - `units/generate-test-cases/behavior.yaml` — validation, upstream call, malformed response, and HTTP error outcomes.
  - `units/generate-test-cases/bindings.yaml` — Express route binding and Groq runtime configuration.
  - `units/generate-test-cases/unit_decomposition.yaml` — advisory split candidates only (`commit: false`).
- Relevant global rows:
  - `wire_contracts.yaml`: rows where `unit == generate-test-cases`.
  - `shared_modules.yaml`: rows where `used_by_units` includes `generate-test-cases`.
  - `cross_unit_state.yaml`: flows where writer or reader is `generate-test-cases` (currently none).
- Before DONE report: artifact paths read, preserved request/response/error contracts, unresolved upstream behavior, and verification evidence.

### Unit: `health-check`

- External trigger: `GET /api/health`.
- Must read:
  - `units/health-check/behavior.yaml` — response and unknown-route behavior.
  - `units/health-check/bindings.yaml` — Express route and listener port.
  - `units/health-check/unit_decomposition.yaml` — advisory split candidates only (`commit: false`).
- Relevant global rows:
  - `wire_contracts.yaml`: rows where `unit == health-check`.
  - `shared_modules.yaml`: rows where `used_by_units` includes `health-check`.
  - `cross_unit_state.yaml`: flows where writer or reader is `health-check` (currently none).
- Before DONE report: artifact paths read, preserved response shape, unresolved contracts, and verification evidence.

