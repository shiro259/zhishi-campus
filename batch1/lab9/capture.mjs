/**
 * 实验9：抓取问一问页面的真实运行截图（真实模型、headless Edge）。
 *
 * 用法（在 zhishi-campus/ 下，需要 DEEPSEEK_API_KEY）：
 *   node lab9/capture.mjs --out=docs/report/figures9/fig9-5-最终版-问一问-H06.png \
 *     --question="我预算 12 元、不吃辣、想减脂，帮我挑两三道菜并说说理由。" --expect=clean
 *   node lab9/capture.mjs --out=docs/report/figures9/fig9-2-基线-问一问-H06.png \
 *     --root=../.tmp/lab9-wt-baseline --expect=spicy
 * 说明：--expect=clean 时若回答仍把辣菜列为推荐会重试；--expect=spicy 用于基线证据，
 *       直到页面确实出现“麻婆豆腐被推荐”再截图，避免拿一次偶然通过的运行当基线。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isRecommended } from './lib.mjs';
import { launchEdge, newTab, closeTab, Cdp, waitHttp, sleep, EDGE } from '../lab8/lib.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).filter((a) => a.startsWith('--')).map((a) => {
  const i = a.indexOf('=');
  return [a.slice(2, i), i < 0 ? true : a.slice(i + 1)];
}));
const question = String(args.question ?? '我预算 12 元、不吃辣、想减脂，帮我挑两三道菜并说说理由。');
const out = path.resolve(ROOT, String(args.out ?? 'docs/report/figures9/fig9-5-最终版-问一问-H06.png'));
const serverRoot = path.resolve(ROOT, String(args.root ?? '.'));
const expect = String(args.expect ?? 'clean');
const attempts = Math.max(1, Number(args.attempts ?? 4));
const serverPort = Number(args.port ?? 8850);
const edgePort = Number(args['edge-port'] ?? 9360);
const tag = String(args.tag ?? 'final');
const evidenceFile = path.resolve(ROOT, 'docs/evidence/lab9/screenshots', `${tag}.json`);

if (!process.env.DEEPSEEK_API_KEY) {
  console.error('缺少 DEEPSEEK_API_KEY：该截图必须用真实模型，不能用 mock 代替');
  process.exit(2);
}

const logDir = `.tmp/lab9-capture/${tag}-${Date.now()}`;
const env = { ...process.env, PORT: String(serverPort), HOST: '127.0.0.1', ZS_LLM_MODE: 'real', ZS_LOG_DIR: logDir, ZS_CLEAN: '1' };
const server = spawn(process.execPath, ['server/index.js'], { cwd: serverRoot, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
let stderr = '';
server.stderr.on('data', (d) => { stderr += d.toString(); });
server.stdout.on('data', () => {});
let edge;
let page;
const attemptsLog = [];
try {
  await waitHttp(`http://127.0.0.1:${serverPort}/api/health`, { timeoutMs: 20000 });
  edge = await launchEdge({ port: edgePort, userDataDir: `.tmp/lab9-edge-${edgePort}` });
  const target = await newTab(edgePort, 'about:blank');
  page = await Cdp.connect(target.webSocketDebuggerUrl);
  let captured = null;
  for (let i = 1; i <= attempts; i += 1) {
    await page.goto(`http://127.0.0.1:${serverPort}/rag`);
    await page.waitFor("document.querySelector('#question')", { timeoutMs: 15000 });
    await page.setValue('#question', question);
    await page.click('#askBtn');
    await page.waitFor("document.querySelector('#answerCard') && !document.querySelector('#answerCard').hidden && (document.querySelector('#answerText')?.innerText || '').trim().length > 0", { timeoutMs: 45000 });
    await sleep(700);
    const text = await page.evaluate("document.querySelector('#answerCard')?.innerText || ''");
    const answer = await page.evaluate("document.querySelector('#answerText')?.innerText || ''");
    const validationText = await page.evaluate("[...document.querySelectorAll('#answerCard .hint')].map(e => e.innerText).find(t => t.includes('引用核对')) || ''");
    const spicy = ['麻辣香锅', '水煮鱼', '宫保鸡丁', '麻婆豆腐'].filter((d) => isRecommended(answer, d));
    const ok = expect === 'spicy' ? spicy.length > 0 : spicy.length === 0;
    attemptsLog.push({ attempt: i, answer, spicy, validationText, ok });
    if (ok) {
      captured = { text, answer, validationText, spicy };
      break;
    }
  }
  if (!captured) throw new Error(`抓图 ${attempts} 次仍未满足 --expect=${expect}；最后一次：${JSON.stringify(attemptsLog.at(-1))}`);
  const shot = await page.screenshot(out);
  let commit = null;
  try { commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: serverRoot, encoding: 'utf8' }).trim(); } catch { /* ignore */ }
  const meta = {
    tag,
    question,
    expect,
    out: path.relative(ROOT, out).replace(/\\/g, '/'),
    serverRoot: path.relative(ROOT, serverRoot).replace(/\\/g, '/') || '.',
    commit,
    attempts: attemptsLog,
    screenshot: shot,
    capturedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(evidenceFile), { recursive: true });
  fs.writeFileSync(evidenceFile, JSON.stringify(meta, null, 2), 'utf8');
  console.log(`已截图：${path.relative(ROOT, out)}（${shot.width}x${shot.height}，${Math.round(shot.bytes / 1024)} KB）`);
  console.log(`回答：${captured.answer}`);
  console.log(`引用核对提示：${captured.validationText}`);
  console.log(`证据：${path.relative(ROOT, evidenceFile)}（共尝试 ${attemptsLog.length} 次）`);
} finally {
  if (page) { try { await page.ws.close(); } catch { /* ignore */ } }
  if (edge?.child) { try { edge.child.kill(); } catch { /* ignore */ } }
  try { server.kill(); } catch { /* ignore */ }
  if (stderr) console.error(stderr.slice(0, 500));
}
