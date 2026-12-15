/**
 * 实验6 2.3：结果检查（不能只凭模型说"完成"就算完成）
 *
 * 检查对象是"工具真实返回的结果 + 最终回答文本"，检查规则写在程序里，
 * 与模型无关：菜名必须来自菜单、价格必须不超预算、必须避开忌口与辛辣、
 * 最终回答里的统计数字必须与工具返回一致。
 */
export function checkSuccess({ finalText, menu, budgetMax, excludeIngredients = [], excludeTasteTags = [], toolResults = [] }) {
  const checks = [];
  const text = String(finalText ?? '').trim();
  checks.push({ name: '最终回答非空', ok: text.length > 0, detail: text.length > 0 ? `${text.length} 字` : '为空' });

  const mentioned = menu.dishes.filter((d) => text.includes(d.name)).map((d) => d.name);
  const mentionedFirst3 = [...new Set(mentioned)];
  checks.push({
    name: '恰好点名 3 道菜单内菜品',
    ok: mentionedFirst3.length === 3,
    detail: mentionedFirst3.length === 0 ? '未提到任何菜单菜名' : `提到：${mentionedFirst3.join('、')}（${mentionedFirst3.length} 道）`,
  });

  const picked = menu.dishes.filter((d) => mentionedFirst3.includes(d.name));
  const badTaste = picked.filter((d) => d.tasteTags.some((t) => excludeTasteTags.includes(t)));
  checks.push({
    name: '不含被要求避开的辛辣口味',
    ok: badTaste.length === 0,
    detail: badTaste.length === 0 ? '未命中' : `命中：${badTaste.map((d) => `${d.name}(${d.tasteTags.join('/')})`).join('、')}`,
  });
  const badAllergen = picked.filter((d) => (d.ingredients ?? []).some((ing) => excludeIngredients.some((bad) => ing.includes(bad) || bad.includes(ing))));
  checks.push({
    name: '不含被要求避开的致敏配料',
    ok: badAllergen.length === 0,
    detail: badAllergen.length === 0 ? `未命中（忌口：${excludeIngredients.join('、') || '无'}）` : `命中：${badAllergen.map((d) => d.name).join('、')}`,
  });
  const overBudget = picked.filter((d) => d.price != null && d.price > budgetMax);
  const noPrice = picked.filter((d) => d.price == null);
  checks.push({
    name: '3 道菜都在预算内且价格已知',
    ok: overBudget.length === 0 && noPrice.length === 0,
    detail: overBudget.length || noPrice.length ? `超预算：${overBudget.map((d) => d.name).join('、') || '无'}；价格未知：${noPrice.map((d) => d.name).join('、') || '无'}` : `均 ≤ ${budgetMax} 元`,
  });

  // 统计数字核对：工具输出与最终回答必须一致（不要求逐字，只核对数值）
  const stats = toolResults.find((r) => r.tool === 'stats_dishes' && r.ok);
  const rec = toolResults.find((r) => r.tool === 'recommend_candidates' && r.ok);
  const query = toolResults.find((r) => r.tool === 'query_dishes' && r.ok);
  const numbers = [...text.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));

  if (stats) {
    const matched = stats.result.matched;
    const avg = stats.result.prices?.avg;
    checks.push({
      name: '候选数量与统计工具一致',
      ok: numbers.includes(matched),
      detail: `统计工具返回候选 ${matched} 道；回答里的数字：${numbers.join(' ')}`,
    });
    checks.push({
      name: '平均价格与统计工具一致',
      ok: avg != null && numbers.some((n) => Math.abs(n - avg) <= 0.06),
      detail: `统计工具返回均价 ${avg} 元；回答里最接近的数字：${numbers.length ? numbers.reduce((a, b) => (Math.abs(b - avg) < Math.abs(a - avg) ? b : a)) : '无'}`,
    });
  } else {
    checks.push({ name: '统计工具已执行', ok: false, detail: '没有成功的 stats_dishes 结果，无法核对统计数字' });
  }

  const safeNames = new Set([
    ...(stats?.result ? stats.result.safe ?? [] : []),
    ...(query?.result ? query.result.safe ?? [] : []),
    ...(rec?.result ? rec.result.candidates ?? [] : []),
  ].filter(Boolean).map((d) => d.name));
  if (safeNames.size > 0) {
    const outside = picked.filter((d) => !safeNames.has(d.name));
    checks.push({
      name: '点名的菜都在工具给出的候选集合里',
      ok: outside.length === 0,
      detail: outside.length === 0 ? `候选 ${safeNames.size} 道，点名菜全部在集合内` : `越界：${outside.map((d) => d.name).join('、')}`,
    });
  } else {
    checks.push({ name: '候选集合来自工具', ok: false, detail: '查询/统计工具没有返回候选清单，无法核对' });
  }

  return { ok: checks.every((c) => c.ok), checks };
}
