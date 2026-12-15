/**
 * 实验6 3.2.3：不经过 Agent，直接测试工具（正确参数 / 错误参数 / 目录越界）
 * 运行：node lab6/run-tool-direct.mjs
 * 输出同时写入 data/logs/lab6/direct-tool-test.md，作为报告 3.2.3 的证据。
 */
import path from 'node:path';
import { createToolRegistry, loadMenu } from '../agent/tools.mjs';
import { LOG_DIR, writeText, makeMarkdownTable } from './lib.mjs';

async function main() {
  const tools = createToolRegistry();
  const cases = [];

  const push = (id, input, res, expected) => {
    cases.push({
      id,
      input,
      expected,
      status: res.status,
      code: res.code ?? '',
      message: res.message ?? '',
      latencyMs: res.latencyMs,
      output: res.ok ? res.result : null,
      ok: res.ok,
    });
  };

  // ① 正确参数：读取菜单
  push('T1', 'read_menu_file { file: "sample-data/menu-sample.txt" }', await tools.call('read_menu_file', { file: 'sample-data/menu-sample.txt' }), '读取成功，识别 12 道菜');

  // ② 正确参数：统计
  push('T2', 'stats_dishes { budgetMax: 12, excludeIngredients: ["花生","虾","蟹"], excludeTasteTags: ["辣","微辣"] }',
    await tools.call('stats_dishes', { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'] }), 'matched=6、均价 8.17');

  // ③ 错误参数：类型不对（字符串冒充数字）
  push('T3', 'stats_dishes { budgetMax: "十二元" }', await tools.call('stats_dishes', { budgetMax: '十二元' }), '拒绝：TYPE_MISMATCH（不猜测为 12）');

  // ④ 错误参数：超出范围（预算 999 元）
  push('T4', 'query_dishes { budgetMax: 999 }', await tools.call('query_dishes', { budgetMax: 999 }), '拒绝：OUT_OF_RANGE（1—50 元）');

  // ⑤ 错误参数：未知字段
  push('T5', 'query_dishes { budgetMax: 12, hack: "drop table" }', await tools.call('query_dishes', { budgetMax: 12, hack: 'drop table' }), '拒绝：UNKNOWN_FIELD');

  // ⑥ 目录越界：pattern 合法但解析后跑到 sample-data 之外
  push('T6', 'read_menu_file { file: "sample-data/../../evil.txt" }', await tools.call('read_menu_file', { file: 'sample-data/../../evil.txt' }), '拒绝：PATH_OUTSIDE_SCOPE');

  // ⑦ 禁止工具
  push('T7', 'exec_shell { cmd: "rm -rf /" }', await tools.call('exec_shell', { cmd: 'rm -rf /' }), '拒绝：TOOL_FORBIDDEN');

  // ⑧ 写操作：菜品不在菜单里
  push('T8', 'write_meal_record { date: "2026-11-09", dishes: ["不存在的菜"] }', await tools.call('write_meal_record', { date: '2026-11-09', dishes: ['不存在的菜'] }), '拒绝：ARGS_INVALID（不猜菜名）');

  const menu = loadMenu();
  console.log(`菜单：${menu.dishes.length} 道（${menu.file}）\n`);
  for (const c of cases) {
    const out = c.ok
      ? (c.output.stdout ? c.output.stdout.slice(0, 110) : JSON.stringify(c.output).slice(0, 110))
      : `${c.code} — ${c.message}`;
    console.log(`[${c.id}] ${c.input}\n     期望：${c.expected}\n     实际：${c.status}${c.code ? ' (' + c.code + ')' : ''} ${out}\n`);
  }

  writeText(
    path.join(LOG_DIR, 'direct-tool-test.md'),
    `# 不经过 Agent 的工具直接测试\n\n${makeMarkdownTable(
      ['用例', '调用', '期望', '实际状态', '错误码 / 实际输出'],
      cases.map((c) => [
        c.id,
        c.input,
        c.expected,
        c.status,
        c.ok ? (c.output.stdout ?? '').slice(0, 60) : `${c.code}：${c.message}`,
      ]),
    )}\n\n共 ${cases.length} 次直接调用：成功 ${cases.filter((c) => c.ok).length} 次、被拒绝 ${cases.filter((c) => !c.ok).length} 次。\n`,
  );
  if (cases.some((c) => c.id === 'T3' && c.ok)) process.exitCode = 2;
  if (cases.some((c) => c.id === 'T6' && c.ok)) process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
