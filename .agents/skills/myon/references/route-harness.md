# 模式 B · 开发态路由隔离

先看现有入口、Router、全局样式和启动脚本。以下用 `project-list` 举例，按项目替换路径与端口。临时页面直接导入项目组件和样式，Mock、调参条和方案差异留在沙盒里。入口只做必要的分流。

## 按框架选择一种挂载方式

### Next.js App Router

目标 URL 是 `/__myon/project-list`。App Router 会忽略私有目录 `app/__myon`，磁盘上要将首个下划线转义为 `%5F`。按项目结构在 `app` 或 `src/app` 下建立页面。

```tsx
// app/%5F_myon/project-list/page.tsx
import { notFound } from "next/navigation";

export default async function Page() {
  if (process.env.NODE_ENV === "production") notFound();
  const { default: Preview } = await import("./Preview");
  return <Preview />;
}
```

`Preview.tsx` 用 `"use client"`，在客户端挂载后读取 URL，再渲染首个业务状态。不要在服务端访问 `window`。如需纯浏览器组件，在客户端用 `next/dynamic` 配合 `ssr: false`。生产守卫只保证返回 404，发布前应移除临时页面，避免生成路由条目。

### Vite + React，无 Router

以 Myon 的 `packages/web` 为例。在 `src/main.tsx` 的静态 import 之后、原挂载点之前分流。保留全局样式，确保两条路径只挂载一个根节点。

```tsx
if (import.meta.env.DEV && location.pathname.startsWith("/__myon/")) {
  if (location.pathname === "/__myon/project-list") void import("./__myon/project-list");
} else {
  // 原有 createRoot(...).render(...) 整段放在这里
}
```

有其他沙盒时保留原分支，按精确路径追加动态导入。单路由也可直接用精确路径作外层判断。将预览组件、状态读取和下列挂载放进 `src/__myon/project-list.tsx`。若项目未声明 Vite 类型，将首行保留在文件顶部。

```tsx
/// <reference types="vite/client" />
import { createRoot } from "react-dom/client";
import "../styles/tokens.css";
import "../styles/app.css";
import { SegmentedControl } from "../components/SegmentedControl";
import { readPreview } from "./preview-state";

const { state, variant } = readPreview();
const options = [{ value: "all", label: "全部" }, { value: "starred", label: "收藏" }];
createRoot(document.getElementById("root")!).render(
  <main data-variant={variant}>
    <SegmentedControl ariaLabel="项目筛选" options={options}
      value={state === "empty" ? "starred" : "all"}
      onChange={value => {
        const url = new URL(location.href);
        url.searchParams.set("state", value === "starred" ? "empty" : "default");
        location.href = url.href;
      }} />
    <p>{state === "empty" ? "暂无收藏项目" : "Myon"}</p>
  </main>
);
```

`import.meta.env.DEV` 让 Vite 在生产构建时移除分支。避免在入口静态导入沙盒，也要检查原应用模块在 import 时有无自动请求或启动任务。

### Vite + React Router

在现有数据路由数组中追加以下展开项，放在业务鉴权和数据加载器之外。沙盒默认导出组件，不自行挂载根节点。

```tsx
...(import.meta.env.DEV ? [{
  path: "/__myon/project-list",
  lazy: async () => ({ Component: (await import("./__myon/project-list")).default }),
}] : []),
```

使用声明式 `<Routes>` 时在 DEV 条件内加对应的 `<Route>`，用 `React.lazy` 和 `Suspense` 加载组件。

### Vite + Vue Router

创建 Router 后、`app.use(router)` 前注册。沙盒与 Mock 均放在 `src/__myon/`，避免触发正式页面的全局守卫副作用。

```ts
if (import.meta.env.DEV) {
  router.addRoute({
    path: "/__myon/project-list",
    component: () => import("./__myon/project-list.vue"),
  });
}
```

## URL 与状态清单

从浏览器 URL 初始化，query 优先于形如 `#state=empty&theme=dark` 的 hash。切换方案时同步更新 URL 和本地渲染状态，保留其余参数。以相同 URL 重载即可复现，不能依赖先点按钮或已有缓存。

```ts
// src/__myon/preview-state.ts
export function readPreview() {
  const query = new URLSearchParams(location.search);
  const hash = new URLSearchParams(location.hash.slice(1));
  const get = (key: string) => query.get(key) ?? hash.get(key);
  const state = get("state") ?? "default";
  const variant = get("variant") ?? "base";
  const theme = get("theme") === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  window.__MYON_STATES__ = [
    { id: "all", label: "全部项目", query: "?state=default" },
    { id: "empty", label: "暗色空态", query: "?state=empty", hash: "#theme=dark" },
  ];
  return { state, variant, theme };
}

declare global {
  interface Window {
    __MYON_STATES__?: { id: string; label: string; query?: string; hash?: string }[];
  }
}
```

按项目实际主题入口应用 `theme`。仅在用户要求多方案时，用 `?variant=compact&state=empty` 等组合驱动沙盒布局。将需要冻结的组合都列入数组。调试 UI 外层标 `data-myon-debug`。

### 登记文件

按 `id` 合并 `.myon/routes.json`，列出全部临时源码、Mock 和接线文件，路径相对项目根目录。用当前 ISO 时间更新 `updatedAt`。`version` 严格按当前 `track` 从 `v1` 连续递增，`title` 只写主题本身（不夹带版本号、序号或状态括号），定稿时将 `stage` 设为 `"final"`。冻结优先使用非空的清单 `states`，否则从页面读取 `window.__MYON_STATES__`，两处保持一致。

```json
{
  "routes": [{
    "id": "project-list-v1", "track": "project-list", "title": "项目列表",
    "version": "v1", "note": "对比单目录铺开与主稿演进工作区",
    "routePath": "/__myon/project-list", "port": 5180, "stage": "iterating",
    "sourceFiles": ["packages/web/src/main.tsx", "packages/web/src/__myon/project-list.tsx", "packages/web/src/__myon/preview-state.ts"],
    "states": [
      {"id":"all","label":"全部项目","query":"?state=default"},
      {"id":"empty","label":"暗色空态","query":"?state=empty","hash":"#theme=dark"}
    ],
    "updatedAt": "2026-12-24T08:00:00.000Z"
  }]
}
```

将启动配方合并进 `.myon/project.json`，保留其他服务和用户设置。命令从项目根目录运行，核对实际监听端口与路由一致。下例只启动 Myon 的前端沙盒。

```json
{
  "name": "Myon",
  "services": [{
    "name": "前端", "port": 5180, "path": "/",
    "steps": [{"title":"启动前端","cmd":"npm --workspace @myon/web run dev"}]
  }]
}
```

新增或更新后按 [Skill 登记规则](../SKILL.md#初始化与登记) 执行登记，核对开发路由的每个 URL 和不同视口。

## 安全 Mock

- 在渲染前注入内存数据和回调，拦截读写数据库、上传、删除文件、发外部请求和埋点。意外请求直接失败，禁止回退到真实服务。
- 禁止调用本机进程管理、结束端口、启动服务或打开系统应用。用局部状态演示成功、忙碌、报错与重试。
- 检查模块初始化、全局守卫、Provider 和副作用钩子。不要加载生产凭据或修改真实缓存。离开沙盒时清理监听器、计时器和临时样式。

## 定稿清理

- [ ] 用户确认定稿时，先标记 `stage: "final"`，并主动询问是否需要离线固化到 Myon 并清理项目中的临时路由（支持交互卡片时优先用卡片询问）；若巡检 `/api/state` 发现某条临时路由已有对应离线快照但临时源码仍在，也在收尾时顺带询问是否清理（未经用户确认不静默删代码）。
- [ ] 用户确认清理后，先确认目标开发服务在线并由 Agent 自动调用 `POST http://127.0.0.1:4820/api/routes/<id>/freeze`（`id` 从 `GET /api/state` 的 `artifacts` 中按 `track` 与 `kind === "route"` 获取）固化离线快照；若 Myon 未启动或冻结失败，先保留临时路由并提示用户。
- [ ] 对齐回写边界，只合入选定的正式改动。
- [ ] 删除本次 `src/__myon/<track>.*` 或 Next 临时页面、独占 Mock 和接线。保留其他沙盒、共享文件、HTML 历史和 Vault 快照。
- [ ] 仅移除对应的 `.myon/routes.json` 项，重新登记。核对 `git diff` 和 `git status` 无临时残留或无关改动，按项目要求运行完整校验和测试。
