# Changelog

All notable changes to Myon will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-26

Initial open-source release of **Myon**, a local-first UI/UX exploration workbench and development service control tower.

### Added

- **Project-Centric UI/UX Exploration Workbench**:
  - Manage standalone HTML prototypes (`.myon/html/`), in-project Dev Routes (`/__myon/<track>`), and multi-state offline frozen snapshots (`~/MyonVault`) stacked by `track` per project.
  - Fullscreen immersive stage with viewport presets, version switcher, track color tagging, and keyboard navigation (`⌘K`/`Ctrl+K`, `⌘B`/`Ctrl+B`, `⌘I`/`Ctrl+I`, `⌘⇧L`/`Ctrl+Shift+L`, `Esc`, `H`, `I`, `⌘[`/`⌘]`).
  - Porcelain (Light) and Obsidian (Dark) themes with built-in bilingual UI (`English` / `简体中文` / Auto).
- **Offline Multi-State Route Freeze Engine**:
  - Lazy-loaded `playwright-core` integration (`optionalDependencies`) with serialized freeze queue, parallel stylesheet asset inlining, cross-state `data:` URI deduplication, and `MYON_BROWSER_PATH` override.
- **Cross-Platform Global Port Radar & Service Control Tower**:
  - Adaptive polling lifecycle (`paused` with zero background spawns when no clients are connected, `idle` 15s, `normal` 8s, `active` 2.5s), PID metadata caching, and jitter-free SSE broadcasts.
  - Native port scanning across macOS (`lsof` + `ps`), Linux (`ss -tlnpH` + `/proc` with `lsof` fallback), and Windows (`netstat -ano -p TCP` + PowerShell CIM batch query + system process protection).
  - AI coding agent & session context discovery (Claude Code, Codex, Cursor, Antigravity, Aider, OpenCode, Git worktrees, temporary directories) with two-beat safe process tree cleanup.
  - Cross-platform terminal launcher, clipboard copy, and file manager reveal across macOS, Linux, and Windows.
- **Local-First Security Hardening**:
  - Strict `127.0.0.1` loopback binding with isolated preview origin (`port + 1`) for `/vault/*` and `/live/*` and minimal `postMessage` stage hotkey bridge.
  - Loopback `Host` guard (anti-DNS rebinding) and `Sec-Fetch-Site` / `Origin` / `Referer` CSRF guard (with `MYON_DEV_ORIGINS` dev support).
  - Streaming static file server with `ETag`/`304`, `HEAD`/`Range 206`, streaming gzip, and `realpath` + `O_NOFOLLOW` symlink confinement.
  - Multipart upload support with hard limits (`500` files, `20 MB` per file, `50 MB` total, HTTP `413`).
- **CLI, AI Agent Skill & Single-Package Distribution**:
  - Zero-dependency CLI (`myon`) with `-p/--port`, `--preview-port`, `--vault`, `--open`/`--no-open`, `--auto-port`, `-v/--version`, `-h/--help`, and `myon install-skill [--copy]`, plus friendly port conflict guidance and automatic port-pair healing.
  - Cross-platform `myon install-skill` installer with `symlink` -> Windows `junction` -> managed `copy` fallback (auto-copy under `npx`) and existing custom directory protection.
  - Single-package npm publishing setup (`npx myon-dev` / `npm install -g myon-dev`) with neutral `MYON_SEED_DEMO=1` sample projects (`Acme Web`, `UI Kit`).
  - Tri-platform GitHub Actions CI matrix (`macos-latest`, `ubuntu-latest`, `windows-latest` × Node `20`, `22`) and bilingual open-source community documentation.
