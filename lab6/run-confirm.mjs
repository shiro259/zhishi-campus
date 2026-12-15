/**
 * 实验6 3.6 测试⑤：人工确认（同意 / 拒绝 / 等待超时，脚本模型，三组对照）
 *
 * 同一段脚本（统计 → 推荐 → 写入就餐记录），只改变确认回调的决定：
 *   同意   → 执行 write_meal_record，记录文件 +1 行，任务继续并给出最终回答；
 *   拒绝   → 不执行、磁盘数据不变，状态 CONFIRM_DENIED；
 *   超时   → 视同拒绝，不执行、数据不变，状态 CONFIRM_DENIED。
 * 目的：验证"写操作必须经用户确认，拒绝或超时不执行"由程序执行。
 */
import fs from 'node:fs';
import path from 'node:path';
import { makeHarness, printTask, saveEvidence, taskIdFor, goalAndKnown, scriptedModel, LOG_DIR, writeText, makeMarkdownTable, ROOT, evidenceDir } from './lib.mjs';

const RECORD_FILE = path.join(ROOT, 'data', 'lab6', 'meal-records.jsonl');
const GOOD_ARGS = { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'], healthGoal: '减脂' };
const FINAL = '推荐皮蛋瘦肉粥、清炒时蔬、蒜蓉西兰花三道菜：符合预算与忌口的候选共 6 道，平均价格 8.17 元；三道菜都清淡少油，也不含辛辣与花生/虾蟹。';

function scriptForWrite() {
  return async ({ step }) => {
    if (step === 1) {
      return {
        toolCalls: [
          { name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt' } },
          { name: 'stats_dishes', args: GOOD_ARGS },
          { name: 'recommend_candidates', args: { ...GOOD_ARGS, topN: 3 } },
        ],
      };
    }
    if (step === 2) {
      return {
        toolCalls: [
          { name: 'write_meal_record', args: { date: '2026-11-09', dishes: ['皮蛋瘦肉粥', '清炒时蔬', '蒜蓉西兰花'], note: '预算 12 元，避开辛辣与花生/虾蟹' } },
        ],
      };
    }
    return { content: FINAL };
  };
}

function resetRecordFile() {
  fs.rmSync(RECORD_FILE, { force: true });
}

function countRecords() {
  if (!fs.existsSync(RECORD_FILE)) return 0;
  return fs.readFileSync(RECORD_FILE, 'utf8').split(/\r?\n/).filter(Boolean).length;
}

async function runDecision(decision) {
  resetRecordFile();
  const model = scriptedModel(scriptForWrite(), `mock-confirm-${decision}`);
  const confirm = async ({ timeoutMs }) => ({ decision, waitedMs: decision === 'timeout' ? timeoutMs : 180 });
  const { harness } = makeHarness({ model, confirm, maxSteps: 6, totalDeadlineMs: 20000, maxCorrections: 1, confirmTimeoutMs: 15000, logName: 'confirm' });
  const task = await harness.runTask({ taskId: taskIdFor(`confirm-${decision}`), ...goalAndKnown() });
  saveEvidence(`confirm-${decision}`, task);
  return { task, records: countRecords() };
}

async function main() {
  const yes = await runDecision('approve');
  const no = await runDecision('reject');
  const to = await runDecision('timeout');
  for (const r of [yes, no, to]) printTask(r.task);

  const rows = [
    ['同意', yes.task.confirmations[0]?.decision, '执行 write_meal_record', yes.records, yes.task.status],
    ['拒绝', no.task.confirmations[0]?.decision, '未执行，磁盘不变', no.records, no.task.status],
    ['超时', to.task.confirmations[0]?.decision, '未执行，磁盘不变', to.records, to.task.status],
  ];
  fs.writeFileSync(
    path.join(evidenceDir(), 'confirm-summary.json'),
    JSON.stringify(
      {
        decisions: [
          { decision: 'approve', taskId: yes.task.taskId, status: yes.task.status, records: yes.records },
          { decision: 'reject', taskId: no.task.taskId, status: no.task.status, records: no.records },
          { decision: 'timeout', taskId: to.task.taskId, status: to.task.status, records: to.records },
        ],
      },
      null,
      2,
    ),
    'utf8',
  );
  console.log(`\n${makeMarkdownTable(['决定', 'confirm 记录', '是否执行', '记录文件行数', '任务状态'], rows)}`);
  writeText(
    path.join(LOG_DIR, 'confirm.md'),
    `# 人工确认三态（脚本模型）\n\n${makeMarkdownTable(['决定', 'confirm 记录', '是否执行', '记录文件行数', '任务状态'], rows)}\n\n` +
      `同意：${yes.task.taskId}；拒绝：${no.task.taskId}；超时：${to.task.taskId}。\n\n` +
      `每次运行前都清空记录文件，因此"行数"是本次新增的条数。\n`,
  );
  const ok =
    yes.task.status === 'OK' && yes.records === 1 &&
    no.task.status === 'CONFIRM_DENIED' && no.records === 0 &&
    to.task.status === 'CONFIRM_DENIED' && to.records === 0;
  if (!ok) process.exitCode = 2;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
