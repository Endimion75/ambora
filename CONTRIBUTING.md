# Contributing to Ambora Personal

Thank you for your interest in Ambora Personal! Note that the `0.10.0-personal.1` release is currently under a **feature freeze** for personal Windows production use; please check [BACKLOG.md](BACKLOG.md) before starting major changes.

## Ways to Contribute

- **Bug reports** — Found a bug? [Open an issue](https://github.com/Endimion75/ambora/issues/new)
- **Feature requests** — Have an idea? [Open an issue](https://github.com/Endimion75/ambora/issues/new)
- **Code contributions** — Fix bugs or implement approved features via pull requests
- **Documentation** — Improve docs, fix typos, add examples

## Development Setup

### Prerequisites

- Node.js 22.12.0 or later (required by Electron `45.5.0`; Node.js 22 LTS or 24 recommended)
- npm 10.x or later
- Git

### Getting Started

```bash
git clone https://github.com/Endimion75/ambora.git
cd ambora
npm install
npm run dev
```

### Available Commands

```bash
npm run dev          # Start Electron with hot reload
npm run build        # Production build
npm run lint         # Run ESLint
npm run typecheck    # TypeScript strict check
npm run format       # Format with Prettier
npm run format:check # Check formatting
npm run test         # Run tests
```

## Branch Naming

Use descriptive branch names with a prefix:

- `feature/description` — New features
- `fix/description` — Bug fixes
- `docs/description` — Documentation changes
- `refactor/description` — Code refactoring
- `test/description` — Test additions or fixes

## Commit Conventions

We use [Conventional Commits](https://www.conventionalcommits.org/):

- `feat:` — New feature
- `fix:` — Bug fix
- `docs:` — Documentation only
- `chore:` — Maintenance tasks
- `refactor:` — Code refactoring (no feature change)
- `test:` — Adding or updating tests

Examples:

```
feat: add climate reordering via drag-and-drop
fix: resolve crossfade timing on track end
docs: update README with new screenshots
```

## Pull Request Process

1. Fork the repository and create your branch from `main`
2. Make your changes following the code style guidelines below
3. Ensure all checks pass: `npm run lint && npm run typecheck && npm run build`
4. Write a clear PR description explaining what and why
5. Link any related issues

## Code Style

- **TypeScript strict mode** — No `any` types
- **Functional components** with hooks only (no class components)
- **PascalCase** for component files (`ClimateGrid.tsx`)
- **camelCase** for utility files (`campaignStore.ts`)
- **shadcn/ui components** live in `components/ui/` — do not edit them directly
- Formatting is enforced by Prettier via pre-commit hooks

## Architecture

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for an overview of the project architecture and [docs/FORK_COMPARISON.md](docs/FORK_COMPARISON.md) for differences from upstream Ambora `0.10.0`.

## Community Standards

Please be respectful and constructive in issues, discussions, and pull requests.
