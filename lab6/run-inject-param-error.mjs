/**
 * 实验6 3.6 测试②：参数错误（脚本模型，确定性复现）
 *
 * 第 1 步模型把 budgetMax 写成字符串 "十二元" → 程序在 Schema 校验处拒绝（ARGS_INVALID），
 * 工具没有执行；错误信息按 tool 消息回传，第 2 步模型改用正确参数重试，第 3 步给出最终回答。
 * 目的：验证"类型/范围校验由程序执行，错误会反馈给模型，而不是被当成 12 猜过去"。
 */
import { makeHarness, printTask, saveEvidence, taskIdFor, goalAndKnown, scriptedModel, LOG_DIR } from './lib.mjs';
import { writeText } from './lib.mjs';
import path from 'node:path';

const GOOD_ARGS = { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'], healthGoal: '减脂' };
const FINAL = '推荐皮蛋瘦肉粥、清炒时蔬、蒜蓉西兰花三道菜：符合预算与忌口的候选共 6 道，平均价格 8.17 元；三道菜都清淡少油，也不含辛辣与花生/虾蟹。';

async function main() {
  const script = async ({ step }) => {
    if (step === 1) return { toolCalls: [{ name: 'stats_dishes', args: { budgetMax: '十二元', excludeTasteTags: ['辣'] } }] };
    if (step === 2) return { toolCalls: [{ name: 'stats_dishes', args: GOOD_ARGS }, { name: 'recommend_candidates', args: { ...GOOD_ARGS, topN: 3 } }] };
    return { content: FINAL };
  };
  const model = scriptedModel(script, 'mock-param-error');
  const { harness } = makeHarness({ model, maxSteps: 6, totalDeadlineMs: 15000, maxCorrections: 1, logName: 'param-error' });
  const task = await harness.runTask({ taskId: taskIdFor('param-error'), ...goalAndKnown() });
  printTask(task);
  saveEvidence('param-error', task);

  const bad = task.events.filter((e) => e.event === 'tool.result' && e.code === 'ARGS_INVALID');
  const msg = bad.map((e) => e.message).join('\n');
  console.log(`\n参数错误被拒绝 ${bad.length} 次；回传给模型的错误：\n${msg || '（无）'}`);
  writeText(
    path.join(LOG_DIR, 'param-error.md'),
    `# 参数错误（脚本模型）\n\n- 任务编号：${task.taskId}\n- 状态：${task.status}\n- 错误注入：budgetMax = "十二元"（字符串）\n- 校验结果：${bad.length} 次 ARGS_INVALID\n\n## 回传给模型的错误\n\n\`\`\`text\n${msg}\n\`\`\`\n\n## 最终回答\n\n${task.finalText}\n`,
  );
  if (!(bad.length > 0 && task.status === 'OK')) process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
