<div align="center">
  <br />
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/logo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/logo-light.svg" />
    <img src=".github/assets/logo-light.svg" alt="Myon" width="76" height="76" />
  </picture>
  <h1>Myon</h1>
  <p>
    <strong>Skill + 本地 Web 工作台：帮你在 AI 编程中快速迭代 UI/UX，并统一管好本地开发服务。</strong>
  </p>
  <p>
    对话里自然触发 Skill，既可脱离项目快速出独立 HTML，也可跟随项目挂载真实组件临时路由；<br />
    所有设计稿自动堆叠归档，同时记录项目启动方式一键唤起终端，随时观察和管理本机游离服务。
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
    <a href="README.md">English</a> · <strong>简体中文</strong>
    &nbsp;&nbsp;|&nbsp;&nbsp;
    <a href="#为什么选择-myon">为什么选择 Myon</a> ·
    <a href="#安装与快速开始">快速开始</a> ·
    <a href="#ai-agent-skill">Agent Skill</a> ·
    <a href="#核心能力">核心能力</a> ·
    <a href="#安全隔离与零锁定">安全隔离</a>
  </p>
  <br />
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/hero-light.png" />
    <img src=".github/assets/hero-light.png" alt="Myon 工作台 — 浅色与深色双主题" width="100%" />
  </picture>
</p>

---

## 为什么选择 Myon

Myon 致力于让日常 AI 辅助开发中的 UI 探索与本地服务管理保持清晰有序。相比散落在文件夹与终端里的常见工作流，Myon 的核心优势集中在五点：

| Myon 优势 | 相比常见做法更好的地方 |
| :--- | :--- |
| **按项目自动堆叠版本** | 常见做法容易在目录与浏览器里堆满零散 HTML 文件；Myon 按项目与 `track` 自动把 `v1 → v2 → v3` 收进同一张卡片，提供画廊 / 列表 / 演进三视图与全屏秒切版本。 |
| **真实组件开发路由 + 离线快照** | 临时调试路由在发版清理后往往无法回溯；Myon 支持直连预览 `/__myon/<track>`，定稿清理前可将全部交互状态冻结为离线快照，关服务、删源码都不丢效果。 |
| **项目启动配方 + 原生终端快捷启动** | 跨项目开发常要反复翻找目录和启动命令；Myon 在项目抽屉中记录多步启动配方，一键即可拉起本机终端并自动填入执行。 |
| **全局端口雷达 + AI 会话溯源** | 相比纯端口号列表，Myon 跨 macOS / Linux / Windows 发现监听端口，自动识别 12+ AI 编程工具与 Git worktree 来源，支持原地纳管与安全停服。 |
| **开箱即用的内置 Agent Skill** | 直接融入你现有的 AI 编程工具，一句话即可按项目现有 Design Tokens 生成带多方案切换与调试栏的原型，并自动同步到 Myon。 |

---

## 安装与快速开始

> 环境要求：**Node.js `>= 20.0.0`**。严格本地运行于 `127.0.0.1`，零遥测上报。

### 方式一：通过 `npx` 直接运行（推荐）

```bash
# 1. 启动 Myon 本地 Web 工作台（自动打开 http://127.0.0.1:4820）
npx myon-dev

# 2. 安装内置 AI Agent Skill（自动检测本机已安装的 AI 工具，开启对话生成与目录自动监听）
npx myon-dev install-skill
```

> 建议一并完成第 2 步安装内置 Skill，AI 产出才会按规范自动写入并被 Myon 实时监听同步；具体能力详见 [AI Agent Skill](#ai-agent-skill)。

### 方式二：全局安装

```bash
npm install -g myon-dev
myon
myon install-skill
```

> **想先用示例数据体验界面？** 在空 Vault 下运行 `MYON_SEED_DEMO=1 npx myon-dev`，即可生成中立的示例项目与启动配方。

---

## AI Agent Skill

Myon 内置 Agent Skill（[.agents/skills/myon/SKILL.md](.agents/skills/myon/SKILL.md)）。在对话里直接用 **Myon + 自然语言需求**，AI 会读取项目现有的 Design Tokens，产出可直接预览对比的原型，并按需附带多方案切换、状态检查与参数微调栏，自动按 `v1 → v2 → v3` 同步到工作台。

<p align="center">
  <img src=".github/assets/card-craft-ui.png" alt="在 AI 编程工具中通过 Myon Skill 一句话生成可交互 UI 原型与调试栏" width="100%" />
</p>

```bash
npx myon-dev install-skill
```

安装器会自动识别本机已安装的 **Claude Code**、**Codex**、**Cursor**、**Antigravity**、**Gemini CLI**、**Windsurf**、**OpenCode**、**GitHub Copilot**、**Cline**、**Roo Code**、**Trae** 与 `~/.agents`，不影响未安装的工具，也不会覆盖已有的自定义 `myon` Skill。通过 `npx` 执行时会自动采用独立拷贝，避免缓存清理导致失效。

### Skill 支持的两种探索模式

1. **独立 HTML（`.myon/html/`）**
   - 将自包含原型保存为 `.myon/html/<track>-vN.html`，附带标准 `<meta>` 标签（`myon:title`、`myon:track`、`myon:stage`、`myon:note`）。
   - 适合无需启动开发服务器的快速布局、排版与交互方案对比。
2. **项目开发路由（`/__myon/<track>`）+ 离线快照**
   - 复用项目真实组件与 Design Tokens 挂载 `/__myon/<track>`，注册至 `.myon/routes.json`，在 Myon 内实时预览并在清理前冻结为离线快照。

两种模式可共用同一个 `track`，让早期 HTML 草案与最终真实组件快照干净堆叠在同一张卡片下。

---

## 核心能力

### 1. 项目中心化的 UI 探索工作台
- **原生三视图切换**：在 **画廊**（卡片网格）、**列表**（可展开版本表）与 **演进**（时间线版本流）之间随时切换，自动按 **今天 / 近 7 天 / 更早** 分组。
- **侧栏与卡片双向联动**：悬停左侧项目目录或右侧任意卡片时，另一侧同步高亮呼应；点击目录直接查看该系列的完整演进记录。
- **全屏预览舞台**：支持桌面与移动端视口预设、可收起的底部控制胶囊（`H`）、同系列版本秒切（`⌘[` / `⌘]`）与详情抽屉（`I`）。
- **轻量高效的整理工具**：支持色彩标记、星标、定稿标记、按需查看的 **已归档** 与一键恢复、`⌘K` 命令面板、`⌘F` 页内过滤。
- **深浅双主题与中英双语**：支持一键切换深浅主题（`⌘⇧L`），在左下角偏好面板随时切换 **简体中文 / English / 跟随系统**。

<p align="center">
  <img src=".github/assets/card-stage-evolution.png" alt="版本演进堆叠与全屏预览舞台" width="100%" />
</p>

### 2. 项目开发路由与离线快照
- **真实组件直接预览**：在真实 Vite / Next.js / React 工程里挂载开发期临时路由 `/__myon/<track>`，与静态 HTML 原型并排对比。
- **多状态一键离线冻结**：确认定稿准备清理临时路由时，Agent 调用 Myon 本地冻结引擎将 `window.__MYON_STATES__` 中的全部交互状态打包为离线快照（`playwright-core` 按需加载，平时零冷启动开销）。
- **清理源码不丢预览**：删除临时路由代码后，卡片原位切换为蓝色离线状态，无需启动开发服务也能随时交互回看。

### 3. 项目启动配方与原生终端快捷启动
- **项目外观与启动配方收在一只抽屉里**：为每个项目自定义 12 种颜色与 21 枚图标，一键定位仓库目录（`Finder` / `复制 cd`），并保存可复用的 **启动配方**（工作目录、有序启动命令、访问入口与备注）。
- **一键唤起本机终端快速填入**：点击 **启动** 或 **唤起终端**，直接打开你偏好的原生终端（支持 `Terminal`、`iTerm2`、`Ghostty`、`Warp`、`WezTerm`、`Kitty`、`Alacritty` 与 `Windows Terminal`），自动进入目录并填入执行，保留完整的 Shell 环境与实时日志。
- **常用控制一步到位**：在抽屉内直接打开入口链接、重启或安全停止运行中的服务。

<p align="center">
  <img src=".github/assets/card-launch-recipes.png" alt="项目详情抽屉自定义图标颜色、启动配方与原生终端快捷启动" width="100%" />
</p>

### 4. 全局端口雷达与 AI 会话溯源
- **按需自适应刷新**：查看雷达时秒级刷新，后台自动降频，无页面连接时完全暂停，零后台进程消耗。
- **AI 工具与 Worktree 溯源**：自动识别 **Claude Code**、**Codex**、**Cursor**、**Antigravity**、**Windsurf**、**Gemini**、**Copilot**、**OpenCode**、**Aider**、**Cline**、**Trae** 与 **Goose** 会话，以及 Git worktree 与临时目录。
- **顺手纳管与安全停服**：支持在 **端口雷达 → 项目详情 → 服务详情** 间层叠跳转与返回、将游离端口一键纳管进已有或新建项目，并通过二次确认按进程树安全停服（自动保护系统进程与 Myon 自身）。

<p align="center">
  <img src=".github/assets/card-port-radar.png" alt="全局端口雷达与 Claude Code / Codex 会话溯源" width="100%" />
</p>

---

## 安全隔离与零锁定

在本地预览 AI 生成或外部导入的 HTML 原型需要清晰的安全边界与透明的数据存放，Myon 默认提供以下保障：

- **纯本地文件、零锁定**：所有原型、快照与元数据均以普通 HTML 和 JSON 存放在项目 `.myon/` 与 `~/MyonVault` 中，无数据库黑盒，随时可卸载不丢任何文件。
- **仅绑定本地回环**：严格监听 `127.0.0.1`，绝不暴露到局域网或公网。
- **预览端口同源隔离**：所有 HTML 预览（`/vault/*` 与 `/live/*`）由独立本地端口（默认 `port + 1`）提供，不挂载任何 `/api/*` 接口，原型内脚本无法同源调用控制 API；全屏快捷键（`Esc`、`⌘[`、`⌘]`）通过校验来源的 `postMessage` 桥转发。
- **防 DNS 重绑定与跨站请求拦截**：校验回环 `Host` 头并在写接口上拦截跨站请求。
- **路径与上传防护**：防止软链接越界读取，并对文件上传设置数量与体积上限（`500` 文件 / 单文件 `20 MB` / 总量 `50 MB`）。

完整安全模型与漏洞披露说明见 [SECURITY.md](SECURITY.md)。

---

## 参考文档

<details>
<summary><strong>CLI 参数与环境变量</strong></summary>

<br />

```text
Usage:
  myon [options]
  myon install-skill [--copy]
```

| 参数 | 说明 | 默认值 |
| :--- | :--- | :--- |
| `-p, --port <number>` | 主服务端口（`1–65535`） | `MYON_PORT` 或 `4820` |
| `--preview-port <number>` | 独立预览服务端口（`1–65535`） | `port + 1` |
| `--vault <dir>` | 覆盖 Vault 目录（支持 `~`） | `MYON_VAULT_DIR` 或 `~/MyonVault` |
| `--open` / `--no-open` | 控制启动时是否自动打开浏览器 | CLI 默认开启（`MYON_AUTO_OPEN=0` 关闭） |
| `--auto-port` | 端口冲突时自动顺延至下一组空闲主/预览端口对 | 关闭 |
| `install-skill [--copy]` | 安装内置 AI Agent Skill（`--copy` 强制使用独立拷贝） | `npx` 下自动拷贝，否则优先软链 |
| `-v, --version` | 显示 Myon 版本号并退出 | — |
| `-h, --help` | 显示帮助信息并退出 | — |

示例：

```bash
myon --port 4900 --no-open
myon --auto-port
myon --vault ~/Projects/MyonVault --preview-port 4950
```

| 环境变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `MYON_PORT` | `4820` | 主回环服务端口（`0` 为系统分配临时端口）。 |
| `MYON_PREVIEW_PORT` | `port + 1` | 独立回环预览端口（`0` 为系统分配临时端口）。 |
| `MYON_VAULT_DIR` | `~/MyonVault` | 离线快照与 `manifest.json` 存放目录。 |
| `MYON_AUTO_OPEN` | CLI 默认 `1` | 设为 `0` 禁用自动打开浏览器。 |
| `MYON_AUTO_PORT` | 未设置 | 设为 `1` 时端口冲突自动探测最多 30 组空闲端口对。 |
| `MYON_BROWSER_PATH` | 自动检测 | 指定用于冻结路由的 Chromium 浏览器路径（Chrome / Edge / Arc / Brave / Chromium）。 |
| `MYON_DEV_ORIGINS` | 未设置 | 本地开发时额外放行的逗号分隔可信 Origin 列表。 |
| `MYON_SEED_DEMO` | 未设置 | 空 Vault 时设为 `1` 生成中立示例项目。 |
| `MYON_WATCH_ROOTS` | 未设置 | 逗号分隔的初始监听根目录列表，适用于自动化初始化。 |

</details>

<details>
<summary><strong>快捷键一览（macOS / Linux / Windows）</strong></summary>

<br />

| macOS | Linux / Windows | 作用域 | 功能 |
| :--- | :--- | :--- | :--- |
| `⌘K` | `Ctrl+K` | 全局 | 打开 / 关闭命令面板 |
| `⌘F` | `Ctrl+F` | 工作区 | 聚焦并全选页内筛选框（`Esc` 清空并失焦） |
| `⌘B` | `Ctrl+B` | 全局 | 折叠 / 展开左侧导航栏 |
| `⌘I` | `Ctrl+I` | 全局 | 打开导入中心（HTML / 监听目录） |
| `⌘⇧L` | `Ctrl+Shift+L` | 全局 | 切换浅色 / 深色主题 |
| `Esc` | `Esc` | 全局 / 舞台 | 逐层关闭抽屉、弹窗或退出全屏预览 |
| `H` | `H` | 舞台 | 切换底部精简控制胶囊 |
| `I` | `I` | 舞台 | 打开 / 关闭当前原型详情抽屉 |
| `⌘[` / `⌘]` | `Ctrl+[` / `Ctrl+]` | 舞台 | 切换同一 track 下的上一版 / 下一版 |

> 即使焦点位于跨源隔离的预览 iframe 内，`Esc`、`⌘[` / `Ctrl+[` 与 `⌘]` / `Ctrl+]` 依然有效。

</details>

<details>
<summary><strong>全平台支持矩阵（macOS / Linux / Windows）</strong></summary>

<br />

| 能力 | macOS | Linux | Windows |
| :--- | :--- | :--- | :--- |
| **端口雷达** | `lsof` + `ps` | `ss -tlnpH` + `/proc/<pid>`（自动回退 `lsof`） | `netstat -ano -p TCP` + PowerShell CIM + 系统进程保护 |
| **终端启动** | Terminal *（默认）*、iTerm2、Ghostty、Warp、WezTerm、Kitty、Alacritty | System *（默认）*、Kitty、Alacritty、WezTerm、Ghostty、GNOME Terminal、Konsole | Windows Terminal *（默认）*、PowerShell、CMD |
| **目录定位** | Finder（`open -R`） | 桌面文件管理器（`xdg-open`） | 资源管理器（`explorer.exe /select,`） |
| **剪贴板** | `pbcopy` | `wl-copy` → `xclip` → `xsel` | PowerShell `Set-Clipboard` → `clip.exe` |
| **进程树停止** | 子进程优先 `SIGTERM` / `SIGKILL` | 子进程优先 `SIGTERM` / `SIGKILL` | `taskkill /T` |
| **导入方式** | 原生文件选择器（`osascript`）+ 路径粘贴、拖拽与上传 | 路径粘贴、拖拽与浏览器上传 | 路径粘贴、拖拽与浏览器上传 |
| **文件监听** | 递归 `fs.watch` | 递归 `fs.watch` + 逐目录降级 | 递归 `fs.watch` |
| **Skill 安装器** | 目录 `symlink`（`npx` 下自动独立拷贝） | 目录 `symlink`（`npx` 下自动独立拷贝） | `symlink` → NTFS `junction` → 独立拷贝 |

</details>

<details>
<summary><strong>项目架构与源码开发</strong></summary>

<br />

```text
.
├── bin/
│   ├── myon.mjs               # CLI 入口与信号转发
│   └── install-skill.mjs      # 跨平台 AI Agent Skill 安装器
├── packages/
│   ├── shared/                # 共享类型与 API 契约（@myon/shared）
│   ├── server/                # Node.js + Hono 后端、预览隔离、端口雷达、文件监听与冻结引擎（@myon/server）
│   └── web/                   # React 19 + Vite 6 工作台界面与双语 i18n（@myon/web）
├── scripts/                   # 构建辅助脚本与跨平台测试运行器
└── .agents/skills/myon/       # 内置 AI Agent Skill 与辅助脚本
```

```bash
git clone https://github.com/sawtone/myon.git
cd myon
npm install
npm run dev           # 启动后端与 Vite 前端热重载
npm run typecheck     # 全量 TypeScript 类型检查
npm run build         # 构建 @myon/shared、@myon/server 与 @myon/web
npm test              # 运行服务端、安全、跨平台与 CLI 全量测试
```

</details>

---

## 社区与许可

- **安全策略**：[SECURITY.md](SECURITY.md)
- **参与贡献**：[CONTRIBUTING.md](CONTRIBUTING.md)
- **更新日志**：[CHANGELOG.md](CHANGELOG.md)
- **开源协议**：基于 [MIT License](LICENSE) 发布。
