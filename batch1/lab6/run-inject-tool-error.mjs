/**
 * 实验6 3.6 测试③：工具异常（故障注入，脚本模型）
 *
 * stats_dishes 被注入"数据源连接失败"，工具抛异常 → 程序捕获并转成 TOOL_EXCEPTION 结果，
 * 按 tool 消息回传；模型如实说明统计失败、没有编造数字。任务以 CHECK_FAILED 结束并给出原因，
 * 而不是假装完成。目的：验证工具异常能被定位、反馈，且停止规则生效。
 */
import process from 'node:process';
import { makeHarness, printTask, saveEvidence, taskIdFor, goalAndKnown, scriptedModel, LOG_DIR, writeText } from './lib.mjs';
import path from 'node:path';

const GOOD_ARGS = { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'], healthGoal: '减脂' };

async function main() {
  process.env.ZS_TOOL_FAULT = 'stats_dishes:throw'; // 注入：工具抛异常
  const script = async ({ step }) => {
    if (step === 1) return { toolCalls: [{ name: 'stats_dishes', args: GOOD_ARGS }] };
    return { content: '统计工具执行失败（数据源连接失败），本次无法给出候选数量与平均价格，也没有写入就餐记录。请稍后重试，或先向窗口确认今日菜牌。' };
  };
  const model = scriptedModel(script, 'mock-tool-error');
  const { harness } = makeHarness({ model, maxSteps: 5, totalDeadlineMs: 15000, maxCorrections: 0, logName: 'tool-error' });
  const task = await harness.runTask({ taskId: taskIdFor('tool-error'), ...goalAndKnown() });
  printTask(task);
  saveEvidence('tool-error', task);

  const errs = task.events.filter((e) => e.event === 'tool.result' && e.code === 'TOOL_EXCEPTION');
  console.log(`\n工具异常被捕获 ${errs.length} 次；最终状态 ${task.status}（未达成功标准，任务结束并说明原因）`);
  writeText(
    path.join(LOG_DIR, 'tool-error.md'),
    `# 工具异常（故障注入）\n\n- 任务编号：${task.taskId}\n- 注入：ZS_TOOL_FAULT=stats_dishes:throw\n- 状态：${task.status}\n- 工具异常：${errs.map((e) => e.message).join('；')}\n- 最终回答：${task.finalText}\n`,
  );
  if (!(errs.length > 0 && task.status !== 'OK')) process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
