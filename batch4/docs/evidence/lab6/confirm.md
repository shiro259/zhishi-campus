# 人工确认三态（脚本模型）

| 决定 | confirm 记录 | 是否执行 | 记录文件行数 | 任务状态 |
| --- | --- | --- | --- | --- |
| 同意 | approve | 执行 write_meal_record | 1 | OK |
| 拒绝 | reject | 未执行，磁盘不变 | 0 | CONFIRM_DENIED |
| 超时 | timeout | 未执行，磁盘不变 | 0 | CONFIRM_DENIED |

同意：T6-confirm-approve-20261109-103714；拒绝：T6-confirm-reject-20261109-103714；超时：T6-confirm-timeout-20261109-103714。

每次运行前都清空记录文件，因此"行数"是本次新增的条数。
