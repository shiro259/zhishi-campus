/**
 * 实验9 第二轮：输出校验闭环单元测试（不联网，用脚本网关验证控制逻辑）。
 * 运行：node --test lab9/retry.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRagService } from '../rag/index.js';

const hit = {
  sourceId: 'S1',
  chunkId: 'kb-05-c03',
  docId: 'kb-05',
  title: '学生选餐的预算与份量参考',
  section: '预算不够时怎么办',
  text: '如果预算明显低于 12 元，可以选择素菜加主食的组合，或者粥类加素菜，并注意蛋白质摄入不要完全缺失。',
  charCount: 58,
  finalScore: 0.9,
  bm25: 1,
  cosine: 0.8,
};

function fakeRetriever() {
  return {
    search: () => ({
      query: '', topK: 4, threshold: 0.2, ranked: [hit], relevant: [hit],
      relevantCount: 1, insufficient: false, queryTerms: [], gatingTerms: [],
    }),
  };
}

function fakeGateway(replies) {
  const calls = [];
  return {
    calls,
    chat: async ({ messages }) => {
      calls.push(messages);
      const content = replies[Math.min(calls.length - 1, replies.length - 1)];
      return {
        content,
        usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
        model: 'test-model',
      };
    },
  };
}

const firstInvalid = JSON.stringify({
  answer: '资料不足，但资料里写预算低于 12 元可选素菜加主食[S1]。',
  citations: [{ id: 'S1', quote: '预算明显低于 12 元，可以选择素菜加主食的组合' }],
  insufficient: true,
  followup: '你预算多少？',
});

const secondValid = JSON.stringify({
  answer: '6 元预算下可选素菜加主食或粥类配素菜，蛋白质可能不足，建议看窗口标价[S1]。',
  citations: [{ id: 'S1', quote: '如果预算明显低于 12 元，可以选择素菜加主食的组合' }],
  insufficient: false,
  followup: '',
});

test('第一次校验失败 → 带具体问题修正一次 → 第二次通过', async () => {
  const gateway = fakeGateway([firstInvalid, secondValid]);
  const rag = createRagService({
    retriever: fakeRetriever(),
    gateway,
    config: { promptVersion: 'v3', validationRetries: 1 },
  });
  const res = await rag.ask({ question: '我只有 6 块钱，怎么吃能吃饱一点？' });
  assert.equal(res.validation.ok, true, res.validation.issues.join('；'));
  assert.equal(res.validationAttempts, 2);
  assert.equal(res.validationRetriesUsed, 1);
  assert.equal(res.tokens.totalTokens, 30, '两次调用的 token 应累加');
  assert.equal(gateway.calls.length, 2);
  assert.ok(gateway.calls[1].some((m) => m.content.includes('没有通过程序校验')));
});

test('修正后仍不合规 → 返回 validation.ok=false，由服务端判失败而不是当成功', async () => {
  const gateway = fakeGateway([firstInvalid, firstInvalid]);
  const rag = createRagService({
    retriever: fakeRetriever(),
    gateway,
    config: { promptVersion: 'v3', validationRetries: 1 },
  });
  const res = await rag.ask({ question: '我只有 6 块钱，怎么吃能吃饱一点？' });
  assert.equal(res.validation.ok, false);
  assert.equal(res.validationAttempts, 2);
  assert.equal(res.validationRetriesUsed, 1);
  assert.ok(res.validation.issues.some((s) => s.includes('资料不足却带引用')));
});
