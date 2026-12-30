<div align="center">
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/logo-light.svg" />
    <img src=".github/assets/logo-light.svg" alt="Myon" width="76" height="76" />
  </picture>
  <h1>Myon</h1>
  <p>
    <strong>An AI Agent Skill + local Web workbench for rapid UI/UX iteration and local dev service control.</strong>
  </p>
  <p>
    Trigger the Skill naturally in any prompt — iterate via standalone HTML or real-component project routes, keep every draft stacked and archived,<br />
    and manage project launch recipes, one-click terminal startup, and loose dev ports in one place.
  </p>

  <p>
    <a href="https://www.npmjs.com/package/myon-dev"><img src="https://img.shields.io/npm/v/myon-dev?style=flat-square&color=2563eb&label=npm" alt="npm version" /></a>
    <a href="https://github.com/sawtone/myon/actions"><img src="https://img.shields.io/github/actions/workflow/status/sawtone/myon/ci.yml?style=flat-square&color=059669&label=CI" alt="CI status" /></a>
    <img src="https://img.shields.io/badge/node-%3E%3D20-0d9488?style=flat-square" alt="Node >= 20" />
    <img src="https://img.shields.io/badge/macOS%20%7C%20Linux%20%7C%20Windows-1e293b?style=flat-square" alt="macOS | Linux | Windows" />
    <img src="https://img.shields.io/badge/AI_Agents-12%2B-6366f1?style=flat-square" alt="12+ AI Agents" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-475569?style=flat-square" alt="MIT License" /></a>
  </p>

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#why-choose-myon">Why Myon</a> ·
    <a href="#quick-start">Quick Start</a> ·
    <a href="#ai-agent-skill">Agent Skill</a> ·
    <a href="#core-features">Features</a> ·
    <a href="#security--local-first-storage">Security</a>
  </p>
  <br />
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.png" />
    <img src=".github/assets/hero-light.png" alt="Myon Workbench in Light and Dark themes" width="100%" />
  </picture>
</p>

---

## Why Choose Myon

Myon is built to keep UI iteration and local dev servers calm and organized alongside AI coding tools. Five core capabilities set it apart:

| Myon Advantage | Where It Goes Further |
| :--- | :--- |
| **Automatic Version Stacking by Project** | Instead of scattering standalone HTML files across folders and browser tabs, Myon groups every `v1 → v2 → v3` draft under one project card with Gallery, List, Timeline views, and instant fullscreen version flipping. |
| **Real-Component Dev Routes + Offline Snapshots** | Rather than losing temporary debug routes once they are cleaned up before shipping, Myon previews `/__myon/<track>` live and freezes all interactive states into an offline snapshot before removal. |
| **Reusable Launch Recipes & Native Terminal Startup** | Instead of looking up start commands and directories every morning, Myon stores per-project startup steps in a slide-over drawer and fills them straight into your native terminal in one click. |
| **Global Port Radar with AI Session Attribution** | Beyond plain port lists, Myon discovers listening ports across macOS, Linux, and Windows, attributes them to 12+ AI coding agents and Git worktrees, adopts them into projects, and stops process trees safely. |
| **Built-in AI Agent Skill** | Works directly with your existing AI coding tools — one prompt generates design-token-faithful prototypes with built-in variant switchers and tweak bars, synced straight into Myon. |

---

## Quick Start

> Requires **Node.js `>= 20.0.0`**. Runs strictly locally on `127.0.0.1` with zero telemetry.

### Option 1: Run Instantly with `npx` (Recommended)

```bash
# 1. Start Myon Web Workbench (opens http://127.0.0.1:4820 automatically)
npx myon-dev

# 2. Install the built-in AI Agent Skill (auto-detects installed AI tools & unlocks automatic directory watching)
npx myon-dev install-skill
```

> Completing Step 2 is recommended so your AI coding agent generates prototypes straight into Myon's watched directories with automatic versioning — see [AI Agent Skill](#ai-agent-skill).

### Option 2: Install Globally

```bash
npm install -g myon-dev
myon
myon install-skill
```

> **Want to explore with sample data first?** Run `MYON_SEED_DEMO=1 npx myon-dev` on an empty Vault to seed neutral sample projects and launch recipes.

---

## AI Agent Skill

Myon includes a built-in skill at [.agents/skills/myon/SKILL.md](.agents/skills/myon/SKILL.md). Simply mention **Myon + your natural-language request** in chat — your AI agent reads your project's design tokens, builds interactive prototypes with variant switchers, state checks, and live tweak controls, and automatically versions (`v1 → v2 → v3`) and syncs them to your workbench.

<p align="center">
  <img src=".github/assets/card-craft-ui.png" alt="Prompting an AI coding harness with Myon Skill to build interactive UI explorations" width="100%" />
</p>

```bash
npx myon-dev install-skill
```

The installer automatically detects installed agent directories across **Claude Code**, **Codex**, **Cursor**, **Antigravity**, **Gemini CLI**, **Windsurf**, **OpenCode**, **GitHub Copilot**, **Cline**, **Roo Code**, **Trae**, and `~/.agents` without touching uninstalled tools or overwriting existing custom `myon` skills. When run via `npx`, it installs a self-contained copy so cache cleanup never breaks the skill.

### Two Exploration Modes

1. **Standalone HTML (`.myon/html/`)**
   - Saves self-contained drafts as `.myon/html/<track>-vN.html` with standard `<meta>` tags (`myon:title`, `myon:track`, `myon:stage`, `myon:note`).
   - Ideal for quick layout, typography, and interaction exploration without starting a dev server.
2. **Project Dev Route (`/__myon/<track>`) + Offline Snapshot**
   - Mounts `/__myon/<track>` using your project's real components and tokens, registers it in `.myon/routes.json`, previews live in Myon, and freezes an offline snapshot before cleanup.

Both modes share the same `track`, so early HTML drafts and final component snapshots stack cleanly on one card.

---

## Core Features

### 1. Project-Centric UI Exploration Workbench
- **Three Views, One Timeline**: Switch between **Gallery** (card grid), **List** (expandable version table), and **Timeline** (chronological version stream), automatically grouped by **Today / Last 7 Days / Earlier**.
- **Sidebar & Card Linking**: Hovering a sidebar folder or card highlights its counterpart on the other side; clicking any folder opens its full version history.
- **Fullscreen Preview Stage**: Review prototypes distraction-free with desktop/mobile viewport presets, a collapsible bottom capsule (`H`), quick version flipping (`⌘[` / `⌘]`), and a detail drawer (`I`).
- **Fast Organization**: Color tags, stars, `Final` markers, on-demand **Archived** view with one-click restore, `⌘K` Command Palette, and `⌘F` instant filtering.
- **Light & Dark Themes + Bilingual UI**: Switch Light/Dark themes (`⌘⇧L`) and **English / 简体中文 / Auto** directly from the bottom-left preferences popover.

<p align="center">
  <img src=".github/assets/card-stage-evolution.png" alt="Timeline version stacking and 1:1 fullscreen preview stage" width="100%" />
</p>

### 2. Project Dev Routes & Offline Snapshots
- **Real Components in Context**: Mount temporary dev routes at `/__myon/<track>` inside your Vite, Next.js, or React app and compare them side-by-side with static HTML drafts.
- **Multi-State Offline Freeze**: When a Dev Route is finalized and ready for cleanup, your AI agent calls Myon's local freeze engine to capture all states declared in `window.__MYON_STATES__` into an offline snapshot (`playwright-core` loads on demand with zero cold-start overhead).
- **Clean Repo, Preserved History**: After removing the temporary route from your codebase, the card stays in place as an offline **Dev Route** (blue dot) and remains interactive with no dev server running.

### 3. Project Launch Recipes & Native Terminal Startup
- **Project Details & Recipes in One Drawer**: Give each project a custom color (12 presets) and icon (21 choices), jump to its repo (`Finder` / `Copy cd`), and save reusable **Launch Recipes** (working directory, ordered commands, entry URLs, and notes).
- **One-Click Native Terminal Fill & Run**: Click **Start** or **Open Terminal** to launch your preferred terminal (`Terminal`, `iTerm2`, `Ghostty`, `Warp`, `WezTerm`, `Kitty`, `Alacritty`, or `Windows Terminal`), `cd` into the project, and run the recorded steps with your real shell environment and live logs.
- **Direct Service Actions**: Open entry URLs, restart, or safely stop running services right from the drawer.

<p align="center">
  <img src=".github/assets/card-launch-recipes.png" alt="Project Details drawer with icon and color picker, launch recipes, and native terminal launch" width="100%" />
</p>

### 4. Global Port Radar & AI Session Attribution
- **Adaptive Refresh**: Polls quickly while the radar drawer is open, slows down in the background, and pauses completely with zero background process calls when no browser tab is connected.
- **AI Agent & Worktree Attribution**: Identifies ports started by **Claude Code**, **Codex**, **Cursor**, **Antigravity**, **Windsurf**, **Gemini**, **Copilot**, **OpenCode**, **Aider**, **Cline**, **Trae**, and **Goose**, as well as Git worktrees and temporary directories.
- **Adopt or Stop Safely**: Jump between **Port Radar → Project Details → Service Details**, adopt loose ports into existing or new projects, and stop process trees with two-step confirmation that protects system processes and Myon itself.

<p align="center">
  <img src=".github/assets/card-port-radar.png" alt="Global Port Radar with Claude Code and Codex session attribution" width="100%" />
</p>

---

## Security & Local-First Storage

Previewing AI-generated or local HTML prototypes requires clear isolation and transparent local storage. Myon enforces these boundaries by default:

- **Plain Files, Zero Lock-In**: Every prototype, snapshot, and metadata record lives as standard HTML and JSON inside your repo's `.myon/` directory and `~/MyonVault` — no proprietary database, and you can uninstall anytime without losing a single file.
- **Loopback Only**: Binds strictly to `127.0.0.1` and is never exposed to your LAN or external network.
- **Isolated Preview Origin**: Serves all HTML previews (`/vault/*` and `/live/*`) from a separate loopback port (`port + 1` by default) with no `/api/*` routes, so previewed code cannot call control APIs same-origin. Stage shortcuts (`Esc`, `⌘[`, `⌘]`) pass through an origin-checked `postMessage` bridge.
- **DNS Rebinding & CSRF Protection**: Validates loopback `Host` headers and cross-site request headers on mutating endpoints.
- **Path & Upload Guards**: Prevents symlink escapes outside project roots and caps uploads (`500` files, `20 MB` per file, `50 MB` total).

See [SECURITY.md](SECURITY.md) for the full security model and disclosure policy.

---

## Reference

<details>
<summary><strong>CLI Options &amp; Environment Variables</strong></summary>

<br />

```text
Usage:
  myon [options]
  myon install-skill [--copy]
```

| Option | Description | Default |
| :--- | :--- | :--- |
| `-p, --port <number>` | Main server port (`1–65535`) | `MYON_PORT` or `4820` |
| `--preview-port <number>` | Isolated preview server port (`1–65535`) | `port + 1` |
| `--vault <dir>` | Override Vault directory (supports `~`) | `MYON_VAULT_DIR` or `~/MyonVault` |
| `--open` / `--no-open` | Control browser auto-open on startup | `--open` in CLI (`MYON_AUTO_OPEN=0` to disable) |
| `--auto-port` | Automatically probe next free main + preview port pair on conflict | Disabled |
| `install-skill [--copy]` | Install built-in AI Agent Skill (`--copy` forces managed copy) | Auto-copy under `npx`, symlink otherwise |
| `-v, --version` | Show Myon version and exit | — |
| `-h, --help` | Show help message and exit | — |

Examples:

```bash
myon --port 4900 --no-open
myon --auto-port
myon --vault ~/Projects/MyonVault --preview-port 4950
```

| Environment Variable | Default | Description |
| :--- | :--- | :--- |
| `MYON_PORT` | `4820` | Main loopback server port (`0` for an OS-assigned port). |
| `MYON_PREVIEW_PORT` | `port + 1` | Isolated loopback preview port (`0` for an OS-assigned port). |
| `MYON_VAULT_DIR` | `~/MyonVault` | Directory storing frozen snapshots and `manifest.json`. |
| `MYON_AUTO_OPEN` | `1` via CLI | Set to `0` to disable auto-opening the browser. |
| `MYON_AUTO_PORT` | unset | Set to `1` to probe up to 30 free port pairs on conflict. |
| `MYON_BROWSER_PATH` | auto-detected | Explicit Chromium browser path (Chrome, Edge, Arc, Brave, Chromium) for freezing routes. |
| `MYON_DEV_ORIGINS` | unset | Comma-separated extra trusted origins for local development. |
| `MYON_SEED_DEMO` | unset | Set to `1` on an empty Vault to seed neutral sample projects. |
| `MYON_WATCH_ROOTS` | unset | Comma-separated initial watch directories for automated setup. |

</details>

<details>
<summary><strong>Keyboard Shortcuts (macOS / Linux / Windows)</strong></summary>

<br />

| macOS | Linux / Windows | Scope | Action |
| :--- | :--- | :--- | :--- |
| `⌘K` | `Ctrl+K` | Global | Toggle Command Palette |
| `⌘F` | `Ctrl+F` | Workspace | Focus & select in-view filter (`Esc` clears/blurs) |
| `⌘B` | `Ctrl+B` | Global | Toggle sidebar |
| `⌘I` | `Ctrl+I` | Global | Open Import Hub (HTML / Watch Directories) |
| `⌘⇧L` | `Ctrl+Shift+L` | Global | Toggle Light / Dark theme |
| `Esc` | `Esc` | Global / Stage | Close top drawer, dialog, or fullscreen stage |
| `H` | `H` | Stage | Toggle compact stage control pill |
| `I` | `I` | Stage | Toggle artifact detail drawer |
| `⌘[` / `⌘]` | `Ctrl+[` / `Ctrl+]` | Stage | Switch to previous / next version in the same track |

> `Esc`, `⌘[` / `Ctrl+[`, and `⌘]` / `Ctrl+]` work even when focus is inside the isolated preview iframe.

</details>

<details>
<summary><strong>Cross-Platform Support Matrix (macOS / Linux / Windows)</strong></summary>

<br />

| Capability | macOS | Linux | Windows |
| :--- | :--- | :--- | :--- |
| **Port Radar** | `lsof` + `ps` | `ss -tlnpH` + `/proc/<pid>` (`lsof` fallback) | `netstat -ano -p TCP` + PowerShell CIM + system process guard |
| **Terminal Launch** | Terminal *(default)*, iTerm2, Ghostty, Warp, WezTerm, Kitty, Alacritty | System *(default)*, Kitty, Alacritty, WezTerm, Ghostty, GNOME Terminal, Konsole | Windows Terminal *(default)*, PowerShell, CMD |
| **File Reveal** | Finder (`open -R`) | Desktop file manager (`xdg-open`) | Explorer (`explorer.exe /select,`) |
| **Clipboard** | `pbcopy` | `wl-copy` → `xclip` → `xsel` | PowerShell `Set-Clipboard` → `clip.exe` |
| **Process Tree Stop** | Descendant-first `SIGTERM` / `SIGKILL` | Descendant-first `SIGTERM` / `SIGKILL` | `taskkill /T` |
| **Import Picker** | Native picker (`osascript`) + paste, drag-drop & upload | Path paste, drag-drop & browser upload | Path paste, drag-drop & browser upload |
| **File Watching** | Recursive `fs.watch` | Recursive `fs.watch` + per-dir fallback | Recursive `fs.watch` |
| **Skill Installer** | Directory `symlink` (managed `copy` under `npx`) | Directory `symlink` (managed `copy` under `npx`) | `symlink` → NTFS `junction` → managed `copy` |

</details>

<details>
<summary><strong>Architecture &amp; Development from Source</strong></summary>

<br />

```text
.
├── bin/
│   ├── myon.mjs               # CLI entry and signal forwarder
│   └── install-skill.mjs      # Cross-platform AI Agent Skill installer
├── packages/
│   ├── shared/                # Shared domain types and API contracts (@myon/shared)
│   ├── server/                # Node.js + Hono server, preview isolation, port radar, watcher, freezer (@myon/server)
│   └── web/                   # React 19 + Vite 6 workbench UI and bilingual i18n (@myon/web)
├── scripts/                   # Build helper and cross-platform test runner
└── .agents/skills/myon/       # Built-in AI Agent Skill and helper scripts
```

```bash
git clone https://github.com/sawtone/myon.git
cd myon
npm install
npm run dev           # Backend + Vite frontend with hot reload
npm run typecheck     # Type-check all three workspaces
npm run build         # Build @myon/shared, @myon/server, and @myon/web
npm test              # Full server, security, platform, and CLI test suite
```

</details>

---

## Community & License

- **Security Policy**: [SECURITY.md](SECURITY.md)
- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md)
- **Changelog**: [CHANGELOG.md](CHANGELOG.md)
- **License**: Released under the [MIT License](LICENSE).
