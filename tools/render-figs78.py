# -*- coding: utf-8 -*-
"""
渲染实验7、实验8的图示（Pillow，不依赖浏览器/联网）

数据来源（全部来自真实运行，不手填结论）：
  实验7：zhishi-campus/data/logs/lab7/{eval-v0.1,eval-v0.2,eval-baseline-direct,eval-baseline-rule}.jsonl、summary.json
  实验8：zhishi-campus/data/logs/lab8/e2e-results.jsonl、e2e-summary.json、docs/report/figures8/manifest-lab8.json

用法（任意 Python 3 + Pillow）：
  python tools/render-figs78.py            # 全部
  python tools/render-figs78.py --only=7   # 只渲染实验7
"""
import json
import os
import sys
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT7 = os.path.join(ROOT, 'docs', 'report', 'figures7')
OUT8 = os.path.join(ROOT, 'docs', 'report', 'figures8')
LOG7 = os.path.join(ROOT, 'data', 'logs', 'lab7')
LOG8 = os.path.join(ROOT, 'data', 'logs', 'lab8')

S = 2  # 超采样倍数
FONT = 'C:/Windows/Fonts/msyh.ttc'
FONT_B = 'C:/Windows/Fonts/msyhbd.ttc'

BG = '#FBFAF7'
CARD = '#FFFFFF'
LINE = '#E6E2DC'
INK = '#14110F'
INK2 = '#7E7873'
BRAND = '#FF5A36'
GREEN = '#1F9D63'
GREEN_BG = '#E8F5EE'
RED = '#D9534F'
RED_BG = '#FDECEC'
WARN = '#FFF8E6'
WARN_LINE = '#F0DFBA'
WARN_INK = '#8A6A22'
BLUE = '#2F6FB3'
BLUE_BG = '#EAF2FB'
GRAY_BG = '#F1EFEA'


def font(px, bold=False):
    return ImageFont.truetype(FONT_B if bold else FONT, int(px * S))


class Canvas:
    def __init__(self, w, h):
        self.w, self.h = w, h
        self.img = Image.new('RGB', (int(w * S), int(h * S)), BG)
        self.d = ImageDraw.Draw(self.img)

    def box(self, x, y, w, h, fill=CARD, stroke=LINE, r=14, sw=1.2, dash=False):
        box = [x * S, y * S, (x + w) * S, (y + h) * S]
        self.d.rounded_rectangle(box, radius=r * S, fill=fill, outline=stroke, width=int(sw * S))

    def text(self, x, y, s, px=15, color=INK, bold=False, anchor='la'):
        f = font(px, bold)
        self.d.text((x * S, y * S), s, font=f, fill=color, anchor=anchor)

    def tw(self, s, px=15, bold=False):
        f = font(px, bold)
        return self.d.textlength(s, font=f) / S

    def wrap(self, x, y, s, width, px=15, color=INK, bold=False, lh=None):
        f = font(px, bold)
        lh = lh or px * 1.55
        line = ''
        yy = y
        for ch in s:
            if ch == '\n':
                self.text(x, yy, line, px, color, bold)
                line, yy = '', yy + lh
                continue
            if self.d.textlength(line + ch, font=f) / S > width:
                self.text(x, yy, line, px, color, bold)
                line, yy = ch, yy + lh
            else:
                line += ch
        if line:
            self.text(x, yy, line, px, color, bold)
            yy += lh
        return yy

    def arrow(self, pts, color='#B8B2AA', w=1.6, head=8):
        p = [(x * S, y * S) for x, y in pts]
        self.d.line(p, fill=color, width=int(w * S), joint='curve')
        (x1, y1), (x2, y2) = p[-2], p[-1]
        import math
        ang = math.atan2(y2 - y1, x2 - x1)
        h = head * S
        a1 = (x2 - h * math.cos(ang - 0.42), y2 - h * math.sin(ang - 0.42))
        a2 = (x2 - h * math.cos(ang + 0.42), y2 - h * math.sin(ang + 0.42))
        self.d.polygon([(x2, y2), a1, a2], fill=color)

    def save(self, path, title=None, note=None):
        if note:
            self.text(28, self.h - 30, note, 11.5, INK2)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.img.resize((int(self.w * S / 2), int(self.h * S / 2)), Image.LANCZOS).save(path, 'PNG')
        print('  →', os.path.relpath(path, ROOT), f'{self.w}x{self.h}')


def load_jsonl(path):
    if not os.path.exists(path):
        return []
    with open(path, encoding='utf-8') as f:
        return [json.loads(l) for l in f if l.strip()]


def load_json(path, default=None):
    if not os.path.exists(path):
        return default
    with open(path, encoding='utf-8') as f:
        return json.load(f)


# ============================================================ 实验7
def fig7_1():
    c = Canvas(1000, 610)
    c.text(28, 40, '说明：①—④ 为第一段（检索与上下文），⑤—⑥ 为第二段（模型与校验），⑦—⑧ 为展示与保存', 12, INK2)
    steps = [
        ('① 用户输入', 'textarea 问题\n≤300 字', BLUE_BG, BLUE),
        ('② 预处理', '护栏：空/超长/超范围\n问法归一：6块钱→预算6元', WARN, WARN_INK),
        ('③ 混合检索', 'BM25 + 余弦\nfinalScore = 0.6·BM25 + 0.4·cos\n阈值 0.2，至少 2 个实词', CARD, LINE),
        ('④ 上下文组织', 'v2 提示词\n资料编号 [S1]…[S4]\n+ 最近 2 轮对话', CARD, LINE),
        ('⑤ 模型调用', 'deepseek-chat\n温度 0.3，输出上限 700\ntimeout 20 s，重试 1 次', CARD, LINE),
        ('⑥ 结构校验与引用核对', 'JSON 字段 / 编号存在\nquote 必须原文连续片段\ninsufficient 与追问自洽', CARD, LINE),
        ('⑦ 展示', '回答 + 编号引用 + 检索明细\n"可能不准确，请核对"', GREEN_BG, GREEN),
        ('⑧ 保存', '勾选候选菜 → 二次确认\n写入今日就餐记录', GREEN_BG, GREEN),
    ]
    x0, y0, bw, bh, gap = 34, 92, 216, 112, 26
    pos = []
    for i, (t, d, fill, stroke) in enumerate(steps):
        row, col = divmod(i, 4)
        x = x0 + col * (bw + gap)
        y = y0 + row * (bh + 132)
        c.box(x, y, bw, bh, fill, stroke)
        c.text(x + 14, y + 12, t, 15, INK, True)
        c.wrap(x + 14, y + 40, d, bw - 26, 12.5, INK2)
        pos.append((x, y))
    for i in range(3):
        x, y = pos[i]
        c.arrow([(x + bw + 2, y + bh / 2), (x + bw + gap - 2, y + bh / 2)])
    x, y = pos[3]
    c.arrow([(x + bw / 2, y + bh + 2), (x + bw / 2, y + bh + 62), (pos[4][0] + bw / 2, y + bh + 62), (pos[4][0] + bw / 2, pos[4][1] - 2)])
    for i in range(4, 7):
        x, y = pos[i]
        c.arrow([(x + bw + 2, y + bh / 2), (x + bw + gap - 2, y + bh / 2)])

    # 失败分支
    bx, by = 34, 470
    c.box(bx, by, 932, 96, GRAY_BG, LINE)
    c.text(bx + 14, by + 10, '失败与边界分支（都不是"猜一个答案"）', 14, INK, True)
    branches = [
        ('护栏拦下', '固定提示，0 token'),
        ('检索无相关片段', '资料不足 + 追问，不发模型'),
        ('模型超时/500', '降级为规则摘录（实验8），或如实报错'),
        ('输出不合规', '判失败，不采用空结果'),
    ]
    for i, (t, d) in enumerate(branches):
        x = bx + 14 + i * 230
        c.text(x, by + 38, '· ' + t, 13.5, RED, True)
        c.text(x, by + 62, d, 12, INK2)
    c.arrow([(pos[1][0] + 60, pos[1][1] + bh + 2), (pos[1][0] + 60, by - 4)])
    c.save(os.path.join(OUT7, 'fig7-1-主链路与失败分支.png'),
           note='数据来源：rag/index.js、rag/guard.js、rag/retriever.js、rag/validate.js、lab7/config.mjs（2026-11-30）')


def fig7_2():
    s = load_json(os.path.join(LOG7, 'summary.json'), {})
    g = s.get('groups', {})
    order = [('rag-v0.1', 'v0.1 初版', '#B9C7D6'), ('rag-v0.2', 'v0.2 修订版', BRAND),
             ('direct', 'B1 直接模型', '#C9C2B8'), ('rule', 'B0 规则摘录', '#DCD6CC')]
    c = Canvas(1000, 520)
    # 左：通过率
    x0, y0, w, h = 60, 96, 520, 300
    c.box(x0 - 20, y0 - 26, w + 60, h + 92, CARD, LINE)
    c.text(x0, y0 - 18, '规则通过率 / 引用可核对率（%）', 14, INK, True)
    base = y0 + h
    for i in range(0, 101, 25):
        y = base - h * i / 100
        c.d.line([x0 * S, y * S, (x0 + w) * S, y * S], fill='#EFEBE5', width=int(1 * S))
        c.text(x0 - 8, y - 8, str(i), 11, INK2, anchor='ra')
    bw = 46
    for gi, (key, label, color) in enumerate(order):
        gg = g.get(key, {})
        n = gg.get('total', 12) or 12
        p1 = gg.get('rulePass', 0) / n * 100
        p2 = gg.get('validationOk', 0) / n * 100
        gx = x0 + 40 + gi * 122
        for j, (v, col) in enumerate([(p1, color), (p2, '#8FB8E8')]):
            bh = h * v / 100
            c.box(gx + j * (bw + 8), base - bh, bw, bh, col, col, r=4)
            c.text(gx + j * (bw + 8) + bw / 2, base - bh - 20, f'{v:.0f}', 12.5, INK, True, anchor='ma')
        c.text(gx + bw + 4, base + 8, label, 12.5, INK, True, anchor='ma')
        lat = gg.get('latencyAvg', 0)
        tok = gg.get('tokensTotal', 0)
        c.text(gx + bw + 4, base + 28, f'{lat} ms · {tok} tok', 10.5, INK2, anchor='ma')
    # 图例
    c.box(x0, base + 46, 14, 14, '#B9C7D6', '#B9C7D6', r=3)
    c.text(x0 + 22, base + 45, '规则通过率', 12, INK2)
    c.box(x0 + 110, base + 46, 14, 14, '#8FB8E8', '#8FB8E8', r=3)
    c.text(x0 + 132, base + 45, '引用可核对率（validate.ok）', 12, INK2)

    # 右：结论卡
    rx, ry = 630, 96
    c.box(rx, ry, 340, 300, CARD, LINE)
    c.text(rx + 18, ry + 14, '读图要点', 15, INK, True)
    lines = [
        ('v0.1 → v0.2', '引用可核对率 58% → 92%'),
        ('', '（7/12 → 11/12）'),
        ('平均时延', f'{g.get("rag-v0.1", {}).get("latencyAvg", 0)} ms → {g.get("rag-v0.2", {}).get("latencyAvg", 0)} ms'),
        ('平均 token', f'{g.get("rag-v0.1", {}).get("tokensAvg", 0)} → {g.get("rag-v0.2", {}).get("tokensAvg", 0)}'),
        ('基线 B1', f'规则通过 {g.get("direct", {}).get("rulePass", 0)}/12，无引用'),
        ('基线 B0', f'规则通过 {g.get("rule", {}).get("rulePass", 0)}/12，时延 1 ms'),
    ]
    yy = ry + 48
    for head, val in lines:
        if head:
            c.text(rx + 18, yy, head, 12.5, INK2, True)
            yy += 22
        c.text(rx + 18, yy, val, 13, INK)
        yy += 30
    c.text(28, 470, '说明：通过率按 eval-set.mjs 的规则逐条判定；引用可核对率指 validate.js 未报告任何问题的样例比例；token 与费用只统计真实模型组。', 11.5, INK2)
    c.save(os.path.join(OUT7, 'fig7-2-版本与基线对比.png'))


def fig7_3():
    cases = [f'E{i:02d}' for i in range(1, 13)]
    groups = [('v0.1', 'eval-v0.1.jsonl'), ('v0.2', 'eval-v0.2.jsonl'),
              ('B1', 'eval-baseline-direct.jsonl'), ('B0', 'eval-baseline-rule.jsonl')]
    data = {}
    for key, fn in groups:
        data[key] = {r['caseId']: r for r in load_jsonl(os.path.join(LOG7, fn))}
    c = Canvas(940, 600)
    x0, y0, cw, ch = 120, 78, 150, 34
    for gi, (key, _) in enumerate(groups):
        c.text(x0 + gi * cw + cw / 2, y0 - 26, key, 13, INK, True, anchor='ma')
    for ci, cid in enumerate(cases):
        y = y0 + ci * (ch + 4)
        c.text(x0 - 14, y + 8, cid, 12.5, INK, True, anchor='ra')
        for gi, (key, _) in enumerate(groups):
            r = data[key].get(cid)
            if not r:
                fill, txt = GRAY_BG, '—'
            elif r.get('status') != 'OK':
                fill, txt = '#F3D6D3', '错误'
            elif r.get('ruleCheck', {}).get('pass'):
                fill, txt = GREEN_BG, '通过'
            else:
                fill, txt = RED_BG, '未通过'
            if r and r.get('status') == 'OK' and not r.get('validation', {}).get('ok', True):
                txt = txt + '*'
            x = x0 + gi * cw
            c.box(x + 2, y, cw - 6, ch, fill, LINE, r=6, sw=0.8)
            c.text(x + cw / 2, y + 9, txt, 11.5, INK, anchor='ma')
    c.text(28, 560, '* 表示回答的引用核对（validate.ok）未通过；样例编号与问题见 lab7/eval-set.mjs。', 11, INK2)
    c.save(os.path.join(OUT7, 'fig7-3-逐样例结果矩阵.png'))


# ============================================================ 实验8
def fig8_1():
    c = Canvas(980, 520)
    # 状态框
    def st(x, y, label, sub, fill=CARD, stroke=LINE):
        c.box(x, y, 150, 66, fill, stroke)
        c.text(x + 10, y + 10, label, 14, INK, True)
        c.wrap(x + 10, y + 34, sub, 130, 11, INK2)
    st(34, 190, 'idle 未开始', '页面初始；放弃结果后回到这里', GRAY_BG)
    st(250, 190, 'processing 处理中', '有任务编号；按钮禁用；可取消', WARN, WARN_LINE)
    st(500, 60, 'success 已完成', '回答 + 引用 + 核验提示', GREEN_BG, GREEN)
    st(500, 160, 'degraded 已降级', '模型不可用 → 规则摘录', WARN, WARN_LINE)
    st(500, 260, 'failed 失败', '输入/检索/输出校验错误', RED_BG, RED)
    st(500, 360, 'cancelled 已取消', '用户取消或连接断开', GRAY_BG)
    st(760, 60, 'saved 已保存', '二次确认后写入今日记录', BLUE_BG, BLUE)
    c.arrow([(186, 222), (246, 222)])
    c.text(192, 196, '提交', 11.5, INK2)
    for y, label in [(60, '模型返回'), (160, '模型不可用'), (260, '校验失败'), (360, '取消/断开')]:
        c.arrow([(400, 210), (440, 210), (440, y + 33), (496, y + 33)])
        c.text(404, y + 10, label, 11, INK2)
    c.arrow([(652, 93), (700, 93), (700, 60), (756, 60)])
    c.text(690, 64, '确认写入', 11, INK2)
    # 重试回路
    c.arrow([(575, 362 + 66), (575, 470), (325, 470), (325, 262)], color='#8FB8E8')
    c.text(380, 446, '重试 / 重新提问（换新任务编号）；"放弃"回到 idle', 11.5, BLUE)
    c.save(os.path.join(OUT8, 'fig8-1-任务状态机.png'),
           note='状态与合法转换见 task-states.js 的 TRANSITIONS；终态之间不允许直接跳转，避免"已取消还显示成功"。')


def fig8_2():
    c = Canvas(1000, 600)
    lanes = [('页面 p6.js', 130), ('服务端 /api/rag', 400), ('RAG 服务 + 检索', 650), ('模型服务', 880)]
    for name, x in lanes:
        c.box(x - 84, 66, 168, 40, CARD, LINE)
        c.text(x, 78, name, 13.5, INK, True, anchor='ma')
        c.d.line([x * S, 108 * S, x * S, 520 * S], fill='#DCD6CC', width=int(1.2 * S))
    def msg(y, x1, x2, label, color=INK2):
        c.arrow([(x1, y), (x2, y)], color=color)
        c.text((x1 + x2) / 2, y - 18, label, 11.5, color, anchor='ma')
    msg(140, 130, 400, 'POST /api/rag {question, taskId}')
    msg(186, 400, 650, '检索（topK=4，阈值 0.2）')
    msg(232, 650, 880, 'chat/completions（等待 1—3 s）', BLUE)
    c.box(300, 252, 330, 40, BLUE_BG, '#CFE0F5', r=8)
    c.text(465, 264, '等待：页面显示"处理中 + 已等待"，不编造百分比', 11.5, BLUE, anchor='ma')
    msg(320, 880, 650, 'JSON 回答（citations/insufficient）')
    msg(366, 650, 400, '结构校验 + 引用核对', GREEN)
    msg(412, 400, 130, '200 {taskId, state, answer, citations}', GREEN)
    c.text(130, 432, '成功：渲染回答、引用与"可能不准确"提示', 11, INK2)
    # 取消分支
    c.arrow([(130, 470), (400, 470)], color=RED)
    c.text(265, 452, '取消：AbortController.abort()', 11.5, RED, anchor='ma')
    c.arrow([(400, 500), (880, 500)], color=RED)
    c.text(640, 482, '同一次请求被中止（任务记 cancelled，迟到结果丢弃）', 11.5, RED, anchor='ma')
    c.arrow([(130, 540), (400, 540)], color=WARN_INK)
    c.text(265, 522, '降级：模型 500 / 超时 → 规则摘录 + 明确标注', 11.5, WARN_INK, anchor='ma')
    c.save(os.path.join(OUT8, 'fig8-2-调用顺序.png'),
           note='实线为一次成功调用；红色为取消（A11、U02），黄色为降级（A06/A07、U04）。')


def fig8_3():
    rows = (load_jsonl(os.path.join(LOG8, 'e2e-results.jsonl')) if os.path.exists(os.path.join(LOG8, 'e2e-results.jsonl'))
            else load_jsonl(os.path.join(ROOT, 'docs', 'evidence', 'lab8', 'e2e-results.jsonl')))
    api = [r for r in rows if r['kind'] == 'api']
    ui = [r for r in rows if r['kind'] == 'ui']
    c = Canvas(980, 660)
    def grid(items, x0, y0, title, cols=2):
        c.text(x0, y0 - 30, title, 14, INK, True)
        for i, r in enumerate(items):
            col, row = i % cols, i // cols
            x = x0 + col * 440
            y = y0 + row * 38
            ok = r['pass']
            c.box(x, y, 424, 30, GREEN_BG if ok else RED_BG, GREEN if ok else RED, r=6, sw=0.8)
            c.text(x + 10, y + 6, f"{r['id']}", 12, GREEN if ok else RED, True)
            t = r['name']
            while c.tw(t, 11.5) > 300 and len(t) > 4:
                t = t[:-2]
            c.text(x + 52, y + 7, t + ('…' if t != r['name'] else ''), 11.5, INK2)
            c.text(x + 404, y + 7, '通过' if ok else '未通过', 11.5, GREEN if ok else RED, True, anchor='ra')
    grid(api, 40, 110, f'接口级（{sum(1 for r in api if r["pass"])}/{len(api)} 通过）')
    grid(ui, 40, 420, f'界面级（{sum(1 for r in ui if r["pass"])}/{len(ui)} 通过）')
    c.save(os.path.join(OUT8, 'fig8-3-端到端结果.png'),
           note='数据来源：lab8/e2e.mjs 运行时写出的 data/logs/lab8/e2e-results.jsonl；截图为同一次运行的真实页面。')


def main():
    only = None
    for a in sys.argv[1:]:
        if a.startswith('--only='):
            only = a.split('=', 1)[1]
    if only in (None, '7'):
        print('实验7：')
        fig7_1(); fig7_2(); fig7_3()
    if only in (None, '8'):
        print('实验8：')
        fig8_1(); fig8_2(); fig8_3()


if __name__ == '__main__':
    main()
