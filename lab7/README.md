# 实验7 · 核心 AI 能力原型（选餐问答 / RAG）

本目录是"实验7 软件核心AI能力原型设计与开发"的原型与评测代码，报告正文见
`../实验7-软件核心AI能力原型设计与开发.md`（第 3、4 章的数字全部来自这里的运行）。

## 目录

| 文件 | 作用 |
| --- | --- |
| `config.mjs` | **配置集中处**：模型、生成参数、检索参数、护栏开关、费用单价、两个版本（v0.1/v0.2） |
| `eval-set.mjs` | 12 个评测样例（E01—E12），含期望结果、程序检查规则、人工判断要点；两版共用（内容指纹 273 字符） |
| `lib.mjs` | 建链路、两条基线（B1 直接模型、B0 规则摘录）、写日志与汇总表 |
| `eval.mjs` | 评测入口：`--version=v0.1,v0.2 --baseline=direct,rule [--cases=E01,E02] [--tag=week1]` |
| `compare-table.mjs` | 把四组结果按样例并排，生成报告用的对照表 |
| `run-faults.mjs` | 失败分支实测：超时、非 JSON、非法引用、无资料、超范围（不联网，用替身触发） |

## 运行

```bash
# 真实模型（密钥只从环境变量读，不写进代码/仓库）
set ZS_LLM_MODE=real
set DEEPSEEK_API_KEY=sk-...
node lab7/eval.mjs --version=v0.1,v0.2 --baseline=direct,rule
node lab7/compare-table.mjs

# 不联网的失败分支
node lab7/run-faults.mjs

# 没有密钥时（只验证链路结构，不评价回答质量）
node lab7/eval.mjs --version=v0.2 --baseline=rule
```

输出：

- `data/logs/lab7/eval-<version>.jsonl`、`eval-baseline-*.jsonl`：每个样例一行（回答、引用、校验、检索明细、时延、token、费用、规则结论）
- `data/logs/lab7/summary.json`、`eval-table.md`、`compare-table.md`、`faults.jsonl`/`faults.md`
- 可入库副本：`docs/evidence/lab7/`（含 `human-review.md` 人工复核）
- 图示：`docs/report/figures7/`（由 `tools/render-figs78.py` 读取真实结果渲染）

## 两个版本与提交

| 版本 | 配置差异 | 提交 |
| --- | --- | --- |
| v0.1 | v1 提示词、topK=3、threshold=0、1 个实词即算相关、无问法归一、无护栏 | `0262f53`（tag `lab7-v0.1`） |
| v0.2 | v2 提示词、topK=4、threshold=0.2、至少 2 个两字实词、问法归一、开启护栏 | `35ab991`（tag `lab7-v0.2`） |

## 边界与注意

- 知识库只覆盖"一食堂一楼 3 号窗口"7 份资料（50 个片段）；资料更新后需 `node rag/build-index.mjs` 重建索引。
- 过敏信息只输出"可能含有，请向窗口确认"，不做安全结论。
- `data/` 不入库；`docs/evidence/` 是可复核的证据副本。
- 评测结果会随模型版本变化（同一提示词两次输出也可能不同），报告中的数字对应 2026-11-30 这一次运行。
