# Contributing to Myon

Thank you for your interest in contributing to Myon! This guide covers local setup, architecture conventions, verification checks, and pull request expectations.

## Prerequisites

- **Node.js** `>= 20.0.0` (Node 20 LTS and Node 22 LTS are verified in CI)
- **npm** (ships with Node.js; this repository uses npm workspaces)
- Optional: a local Chromium-based browser (Chrome, Edge, Arc, Brave, or Chromium) if you want to exercise live route snapshot freezing locally (`MYON_BROWSER_PATH` can override auto-detection).

## Repository Layout

```text
.
├── bin/                       # CLI entry (myon.mjs) & cross-platform Skill installer
├── packages/
│   ├── shared/                # Shared domain types & API contracts (@myon/shared)
│   ├── server/                # Local Node.js + Hono daemon, port radar, watcher, freezer (@myon/server)
│   └── web/                   # React 19 + Vite 6 frontend, Porcelain/Obsidian UI, i18n (@myon/web)
├── scripts/                   # Build post-processing & cross-platform test runner
└── .agents/skills/myon/       # Built-in AI Agent Skill & helper scripts
```

## Local Development

Install dependencies from the repository root:

```bash
npm install
```

Run the backend and Vite frontend together with hot reload:

```bash
npm run dev
```

Build all workspaces (`@myon/shared`, `@myon/server`, `@myon/web`):

```bash
npm run build
```

Run the production build locally:

```bash
npm start
# or via the CLI wrapper:
node bin/myon.mjs --no-open
```

To populate two neutral demo projects (`Acme Web` and `UI Kit`) into a fresh Vault directory without touching your default `~/MyonVault`:

```bash
MYON_SEED_DEMO=1 MYON_VAULT_DIR=/tmp/myon-demo node bin/myon.mjs --auto-port --no-open
```

## Verification Before Opening a PR

Please run all checks locally before submitting a pull request:

```bash
npm run typecheck
npm run build
npm test
```

If your change affects `package.json`, `bin/`, build outputs, or docs shipped in the npm package, also verify the tarball contents:

```bash
npm pack --dry-run
```

## Engineering Guidelines

1. **Preserve Local-First Security Invariants**: Do not bind to non-loopback interfaces, do not expose `/api/*` on the preview server, and keep `Host` / CSRF / symlink / upload-limit guards intact. See [SECURITY.md](SECURITY.md).
2. **Cross-Platform Parity**: Keep code compatible with macOS, Linux, and Windows (avoid shell-specific globs, POSIX-only path assumptions, or unguarded OS commands).
3. **Bilingual UI (i18n)**: When adding or updating user-facing strings in `packages/web`, add matching keys to both `packages/web/src/i18n/en.ts` and `packages/web/src/i18n/zh-CN.ts`.
4. **Tests**: Include targeted unit or integration tests in `packages/server/src/**/*.test.ts` for new backend behavior, parsers, security checks, or CLI flags.
5. **Focused Pull Requests**: Keep PRs scoped to a single feature or fix, and use clear commit messages (e.g., `feat:`, `fix:`, `docs:`, `test:`, `chore:`).

## Reporting Bugs & Requesting Features

- For bugs, use the [Bug Report](.github/ISSUE_TEMPLATE/bug_report.md) template.
- For enhancements, use the [Feature Request](.github/ISSUE_TEMPLATE/feature_request.md) template.
- For security issues, please follow [SECURITY.md](SECURITY.md) instead of opening a public issue.
