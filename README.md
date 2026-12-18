# 知食校园（Zhishi Campus）

校园食堂智能选餐助手——把"今天吃什么"从到窗口前盲目排队，变成出发前 30 秒内有依据的决策。

> 软件工程课程 实验2（个人软件选题与需求分析）的项目仓库。

## 当前进度（第2周）

| 项目 | 状态 |
| --- | --- |
| 公开需求材料（法规原文、标准、公开研究） | ✅ 已完成，见 `docs/evidence/public-materials.md` |
| 现有方案对比 | ✅ 已完成分析，截图待补 |
| 需求说明V1（v0.1 → v0.2 → v1.0） | ✅ 已完成，见 `docs/requirements/需求说明V1.md` |
| 用户故事、用例、非功能需求、验收示例 | ✅ 已完成 |
| 访谈（4 人）与现场观察（n=20） | ⏳ 待采集，工具见 `docs/evidence/survey-toolkit.md` |
| 代码实现 | ⏳ 第3周起（计划见 `docs/plan/project-one-pager.md`） |

## 目录结构

```
docs/
  report/            实验2 报告正文与图示
  plan/              一页项目方案（MVP 边界 + 第2—17周计划）
  requirements/      需求说明V1、用户故事与用例、验收示例
  analysis/          现有方案对比
  evidence/          证据材料：公开材料摘录、调研工具、访谈与观察记录
tools/               图示渲染脚本（.NET GDI+，无需联网）
```

## 一句话边界

AI 只负责"在候选菜品里挑 3 条并给出一句理由"；**任何"能不能吃"的安全判断都不交给 AI**，只输出"可能含有 X，请向窗口确认"。模型不可用时自动降级为规则排序，核心流程不中断。

## 实验6：工具调用、Agent 与 Harness

| 目录 / 文件 | 内容 |
| --- | --- |
| `agent/tools.mjs` | 5 个工具（4 只读 + 1 写）、允许列表、目录边界、超时、故障注入、幂等键 |
| `agent/validate.mjs` | 参数 Schema 校验（类型/必填/枚举/范围/长度/数组项/未知字段） |
| `agent/model.mjs` | 模型客户端（真实 `chat/completions` + tools；脚本模型用于离线复现异常） |
| `agent/prompt.mjs` | system（规则）与 user（目标 + 已知条件）的上下文组织 |
| `agent/harness.mjs` | 单 Agent 循环：任务编号、消息历史、步数/时限/确认/日志 |
| `agent/check.mjs` | 成功标准检查（菜名/预算/忌口/统计数字） |
| `agent/cli.mjs` | 手工入口（`--mode/--goal/--confirm/--max-steps/--deadline`） |
| `lab6/` | 实验脚本：正常完成、参数错误、工具异常、步数/时限、人工确认、工具直接测试、模块测试、图示数据 |
| `docs/evidence/lab6/` | 运行证据副本（jsonl/summary/fig-data.json，`data/` 不入库） |
| `docs/report/figures6/` | 图6-1—图6-4 与渲染脚本（`tools/render-figs6.ps1`、`tools/check-figs6.ps1`） |

```bash
node lab6/test-harness.mjs        # 19 条模块断言（不联网，127.0.0.1 超时替身除外）
node lab6/run-tool-direct.mjs     # 不经过 Agent 直接测工具：正确参数 + 错误参数
ZS_LLM_MODE=real DEEPSEEK_API_KEY=... node lab6/run-normal.mjs   # 真实模型 + 真实工具
node lab6/run-inject-param-error.mjs   # 参数错误 → 错误回传 → 修正
node lab6/run-inject-tool-error.mjs    # 工具异常 → 错误回传 → 如实说明
node lab6/run-limit.mjs                # 步数上限 / 总时限
node lab6/run-confirm.mjs              # 人工确认三态（同意/拒绝/超时）
node lab6/build-fig6-data.mjs && powershell -File tools/render-figs6.ps1   # 重新出图
```

## 实验9：Harness 可靠性与迭代优化

| 目录 / 文件 | 内容 |
| --- | --- |
| `lab9/test-set.json` | 20 条测试集（H01—H20），含编号、类别、输入、前置条件、期望、自动检查规则与人工判断要点 |
| `lab9/eval.mjs`、`lab9/lib.mjs` | 启动真实服务、通过 `/api/rag` 逐条执行、自动检查、保存逐条结果/汇总/Trace |
| `lab9/compare.mjs` | 基线/第一轮/第二轮并排对比与稳定性汇总 |
| `lab9/validate.test.mjs`、`lab9/retry.test.mjs` | 引用归一化与校验失败自动修正/失败处理的单元测试 |
| `lab9/capture.mjs` | 真实模型 + headless Edge 抓取问一问页面截图 |
| `tools/render-figs9.py`、`tools/make-manifest9.py` | 图示与图示清单 |
| `docs/evidence/lab9/` | 测试集、三版结果、失败分类、回归、人工复核、稳定性、对比表 |
| `docs/report/figures9/` | 图9-1—图9-6 与 manifest |

```bash
# 真实模型（密钥只从环境变量读）
node lab9/eval.mjs --tag=baseline
node lab9/eval.mjs --tag=round1
node lab9/eval.mjs --tag=round2
node lab9/compare.mjs
node --test lab9/validate.test.mjs lab9/retry.test.mjs
node lab9/eval.mjs --tag=stability-final --repeat=3 --cases=H01,H06,H09,H10
```

## 实验10：AI 软件安全风险分析与防护

| 目录 / 文件 | 内容 |
| --- | --- |
| `lab10/security.mjs` | 23 条安全用例（入口、提示注入、输出、工具、确认、日志、密钥/配置），含结果保存 |
| `lab10/fake-model.mjs` | 安全用例的模型替身：XSS 文本、绝对化安全承诺、乱码、慢响应 |
| `rag/guard.js`、`rag/validate.js` | 入口护栏（含直接注入）、输出结构与安全承诺校验、检索片段注入过滤 |
| `core/redact.js` | 日志与发给模型的字段统一脱敏（手机号/邮箱/密钥） |
| `server/index.js` | 类型/大小/资源上限、路径越界检查、安全响应头、统一日志脱敏 |
| `docs/evidence/lab10/` | 23 条结果与汇总 |
| `docs/report/figures10/` | 图10-1—图10-4（数据流/信任边界、结果矩阵、真实页面截图） |

```bash
node lab10/security.mjs                 # 23/23；不联网、不需要 API Key（需要 Edge）
node --test lab9/validate.test.mjs lab9/retry.test.mjs
node lab5/test-pipeline.mjs && node lab6/test-harness.mjs && node lab8/e2e.mjs
python tools/render-figs10.py           # 重新渲染图10-1、图10-2
```
