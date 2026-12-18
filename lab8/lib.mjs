/**
 * 实验8 端到端测试的公共工具：起服务、发请求、驱动 headless Edge、写证据。
 * 不引入第三方依赖：HTTP 用 fetch，浏览器用 CDP（Edge --headless=new 自带）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const LOG_DIR = path.resolve(ROOT, process.env.LAB8_LOG_DIR ?? 'data/logs/lab8');
export const EVIDENCE_DIR = path.resolve(ROOT, 'docs/evidence/lab8');
export const FIG_DIR = path.resolve(ROOT, 'docs/report/figures8');
export const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
export const NODE = process.execPath;

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function startProcess(name, args, { env = {}, cwd = ROOT } = {}) {
  const child = spawn(NODE, args, {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', () => {});
  child.stderr.on('data', (d) => process.stderr.write(`[${name}] ${d}`));
  return child;
}

export function stopProcess(child) {
  if (!child || child.killed) return;
  try { child.kill(); } catch { /* ignore */ }
}

export async function waitHttp(url, { timeoutMs = 15000, intervalMs = 150 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
      lastErr = new Error(`HTTP ${res.status}`);
    } catch (err) { lastErr = err; }
    await sleep(intervalMs);
  }
  throw new Error(`等待 ${url} 超时：${lastErr?.message}`);
}

/** 起一个真实的 server/index.js 进程（不 mock 服务器本身，只换模型模式与日志目录） */
export async function startApp({ port, mode = 'mock', baseUrl = null, timeoutMs = null, logDir, env: extraEnv = {} }) {
  const env = {
    PORT: String(port),
    HOST: '127.0.0.1',
    ZS_LLM_MODE: mode,
    ZS_LOG_DIR: logDir ?? `.tmp/lab8-logs/${port}`,
    ZS_CLEAN: '1',
  };
  if (baseUrl) env.ZS_LLM_BASE_URL = baseUrl;
  if (timeoutMs) env.ZS_LLM_TIMEOUT_MS = String(timeoutMs);
  Object.assign(env, extraEnv);
  const child = startProcess(`app:${port}`, ['server/index.js'], { env });
  await waitHttp(`http://127.0.0.1:${port}/api/health`);
  return { child, port, base: `http://127.0.0.1:${port}` };
}

export async function startFake({ port = 8792, logDir }) {
  const env = { FAKE_MODEL_PORT: String(port), LAB8_LOG_DIR: logDir ?? LOG_DIR };
  const child = startProcess('fake-model', ['lab8/fake-model.mjs'], { env });
  // 替身只接受 POST，GET 会回 405：只要端口能连上就算就绪
  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline && !ready) {
    try {
      await fetch(`http://127.0.0.1:${port}/health`);
      ready = true;
    } catch { await sleep(150); }
  }
  if (!ready) throw new Error('fake-model 未启动');
  return { child, port, base: `http://127.0.0.1:${port}/v1` };
}

/** 普通 JSON 请求；返回 {status, json, ms} */
export async function httpJson(url, { method = 'GET', body = null, headers = {}, timeoutMs = 20000, signal = null } = {}) {
  const startedAt = Date.now();
  const res = await fetch(url, {
    method,
    headers: body === null ? headers : { 'content-type': 'application/json', ...headers },
    body: body === null ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)),
    signal: signal ?? AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* 非 JSON 响应保留原文 */ }
  return { status: res.status, json, text, ms: Date.now() - startedAt };
}

export async function readTasks(logDir) {
  const file = path.join(logDir, 'lab8-tasks.jsonl');
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

export async function waitForTaskEvent(logDir, taskId, event, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const rows = await readTasks(logDir);
    const hit = rows.find((r) => r.taskId === taskId && r.event === event);
    if (hit) return hit;
    await sleep(120);
  }
  return null;
}

export function writeJsonl(file, rows) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
}

export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

export function mdTable(headers, rows) {
  const esc = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, '<br>');
  return [
    `| ${headers.map(esc).join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`),
  ].join('\n');
}

// ------------------------------------------------------------------ headless Edge + CDP
export class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.handlers = new Map();
    this.consoleErrors = [];
    this.exceptions = [];
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(`${msg.error.message} (${msg.error.code})`)) : resolve(msg.result);
        return;
      }
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? a.type).join(' '));
      }
      if (msg.method === 'Runtime.exceptionThrown') {
        this.exceptions.push(msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text);
      }
      this.handlers.get(msg.method)?.forEach((h) => h(msg.params));
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', reject, { once: true });
    });
    const page = new Cdp(ws);
    await page.send('Page.enable');
    await page.send('Runtime.enable');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 440, height: 960, deviceScaleFactor: 2, mobile: true });
    return page;
  }

  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`CDP 超时：${method}`));
        }
      }, 30000);
    });
  }

  resetLogs() { this.consoleErrors = []; this.exceptions = []; }

  async evaluate(expression, { awaitPromise = false } = {}) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true });
    if (res.exceptionDetails) throw new Error(`页面脚本异常：${res.exceptionDetails.exception?.description ?? res.exceptionDetails.text}`);
    return res.result?.value;
  }

  async goto(url) {
    const done = new Promise((resolve) => {
      this.handlers.set('Page.loadEventFired', [() => { this.handlers.delete('Page.loadEventFired'); resolve(); }]);
    });
    await this.send('Page.navigate', { url });
    await Promise.race([done, sleep(8000)]);
    await sleep(300);
  }

  async waitFor(expression, { timeoutMs = 20000, intervalMs = 150 } = {}) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.evaluate(expression)) return true;
      await sleep(intervalMs);
    }
    throw new Error(`等待条件超时：${expression}`);
  }

  async text() { return this.evaluate('document.body.innerText'); }

  async setValue(selector, value) {
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('缺少元素 ${selector}');
      el.value = ${JSON.stringify(value)};
      el.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    })()`);
  }

  async click(selector) {
    await this.evaluate(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) throw new Error('缺少元素 ${selector}');
      el.click();
      return true;
    })()`);
  }

  async screenshot(file) {
    const metrics = await this.send('Page.getLayoutMetrics');
    const { width, height } = metrics.cssContentSize ?? metrics.contentSize;
    const res = await this.send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true,
      clip: { x: 0, y: 0, width, height, scale: 1 },
    });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(res.data, 'base64'));
    return { width, height, bytes: fs.statSync(file).size };
  }
}

export async function launchEdge({ port = 9333, userDataDir = '.tmp/lab8-edge' } = {}) {
  fs.mkdirSync(path.join(ROOT, userDataDir), { recursive: true });
  const child = spawn(EDGE, [
    '--headless=new',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${path.join(ROOT, userDataDir)}`,
    '--no-first-run', '--no-default-browser-check', '--disable-gpu', '--hide-scrollbars',
    '--force-device-scale-factor=1', 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  await waitHttp(`http://127.0.0.1:${port}/json/version`, { timeoutMs: 20000 });
  return { child, port, base: `http://127.0.0.1:${port}` };
}

export async function newTab(edgePort, url) {
  const res = await fetch(`http://127.0.0.1:${edgePort}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) throw new Error(`无法新建标签页：HTTP ${res.status}`);
  return res.json();
}

export async function closeTab(edgePort, id) {
  await fetch(`http://127.0.0.1:${edgePort}/json/close/${id}`).catch(() => {});
}
