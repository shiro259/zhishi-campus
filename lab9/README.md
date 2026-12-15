# 实验9 · Harness 可靠性与迭代优化

本目录是实验9 的评测工程：**同一份测试集**通过 `server/index.js` 的 `POST /api/rag` 调用集成后的实际 AI 功能，保存逐条结果、汇总和可按任务编号回查的 Trace。完整报告见 `../实验9-Harness可靠性与迭代优化.md`（第 3、4 章）。

## 文件

| 文件 | 说明 |
| --- | --- |
| `test-set.json` | 20 条测试集（H01—H20），含编号、类别、输入、前置条件、期望、自动检查规则、人工判断要点 |
| `eval.mjs` | 评测入口：读取用例 → 启动真实服务 → 执行 → 检查 → 保存结果 |
| `lib.mjs` | 启服务、HTTP 请求、自动检查、汇总与 Trace 读取 |
| `validate.test.mjs` | 引用核对单元测试（基线 2/3 通过，第二条 Markdown 用例失败；第二轮修复后 3/3） |
| `retry.test.mjs` | 校验失败自动修正/仍失败不判成功的控制逻辑测试（第二轮新增，2 条） |
| `capture.mjs` | 真实模型 + headless Edge 抓取问一问页面截图，写 `docs/evidence/lab9/screenshots/` |
| `compare.mjs` | 按用例编号并排基线与两轮结果，生成 `compare.md/json`、`stability.md/json` |
| `../tools/render-figs9.py` | 由图 9-1—图 9-4/9-6 的 Pillow 渲染脚本（数据全部读证据文件） |
| `../tools/make-manifest9.py` | 生成 `docs/report/figures9/manifest-lab9.json`（尺寸、SHA256、数据来源） |
| `../docs/evidence/lab9/` | 测试集、三版结果、失败分类、回归、人工复核、稳定性、对比表的可复核副本 |
| `../docs/report/figures9/` | 报告图示与真实页面截图 |

## 运行

```bash
cd zhishi-campus
# 真实模型：密钥只从环境变量读，不写进代码或仓库
# PowerShell: $env:DEEPSEEK_API_KEY='sk-...'; $env:ZS_LLM_MODE='real'
node lab9/eval.mjs --tag=baseline
node lab9/eval.mjs --tag=round1
node lab9/eval.mjs --tag=round2
node lab9/compare.mjs
node --test lab9/validate.test.mjs lab9/retry.test.mjs

# 关键用例 3 次重复（在基线/最终代码的工作树中分别运行，或切到对应 tag）
node lab9/eval.mjs --tag=stability-baseline --repeat=3 --cases=H01,H06,H09,H10

# 真实页面截图（需要 Edge + 真实模型；基线截图需把 --root 指向基线工作树）
node lab9/capture.mjs --tag=final --out=docs/report/figures9/fig9-5-最终版-问一问-H06.png --expect=clean

# 不带密钥时只验证链路结构（mock 替身，不能用来评价回答质量）
node lab9/eval.mjs --tag=mock-smoke --mode=mock
```

每次运行输出到 `data/logs/lab9/<tag>/`（`data/` 不入库）与 `docs/evidence/lab9/<tag>/`（入库）：

- `results.jsonl`：每条用例一行，含任务编号、输入、HTTP 状态、回答、引用、校验、耗时、token、检查明细、Trace（服务端任务事件、模型调用、检索排名、请求 messages、模型原始输出）
- `summary.json`：通过/未通过/未执行、通过率、平均耗时（含失败与超时）、P95、token、费用估算、分类统计、测试集指纹、Commit
- `results-table.md`、`failures.md`：报告表的直接来源

## 版本与判据

- 基线：实验8 集成提交 `e042409`（分支 `lab7-lab8`）上的 AI 代码 + 本目录评测工程；Prompt v2。
- 第一轮：Prompt v3，补上“用户硬约束（预算/不吃辣/忌口）优先于凑菜数”的回答规则（提交 `0cefce0`）。
- 第二轮：引用核对归一化修复（Markdown 符号不再把正确引用判错）+ 校验失败带问题自动修正 1 次 + 仍失败时服务端不再判成功（提交 `99e900e`）。
- 测试集、自动检查规则、模型与主要参数（temperature 0.3、topK 4、threshold 0.2、护栏开启、服务端超时 5 s / RAG 网关 15 s）在三轮中保持不变；每轮重新启动服务，任务表、进程内检索器和日志目录都重新创建。
- 通过率分母是本次选中的用例数（完整运行=20）；平均耗时按已执行用例计算，包含未通过、超时与请求错误，未执行不计入。
