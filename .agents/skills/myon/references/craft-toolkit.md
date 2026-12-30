# 按需创作工具箱

## 微调与复制

把下方零依赖样板放在草稿的 `body` 末尾，让预览容器消费 `gap: var(--preview-gap)` 和 `border-radius: var(--preview-radius)`。从项目 Token 取默认值，按实际要调的属性替换滑块。临时路由可将相同逻辑写成沙盒组件，卸载时还原变量。局部变量只用于预览，不修改全局 Token。

```html
<details open data-myon-debug id="tuning" style="position:fixed;top:12px;left:12px;z-index:1000;background:var(--surface,Canvas);color:var(--ink,CanvasText);padding:12px;border-radius:var(--r-md,12px);box-shadow:var(--shadow-card,none)">
  <summary>微调</summary>
  <label>间距 <input type="range" name="gap" min="0" max="40"></label><br>
  <label>圆角 <input type="range" name="radius" min="0" max="32"></label><br>
  <button type="button">复制当前配置</button>
  <output role="status" style="user-select:text"></output>
</details>
<script type="module">
  const panel = document.querySelector("#tuning");
  const toast = panel.querySelector("output");
  const DEFAULTS = { gap: 12, radius: 8 };
  const params = { ...DEFAULTS };
  for (const slider of panel.querySelectorAll("input")) {
    const k = slider.name;
    slider.value = params[k];
    slider.oninput = () => {
      params[k] = slider.valueAsNumber;
      document.documentElement.style.setProperty("--preview-" + k, params[k] + "px");
    };
    slider.oninput();
  }
  let timer;
  panel.querySelector("button").onclick = async () => {
    clearTimeout(timer);
    const diff = Object.keys(params).filter(k => params[k] !== DEFAULTS[k])
      .map(k => k + "=" + params[k] + "px").join(", ");
    if (!diff) toast.textContent = "无变更";
    else {
      try { await navigator.clipboard.writeText(diff); toast.textContent = "已复制"; }
      catch { toast.textContent = "请手动复制 " + diff; return; }
    }
    timer = setTimeout(() => toast.textContent = "", 1600);
  };
</script>
```

将滑块复原后，该键应从摘要消失。若在跨源 iframe 中写剪贴板受限，保留可选中的摘要。冻结会重新访问 URL，要保留的数值需同步到草稿默认值或写入状态清单的 URL。

## 多方案对比

仅在用户明确要求对比时，挑至少两条轴做出可感知的差异。共用同一组数据，切换时保持当前内容、滚动位置和操作状态。用草稿内的分段控件原地切换，模式 B 同步 `?variant=`，不要复制整套业务组件。

| 设计轴 | 对比示例 |
| --- | --- |
| 结构 Structure | 左侧项目树与主列表 / 以项目分组的单列 |
| 密度 Density | 单行紧凑摘要 / 双行展示路径与时间 |
| 视觉体量 Weight | 文字优先的小图标 / 大预览图配弱化标题 |
| 交互路径 Interaction | 行内展开编辑 / 侧栏保留上下文 |
| 文案气质 Voice | 简短动作「重试」 / 明确对象「重新连接服务」 |

## 审美自检

- 字体、间距、色彩和圆角取自当前项目 Token，品牌图标使用原始 SVG。
- 用真实业务中的术语和数据长度验证层级，隐藏或脱敏私有信息。去掉假灰线和空泛说明。
- 去掉多余边框、发光和装饰性渐变。只为说明层级或浮层关系保留阴影。
- 明暗两色下检查正文、弱文字、焦点、选中和禁用态的对比度。

## 高频压测

按风险选开关，统一放入 `data-myon-debug` 容器。一键切换并可复原。要冻结的组合写成[可直达的状态](route-harness.md#url-与状态清单)。

| 开关 | 核对内容 |
| --- | --- |
| 超长文本 | 无空格路径、中英文混排、换行和省略，操作按钮仍可用 |
| 空态 | 清空列表或筛选无结果后仍有可用操作 |
| 加载 / 忙碌 | 固定等待态，避免布局跳动和重复提交 |
| 报错 / 冲突 | 模拟请求失败或端口占用，检查恢复路径 |
| 暗色 | 走项目主题机制，检查背景、图标和焦点 |
| 窄屏 / 宽屏 | 调整舞台视口，检查溢出、触控区域和浮层避让 |
