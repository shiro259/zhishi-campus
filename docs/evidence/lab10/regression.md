# 实验10 回归记录

- 运行日期：2026-12-18（Asia/Shanghai）
- Node：v24.21.0（Bundled Node）
- 安全测试模型：mock + `lab10/fake-model.mjs` + 脚本模型（只验证安全控制路径）

| 范围 | 命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| 实验10 安全用例 | `node lab10/security.mjs` | 23/23 通过 | S01—S23，见 `security-results.jsonl` |
| 实验5 RAG 流水线 | `node lab5/test-pipeline.mjs` | 14/14 通过 | 检索、引用校验、护栏、编排未受影响 |
| 实验6 Agent/Harness | `node lab6/test-harness.mjs` | 19/19 通过 | 工具白名单、参数、确认、步数/时限、脱敏未受影响 |
| 实验8 端到端 | `node lab8/e2e.mjs` | 25/25 通过 | 接口 14 + 界面 11；包含问一问、取消、降级、保存、转人工 |
| 实验9 单元测试 | `node --test lab9/validate.test.mjs lab9/retry.test.mjs` | 5/5 通过 | 引用归一化、校验重试/失败处理 |
| 实验4 data-and-api | `node --test test/data-and-api.test.js` | 1/2 通过 | T-12 通过；T-10 为实验8/9 已登记的已知历史失败（清空后残留菜单/缓存键），与本次安全改动无关 |
| 实验9 真实模型评测 | 未运行 | 未执行 | 本机未配置 `DEEPSEEK_API_KEY`；Prompt 从 v3 升到 v4、输出安全规则会影响回答，需在有密钥的环境按实验9 测试集复测质量 |

## 结论

安全改动后，现有自动化测试中与本次改动直接相关的链路（RAG 编排、工具权限、确认、端到端问答/界面）全部通过。未完成的是真实模型安全语义复测：当前证据只证明控制层拦截、字段脱敏、输出拒绝与文本化渲染有效，不证明模型在未命中规则的诱导下一定不会越权作答。
