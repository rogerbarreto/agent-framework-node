# Contributing to `agent-framework-node`

## Prerequisites

- **Node.js:** v22.0.0 LTS or newer
- **npm:** v10+ (ships with Node.js)

## Development Workflow

1. Install workspace dependencies from the repository root:

   ```bash
   npm install
   ```
2. Select the next uncompleted step in [docs/migration-plan/README.md](docs/migration-plan/README.md) and review its detailed specification in [docs/migration-plan/03-step-by-step-phases.md](docs/migration-plan/03-step-by-step-phases.md).
3. Implement the package changes and add focused tests in `packages/<name>/tests/`.
4. Validate compilation, linting, formatting, and tests:

   ```bash
   npm run check
   ```
5. Update the progress tracker in `docs/migration-plan/README.md` in the same pull request or commit series when a step meets all exit criteria.

## Architectural Changes

When proposing a design change that affects cross-package contracts or diverges from `.NET` parity, add an Architectural Decision Record under `docs/decisions/` explaining the context, options considered, decision, and trade-offs.
