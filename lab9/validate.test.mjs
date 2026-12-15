/**
 * 实验9：引用核对单元测试。
 * 运行：node --test lab9/validate.test.mjs
 *
 * 第三个用例是实验9 第二轮要修的真实缺陷：知识库原文用 Markdown 粗体标记重点，
 * 模型引用时去掉了 **（这是合理的自然语言摘录），但校验器的归一化没有去掉 Markdown 符号，
 * 于是把正确引用判成“不是原文连续片段”。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAnswer } from '../rag/validate.js';

const hits = [
  {
    sourceId: 'S1',
    chunkId: 'kb-03-c02',
    text: '配料：鸡丁、花生、黄瓜。**明确含有花生**：对花生过敏的同学应避开，或向窗口确认同锅加工情况。',
  },
];

function answerWithQuote(quote) {
  return JSON.stringify({
    answer: '宫保鸡丁明确含有花生，对花生过敏应向窗口确认[S1]。',
    citations: [{ id: 'S1', quote }],
    insufficient: false,
    followup: '',
  });
}

test('原文逐字复制（含原始 Markdown 符号）：校验通过', () => {
  const r = validateAnswer(answerWithQuote('**明确含有花生**：对花生过敏的同学应避开'), { hits });
  assert.equal(r.ok, true, r.issues.join('；'));
});

test('改写原文：校验不通过', () => {
  const r = validateAnswer(answerWithQuote('这道菜肯定有花生，过敏同学别吃'), { hits });
  assert.equal(r.ok, false);
  assert.ok(r.issues.some((s) => s.includes('不是原文连续片段')));
});

test('原文含 Markdown 粗体符号：模型引用去掉 ** 后仍应通过（实验9 修复项）', () => {
  const r = validateAnswer(answerWithQuote('明确含有花生：对花生过敏的同学应避开，或向窗口确认同锅加工情况'), { hits });
  assert.equal(r.ok, true, r.issues.join('；'));
});
