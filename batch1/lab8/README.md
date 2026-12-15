# 实验8 · AI 能力与软件系统集成

本目录是"实验8 AI能力与软件系统集成"的端到端测试代码，报告正文见
`../实验8-AI能力与软件系统集成.md`（第 3、4 章的用例、耗时、截图全部来自这里的运行）。

## 集成点

| 层 | 文件 | 改动 |
| --- | --- | --- |
| 页面 | `web/rag.html`、`web/js/p6.js` | 任务状态条、取消/重试、核验提示、选菜与二次确认、刷新恢复提示 |
| 状态机 | `web/js/task-states.js` | 状态定义 + 合法转换 + `sessionStorage` 里的"上次任务" |
| 服务端 | `server/index.js` | `/api/rag` 任务编号与状态、重复提交 409、取消（断开即中止）、降级为规则摘录、`GET /api/rag/task/:id` |
| 模型网关 | `rag/gateway.js` | 合并外部中止信号（用户取消 → 中止上游调用） |
| 业务 | `core/m6-record.js` | 记录保存菜名（修复记录页显示内部编号的缺陷） |

## 测试

```bash
node lab8/e2e.mjs        # 接口 14 条 + 界面 11 条（界面用例需要本机 Edge）
node lab8/e2e.mjs --api  # 只跑接口级
node lab8/e2e.mjs --ui   # 只跑界面级
```

- 被测服务是真实的 `server/index.js` 进程，端口 8791/8793/8794/8795。
- 模型：正常问答用例走 mock 模式；异常用例把 `ZS_LLM_BASE_URL` 指向 `lab8/fake-model.mjs` 替身，替身按问题里的关键字表现为"正常/慢/500/乱码"。
- 输出：`data/logs/lab8/e2e-results.jsonl`、`e2e-summary.json`、`e2e-table.md`；截图 `docs/report/figures8/fig8-4`—`fig8-10` 与 `manifest-lab8.json`（含每张图的可见文本与控制台报错）。
- 可入库副本：`docs/evidence/lab8/`。

## 任务状态

`idle → processing → success | degraded | failed | cancelled`，`success/degraded → saved`；
终态都可"重试/重新提问"回到 `processing`，"放弃"回到 `idle`。状态只由服务端返回的 `state` 决定，页面不自行拼状态。

## 缺陷记录

| 编号 | 现象 | 修复 |
| --- | --- | --- |
| D1 | 处理中刷新页面，"上次任务被打断"提示不出现 | 调整初始化顺序（先渲染空状态再恢复提示），并区分"页面刷新导致的 fetch 失败"与模型失败 |
| D2 | 记录页显示 `d_xxx` 内部编号 | `core/m6-record.js` 保存 `dishName` |
| D3 | 单菜品价格问不到卡片；泛词命中被当成有资料 | 检索索引带上小节标题；至少 2 个两字实词才算相关；问法归一 |
| D4 | 首页没有"问一问"入口 | 首页按钮 + 底部导航"问一问" |
| D5 | 等待只有"已等待 N s" | 加"通常 1—3 秒，超过 5 秒可以取消"（仍不显示百分比） |
| D6 | 没维护菜单时保存卡只说"手动记录" | 说明原因 + 一键载入样例菜单 |
| D7 | 转人工跳菜单页不知道核对哪道菜；来源写"手动记录" | 带 `?focus=菜名`（无菜名时 `?q=问题`）并标黄；来源显示"来自问一问（AI）" |

复现命令与结果见报告 3.5.2、3.5.4；对应提交见报告 3.5.5（`lab7-lab8` 分支）。
