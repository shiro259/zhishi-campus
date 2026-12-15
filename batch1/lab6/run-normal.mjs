/**
 * 实验6 3.6 测试①：正常完成（真实模型 + 真实工具）
 *
 * 运行：ZS_LLM_MODE=real DEEPSEEK_API_KEY=... node lab6/run-normal.mjs
 * 过程：模型调用 read_menu_file / stats_dishes / recommend_candidates → 结果回传 → 最终回答
 *      → 程序检查成功标准 → 人工确认后写入就餐记录（本脚本用脚本化"同意"回调）
 */
import { resolveMode, makeHarness, printTask, writeText, saveEvidence, taskIdFor, goalAndKnown, confirmAlways, LOG_DIR, DEFAULT_GOAL, makeMarkdownTable } from './lib.mjs';
import { createModelClient } from '../agent/model.mjs';
import { loadMenu } from '../agent/tools.mjs';
import path from 'node:path';

async function main() {
  const { mode, reason } = resolveMode();
  console.log(`模式：${mode}（${reason}）`);
  const model = createModelClient({ mode, timeoutMs: 25000 });
  const { harness } = makeHarness({ model, confirm: confirmAlways('approve', 120), maxSteps: 8, totalDeadlineMs: 90000, maxCorrections: 1, logName: 'normal' });

  const taskId = taskIdFor('normal');
  const task = await harness.runTask({ taskId, ...goalAndKnown() });
  printTask(task);
  saveEvidence('normal', task);

  const menu = loadMenu();
  const lines = [
    `# 实验6 · 正常完成运行记录`,
    '',
    `- 任务编号：${task.taskId}`,
    `- 模式：${mode}（${reason}）；模型：${task.model}`,
    `- 状态：${task.status}；步数：${task.steps}；耗时：${task.elapsedMs} ms；token：${task.usage.totalTokens ?? '—'}`,
    `- 菜单：${menu.dishes.length} 道（${menu.file}）`,
    '',
    '## 逐步记录',
    '',
    makeMarkdownTable(
      ['步', '事件', '工具', '状态', '说明', '耗时(ms)'],
      task.events
        .filter((e) => ['model.call', 'tool.result', 'confirm', 'check', 'stop'].includes(e.event))
        .map((e) => [
          e.step ?? '-',
          e.event,
          e.tool ?? '',
          e.status ?? e.decision ?? (e.event === 'check' ? (e.ok ? '通过' : '未通过') : ''),
          ((e.message ?? e.note ?? (e.toolCalls ? '模型返回：' + (e.toolCalls.join('、') || '最终回答') : '')) + '').slice(0, 80),
          e.latencyMs ?? e.waitedMs ?? '',
        ]),
    ),
    '',
    '## 最终回答',
    '',
    '```text',
    task.finalText ?? '',
    '```',
    '',
    '## 成功标准检查',
    '',
    makeMarkdownTable(['检查项', '结论', '依据'], task.checks.map((c) => [c.name, c.ok ? '通过' : '未通过', c.detail])),
    '',
  ];
  writeText(path.join(LOG_DIR, 'normal-run.md'), lines.join('\n'));
  console.log(`\n日志：${path.relative(process.cwd(), path.join(LOG_DIR, 'normal-run.md'))}`);
  if (task.status !== 'OK') process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
