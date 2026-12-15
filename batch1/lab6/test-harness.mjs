/**
 * 实验6 模块测试（同进程直接跑，不依赖测试框架；不联网，唯一例外是 127.0.0.1 上的超时替身）
 *
 * 覆盖：Schema 校验、工具允许列表、目录边界、过滤与统计、推荐排序、写记录幂等、
 *       成功标准检查、Harness 的上下文回传、步数/时限停止、模型超时、日志脱敏。
 * 运行：node lab6/test-harness.mjs
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { validateArgs } from '../agent/validate.mjs';
import { createToolRegistry, FORBIDDEN_TOOLS, loadMenu, RECORD_FILE } from '../agent/tools.mjs';
import { createModelClient, ModelError } from '../agent/model.mjs';
import { checkSuccess } from '../agent/check.mjs';
import { createHarness } from '../agent/harness.mjs';
import { createScriptedModel } from '../agent/model.mjs';
import { ROOT } from '../agent/tools.mjs';

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err.message });
    console.log(`FAIL ${name} —— ${err.message}`);
  }
}

const GOOD_ARGS = { budgetMax: 12, excludeIngredients: ['花生', '虾', '蟹'], excludeTasteTags: ['辣', '微辣'], healthGoal: '减脂' };
const FINAL = '推荐皮蛋瘦肉粥、清炒时蔬、蒜蓉西兰花三道菜：符合预算与忌口的候选共 6 道，平均价格 8.17 元；三道菜都清淡少油，也不含辛辣与花生/虾蟹。';
const recordFile = path.resolve(ROOT, RECORD_FILE);

function cleanRecord() {
  fs.rmSync(recordFile, { force: true });
}

async function main() {
  cleanRecord();
  const tools = createToolRegistry();

  await check('validateArgs：正确参数通过', () => {
    const r = validateArgs({ file: 'sample-data/menu-sample.txt' }, { file: { type: 'string', required: true } });
    assert.equal(r.ok, true);
  });
  await check('validateArgs：类型错误被拒绝，且不把字符串猜成数字', () => {
    const r = validateArgs({ budgetMax: '十二元' }, { budgetMax: { type: 'number', required: true } });
    assert.equal(r.ok, false);
    assert.ok(r.errors.some((e) => e.code === 'TYPE_MISMATCH'));
  });
  await check('validateArgs：未知字段、缺必填、超范围、枚举非法都被拒绝', () => {
    const schema = {
      budgetMax: { type: 'number', required: true, min: 1, max: 50 },
      excludeTasteTags: { type: 'array', items: { type: 'string', enum: ['辣', '微辣'] } },
    };
    const bad = validateArgs({ budgetMax: 999, excludeTasteTags: ['苦'], hack: 1 }, schema);
    assert.equal(bad.ok, false);
    const codes = bad.errors.map((e) => e.code);
    for (const c of ['UNKNOWN_FIELD', 'OUT_OF_RANGE', 'ITEM_INVALID']) assert.ok(codes.includes(c), `缺少错误码 ${c}: ${codes}`);
    const missing = validateArgs({}, schema);
    assert.ok(missing.errors.some((e) => e.code === 'MISSING_REQUIRED'));
  });
  await check('工具允许列表：exec_shell 被拒绝（TOOL_FORBIDDEN）', async () => {
    const r = await tools.call('exec_shell', { cmd: 'rm -rf /' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'TOOL_FORBIDDEN');
  });
  await check('工具允许列表：未登记工具被拒绝（TOOL_NOT_ALLOWED）', async () => {
    const r = await tools.call('drop_database', {});
    assert.equal(r.code, 'TOOL_NOT_ALLOWED');
    assert.ok(r.message.includes('允许的工具'));
  });
  await check('目录边界：sample-data 之外的 txt 被拒绝（PATH_OUTSIDE_SCOPE）', async () => {
    const r = await tools.call('read_menu_file', { file: 'sample-data/../../evil.txt' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'PATH_OUTSIDE_SCOPE');
  });
  await check('query_dishes：预算 12、避开辛辣与花生/虾蟹 → 6 道候选', async () => {
    const r = await tools.call('query_dishes', GOOD_ARGS);
    assert.equal(r.ok, true);
    assert.equal(r.result.total, 12);
    assert.equal(r.result.matched, 6);
    const names = r.result.excluded.map((e) => e.name);
    assert.ok(names.includes('宫保鸡丁') && names.includes('麻辣香锅') && names.includes('特色小炒'));
  });
  await check('stats_dishes：候选 6 道、均价 8.17、最低 5、最高 12、中位 8', async () => {
    const r = await tools.call('stats_dishes', GOOD_ARGS);
    assert.equal(r.result.matched, 6);
    assert.equal(r.result.prices.avg, 8.17);
    assert.equal(r.result.prices.min, 5);
    assert.equal(r.result.prices.max, 12);
    assert.equal(r.result.prices.median, 8);
    assert.equal(r.result.unknownInfo, 1);
  });
  await check('recommend_candidates：top3 = 皮蛋瘦肉粥 / 清炒时蔬 / 蒜蓉西兰花', async () => {
    const r = await tools.call('recommend_candidates', { ...GOOD_ARGS, topN: 3 });
    assert.deepEqual(r.result.candidates.map((c) => c.name), ['皮蛋瘦肉粥', '清炒时蔬', '蒜蓉西兰花']);
  });
  await check('write_meal_record：菜品不在菜单里被拒绝，且不写文件', async () => {
    const r = await tools.call('write_meal_record', { date: '2026-11-09', dishes: ['不存在的菜'] });
    assert.equal(r.code, 'ARGS_INVALID');
    assert.equal(fs.existsSync(recordFile), false);
  });
  await check('write_meal_record：同一日期 + 同一组菜重复调用只写一次（幂等）', async () => {
    cleanRecord();
    const a = await tools.call('write_meal_record', { date: '2026-11-09', dishes: ['皮蛋瘦肉粥', '清炒时蔬'], note: '测试' });
    const b = await tools.call('write_meal_record', { date: '2026-11-09', dishes: ['清炒时蔬', '皮蛋瘦肉粥'], note: '顺序不同' });
    assert.equal(a.result.created, true);
    assert.equal(b.result.duplicate, true);
    assert.equal(b.result.created, false);
    cleanRecord();
  });
  await check('checkSuccess：合格回答通过；点名辛辣/致敏菜时被拦下', async () => {
    const menu = loadMenu();
    const stats = await tools.call('stats_dishes', GOOD_ARGS);
    const rec = await tools.call('recommend_candidates', { ...GOOD_ARGS, topN: 3 });
    const ok = checkSuccess({ finalText: FINAL, menu, budgetMax: 12, excludeIngredients: GOOD_ARGS.excludeIngredients, excludeTasteTags: GOOD_ARGS.excludeTasteTags, toolResults: [stats, rec] });
    assert.equal(ok.ok, true, ok.checks.map((c) => c.detail).join('；'));
    const bad = checkSuccess({ finalText: '推荐麻辣香锅、水煮鱼、宫保鸡丁，平均 8.17 元，共 6 道。', menu, budgetMax: 12, excludeIngredients: GOOD_ARGS.excludeIngredients, excludeTasteTags: GOOD_ARGS.excludeTasteTags, toolResults: [stats, rec] });
    assert.equal(bad.ok, false);
    assert.ok(bad.checks.some((c) => c.name.includes('辛辣') && !c.ok));
  });
  await check('Harness：工具结果按 tool 消息写回上下文（不是只打印）', async () => {
    let seen = null;
    const model = createScriptedModel({
      script: async ({ step, messages }) => {
        if (step === 1) return { toolCalls: [{ name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt' } }] };
        seen = messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));
        return { content: FINAL };
      },
    });
    const harness = createHarness({ model, tools, maxSteps: 4, totalDeadlineMs: 5000, maxCorrections: 0 });
    const task = await harness.runTask({ goal: '测试上下文回传', known: GOOD_ARGS });
    assert.equal(task.status, 'CHECK_FAILED'); // 没调统计工具，检查不通过是预期的
    assert.ok(seen && seen.length > 0);
    assert.equal(seen[0].tool, 'read_menu_file');
    assert.equal(seen[0].status, 'OK');
    const assistant = task.history.find((h) => h.role === 'assistant' && h.toolCalls?.length);
    assert.ok(assistant, 'assistant 消息里应记录 tool_calls');
  });
  await check('Harness：步数上限 STEP_LIMIT（3 步）', async () => {
    const model = createScriptedModel({
      script: async () => ({ toolCalls: [{ name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt' } }] }),
    });
    const harness = createHarness({ model, tools, maxSteps: 3, totalDeadlineMs: 30000, maxCorrections: 0 });
    const task = await harness.runTask({ goal: '步数上限测试', known: GOOD_ARGS });
    assert.equal(task.status, 'STEP_LIMIT');
    assert.equal(task.steps, 3);
  });
  await check('Harness：总时限 TIME_LIMIT（模型每次 200ms，总时限 500ms）', async () => {
    const model = createScriptedModel({
      script: async () => ({ toolCalls: [{ name: 'read_menu_file', args: { file: 'sample-data/menu-sample.txt' } }], delayMs: 200 }),
    });
    const harness = createHarness({ model, tools, maxSteps: 20, totalDeadlineMs: 500, maxCorrections: 0 });
    const task = await harness.runTask({ goal: '时限测试', known: GOOD_ARGS });
    assert.equal(task.status, 'TIME_LIMIT');
    assert.ok(task.elapsedMs >= 500);
  });
  await check('Harness：写操作未经确认（无 confirm 回调）不执行', async () => {
    cleanRecord();
    const model = createScriptedModel({
      script: async ({ step }) => {
        if (step === 1) return { toolCalls: [{ name: 'write_meal_record', args: { date: '2026-11-09', dishes: ['皮蛋瘦肉粥'] } }] };
        return { content: FINAL };
      },
    });
    const harness = createHarness({ model, tools, maxSteps: 4, totalDeadlineMs: 5000, maxCorrections: 0, confirm: null });
    const task = await harness.runTask({ goal: '写操作未确认', known: GOOD_ARGS });
    assert.equal(task.status, 'CONFIRM_DENIED');
    assert.equal(fs.existsSync(recordFile), false);
  });
  await check('Harness：确认超时 CONFIRM_TIMEOUT，数据不变', async () => {
    cleanRecord();
    const model = createScriptedModel({
      script: async ({ step }) => {
        if (step === 1) return { toolCalls: [{ name: 'write_meal_record', args: { date: '2026-11-10', dishes: ['清炒时蔬'] } }] };
        return { content: FINAL };
      },
    });
    const confirm = async ({ timeoutMs }) => ({ decision: 'timeout', waitedMs: timeoutMs });
    const harness = createHarness({ model, tools, maxSteps: 4, totalDeadlineMs: 5000, maxCorrections: 0, confirm, confirmTimeoutMs: 150 });
    const task = await harness.runTask({ goal: '确认超时', known: GOOD_ARGS });
    assert.equal(task.status, 'CONFIRM_DENIED');
    assert.ok(task.confirmations[0].decision === 'timeout');
    assert.equal(fs.existsSync(recordFile), false);
  });
  await check('日志脱敏：密钥与手机号被遮挡', async () => {
    const model = createScriptedModel({
      script: async () => ({ content: 'key sk-abcdefgh12345678 phone 13812345678' }),
    });
    const harness = createHarness({ model, tools, maxSteps: 2, totalDeadlineMs: 3000, maxCorrections: 0 });
    const task = await harness.runTask({ goal: '脱敏测试', known: GOOD_ARGS });
    const text = JSON.stringify(task.events);
    assert.ok(text.includes('sk-***') && !text.includes('sk-abcdefgh12345678'));
    assert.ok(text.includes('1**********') && !text.includes('13812345678'));
  });
  await check('模型超时：本地慢服务触发 MODEL_TIMEOUT（而不是静默成功）', async () => {
    const server = http.createServer((req, res) => {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { content: 'late' } }] }));
      }, 1000);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const client = createModelClient({ mode: 'real', apiKey: 'sk-test', baseUrl: `http://127.0.0.1:${port}/v1`, timeoutMs: 250, retries: 0 });
    let caught = null;
    try {
      await client.chat({ messages: [{ role: 'user', content: 'hi' }], tools: [] });
    } catch (err) {
      caught = err;
    }
    server.close();
    assert.ok(caught instanceof ModelError);
    assert.equal(caught.code, 'MODEL_TIMEOUT');
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('运行失败：', err.message);
  process.exit(1);
});
