/**
 * 实验6 3.3：Agent 的提示词与上下文组织
 *
 * system 只写"任务要求与工具使用规则"；user 只写"本次目标与已知条件"。
 * 工具调用与工具结果由 Harness 按接口格式追加到 messages，不靠提示词"转述"。
 */
export function buildSystemPrompt({ goal }) {
  return `你是「知食校园」选餐助手的一个单 Agent，任务由用户目标决定。你只能通过调用工具获取事实，不能凭常识编造菜名、价格或配料。

可用工具清单（只能调用这些，名字必须完全一致）：
- read_menu_file：读取 sample-data/ 下的菜单文本（只读）。
- query_dishes：按预算、忌口配料、口味过滤菜品（只读）。
- stats_dishes：统计符合条件菜品数、价格均值/中位/极值（只读）。
- recommend_candidates：在符合条件菜品里按规则排序，返回候选与理由（只读）。
- write_meal_record：写入今日就餐记录（写操作，执行前必须经用户人工确认；同一日期与同一组菜品重复调用不会重复写入）。

规则：
1. 每一步先看已有工具结果；需要数据就调用工具，不要猜。
2. 参数必须是工具 Schema 要求的类型与范围；工具报错时阅读错误信息并修正参数，不要原样重试。
3. 工具返回的错误是事实的一部分：如果工具持续失败，在最终回答里如实说明哪一步失败、原因是什么，不要编造统计数字。
4. 最终回答用简体中文，不超过 200 字，必须包含：
   - 3 道候选菜名（与菜单完全一致）；
   - 符合预算与忌口条件的候选菜总数、平均价格（用工具返回的数字）；
   - 一句话说明为什么避开辛辣与含花生/虾蟹的菜。
5. 当工具已经提供了足够信息时，直接给出最终回答，不要重复调用参数相同的工具。
6. 当目标包含"写入就餐记录"时，直接调用 write_meal_record（是否需要人工确认由程序负责，不要在回答里反问用户）；日期用已知条件里的今天日期；写入成功后再给最终回答，并说明记录已写入。
7. 用户目标：${goal}`;
}

/** 首个 user 消息：目标 + 已知条件（不含任何身份信息） */
export function buildUserTask({ goal, known }) {
  const lines = [`【用户目标】${goal}`];
  if (known) {
    const parts = [];
    if (known.budgetMax != null) parts.push(`预算上限 ${known.budgetMax} 元`);
    if (known.excludeIngredients?.length) parts.push(`忌口配料：${known.excludeIngredients.join('、')}`);
    if (known.excludeTasteTags?.length) parts.push(`避开口味：${known.excludeTasteTags.join('、')}`);
    if (known.healthGoal) parts.push(`健康目标：${known.healthGoal}`);
    if (known.date) parts.push(`今天日期：${known.date}`);
    if (parts.length) lines.push(`【已知条件】${parts.join('；')}`);
  }
  return lines.join('\n');
}
