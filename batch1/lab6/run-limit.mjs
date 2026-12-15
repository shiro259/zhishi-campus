/**
 * 实验6 3.6 测试④：达到步数 / 时间限制（脚本模型，可确定性复现）
 *
 * 场景 A（步数）：模型不断调用 read_menu_file、永远不给最终回答 → maxSteps=3 时程序 STOP：STEP_LIMIT。
 * 场景 B（时间）：每次模型调用耗时 200ms，总时限 500ms → 第三次模型返回时已超时，不再执行工具：TIME_LIMIT。
 * 目的：验证"一步怎么计数"（一次模型调用 = 一步）与停止检查由程序执行。
 */
import { makeHarness, printTask, saveEvidence, taskIdFor, goalAndKnown, scriptedModel, LOG_DIR, writeText, makeMarkdownTable } from './lib.mjs';
import path from 'node:path';

async function stepLimitRun() {
  const model = scriptedModel(
    async () => ({ toolCalls: [{ name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt', maxLines: 5 } }] }),
    'mock-step-limit',
  );
  const { harness } = makeHarness({ model, maxSteps: 3, totalDeadlineMs: 30000, logName: 'limits' });
  const task = await harness.runTask({ taskId: taskIdFor('step-limit'), ...goalAndKnown() });
  saveEvidence('step-limit', task);
  return task;
}

async function timeLimitRun() {
  const model = scriptedModel(
    async () => ({ toolCalls: [{ name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt' } }], delayMs: 200 }),
    'mock-time-limit',
  );
  const { harness } = makeHarness({ model, maxSteps: 20, totalDeadlineMs: 500, logName: 'limits' });
  const task = await harness.runTask({ taskId: taskIdFor('time-limit'), ...goalAndKnown() });
  saveEvidence('time-limit', task);
  return task;
}

async function main() {
  const a = await stepLimitRun();
  const b = await timeLimitRun();
  printTask(a);
  printTask(b);

  const rows = [
    ['A 步数上限', 'maxSteps=3，模型一直调用 read_menu_file', a.status, `${a.steps} 步`, a.stopReason ?? ''],
    ['B 总时限', '每次模型调用 200ms，总时限 500ms', b.status, `${b.steps} 步`, b.stopReason ?? ''],
  ];
  writeText(
    path.join(LOG_DIR, 'limits.md'),
    `# 停止控制（脚本模型）\n\n${makeMarkdownTable(['场景', '注入条件', '实际状态', '实际步数', '停止原因'], rows)}\n\n` +
      `A：${a.taskId} · 运行 ${a.elapsedMs}ms；B：${b.taskId} · 运行 ${b.elapsedMs}ms。\n`,
  );
  console.log(`\n${makeMarkdownTable(['场景', '注入条件', '实际状态', '实际步数', '停止原因'], rows)}`);
  if (!(a.status === 'STEP_LIMIT' && b.status === 'TIME_LIMIT')) process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
