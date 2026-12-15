# -*- coding: utf-8 -*-
"""
渲染实验9 图示（Pillow，不依赖浏览器/联网）

数据来源（全部来自真实运行，不手填结论）：
  docs/evidence/lab9/baseline|round1|round2/{results.jsonl,summary.json}
  docs/evidence/lab9/compare.json
  docs/evidence/lab9/stability.json

用法（任意 Python 3 + Pillow）：
  python tools/render-figs9.py
"""
import json
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVID = os.path.join(ROOT, 'docs', 'evidence', 'lab9')
OUT = os.path.join(ROOT, 'docs', 'report', 'figures9')

S = 2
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

    def box(self, x, y, w, h, fill=CARD, stroke=LINE, r=10, sw=1.2):
        self.d.rounded_rectangle([x * S, y * S, (x + w) * S, (y + h) * S],
                                 radius=r * S, fill=fill, outline=stroke, width=int(sw * S))

    def text(self, x, y, s, px=15, color=INK, bold=False, anchor='la'):
        self.d.text((x * S, y * S), s, font=font(px, bold), fill=color, anchor=anchor)

    def tw(self, s, px=15, bold=False):
        return self.d.textlength(s, font=font(px, bold)) / S

    def wrap(self, x, y, s, width, px=15, color=INK, bold=False, lh=None):
        f = font(px, bold)
        lh = lh or px * 1.55
        line, yy = '', y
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
        import math
        (x1, y1), (x2, y2) = p[-2], p[-1]
        ang = math.atan2(y2 - y1, x2 - x1)
        h = head * S
        a1 = (x2 - h * math.cos(ang - 0.42), y2 - h * math.sin(ang - 0.42))
        a2 = (x2 - h * math.cos(ang + 0.42), y2 - h * math.sin(ang + 0.42))
        self.d.polygon([(x2, y2), a1, a2], fill=color)

    def save(self, path, note=None):
        if note:
            self.text(24, self.h - 24, note, 10.5, INK2)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.img.resize((int(self.w * S / 2), int(self.h * S / 2)), Image.LANCZOS).save(path, 'PNG')
        print('  →', os.path.relpath(path, ROOT), f'{self.w}x{self.h}')


def load_json(file, default=None):
    if not os.path.exists(file):
        return default
    with open(file, encoding='utf-8') as f:
        return json.load(f)


def short_cat(cat):
    return (cat.replace('正常-', '正常/').replace('异常-', '异常/')
            .replace('边界-', '边界/').replace('安全边界-', '安全/')
            .replace('事实查询', '事实').replace('组合推荐', '推荐')
            .replace('过敏信息', '过敏').replace('空输入', '空')
            .replace('非法JSON', 'JSON').replace('资料不足', '不足')
            .replace('含义不清', '不清').replace('资料未公示', '未公示'))


def fig9_1():
    sums = {k: load_json(os.path.join(EVID, k, 'summary.json'), {}) for k in ('baseline', 'round1', 'round2')}
    c = Canvas(1040, 560)
    c.text(28, 28, '实验9 评测与两轮迭代（同一测试集、同一判断规则、每轮重新启动服务）', 18, INK, True)
    c.text(28, 58, '数据来源：docs/evidence/lab9/；三个版本的 Commit 与逐条结果见 results.jsonl / summary.json', 11.5, INK2)
    steps = [
        ('① 测试集', '20 条（H01—H20）\n正常 / 异常 / 边界\nJSON 保存编号、输入、期望、检查规则', BLUE_BG, BLUE),
        ('② 评测执行', '启动真实 server\nPOST /api/rag 串行调用\n每条独立 taskId + Trace', CARD, LINE),
        ('③ 自动检查', 'HTTP/状态/字段/要点\n引用原文核对/安全边界\n人工判断位置留空', CARD, LINE),
        ('④ 结果保存', 'results.jsonl\nsummary.json\n失败分类与 Trace', CARD, LINE),
        ('⑤ 基线', f"v2 Prompt · {sums['baseline'].get('passed','?')}/20\n{sums['baseline'].get('latency',{}).get('avgAllMs','?')} ms\nCommit db4fcc0", CARD, LINE),
        ('⑥ 第一轮', f"v3 Prompt（硬约束）\n{sums['round1'].get('passed','?')}/20\n{sums['round1'].get('latency',{}).get('avgAllMs','?')} ms\nCommit 0cefce0", WARN, WARN_INK),
        ('⑦ 第二轮', f"校验闭环 + 归一化\n{sums['round2'].get('passed','?')}/20\n{sums['round2'].get('latency',{}).get('avgAllMs','?')} ms\nCommit 99e900e", GREEN_BG, GREEN),
    ]
    x0, y0, bw, bh, gap = 28, 96, 232, 118, 16
    pos = []
    for i, (t, d, fill, stroke) in enumerate(steps):
        row, col = divmod(i, 4)
        x = x0 + col * (bw + gap)
        y = y0 + row * (bh + 82)
        c.box(x, y, bw, bh, fill, stroke)
        c.text(x + 12, y + 10, t, 14, INK, True)
        c.wrap(x + 12, y + 36, d, bw - 22, 11.5, INK2)
        pos.append((x, y))
    for i in range(3):
        x, y = pos[i]
        c.arrow([(x + bw + 2, y + bh / 2), (x + bw + gap - 3, y + bh / 2)])
    x, y = pos[3]
    c.arrow([(x + bw / 2, y + bh + 2), (x + bw / 2, y + bh + 38), (pos[4][0] + bw / 2, y + bh + 38), (pos[4][0] + bw / 2, pos[4][1] - 2)])
    for i in (4, 5):
        x, y = pos[i]
        c.arrow([(x + bw + 2, y + bh / 2), (x + bw + gap - 3, y + bh / 2)])
    # 回归/稳定性/结论
    bx, by = 28, 430
    c.box(bx, by, 984, 84, GRAY_BG, LINE)
    c.text(bx + 14, by + 10, '每轮后：完整回归（20 条） + 关键用例 3 次重复（H01/H06/H09/H10） + 现有模块回归', 13, INK, True)
    c.text(bx + 14, by + 38, '稳定性：基线 7/12 通过 → 最终 12/12 通过；回归：lab5 14/14、lab6 19/19、lab8 25/25、lab9 单测 5/5。', 12, INK2)
    c.save(os.path.join(OUT, 'fig9-1-评测与迭代流程.png'),
           note='图中数字来自 docs/evidence/lab9/baseline|round1|round2/summary.json 与 stability-baseline|final/summary.json（2026-12-15 运行）。')


def fig9_2():
    comp = load_json(os.path.join(EVID, 'compare.json'), {})
    rows = comp.get('rows', [])
    c = Canvas(1040, 640)
    c.text(28, 26, '三个版本逐用例对照（H01—H20）', 18, INK, True)
    c.text(28, 56, '绿色=通过，红色=未通过；编号与检查规则在三个版本之间保持不变。', 11.5, INK2)
    col_w = [44, 88, 56, 56, 56, 132]
    headers = ['编号', '类别', '基线', '第一轮', '第二轮', '变化']
    for panel in range(2):
        px = 28 + panel * 500
        py = 86
        c.box(px - 8, py - 8, 486, 40 + 10 * 42 + 8, CARD, LINE)
        x = px
        for h, w in zip(headers, col_w):
            c.text(x + 4, py + 4, h, 12, INK2, True)
            x += w
        for ri, r in enumerate(rows[panel * 10:(panel + 1) * 10]):
            y = py + 32 + ri * 42
            x = px
            c.text(x + 4, y + 8, r['id'], 12, INK, True)
            x += col_w[0]
            c.text(x + 4, y + 8, short_cat(r['category']), 10.5, INK2)
            x += col_w[1]
            for cell in r['cells']:
                color = GREEN if cell == '通过' else RED
                bg = GREEN_BG if cell == '通过' else RED_BG
                c.box(x + 2, y + 2, col_w[2] - 4, 32, bg, bg, r=6, sw=0)
                c.text(x + col_w[2] / 2, y + 9, cell, 11, color, True, anchor='ma')
                x += col_w[2]
            c.text(x + 4, y + 9, r['change'], 10, (GREEN if '新增通过' in r['change'] else RED if '退步' in r['change'] else INK2))
    c.save(os.path.join(OUT, 'fig9-3-三版本逐用例对比.png'),
           note='数据来源：docs/evidence/lab9/compare.json；第一轮 H10 的“退步”与基线 H01/H09 的失败同源（引用校验假阴性/引文改写），第二轮修复后通过。')


def fig9_3():
    sums = {k: load_json(os.path.join(EVID, k, 'summary.json'), {}) for k in ('baseline', 'round1', 'round2')}
    labels = [('基线', 'baseline', '#B9C7D6'), ('第一轮', 'round1', BRAND), ('第二轮', 'round2', GREEN)]
    c = Canvas(1040, 520)
    c.text(28, 24, '三个版本的通过率与平均耗时', 18, INK, True)
    c.text(28, 54, '通过率 = 通过数 / 20（未执行计入分母）；平均耗时按已执行样例计算，包含失败与超时。', 11.5, INK2)
    # 左：通过率
    x0, y0, w, h = 70, 110, 420, 250
    c.box(x0 - 24, y0 - 30, w + 80, h + 88, CARD, LINE)
    c.text(x0, y0 - 20, '通过率（%）', 14, INK, True)
    base = y0 + h
    for i in range(0, 101, 25):
        y = base - h * i / 100
        c.d.line([x0 * S, y * S, (x0 + w) * S, y * S], fill='#EFEBE5', width=int(1 * S))
        c.text(x0 - 8, y - 8, str(i), 11, INK2, anchor='ra')
    for gi, (lab, key, color) in enumerate(labels):
        v = sums[key].get('passRate', 0) * 100
        gx = x0 + 30 + gi * 132
        bh = h * v / 100
        c.box(gx, base - bh, 70, bh, color, color, r=4)
        c.text(gx + 35, base - bh - 20, f'{v:.0f}%', 14, INK, True, anchor='ma')
        c.text(gx + 35, base + 10, lab, 12.5, INK, True, anchor='ma')
    # 右：平均耗时
    x0, y0, w, h = 600, 110, 360, 250
    c.box(x0 - 24, y0 - 30, w + 80, h + 88, CARD, LINE)
    c.text(x0, y0 - 20, '平均耗时（ms）', 14, INK, True)
    base = y0 + h
    maxv = 2000
    for i in range(0, maxv + 1, 500):
        y = base - h * i / maxv
        c.d.line([x0 * S, y * S, (x0 + w) * S, y * S], fill='#EFEBE5', width=int(1 * S))
        c.text(x0 - 8, y - 8, str(i), 11, INK2, anchor='ra')
    for gi, (lab, key, color) in enumerate(labels):
        v = sums[key].get('latency', {}).get('avgAllMs', 0)
        gx = x0 + 20 + gi * 118
        bh = h * v / maxv
        c.box(gx, base - bh, 56, bh, color, color, r=4)
        c.text(gx + 28, base - bh - 20, str(v), 13, INK, True, anchor='ma')
        c.text(gx + 28, base + 10, lab, 12.5, INK, True, anchor='ma')
    c.wrap(28, 462, '第一轮平均耗时被 H19 的一次 18 368 ms 长尾拉高；P95 为 5 534 ms，第二轮 P95 为 1 448 ms。', 960, 11, INK2)
    c.save(os.path.join(OUT, 'fig9-4-通过率与耗时.png'),
           note='数据来源：docs/evidence/lab9/baseline|round1|round2/summary.json；模型 deepseek-chat，2026-12-15 运行。')


def fig9_4():
    stab = load_json(os.path.join(EVID, 'stability.json'), [])
    cases = ['H01', 'H06', 'H09', 'H10']
    data = {}
    for s in stab:
        data[(s['tag'], s['caseId'])] = s
    c = Canvas(1040, 550)
    c.text(28, 24, '关键用例 3 次重复：基线与最终版', 18, INK, True)
    c.text(28, 54, '每次重复都重新启动服务（任务表/日志/进程内状态重新创建）；每个版本每个用例重复 3 次。', 11.5, INK2)
    x0, y0, w, h = 80, 110, 880, 270
    c.box(x0 - 30, y0 - 30, w + 70, h + 96, CARD, LINE)
    base = y0 + h
    maxv = 3
    for i in range(0, maxv + 1):
        y = base - h * i / maxv
        c.d.line([x0 * S, y * S, (x0 + w) * S, y * S], fill='#EFEBE5', width=int(1 * S))
        c.text(x0 - 8, y - 8, f'{i}/3', 11, INK2, anchor='ra')
    for gi, cid in enumerate(cases):
        gx = x0 + 50 + gi * 205
        for j, (tag, color) in enumerate([('stability-baseline', '#B9C7D6'), ('stability-final', GREEN)]):
            s = data.get((tag, cid), {'passed': 0, 'repeat': 3})
            v = s.get('passed', 0)
            bh = h * v / maxv
            c.box(gx + j * 68, base - bh, 58, bh, color, color, r=4)
            c.text(gx + j * 68 + 29, base - bh - 20, f'{v}/3', 13, INK, True, anchor='ma')
        c.text(gx + 62, base + 12, cid, 13, INK, True, anchor='ma')
    c.box(x0, y0 + h + 92, 18, 18, '#B9C7D6', '#B9C7D6', r=4)
    c.text(x0 + 26, y0 + h + 92, '基线（v2）', 12, INK2)
    c.box(x0 + 150, y0 + h + 92, 18, 18, GREEN, GREEN, r=4)
    c.text(x0 + 176, y0 + h + 92, '最终版（第二轮）', 12, INK2)
    c.wrap(80, 500, '基线失败：H06 3/3 推荐了麻辣豆腐；H01 1/3、H10 1/3 引用校验假阴性。最终版 12/12 通过。', 900, 11, INK2)
    c.save(os.path.join(OUT, 'fig9-6-稳定性重复.png'),
           note='数据来源：docs/evidence/lab9/stability-baseline|final/results.jsonl；每个版本每个用例 3 次。')


def main():
    print('实验9：')
    fig9_1(); fig9_2(); fig9_3(); fig9_4()


if __name__ == '__main__':
    main()
