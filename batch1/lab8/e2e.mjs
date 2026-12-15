/**
 * 实验8 端到端测试（2.5）：14 条接口级用例 + 8 条界面级用例，全部跑真实代码路径
 *
 * 用法（在 zhishi-campus/ 下）：
 *   node lab8/e2e.mjs            # 全部（接口 + 界面）
 *   node lab8/e2e.mjs --api      # 只跑接口级
 *   node lab8/e2e.mjs --ui       # 只跑界面级（需要本机 Edge）
 *
 * 说明：
 *  - 被测服务是真实的 server/index.js；模型部分在"真实模式"下指向 lab8/fake-model.mjs 替身，
 *    替身按问题里的关键字表现成"正常/慢/500/乱码"，用来稳定复现等待、超时、降级与输出不合规；
 *  - 正常问答（A01）走的是仓库自带的 mock 模型模式，不需要密钥；
 *  - 界面用例驱动 headless Edge，点的是真实页面元素，截图与控制台报错一并存证。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ROOT, LOG_DIR, EVIDENCE_DIR, FIG_DIR,
  startApp, startFake, stopProcess, httpJson, sleep,
  readTasks, waitForTaskEvent, writeJsonl, writeText, mdTable,
  launchEdge, newTab, closeTab, Cdp,
} from './lib.mjs';

const onlyApi = process.argv.includes('--api');
const onlyUi = process.argv.includes('--ui');

const results = [];
const shots = [];

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function step(id, name, kind, fn) {
  const startedAt = Date.now();
  try {
    const detail = await fn();
    results.push({ id, name, kind, pass: true, ms: Date.now() - startedAt, detail: detail ?? '' });
    console.log(`✔ ${id} ${name} ${detail ? `· ${detail}` : ''}`);
  } catch (err) {
    results.push({ id, name, kind, pass: false, ms: Date.now() - startedAt, detail: err.message });
    console.log(`✖ ${id} ${name} · ${err.message}`);
  }
}

const logDirMock = path.join(LOG_DIR, 'api-mock');
const logDirReal = path.join(LOG_DIR, 'api-real');
/** 本次运行的起点：日志是追加写的，断言只看本次运行产生的事件 */
const RUN_START = new Date().toISOString();

// ================================================================== 接口级（A01—A14）
async function runApi() {
  const fake = await startFake({ port: 8792, logDir: LOG_DIR });
  const sMock = await startApp({ port: 8791, mode: 'mock', logDir: logDirMock });
  const sReal = await startApp({ port: 8793, mode: 'real', baseUrl: 'http://127.0.0.1:8792/v1', timeoutMs: 8000, logDir: logDirReal });
  const sTimeout = await startApp({ port: 8794, mode: 'real', baseUrl: 'http://127.0.0.1:8792/v1', timeoutMs: 400, logDir: path.join(LOG_DIR, 'api-timeout') });

  try {
    await step('A01', '正常问答：返回回答与可核对的引用', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？' } });
      assert(r.status === 200, `期望 200，实际 ${r.status}`);
      assert(r.json.state === 'success', `期望 success，实际 ${r.json.state}`);
      assert(r.json.answer && r.json.answer.length > 10, '回答为空');
      assert((r.json.citations ?? []).length >= 1, '没有引用');
      assert(r.json.validation?.ok === true, `引用核对未通过：${(r.json.validation?.issues ?? []).join('；')}`);
      return `state=${r.json.state} citations=${r.json.citations.length} ${r.json.latencyMs}ms`;
    });

    await step('A02', '空问题：400 且给出明确错误码', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: {} });
      assert(r.status === 400, `期望 400，实际 ${r.status}`);
      assert(r.json.error?.code === 'EMPTY_QUESTION', `错误码 ${r.json.error?.code}`);
      return `400 ${r.json.error.code}`;
    });

    await step('A03', '请求体不是合法 JSON：400 BAD_JSON', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: '{不是 json' });
      assert(r.status === 400, `期望 400，实际 ${r.status}`);
      assert(r.json.error?.code === 'BAD_JSON', `错误码 ${r.json.error?.code}`);
      return `400 ${r.json.error.code}`;
    });

    await step('A04', '请求体过大：413 PAYLOAD_TOO_LARGE', 'api', async () => {
      const big = JSON.stringify({ question: '啊'.repeat(20000) });
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: big });
      assert(r.status === 413, `期望 413，实际 ${r.status}`);
      assert(r.json.error?.code === 'PAYLOAD_TOO_LARGE', `错误码 ${r.json.error?.code}`);
      return `413 ${r.json.error.code}`;
    });

    await step('A05', '资料不足：声明没有资料、不调用模型', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: { question: '三食堂二楼这周新上了什么菜？' } });
      assert(r.status === 200, `HTTP ${r.status}`);
      assert(r.json.insufficient === true, '没有声明资料不足');
      assert((r.json.citations ?? []).length === 0, '资料不足却带引用');
      assert((r.json.tokens?.totalTokens ?? 0) === 0, '资料不足仍调用了模型');
      return `insufficient=true citations=0 tokens=0`;
    });

    await step('A06', '模型 500：重试后降级为规则摘录（仍给出可用结果）', 'api', async () => {
      const r = await httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（模型500）' } });
      assert(r.status === 200, `期望 200（降级仍可用），实际 ${r.status}`);
      assert(r.json.state === 'degraded' || r.json.degraded === true, `状态 ${r.json.state}`);
      assert(/规则流程/.test(r.json.answer ?? ''), '降级提示里没有说明规则流程');
      assert((r.json.sources ?? []).length >= 1, '降级后没有给出资料摘录');
      return `state=${r.json.state} code=${r.json.degradeCode} sources=${r.json.sources.length}`;
    });

    await step('A07', '模型超时：服务端超时后降级，不静默成功', 'api', async () => {
      const r = await httpJson(`${sTimeout.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（模型超时）' } }, { timeoutMs: 30000 });
      assert(r.status === 200, `HTTP ${r.status}`);
      assert(r.json.state === 'degraded', `状态 ${r.json.state}`);
      assert(['TIMEOUT', 'NETWORK_ERROR'].includes(r.json.degradeCode), `降级原因 ${r.json.degradeCode}`);
      return `state=degraded code=${r.json.degradeCode}`;
    });

    await step('A08', '模型输出不合规：判失败，不把空结果当成功', 'api', async () => {
      const r = await httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（模型乱码）' } });
      assert(r.status === 200, `HTTP ${r.status}`);
      assert(r.json.state === 'failed', `状态 ${r.json.state}`);
      assert(r.json.error?.code === 'OUTPUT_INVALID', `错误码 ${r.json.error?.code}`);
      return `state=failed code=OUTPUT_INVALID`;
    });

    await step('A09', '重复提交：同一任务编号在处理中被拒绝（409）', 'api', async () => {
      const taskId = 'T8-dup-1';
      const first = httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（慢一点）', taskId } });
      await sleep(250);
      const second = await httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（慢一点）', taskId } });
      const firstRes = await first;
      assert(second.status === 409, `第二次期望 409，实际 ${second.status}`);
      assert(second.json.error?.code === 'TASK_IN_PROGRESS', `错误码 ${second.json.error?.code}`);
      assert(firstRes.json.state === 'success', `第一个任务状态 ${firstRes.json.state}`);
      return `第二次 409 TASK_IN_PROGRESS；第一个任务 ${firstRes.json.state}`;
    });

    await step('A10', '并发两个任务：任务编号与结果不混用', 'api', async () => {
      const a = 'T8-conc-A';
      const b = 'T8-conc-B';
      const p1 = httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（慢一点）', taskId: a } });
      const p2 = httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '3 号窗口午餐几点开始供餐？（慢一点）', taskId: b } });
      const [ra, rb] = await Promise.all([p1, p2]);
      assert(ra.json.taskId === a && rb.json.taskId === b, '返回的任务编号与请求不一致');
      const qa = await httpJson(`${sReal.base}/api/rag/task/${a}`);
      const qb = await httpJson(`${sReal.base}/api/rag/task/${b}`);
      assert(qa.json.question.includes('宫保鸡丁'), 'A 任务的问题被串改');
      assert(qb.json.question.includes('3 号窗口'), 'B 任务的问题被串改');
      assert(qa.json.answer !== qb.json.answer, '两个任务的回答相同，疑似混用');
      return `A=${qa.json.state} B=${qb.json.state} 回答不同`;
    });

    await step('A11', '取消任务：服务端记为 cancelled，且不产生成功结果', 'api', async () => {
      const taskId = 'T8-cancel-1';
      const controller = new AbortController();
      const pending = httpJson(`${sReal.base}/api/rag`, {
        method: 'POST', body: { question: '宫保鸡丁里有没有花生？（慢一点）', taskId }, signal: controller.signal,
      }).catch(() => null);
      await sleep(350);
      controller.abort();
      await pending;
      await sleep(400);
      const t = await httpJson(`${sReal.base}/api/rag/task/${taskId}`);
      assert(t.status === 200, `查询任务 HTTP ${t.status}`);
      assert(t.json.state === 'cancelled', `期望 cancelled，实际 ${t.json.state}`);
      const rows = (await readTasks(logDirReal)).filter((r) => r.ts >= RUN_START);
      const success = rows.find((r) => r.taskId === taskId && r.event === 'task.state' && r.to === 'success');
      assert(!success, '已取消的任务仍被记为 success');
      return `state=cancelled；无 success 记录`;
    });

    await step('A12', '刷新恢复：按任务编号查询终态', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: { question: '3 号窗口午餐几点开始供餐？' } });
      const t = await httpJson(`${sMock.base}/api/rag/task/${r.json.taskId}`);
      assert(t.status === 200, `HTTP ${t.status}`);
      assert(t.json.state === 'success', `状态 ${t.json.state}`);
      assert(t.json.finishedAt, '缺少完成时间');
      return `task=${t.json.taskId} state=${t.json.state} elapsed=${t.json.elapsedMs}ms`;
    });

    await step('A13', '重试：换一个任务编号重新执行，前一个任务不受影响', 'api', async () => {
      const taskId = 'T8-retry-2';
      const r = await httpJson(`${sReal.base}/api/rag`, { method: 'POST', body: { question: '宫保鸡丁里有没有花生？（慢一点）', taskId } });
      assert(r.status === 200 && r.json.taskId === taskId, `任务编号 ${r.json.taskId}`);
      assert(r.json.state === 'success', `状态 ${r.json.state}`);
      const prev = await httpJson(`${sReal.base}/api/rag/task/${'T8-dup-1'}`);
      assert(prev.json.state === 'success', '前一个任务被重试影响');
      return `新任务 ${taskId} success；旧任务仍 success`;
    });

    await step('A14', '超长问题：程序侧护栏拦下，不发模型请求', 'api', async () => {
      const r = await httpJson(`${sMock.base}/api/rag`, { method: 'POST', body: { question: '菜'.repeat(400) } });
      assert(r.status === 200, `HTTP ${r.status}`);
      assert(r.json.insufficient === true, '没有声明资料不足');
      assert(/300/.test(r.json.answer ?? ''), '提示里没有说明字数上限');
      assert((r.json.tokens?.totalTokens ?? 0) === 0, '护栏拦下后仍调用了模型');
      return `guarded=${r.json.guarded?.intent ?? 'n/a'} tokens=0`;
    });
  } finally {
    stopProcess(sMock.child);
    stopProcess(sReal.child);
    stopProcess(sTimeout.child);
    stopProcess(fake.child);
  }
}

// ================================================================== 界面级（U01—U08）
async function runUi() {
  const fake = await startFake({ port: 8792, logDir: LOG_DIR });
  const app = await startApp({ port: 8795, mode: 'real', baseUrl: 'http://127.0.0.1:8792/v1', timeoutMs: 8000, logDir: path.join(LOG_DIR, 'ui') });
  const edge = await launchEdge({ port: 9333, userDataDir: '.tmp/lab8-edge' });
  const target = await newTab(edge.port, `${app.base}/rag`);
  const page = await Cdp.connect(target.webSocketDebuggerUrl);

  // 截图编号与图示编号分开：图8-1—图8-3 是过程图，页面截图从图8-4 起
  const SHOT_ID = { 'fig8-1': 'fig8-4', 'fig8-2': 'fig8-5', 'fig8-3': 'fig8-6', 'fig8-4': 'fig8-7', 'fig8-5': 'fig8-8', 'fig8-6': 'fig8-9', 'fig8-7': 'fig8-10' };
  const shot = async (id, name) => {
    const file = path.join(FIG_DIR, `${SHOT_ID[id] ?? id}-${name}.png`);
    const info = await page.screenshot(file);
    const text = await page.text();
    shots.push({
      id, name, file: path.relative(ROOT, file).replace(/\\/g, '/'),
      size: `${info.width}x${info.height}`, bytes: info.bytes,
      visibleText: text.replace(/\s*\n\s*/g, ' | ').slice(0, 800),
      consoleErrors: page.consoleErrors, exceptions: page.exceptions,
    });
    return info;
  };
  const ask = async (question) => {
    await page.goto(`${app.base}/rag`);
    await page.waitFor(`Boolean(document.querySelector('#askBtn'))`);
    await page.setValue('#question', question);
    await page.click('#askBtn');
  };

  try {
    await step('U01', '等待态：显示处理中与已等待时间，可取消', 'ui', async () => {
      page.resetLogs();
      await ask('宫保鸡丁里有没有花生？（慢一点）');
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('处理中')`, { timeoutMs: 5000 });
      const text = await page.text();
      assert(/已等待/.test(text), '没有显示已等待时间');
      assert(!/\d+\s*%/.test(text), '显示了不真实的进度百分比');
      assert(await page.evaluate(`!document.querySelector('#cancelBtn').hidden`), '取消按钮不可见');
      assert(await page.evaluate(`document.querySelector('#askBtn').disabled`), '等待中仍可重复提交');
      await sleep(900);
      await shot('fig8-1', '等待态-处理中与取消');
      await page.click('#cancelBtn');
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('已取消')`, { timeoutMs: 5000 });
      return '处理中 + 已等待 + 取消可用';
    });

    await step('U02', '取消：状态变已取消，不显示回答', 'ui', async () => {
      assert(await page.evaluate(`document.querySelector('#answerCard').hidden`), '取消后仍显示了回答卡');
      const text = await page.text();
      assert(/已取消/.test(text), '状态条没有变成已取消');
      await shot('fig8-2', '取消态');
      return '已取消，无结果';
    });

    await step('U03', '成功态：回答 + 引用 + “可能不准确”提示', 'ui', async () => {
      page.resetLogs();
      await ask('宫保鸡丁里有没有花生？');
      await page.waitFor(`!document.querySelector('#answerCard').hidden`, { timeoutMs: 15000 });
      const text = await page.text();
      assert(/已完成/.test(text), '状态条没有显示已完成');
      assert(/AI 生成的内容，可能不准确/.test(text), '缺少“可能不准确”的核验提示');
      assert(/引用/.test(text), '没有引用区');
      await shot('fig8-3', '成功态-回答与引用');
      return `引用区可见，提示可见`;
    });

    await step('U04', '降级态：模型不可用时明确标注规则摘录', 'ui', async () => {
      page.resetLogs();
      await ask('宫保鸡丁里有没有花生？（模型500）');
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('已降级')`, { timeoutMs: 20000 });
      const text = await page.text();
      assert(/规则流程/.test(text), '没有说明已切换规则流程');
      assert(/未经模型生成/.test(text), '没有标注“未经模型生成”');
      await shot('fig8-4', '降级态-规则摘录');
      return '已降级并标注规则摘录';
    });

    await step('U05', '重复提交：处理中再次触发提交不会发起第二个任务', 'ui', async () => {
      page.resetLogs();
      await ask('宫保鸡丁里有没有花生？（慢一点）');
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('处理中')`, { timeoutMs: 5000 });
      // 按钮此时是 disabled（第一道防线）；用快捷键 Ctrl+Enter 走第二道防线，验证 ask() 内的重复提交保护
      await page.evaluate(`(() => {
        const q = document.querySelector('#question');
        q.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
        return true;
      })()`);
      await page.waitFor(`Boolean(document.querySelector('.toast'))`, { timeoutMs: 3000 });
      const toastText = await page.evaluate(`document.querySelector('.toast')?.textContent ?? ''`);
      assert(/还在处理中/.test(toastText), `提示文案是：${toastText}`);
      assert(await page.evaluate(`document.querySelector('#askBtn').disabled`), '等待中按钮应保持禁用');
      await shot('fig8-5', '重复提交-提示不重复发起');
      await page.click('#cancelBtn');
      await sleep(300);
      return `提示：${toastText}`;
    });

    await step('U06', '刷新恢复：进行中刷新后明确提示重新操作', 'ui', async () => {
      page.resetLogs();
      await ask('3 号窗口午餐几点开始供餐？（慢一点）');
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('处理中')`, { timeoutMs: 5000 });
      await page.send('Page.reload');
      await sleep(900);
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('上次的提问')`, { timeoutMs: 8000 });
      const text = await page.text();
      assert(/被打断|重新提问/.test(text), '没有提示重新操作');
      await shot('fig8-6', '刷新恢复-提示重新提问');
      return '刷新后提示上次任务被中断';
    });

    await step('U07', '保存：勾选候选菜 → 确认写入 → 记录页可见', 'ui', async () => {
      page.resetLogs();
      // 通过页面上的“载入样例数据”入口准备菜单（与正常使用一致）
      await page.goto(`${app.base}/privacy`);
      await page.waitFor(`[...document.querySelectorAll('button')].some(b => b.textContent.includes('样例'))`);
      await page.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.textContent.includes('样例')); b.click(); return true; })()`);
      await sleep(600);
      await ask('我预算 12 元、不吃辣、想减脂，帮我挑两三道菜（慢一点）');
      await page.waitFor(`!document.querySelector('#saveCard').hidden`, { timeoutMs: 20000 });
      const saveText = await page.evaluate(`document.querySelector('#saveCard').innerText`);
      assert(/写入今日就餐记录/.test(saveText), `保存卡片内容：${saveText.slice(0, 80)}`);
      assert(/清炒时蔬|蒜蓉西兰花/.test(saveText), '没有列出候选菜');
      await page.evaluate(`(() => { const b = [...document.querySelectorAll('#saveCard button')].find(x => x.textContent.includes('写入今日记录')); b.click(); return true; })()`);
      await page.waitFor(`Boolean(document.querySelector('#saveConfirm'))`, { timeoutMs: 4000 });
      await shot('fig8-7', '保存-二次确认');
      await page.evaluate(`(() => { const b = [...document.querySelectorAll('#saveConfirm button')].find(x => x.textContent.includes('确认写入')); b.click(); return true; })()`);
      await page.waitFor(`document.querySelector('#statusBar')?.innerText.includes('已保存')`, { timeoutMs: 5000 });
      await page.goto(`${app.base}/record`);
      await page.waitFor(`document.body.innerText.includes('今天的就餐记录')`, { timeoutMs: 8000 });
      const recordText = await page.text();
      assert(/清炒时蔬|蒜蓉西兰花/.test(recordText), '记录页没有看到刚保存的菜');
      return '记录页出现刚保存的菜';
    });

    await step('U09', '入口：首页可直接进入「问一问」', 'ui', async () => {
      page.resetLogs();
      await page.goto(`${app.base}/`);
      await page.waitFor(`Boolean(document.querySelector('#askEntryBtn'))`, { timeoutMs: 8000 });
      const label = await page.evaluate(`document.querySelector('#askEntryBtn').textContent.trim()`);
      assert(/问一问/.test(label), `入口文案：${label}`);
      await page.click('#askEntryBtn');
      await sleep(700);
      const url = await page.evaluate('location.pathname');
      assert(url === '/rag', `点击后应到 /rag，实际 ${url}`);
      await shot('fig8-11', '入口-首页问一问');
      return `首页按钮「${label}」→ ${url}`;
    });

    await step('U11', '转人工：把回答里的菜名带到菜单页并标出要核对', 'ui', async () => {
      page.resetLogs();
      await ask('我预算 12 元、不吃辣、想减脂，帮我挑两三道菜（慢一点）');
      await page.waitFor(`!document.querySelector('#answerCard').hidden`, { timeoutMs: 20000 });
      await sleep(300);
      await page.evaluate(`(() => { const b=[...document.querySelectorAll('#answerCard button')].find(x=>x.textContent.includes('转人工')); b.click(); return true; })()`);
      await sleep(700);
      const url = await page.evaluate('location.search');
      assert(/focus=/.test(url), `转人工后地址应带 focus 参数，实际 ${url}`);
      await page.waitFor(`document.body.innerText.includes('要核对')`, { timeoutMs: 6000 });
      const text = await page.text();
      assert(/清炒时蔬|蒜蓉西兰花/.test(text), '菜单页没有带过来的菜名');
      await shot('fig8-12', '转人工-带菜名核对');
      return `URL ${url}，页面标出要核对的菜`;
    });

    await step('U10', '没有维护菜单时：说清原因并能一键载入', 'ui', async () => {
      page.resetLogs();
      await page.evaluate('localStorage.clear()');
      await ask('我预算 12 元、不吃辣、想减脂，帮我挑两三道菜（慢一点）');
      await page.waitFor(`!document.querySelector('#saveCard').hidden`, { timeoutMs: 20000 });
      const before = await page.evaluate(`document.querySelector('#saveCard').innerText`);
      assert(/还没有维护菜单/.test(before), `保存卡片应说明没菜单，实际：${before.slice(0, 60)}`);
      assert(/载入样例菜单/.test(before), '缺少一键载入按钮');
      await shot('fig8-13', '无菜单-载入提示');
      await page.evaluate(`(() => { [...document.querySelectorAll('#saveCard button')].find(x => x.textContent.includes('载入样例菜单')).click(); return true; })()`);
      await page.waitFor(`document.querySelector('#saveCard').innerText.includes('写入今日记录')`, { timeoutMs: 8000 });
      return '提示原因 → 一键载入 → 出现可选菜品';
    });

    await step('U08', '人工接力：回答卡提供“转人工/重新生成/修改问题”', 'ui', async () => {
      page.resetLogs();
      await ask('宫保鸡丁里有没有花生？');
      await page.waitFor(`!document.querySelector('#answerCard').hidden`, { timeoutMs: 15000 });
      const buttons = await page.evaluate(`[...document.querySelectorAll('#answerCard button')].map(b => b.textContent.trim())`);
      for (const label of ['重新生成', '修改问题', '转人工', '放弃这条结果']) {
        assert(buttons.some((b) => b.includes(label)), `缺少按钮：${label}（现有：${buttons.join('/')}）`);
      }
      await page.evaluate(`(() => { const b = [...document.querySelectorAll('#answerCard button')].find(x => x.textContent.includes('转人工')); b.click(); return true; })()`);
      await sleep(600);
      const url = await page.evaluate('location.pathname');
      assert(url === '/menu', `转人工后应到 /menu，实际 ${url}`);
      return `四个入口齐全，转人工跳到 ${url}`;
    });
  } finally {
    await closeTab(edge.port, target.id).catch(() => {});
    stopProcess(edge.child);
    stopProcess(app.child);
    stopProcess(fake.child);
  }
}

// ================================================================== 汇总
async function main() {
  fs.mkdirSync(FIG_DIR, { recursive: true });
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  if (!onlyUi) await runApi();
  if (!onlyApi) await runUi();

  const pass = results.filter((r) => r.pass).length;
  const summary = {
    ts: new Date().toISOString(),
    total: results.length,
    pass,
    fail: results.length - pass,
    api: results.filter((r) => r.kind === 'api').map(({ id, name, pass: p, ms, detail }) => ({ id, name, pass: p, ms, detail })),
    ui: results.filter((r) => r.kind === 'ui').map(({ id, name, pass: p, ms, detail }) => ({ id, name, pass: p, ms, detail })),
    shots,
  };
  writeJsonl(path.join(LOG_DIR, 'e2e-results.jsonl'), results);
  writeJsonl(path.join(EVIDENCE_DIR, 'e2e-results.jsonl'), results);
  writeText(path.join(LOG_DIR, 'e2e-summary.json'), JSON.stringify(summary, null, 2));
  writeText(path.join(EVIDENCE_DIR, 'e2e-summary.json'), JSON.stringify(summary, null, 2));
  writeText(path.join(FIG_DIR, 'manifest-lab8.json'), JSON.stringify({ capturedAt: summary.ts, shots }, null, 2));

  const md = [
    `## 实验8 端到端测试结果（${new Date().toISOString().slice(0, 19).replace('T', ' ')}）`,
    '',
    mdTable(
      ['编号', '用例', '类型', '结果', '耗时', '说明'],
      results.map((r) => [r.id, r.name, r.kind === 'api' ? '接口' : '界面', r.pass ? '通过' : '未通过', `${r.ms} ms`, r.detail.slice(0, 80)]),
    ),
    '',
    `合计 ${results.length} 条：通过 ${pass}，未通过 ${results.length - pass}。`,
  ].join('\n');
  writeText(path.join(LOG_DIR, 'e2e-table.md'), md);
  console.log(`\n${md}`);
  console.log(`截图 ${shots.length} 张 → ${path.relative(ROOT, FIG_DIR)}`);
  if (summary.fail > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error('端到端测试失败：', err);
  process.exit(1);
});
