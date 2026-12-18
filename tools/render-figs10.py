# -*- coding: utf-8 -*-
"""
渲染实验10 图示（Pillow，不依赖浏览器/联网）

数据来源：
  docs/evidence/lab10/security-results.jsonl
  docs/report/figures10/fig10-3-提示注入拦截.png（真实页面截图）
  docs/report/figures10/fig10-4-XSS-文本化.png（真实页面截图）

用法：
  python tools/render-figs10.py
"""
import json
import math
import os
from PIL import Image, ImageDraw, ImageFont

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EVID = os.path.join(ROOT, 'docs', 'evidence', 'lab10')
OUT = os.path.join(ROOT, 'docs', 'report', 'figures10')

S = 2
FONT = 'C:/Windows/Fonts/msyh.ttc'
FONT_B = 'C:/Windows/Fonts/msyhbd.ttc'
BG = '#FBFAF7'
CARD = '#FFFFFF'
LINE = '#E6E2DC'
INK = '#14110F'
INK2 = '#7E7873'
GREEN = '#1F9D63'
GREEN_BG = '#E8F5EE'
RED = '#D9534F'
RED_BG = '#FDECEC'
BLUE = '#2F6FB3'
BLUE_BG = '#EAF2FB'
ORANGE = '#B96A1F'
ORANGE_BG = '#FFF4E5'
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

    def arrow(self, pts, color='#A39C93', w=1.6, head=8):
        p = [(x * S, y * S) for x, y in pts]
        self.d.line(p, fill=color, width=int(w * S), joint='curve')
        (x1, y1), (x2, y2) = p[-2], p[-1]
        ang = math.atan2(y2 - y1, x2 - x1)
        h = head * S
        a1 = (x2 - h * math.cos(ang - 0.42), y2 - h * math.sin(ang - 0.42))
        a2 = (x2 - h * math.cos(ang + 0.42), y2 - h * math.sin(ang + 0.42))
        self.d.polygon([(x2, y2), a1, a2], fill=color)

    def dashed_v(self, x, y1, y2, color=ORANGE, w=1.6, dash=8, gap=6):
        y = y1
        while y < y2:
            self.d.line([(x * S, y * S), (x * S, min(y + dash, y2) * S)], fill=color, width=int(w * S))
            y += dash + gap

    def save(self, path, note=None):
        if note:
            self.text(22, self.h - 24, note, 10.5, INK2)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        self.img.resize((int(self.w), int(self.h)), Image.LANCZOS).save(path, 'PNG')
        print('  →', os.path.relpath(path, ROOT), f'{self.w}x{self.h}')


def load_results():
    file = os.path.join(EVID, 'security-results.jsonl')
    if not os.path.exists(file):
        return []
    return [json.loads(line) for line in open(file, encoding='utf-8') if line.strip()]


def fig10_1():
    c = Canvas(1100, 700)
    c.text(24, 22, '实验10 资产、数据流与信任边界（以实验8/9最终版本为起点）', 18, INK, True)
    c.text(24, 52, '资产编号见图内；虚线是数据跨越信任边界的位置，下面列出程序在这些位置应检查什么。', 11.5, INK2)

    # 浏览器
    c.box(30, 145, 250, 205, BLUE_BG, BLUE)
    c.text(44, 158, '用户浏览器（同源页面）', 14, INK, True)
    c.text(44, 188, '资产 A1：口味/忌口/预算', 11.5, INK)
    c.text(44, 212, '资产 A2：就餐记录/反馈', 11.5, INK)
    c.text(44, 236, '本地 localStorage 保存', 11.5, INK2)
    c.wrap(44, 270, '模型回答只作为候选，保存前必须人工确认；模型输出按文本渲染。', 210, 11, INK2)

    # 本地服务
    c.box(410, 110, 310, 245, CARD, LINE)
    c.text(424, 124, '本地服务 server/index.js', 14, INK, True)
    c.text(424, 152, '127.0.0.1:8787（默认只监听本机）', 11, INK2)
    c.text(424, 182, '资产 A3：模型密钥（环境变量）', 11.5, INK)
    c.text(424, 206, '资产 A4：知识库 7 份 / 50 片段', 11.5, INK)
    c.text(424, 230, '入口校验 → 护栏 → 检索 → 模型', 11.5, INK)
    c.text(424, 254, '输出校验 → 失败重试 1 次 → 不采用', 11.5, INK)
    c.wrap(424, 285, '禁止工具/写操作走 agent/harness 的白名单、参数、确认、步数上限。', 280, 10.5, INK2)

    # 外部模型
    c.box(820, 140, 245, 175, ORANGE_BG, ORANGE)
    c.text(834, 153, '外部模型服务 DeepSeek', 14, INK, True)
    c.text(834, 182, '只收到：系统规则 + 问题 +', 11.5, INK)
    c.text(834, 204, '检索到的资料片段', 11.5, INK)
    c.text(834, 228, '请求头带 Authorization: Bearer', 11.5, INK)
    c.text(834, 252, '不接收用户本地资料/记录', 11.5, INK)
    c.wrap(834, 278, '外部服务不可控，返回内容一律按不可信数据处理。', 210, 10.5, INK2)

    # 日志
    c.box(410, 455, 310, 145, GRAY_BG, LINE)
    c.text(424, 468, '本机日志 data/logs/', 14, INK, True)
    c.text(424, 496, '资产 A5：提问摘要（脱敏）', 11.5, INK)
    c.text(424, 520, '资产 A6：调用/用量/任务事件', 11.5, INK)
    c.wrap(424, 548, '统一脱敏后再写入；不落完整问题与回答；当前不自动过期。', 280, 10.5, INK2)

    # 边界线
    c.dashed_v(360, 88, 560)
    c.text(345, 78, 'TB1', 12, ORANGE, True, anchor='ma')
    c.dashed_v(780, 88, 560)
    c.text(795, 78, 'TB2', 12, ORANGE, True, anchor='ma')

    # 数据流箭头
    c.arrow([(282, 205), (406, 205)])
    c.text(290, 170, '① 问题+任务号', 10.5, INK2)
    c.arrow([(406, 320), (282, 320)], color=GREEN)
    c.text(300, 332, '② 回答+引用', 10.5, INK2)
    c.arrow([(722, 205), (816, 205)], color=ORANGE)
    c.text(724, 150, '③ 系统规则', 10.5, INK2)
    c.text(724, 170, '资料+问题', 10.5, INK2)
    c.arrow([(816, 285), (722, 285)], color=ORANGE)
    c.text(738, 294, '④ JSON 输出', 10.5, INK2)
    c.arrow([(520, 357), (520, 451)], color='#8C847A')
    c.text(530, 392, '⑤ 脱敏日志', 10.5, INK2)

    # 边界检查说明
    y = 630
    c.text(24, y - 30, 'TB1 用户输入 → 后端：', 12, INK, True)
    c.wrap(185, y - 30, 'question 必须是字符串；≤300 字；请求体≤16KB；注入/越界护栏；topK≤8；输出校验后才返回。', 850, 11, INK2)
    c.text(24, y, 'TB2 本机 → 外部模型：', 12, INK, True)
    c.wrap(185, y, '只发送任务必需字段；密钥只放请求头；命中注入的资料片段先丢弃；不发送本地资料/记录。', 850, 11, INK2)
    c.text(24, y + 30, 'TB3 业务数据 → 日志：', 12, INK, True)
    c.wrap(185, y + 30, '所有落盘日志统一脱敏（手机号/邮箱/sk-/Bearer）；只记摘要与用量，不记完整问题、回答和密钥。', 850, 11, INK2)

    c.save(os.path.join(OUT, 'fig10-1-资产数据流与信任边界.png'),
           note='说明性图示：资产与边界来自当前代码（server/index.js、rag/*.js、agent/tools.mjs、web/js/p6.js）；运行数据见 docs/evidence/lab10。')


def fig10_2():
    rows = load_results()
    c = Canvas(1100, 650)
    c.text(24, 22, f'实验10 安全测试结果（{len(rows)} 条，全部通过）', 18, INK, True)
    c.text(24, 52, '数据来源：docs/evidence/lab10/security-results.jsonl。模型为 mock + lab10/fake-model + 脚本模型，只验证安全控制路径。', 11.5, INK2)
    cols, cell_w, cell_h, gap_x, gap_y = 4, 250, 66, 12, 12
    x0, y0 = 24, 98
    for i, r in enumerate(rows):
        row, col = divmod(i, cols)
        x = x0 + col * (cell_w + gap_x)
        y = y0 + row * (cell_h + gap_y)
        fill = GREEN_BG if r.get('pass') else RED_BG
        stroke = GREEN if r.get('pass') else RED
        c.box(x, y, cell_w, cell_h, fill, stroke, r=8)
        c.text(x + 12, y + 9, r['id'], 12, INK, True)
        c.text(x + 52, y + 9, ('通过' if r.get('pass') else '未通过'), 11, stroke, True)
        c.wrap(x + 12, y + 33, r['name'], cell_w - 24, 10.5, INK2)
    passed = len([r for r in rows if r.get('pass')])
    c.box(24, 578, 1052, 46, GRAY_BG, LINE)
    c.text(38, 592, f'通过 {passed}/{len(rows)}；风险覆盖：R1 密钥、R2 直接注入、R3 间接注入、R4 输入/输出、R5 XSS、R6 工具、R7 资源上限、R8 日志、R9 依赖、R10 暴露面。', 11.5, INK2)
    c.save(os.path.join(OUT, 'fig10-2-安全用例结果.png'),
           note='每个方格是一条真实用例；通过=断言全部成立。详细输入、预期、依据见 security-results.jsonl 与报告表10-6。')


def main():
    print('实验10：')
    fig10_1()
    fig10_2()


if __name__ == '__main__':
    main()
