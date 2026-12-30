## 按需收录存量

仅在用户要求扫描时执行。用 `node <skill-dir>/scripts/scan-html.mjs --all --json` 查找原型，按建议收录、待确认、已忽略汇报。用 `node <skill-dir>/scripts/scan-services.mjs ~/dev --json` 查找运行中和离线项目。仅在需要时加 `--scan-shell`。

将用户确认的条目写入临时 JSON 计划，格式见 [push-to-myon.mjs](../scripts/push-to-myon.mjs)。先用 `node <skill-dir>/scripts/push-to-myon.mjs --plan <plan.json> --dry-run` 核对，然后去掉 `--dry-run` 执行。通过 Myon API 导入，保留越级依赖和原子写入。完成后报告收录数量与本机地址 http://127.0.0.1:4820。
