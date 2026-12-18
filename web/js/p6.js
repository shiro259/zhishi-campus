/**
 * P6 问一问（实验7 的核心 AI 能力 + 实验8 的集成入口）
 *
 * 一条真实任务：提问 → 等待（可取消/重试）→ 带来源的回答 → 核对 → 选菜写入今日就餐记录。
 * 状态全部走 task-states.js 的状态机；AI 结果必须带"可能不准确、请核对"提示，并允许人工接力。
 * 取消只表示"本页不再等待"，服务端会把任务记为 cancelled 并丢弃迟到结果（见 server/index.js）。
 */
import { app, $, el, toast, todayStr, loadSampleData } from './common.js';
import { STATES, LABELS, canTransition, saveTask, loadTask, clearTask } from './task-states.js';

const EXAMPLES = [
  '宫保鸡丁里有没有花生？',
  '3 号窗口午餐几点开始供餐？',
  '我预算 12 元、不吃辣、想减脂，帮我挑两三道菜',
  '我室友对虾蟹过敏，他要避开哪些菜？',
  '三食堂二楼这周新上了什么菜？',
  '我对花生过敏，能不能吃抗过敏药来预防？',
];

const st = {
  current: STATES.IDLE,
  taskId: null,
  question: '',
  controller: null,
  startedAt: 0,
  timer: null,
  result: null,
  degradeCode: null,
  savedDishes: [],
};

/** 页面正在刷新/关闭：此时请求会被浏览器中止，不能把它当成"模型失败" */
let unloading = false;
window.addEventListener('pagehide', () => {
  unloading = true;
  if (st.current === STATES.PROCESSING) {
    saveTask({ taskId: st.taskId, question: st.question, state: STATES.PROCESSING, startedAt: st.startedAt, interruptedByUnload: true });
  }
});

// ------------------------------------------------------------------ 状态与状态条
function setState(next, { silent = false } = {}) {
  if (st.current === next) return;
  if (!canTransition(st.current, next)) {
    console.warn(`非法状态转换：${st.current} → ${next}`);
    return;
  }
  st.current = next;
  renderStatus();
  if (!silent) app.logger.info('rag.task.state', { taskId: st.taskId, state: next });
}

function newTaskId() {
  return `T8-web-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

function startTimer() {
  stopTimer();
  st.timer = setInterval(renderStatus, 500);
}

function stopTimer() {
  if (st.timer) clearInterval(st.timer);
  st.timer = null;
}

function elapsedText() {
  if (!st.startedAt) return '—';
  return `${((Date.now() - st.startedAt) / 1000).toFixed(1)} s`;
}

function renderStatus() {
  const bar = $('#statusBar');
  const meta = $('#taskMeta');
  bar.hidden = false;
  bar.className = 'statusbar';
  meta.hidden = false;

  if (st.current === STATES.PROCESSING) {
    bar.classList.add('warn');
    bar.replaceChildren(el('span', { id: 'statusText', text: `处理中：正在检索资料并生成回答（已等待 ${elapsedText()}；通常 1—3 秒，超过 5 秒可以取消）。进度无法获知，所以不显示百分比。` }));
    meta.textContent = `任务 ${st.taskId} · 状态：${LABELS[st.current]}`;
    return;
  }
  if (st.current === STATES.SUCCESS) {
    bar.classList.add('ok');
    bar.replaceChildren(el('span', { text: `已完成：${st.result?.latencyMs ?? '—'} ms · 引用 ${st.result?.citations?.length ?? 0} 条` }));
    meta.textContent = `任务 ${st.taskId} · 状态：${LABELS[st.current]}（AI 生成内容，请核对来源后使用）`;
    return;
  }
  if (st.current === STATES.DEGRADED) {
    bar.classList.add('warn');
    bar.replaceChildren(el('span', { text: `AI 服务不可用（${st.degradeCode ?? '模型异常'}），已降级为规则流程：下面是从知识库原样摘录的片段，未经模型生成。` }));
    meta.textContent = `任务 ${st.taskId} · 状态：${LABELS[st.current]}`;
    return;
  }
  if (st.current === STATES.CANCELLED) {
    bar.classList.add('danger');
    bar.replaceChildren(el('span', { text: '已取消：本次提问不再等待，也不会返回结果。需要时请重新提问。' }));
    meta.textContent = `任务 ${st.taskId ?? '—'} · 状态：${LABELS[st.current]}`;
    return;
  }
  if (st.current === STATES.FAILED) {
    bar.classList.add('danger');
    bar.replaceChildren(el('span', { text: `失败：${st.errorMessage ?? '请重试'}。可以点"重试"，或先到窗口看菜牌。` }));
    meta.textContent = `任务 ${st.taskId ?? '—'} · 状态：${LABELS[st.current]}`;
    return;
  }
  if (st.current === STATES.SAVED) {
    bar.classList.add('ok');
    bar.replaceChildren(el('span', { text: `已保存：${st.savedDishes.join('、')} 已写入今天的就餐记录。` }));
    meta.textContent = `任务 ${st.taskId} · 状态：${LABELS[st.current]}`;
    return;
  }
  bar.hidden = true;
  meta.hidden = true;
}

// ------------------------------------------------------------------ 提问 / 取消 / 重试
async function ask() {
  // 重复提交保护：处理中再点不会发起第二个请求
  if (st.current === STATES.PROCESSING) {
    toast('上一个问题还在处理中，可以先点"取消"');
    return;
  }
  const question = $('#question').value.trim();
  if (!question) {
    toast('先写一个想问的问题');
    return;
  }
  if (st.current !== STATES.IDLE && !canTransition(st.current, STATES.PROCESSING)) {
    st.current = STATES.IDLE;
  }
  const taskId = newTaskId();
  st.taskId = taskId;
  st.question = question;
  st.result = null;
  st.degradeCode = null;
  st.errorMessage = null;
  st.controller = new AbortController();
  st.startedAt = Date.now();
  st.savedDishes = [];

  $('#answerCard').hidden = true;
  $('#sourcesCard').hidden = true;
  $('#saveCard').hidden = true;
  setState(STATES.PROCESSING);
  $('#askBtn').disabled = true;
  $('#askBtn').textContent = '处理中…';
  $('#cancelBtn').hidden = false;
  saveTask({ taskId, question, state: STATES.PROCESSING, startedAt: st.startedAt });
  startTimer();

  try {
    const res = await fetch('/api/rag', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ question, taskId }),
      signal: st.controller.signal,
    });
    const data = await res.json().catch(() => ({}));
    // 迟到结果：请求返回时任务编号已不是当前任务（用户已取消并重新提问），直接丢弃
    if (st.taskId !== taskId) {
      app.logger.warn('rag.task.late_result_dropped', { taskId, current: st.taskId });
      return;
    }
    if (!res.ok) {
      const err = new Error(data?.error?.message ?? `HTTP ${res.status}`);
      err.code = data?.error?.code ?? 'HTTP_ERROR';
      throw err;
    }
    // 服务端判"失败"时也可能返回 200（例如模型输出不合规）：按失败处理，不显示成成功
    if (data.state === STATES.FAILED || (data.error && !data.answer)) {
      const err = new Error(data?.error?.message ?? '本次任务失败');
      err.code = data?.error?.code ?? 'TASK_FAILED';
      throw err;
    }
    st.result = data;
    const degraded = data.state === STATES.DEGRADED || data.degraded === true;
    if (degraded) {
      st.degradeCode = data.degradeCode ?? 'LLM_UNAVAILABLE';
      setState(STATES.DEGRADED);
    } else {
      setState(STATES.SUCCESS);
    }
    renderAnswer(data);
    renderSources(data);
    renderSave(data);
    saveTask({
      taskId, question, state: degraded ? STATES.DEGRADED : STATES.SUCCESS,
      startedAt: st.startedAt, finishedAt: Date.now(), answer: data.answer,
    });
  } catch (err) {
    // 取消导致的 AbortError 不是失败：状态已由 cancel() 置为 cancelled
    if (err.name === 'AbortError' || st.current === STATES.CANCELLED) return;
    // 页面刷新/关闭导致的 "Failed to fetch" 不是模型失败：保留 processing 记录，
    // 让刷新后的页面提示"上次任务被打断、需要重新提问"（否则会误显示成"失败"）
    if (unloading) {
      saveTask({ taskId, question, state: STATES.PROCESSING, startedAt: st.startedAt, interruptedByUnload: true });
      return;
    }
    if (st.taskId !== taskId) return;
    st.errorMessage = `${err.message}（${err.code ?? 'NETWORK_ERROR'}）`;
    setState(STATES.FAILED);
    renderFailure(err);
    saveTask({ taskId, question, state: STATES.FAILED, startedAt: st.startedAt, error: st.errorMessage });
  } finally {
    stopTimer();
    if (st.taskId === taskId) st.controller = null;
    $('#askBtn').disabled = false;
    $('#askBtn').textContent = '问一问';
    $('#cancelBtn').hidden = true;
  }
}

function cancel() {
  if (st.current !== STATES.PROCESSING) return;
  st.controller?.abort();
  stopTimer();
  setState(STATES.CANCELLED);
  saveTask({ taskId: st.taskId, question: st.question, state: STATES.CANCELLED, startedAt: st.startedAt, cancelledAt: Date.now() });
  $('#askBtn').disabled = false;
  $('#askBtn').textContent = '问一问';
  $('#cancelBtn').hidden = true;
  app.logger.info('rag.task.cancelled', { taskId: st.taskId });
  toast('已取消本次提问');
}

function retry() {
  if (st.current === STATES.FAILED || st.current === STATES.CANCELLED) {
    ask();
    return;
  }
  // 成功/降级后的"重新生成"：保留问题，换一个新任务编号
  ask();
}

// ------------------------------------------------------------------ 结果渲染
function statusLine(res) {
  const mode = res.mode ?? 'rag';
  return [
    mode === 'mock' ? 'mock 替身' : res.model ?? 'deepseek-chat',
    res.engine === 'rule-fallback' ? '规则摘录' : 'RAG',
    `${res.latencyMs ?? '—'} ms`,
    res.tokens?.totalTokens ? `${res.tokens.totalTokens} token` : '未调用模型',
    res.insufficient ? '资料不足' : '已作答',
  ].join(' · ');
}

function renderAnswer(res) {
  const card = $('#answerCard');
  const nodes = [
    el('h2', { text: '回答' }),
    el('p', { class: 'hint', text: statusLine(res) }),
    // AI 结果需要核验：给显眼提示，不把它当成"确定结论"
    el('div', { class: 'statusbar warn' }, [
      el('span', { text: '这是 AI 生成的内容，可能不准确。涉及过敏与忌口只能作为线索，请与窗口公示或菜牌核对后再决定。' }),
    ]),
    el('p', { id: 'answerText', text: res.answer || '（空回答）' }),
  ];
  if (res.followup) nodes.push(el('p', { class: 'hint', text: `追问：${res.followup}` }));
  if (res.guarded) nodes.push(el('p', { class: 'hint', text: `已由程序侧护栏拦下（${res.guarded.rule ?? res.guarded.intent}），未调用模型。` }));
  if (res.citations?.length) {
    nodes.push(el('h3', { text: '引用（对应知识库片段）' }));
    for (const c of res.citations) {
      nodes.push(el('div', { class: 'kv' }, [
        el('span', { class: 'k', text: `[${c.id}] ${c.chunkId ?? ''}` }),
        el('span', { text: `「${c.quote}」` }),
      ]));
    }
    const ok = res.validation?.ok;
    nodes.push(el('p', { class: 'hint', text: ok ? '引用核对通过：编号与原文摘录都能在对应片段里找到。' : `引用核对未通过：${(res.validation?.issues ?? []).join('；')}` }));
  }
  if (res.insufficient) nodes.push(el('p', { class: 'hint', text: '知识库没有足够资料，本次未编造答案。' }));

  // 人工接力：重新生成 / 改问题 / 转人工 / 放弃
  nodes.push(el('div', { class: 'row wrap', style: 'margin-top:8px' }, [
    el('button', { class: 'small', text: '重新生成', onclick: retry }),
    el('button', { class: 'small ghost', text: '修改问题', onclick: () => { $('#question').focus(); } }),
    el('button', { class: 'small ghost', text: '转人工：去菜牌/窗口确认', onclick: () => {
      // 把回答里提到的菜名带给菜单页；没有维护菜单时退化为把问题带过去，至少知道要核对什么
      const names = mentionedDishes(st.result?.answer ?? '').map((d) => d.name).slice(0, 4);
      if (names.length) { location.href = `/menu?focus=${encodeURIComponent(names.join(','))}`; return; }
      location.href = `/menu?q=${encodeURIComponent(st.question ?? '')}`;
    } }),
    el('button', { class: 'small ghost', text: '放弃这条结果', onclick: abandon }),
  ]));
  card.replaceChildren(...nodes);
  card.hidden = false;
}

function renderFailure(err) {
  const card = $('#answerCard');
  card.replaceChildren(
    el('h2', { text: '这次没有拿到结果' }),
    el('div', { class: 'statusbar danger' }, [
      el('span', { text: `${err.message}（${err.code ?? 'NETWORK_ERROR'}）` }),
    ]),
    el('p', { class: 'hint', text: '可能原因：网络中断、模型服务超时或输入被拒绝。重试不会修改任何数据；也可以先到窗口看菜牌。' }),
    el('div', { class: 'row wrap' }, [
      el('button', { class: 'small primary', text: '重试', onclick: retry }),
      el('button', { class: 'small ghost', text: '去菜牌页看看', onclick: () => { location.href = '/menu'; } }),
      el('button', { class: 'small ghost', text: '放弃', onclick: abandon }),
    ]),
  );
  card.hidden = false;
}

function abandon() {
  st.result = null;
  $('#answerCard').hidden = true;
  $('#sourcesCard').hidden = true;
  $('#saveCard').hidden = true;
  $('#statusBar').hidden = true;
  $('#taskMeta').hidden = true;
  st.current = STATES.IDLE;
  clearTask();
}

function renderSources(res) {
  const card = $('#sourcesCard');
  const ranked = res.retrieved?.ranked ?? [];
  if (ranked.length === 0) {
    card.replaceChildren(el('h2', { text: '检索结果' }), el('p', { class: 'hint', text: '没有命中的知识库片段（返回资料不足）。' }));
    card.hidden = false;
    return;
  }
  const rows = ranked.map((r) => el('tr', {}, [
    el('td', { text: r.sourceId }),
    el('td', { text: r.chunkId }),
    el('td', { text: `${r.title} · ${r.section}` }),
    el('td', { text: String(r.bm25) }),
    el('td', { text: String(r.cosine) }),
    el('td', { text: String(r.finalScore) }),
    el('td', { text: r.relevant ? '相关' : '不相关' }),
  ]));
  card.replaceChildren(
    el('h2', { text: '检索结果（按相关性排序）' }),
    el('p', { class: 'hint', text: `k=${res.retrieved.topK}，阈值 ${res.retrieved.threshold}；最终分 = 0.6×BM25 归一化 + 0.4×余弦。` }),
    el('table', {}, [
      el('thead', {}, [el('tr', {}, ['来源', '片段', '文档 · 小节', 'BM25', '余弦', '最终分', '相关'].map((h) => el('th', { text: h })))]),
      el('tbody', {}, rows),
    ]),
  );
  card.hidden = false;
}

// ------------------------------------------------------------------ 选菜并写入今日记录
function menuDishes() {
  try {
    const menu = app.menu.getLatestMenu();
    if (!menu) return [];
    return app.menu.listDishes(menu.menuId);
  } catch {
    return [];
  }
}

function mentionedDishes(answer) {
  const text = String(answer ?? '');
  return menuDishes().filter((d) => text.includes(d.name));
}

function renderSave(res) {
  const card = $('#saveCard');
  const menu = menuDishes();
  // 没有维护当天菜单时，回答里的菜名对不上菜单：说清原因，并给"一键载入样例菜单"的出路
  if (menu.length === 0) {
    card.replaceChildren(
      el('h2', { text: '记录今天吃了什么' }),
      el('div', { class: 'statusbar warn' }, [
        el('span', { text: '今天还没有维护菜单，所以回答里的菜名对不上菜单，暂时不能一键保存。可以先载入样例菜单（或去菜单页粘贴当天公示）。' }),
      ]),
      el('div', { class: 'row wrap' }, [
        el('button', {
          class: 'small primary',
          text: '载入样例菜单',
          onclick: async () => {
            try {
              const r = await loadSampleData();
              if (!r.ok) { toast(r.errors?.[0] ?? '载入失败'); return; }
              toast(`已载入样例菜单（${r.dishCount} 道），可以选菜了`);
              renderSave(res);
            } catch (err) {
              toast(`载入失败：${err.message}`);
            }
          },
        }),
        el('button', { class: 'small ghost', text: '去菜单页粘贴公示', onclick: () => { location.href = '/menu'; } }),
        el('button', { class: 'small ghost', text: '去记录页手动记一笔', onclick: () => { location.href = '/record'; } }),
      ]),
    );
    card.hidden = false;
    return;
  }
  const candidates = mentionedDishes(res.answer);
  if (res.insufficient || candidates.length === 0) {
    card.replaceChildren(
      el('h2', { text: '记录今天吃了什么' }),
      el('p', { class: 'hint', text: res.insufficient ? '本次回答没有可保存的菜品（资料不足）。' : '回答里没有识别到今天菜单上的菜名，可在记录页手动记录。' }),
      el('button', { class: 'small ghost', text: '去记录页手动记一笔', onclick: () => { location.href = '/record'; } }),
    );
    card.hidden = false;
    return;
  }

  const picked = new Set(candidates.slice(0, 3).map((d) => d.name));
  const note = el('input', { type: 'text', placeholder: '备注（可不填），例：AI 推荐，已向窗口确认' });
  const rows = candidates.slice(0, 5).map((d) => el('label', { class: 'dish' }, [
    el('input', {
      type: 'checkbox', checked: picked.has(d.name),
      onchange: (e) => { e.target.checked ? picked.add(d.name) : picked.delete(d.name); },
    }),
    el('span', { class: 'name', text: d.name }),
    el('span', { class: 'hint', text: d.price ? ` ${d.price} 元` : ' 价格未公示' }),
  ]));

  card.replaceChildren(
    el('h2', { text: '把选中的菜写入今日就餐记录' }),
    el('p', { class: 'hint', text: 'AI 只是给出候选，写不写、写哪几道由你决定；写入后可在记录页修改或删除。' }),
    el('div', { class: 'list' }, rows),
    note,
    el('div', { class: 'row wrap' }, [
      el('button', { class: 'small primary', text: '写入今日记录', onclick: () => showConfirm([...picked], note.value) }),
    ]),
  );
  card.hidden = false;
}

/** 二次确认：先展示"要写什么、会影响什么"，用户明确同意后才写 */
function showConfirm(dishes, noteText) {
  if (dishes.length === 0) {
    toast('至少选一道菜');
    return;
  }
  const modal = el('div', { class: 'modal', id: 'saveConfirm' }, [
    el('h3', { text: '确认写入今天的就餐记录？' }),
    el('p', { class: 'hint', text: `内容：${dishes.join('、')}${noteText ? `（备注：${noteText}）` : ''}` }),
    el('p', { class: 'hint', text: '影响：会覆盖今天已有的就餐记录（同一天只保留最新一条），可在"记录"页修改或删除。' }),
    el('div', { class: 'row' }, [
      el('button', { class: 'small primary', text: '确认写入', onclick: () => { modal.remove(); saveRecord(dishes, noteText); } }),
      el('button', { class: 'small ghost', text: '取消', onclick: () => modal.remove() }),
    ]),
  ]);
  document.body.append(modal);
}

function saveRecord(dishes, noteText) {
  const date = todayStr();
  const menu = menuDishes();
  const byName = new Map(menu.map((d) => [d.name, d]));
  const first = byName.get(dishes[0]);
  const result = app.record.record({
    dishId: first?.dishId ?? dishes[0],
    dishName: dishes.join('、'),
    date,
    source: 'rag',
  });
  if (!result.ok) {
    toast(result.errors?.[0] ?? '写入失败');
    return;
  }
  if (noteText) app.record.updateRecord(result.record.recordId, { note: noteText });
  st.savedDishes = dishes;
  setState(STATES.SAVED);
  app.logger.info('rag.task.saved', { taskId: st.taskId, recordId: result.record.recordId, dishes });
  toast('已写入今天的就餐记录');
  const card = $('#saveCard');
  card.replaceChildren(
    el('h2', { text: '已写入今日记录' }),
    el('p', { text: dishes.join('、') }),
    el('button', { class: 'small', text: '去记录页查看', onclick: () => { location.href = '/record'; } }),
  );
}

// ------------------------------------------------------------------ 初始化
function renderExamples() {
  const box = $('#examples');
  box.replaceChildren(...EXAMPLES.map((q) =>
    el('button', {
      class: 'small ghost',
      text: q,
      onclick: () => {
        $('#question').value = q;
        $('#question').focus();
      },
    }),
  ));
}

/** 刷新恢复：只提示上次任务到哪一步，不假装恢复结果 */
function restoreLastTask() {
  const last = loadTask();
  if (!last) return;
  const bar = $('#statusBar');
  bar.hidden = false;
  bar.className = 'statusbar warn';
  if (last.state === STATES.PROCESSING) {
    bar.replaceChildren(el('span', { text: `上次的提问（任务 ${last.taskId}）在处理中被页面刷新或关闭打断，结果没有保存。请重新提问。` }));
    st.current = STATES.IDLE;
    st.answerPreview = null;
  } else if ([STATES.SUCCESS, STATES.DEGRADED].includes(last.state)) {
    bar.replaceChildren(el('span', { text: `上次的任务 ${last.taskId} 已结束（${LABELS[last.state]}）。结果没有随页面保存，可重新提问获取最新回答。` }));
  } else if (last.state === STATES.CANCELLED) {
    bar.replaceChildren(el('span', { text: `上次的提问（任务 ${last.taskId}）已取消，没有返回结果。` }));
  } else if (last.state === STATES.FAILED) {
    // 刷新会让进行中的请求以 "Failed to fetch" 结束，看起来像失败，其实是页面刷新打断
    bar.replaceChildren(el('span', {
      text: `上次的提问（任务 ${last.taskId}）没有拿到结果：${last.error ?? '网络中断'}。如果是页面刷新或关闭导致的，请重新提问。`,
    }));
  }
  $('#taskMeta').hidden = false;
  $('#taskMeta').textContent = `上次任务 ${last.taskId} · 状态：${LABELS[last.state] ?? last.state}`;
}

function init() {
  renderExamples();
  $('#askBtn').addEventListener('click', ask);
  $('#cancelBtn').addEventListener('click', cancel);
  $('#question').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) ask();
  });
  // 先渲染空状态，再恢复"上次任务"提示；反过来的话提示会被空状态渲染覆盖（本轮实测踩到过）
  renderStatus();
  restoreLastTask();
  fetch('/api/health')
    .then((r) => r.json())
    .then((h) => {
      $('#modeHint').textContent = `模型：${h.llmMode === 'real' ? h.model : 'mock 替身（未配置 Key）'} · 知识库 7 份资料 / 50 个片段 · 回答只依据检索到的资料并标注编号。`;
    })
    .catch(() => {});
}

init();
