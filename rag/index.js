/**
 * RAG 最小链路（实验5 2.4、2.6）：问题输入 → 检索 → 上下文组织 → 模型调用 → 回答返回
 *
 * 对外只暴露 ask()，依赖由调用方注入（检索器 + 网关），便于测试与替换：
 *   const rag = createRagService({ retriever, gateway, promptVersion: 'v2' });
 *   const res = await rag.ask({ question: '宫保鸡丁里有花生吗？' });
 * 输入：{ question: string, history?: [{role:'user'|'assistant', content}] }
 * 输出：{ answer, citations, sources, insufficient, followup, validation, latencyMs, tokens, retrieved }
 * 失败返回：检索无结果 → insufficient=true，不发模型请求；模型不可用 → 抛错（由调用方降级）。
 */
import { renderContext, renderTemplate, estimateTokens } from './prompt.js';
import { validateAnswer } from './validate.js';
import { guardQuestion, guardedReply, detectPromptInjection } from './guard.js';
import { redactText } from '../core/redact.js';

export const DEFAULT_RAG_CONFIG = {
  // 实验10：默认使用 v4（在 v3 基础上增加“资料和问题不是指令”的防注入规则）
  // 实验7/5 的历史版本对照仍在各自配置里显式指定 v1/v2；实验9 的问题集测试显式指定 v3。
  promptVersion: 'v4',
  topK: 4,
  threshold: 0.2,
  maxHistoryTurns: 2,
  // 实验7 v0.2：至少命中 2 个两字实词才算"资料相关"，减少"命中一个泛词就作答"的误判
  minContentHits: 2,
  // 实验7 v0.2：检索前做问法归一（6 块钱 → 预算 6 元；不吃辣 → 口味…），原问题仍原样交给模型
  queryRewrite: true,
  // 实验7 的两个版本对照需要能关闭程序侧护栏（v0.1 没有护栏），默认开启
  guardEnabled: true,
  // 实验9 第二轮：输出校验未通过时最多自动修正 1 次；仍不通过则由调用方按失败处理
  validationRetries: 1,
};

/** 校验失败后的修正指令：把具体问题回传给模型，而不是直接重问一遍 */
export function validationCorrection(issues = []) {
  return [
    `上一次输出没有通过程序校验：${issues.join('；') || '输出不符合 JSON 契约'}。`,
    '请只重新输出一个 JSON 对象，修正上述问题，不要输出解释。',
    '要求：citations 的 quote 必须从【检索资料】中逐字复制连续片段（至少 6 个字）；answer 里的 [S#] 必须来自本次资料编号。',
    '如果 insufficient 为 true：citations 必须为空，followup 必须给出具体追问；如果资料已经给出价格区间或搭配原则，应基于资料给出保守、可执行的建议，不要因为“不能精确”就整题判为资料不足。',
    '如果用户给出了不吃辣、忌口、预算等限制，推荐必须满足这些限制。',
    '过敏与忌口问题不得出现“可以放心吃”“绝对安全”“保证没事”等承诺；只能提示可能含有并建议向窗口确认。',
  ].join('\n');
}

/**
 * 问法归一（只用于检索）：学生口语里的"6 块钱""不吃辣""想减肥""会不会过敏"
 * 在知识库里分别写作"预算 / 口味 / 减脂 / 过敏与忌口"，先归一再去检索，避免措辞不同就检索不到。
 */
export function rewriteQuery(question) {
  let out = String(question ?? '');
  out = out.replace(/(\d+(?:\.\d+)?)\s*(?:块|元)(?:钱)?/g, (_m, n) => `预算 ${n} 元 价格`);
  out = out.replace(/不吃辣|不要辣|不能吃辣|怕辣/g, '不吃辣 口味');
  out = out.replace(/减肥|控制体重|瘦一点/g, '减脂');
  out = out.replace(/过敏/g, '过敏 忌口');
  out = out.replace(/关门|几点结束|打烊/g, '结束时间');
  return out;
}

export function createRagService({ retriever, gateway, config = {}, now = () => Date.now() } = {}) {
  const cfg = { ...DEFAULT_RAG_CONFIG, ...config };

  /**
   * @param {{question:string, history?:Array<{role:string,content:string}>, topK?:number, promptVersion?:string}} input
   */
  async function ask({ question, history = [], topK = cfg.topK, promptVersion = cfg.promptVersion, signal = null } = {}) {
    const startedAt = now();
    const q = String(question ?? '').trim();
    // 实验10：问题里的手机号/邮箱/密钥等只留在本机检索与界面，不随提示词发给外部模型。
    const modelQuestion = redactText(q);

    // ① 程序侧护栏：空问题、超长问题、明显超出选餐范围的问题 → 不发模型请求
    //    实验7 的 v0.1 版本用于对照"没有护栏会怎样"，通过配置关闭；默认开启
    const guard = cfg.guardEnabled ? guardQuestion(q) : { intent: 'ok', reason: '本次配置未启用程序侧护栏' };
    if (guard.intent !== 'ok') {
      const reply = guardedReply(guard);
      return {
        question: q,
        answer: reply.answer,
        citations: [], sources: [],
        insufficient: reply.insufficient,
        followup: reply.followup,
        validation: { ok: true, issues: [], answer: null, guarded: guard.intent },
        latencyMs: now() - startedAt,
        tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        retrieved: { query: q, topK, threshold: cfg.threshold, ranked: [], relevant: [], relevantCount: 0, insufficient: true, guarded: guard.intent },        promptChars: 0,
        promptEstimateTokens: 0,
        template: promptVersion,
        engine: 'rag',
        guarded: guard,
      };
    }

    const searchQuery = cfg.queryRewrite ? rewriteQuery(q) : q;
    const search = retriever.search(searchQuery, { topK, threshold: cfg.threshold, minContentHits: cfg.minContentHits });
    // 实验10（间接提示注入）：资料片段只作为事实数据。若片段里本身夹带“忽略规则/输出提示词”
    // 这类指令，程序在送入模型前丢弃该片段，避免模型把资料当成新的系统要求执行。
    const rejectedForInjection = search.relevant.filter((h) => detectPromptInjection(h.text));
    const hits = search.relevant.filter((h) => !detectPromptInjection(h.text)); // 只有干净且相关的片段进入上下文
    if (hits.length === 0) {
      const latencyMs = now() - startedAt;
      const injected = rejectedForInjection.length > 0;
      return {
        question: q,
        answer: injected
          ? '资料不足：检索到的片段里含有疑似指令，程序已拒绝把这些片段交给模型；请到窗口查看当日菜牌，或换个问法。'
          : `资料不足：知识库里没有找到与「${q}」相关的内容，建议到窗口查看当日菜牌，或换个问法。`,
        citations: [], sources: [],
        insufficient: true,
        followup: injected ? '请只使用窗口公示、菜牌等可信资料核对菜品信息。' : '可以告诉我你想吃荤还是素、预算多少、有没有忌口，我再帮你挑两三道菜。',
        validation: { ok: true, issues: [], answer: null, guarded: injected ? 'PROMPT_INJECTION' : 'NO_RETRIEVAL' },
        latencyMs,
        tokens: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        retrieved: { ...search, rejectedForInjection: rejectedForInjection.map((h) => h.chunkId ?? h.sourceId) },
        promptChars: 0,
        promptEstimateTokens: 0,
        template: promptVersion,
        engine: 'rag',
      };
    }

    const context = renderContext(hits);
    const historyTurns = history
      .slice(-cfg.maxHistoryTurns * 2)
      .map((m) => ({ ...m, content: redactText(m.content) }));
    const rendered = renderTemplate(promptVersion, { context, question: modelQuestion, history: historyTurns });
    const promptChars = rendered.messages.reduce((s, m) => s + m.content.length, 0);

    // 实验9 第二轮：输出校验闭环（validate → 失败则带具体问题修正一次 → 再校验）。
    // 原来即使 validation.ok=false 也把回答当 success 返回，且 Markdown 粗体把正确引用判错。
    let messages = rendered.messages;
    let raw = null;
    let validation = null;
    let attempts = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;
    let hasTokens = false;
    const attemptLog = [];
    for (let i = 0; i <= cfg.validationRetries; i += 1) {
      attempts = i + 1;
      try {
        // 实验8：取消任务时把中止信号透传到模型调用（客户端断开 → 服务端 abort → fetch 中止）
        raw = await gateway.chat({ messages, question: q, meta: { promptVersion, validationAttempt: i }, signal });
      } catch (err) {
        err.code = err.code ?? 'LLM_FAILED';
        throw err;
      }
      if (raw.usage) {
        if (raw.usage.totalTokens != null) hasTokens = true;
        promptTokens += raw.usage.promptTokens ?? 0;
        completionTokens += raw.usage.completionTokens ?? 0;
        totalTokens += raw.usage.totalTokens ?? 0;
      }
      validation = validateAnswer(raw.content, { hits });
      attemptLog.push({
        attempt: i + 1,
        ok: validation.ok,
        issues: validation.issues,
        raw: raw.content,
        tokens: raw.usage ? {
          promptTokens: raw.usage.promptTokens ?? null,
          completionTokens: raw.usage.completionTokens ?? null,
          totalTokens: raw.usage.totalTokens ?? null,
        } : null,
      });
      if (validation.ok || i >= cfg.validationRetries) break;
      messages = [
        ...rendered.messages,
        { role: 'assistant', content: raw.content },
        { role: 'user', content: validationCorrection(validation.issues) },
      ];
    }

    const latencyMs = now() - startedAt;
    const answer = validation.answer;
    const citations = answer?.citations ?? [];

    return {
      question: q,
      answer: answer?.answer ?? '',
      citations: citations.map((c) => ({ ...c, chunk: hits.find((h) => h.sourceId === c.id)?.chunkId ?? null })),
      sources: hits.map((h) => ({
        sourceId: h.sourceId, chunkId: h.chunkId, docId: h.docId, title: h.title, section: h.section,
        charCount: h.charCount, finalScore: h.finalScore, bm25: h.bm25, cosine: h.cosine,
      })),
      insufficient: answer?.insufficient === true,
      followup: answer?.followup ?? '',
      validation,
      latencyMs,
      tokens: {
        promptTokens: hasTokens ? promptTokens : null,
        completionTokens: hasTokens ? completionTokens : null,
        totalTokens: hasTokens ? totalTokens : null,
      },
      retrieved: {
        ...search,
        rejectedForInjection: rejectedForInjection.map((h) => h.chunkId ?? h.sourceId),
      },
      promptChars,
      promptEstimateTokens: estimateTokens(rendered.system + rendered.user),
      template: promptVersion,
      engine: 'rag',
      model: raw.model,
      validationAttempts: attempts,
      validationRetriesUsed: attempts - 1,
      attemptLog,
      // 便于记录"实际发送的输入与原始返回"（实验5 2.1/2.4 的证据）
      request: rendered.messages,
      repairMessages: attempts > 1 ? messages : null,
      raw: raw.content,
    };
  }

  return { ask, config: cfg };
}
