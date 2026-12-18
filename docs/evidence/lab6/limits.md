# 停止控制（脚本模型）

| 场景 | 注入条件 | 实际状态 | 实际步数 | 停止原因 |
| --- | --- | --- | --- | --- |
| A 步数上限 | maxSteps=3，模型一直调用 read_menu_file | STEP_LIMIT | 3 步 | STEP_LIMIT |
| B 总时限 | 每次模型调用 200ms，总时限 500ms | TIME_LIMIT | 3 步 | TIME_LIMIT |

A：T6-step-limit-20261109-103513 · 运行 12ms；B：T6-time-limit-20261109-103513 · 运行 664ms。
