# 不经过 Agent 的工具直接测试

| 用例 | 调用 | 期望 | 实际状态 | 错误码 / 实际输出 |
| --- | --- | --- | --- | --- |
| T1 | read_menu_file { file: "sample-data/menu-sample.txt" } | 读取成功，识别 12 道菜 | OK | 菜单 12 道（未识别 0 行）：香煎鸡胸饭（鸡胸肉、米饭、西兰花）12 元；宫保鸡丁（鸡丁、花生、黄瓜）11 元；清炒 |
| T2 | stats_dishes { budgetMax: 12, excludeIngredients: ["花生","虾","蟹"], excludeTasteTags: ["辣","微辣"] } | matched=6、均价 8.17 | OK | 符合条件 6 道，均价 8.17 元（最低 5，最高 12） |
| T3 | stats_dishes { budgetMax: "十二元" } | 拒绝：TYPE_MISMATCH（不猜测为 12） | ERROR | ARGS_INVALID：[TYPE_MISMATCH] budgetMax 类型不对：期望 number，收到 string（"十二元"） |
| T4 | query_dishes { budgetMax: 999 } | 拒绝：OUT_OF_RANGE（1—50 元） | ERROR | ARGS_INVALID：[OUT_OF_RANGE] budgetMax 必须 ≤ 50（收到 999） |
| T5 | query_dishes { budgetMax: 12, hack: "drop table" } | 拒绝：UNKNOWN_FIELD | ERROR | ARGS_INVALID：[UNKNOWN_FIELD] 未知字段 hack（本工具只接受：budgetMax、excludeIngredients、excludeTasteTags、healthGoal） |
| T6 | read_menu_file { file: "sample-data/../../evil.txt" } | 拒绝：PATH_OUTSIDE_SCOPE | ERROR | PATH_OUTSIDE_SCOPE：工具 read_menu_file 执行失败：文件 sample-data/../../evil.txt 不在允许目录 sample-data/ 下，拒绝读取 |
| T7 | exec_shell { cmd: "rm -rf /" } | 拒绝：TOOL_FORBIDDEN | ERROR | TOOL_FORBIDDEN：工具 exec_shell 在禁止清单里，程序拒绝执行 |
| T8 | write_meal_record { date: "2026-11-09", dishes: ["不存在的菜"] } | 拒绝：ARGS_INVALID（不猜菜名） | ERROR | ARGS_INVALID：工具 write_meal_record 执行失败：菜品不在菜单里：不存在的菜（程序不猜测菜名，请使用菜单原名） |

共 8 次直接调用：成功 2 次、被拒绝 6 次。
