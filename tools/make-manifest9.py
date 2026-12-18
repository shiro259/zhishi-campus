# -*- coding: utf-8 -*-
"""生成实验9 图示清单（文件、尺寸、SHA256、数据来源）。"""
import hashlib
import json
import os
from datetime import datetime
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIG = os.path.join(ROOT, 'docs', 'report', 'figures9')
EVID = os.path.join(ROOT, 'docs', 'evidence', 'lab9')

ITEMS = [
    {
        'id': 'fig9-1', 'file': 'fig9-1-评测与迭代流程.png', 'kind': 'diagram',
        'source': 'docs/evidence/lab9/baseline|round1|round2/summary.json、docs/evidence/lab9/stability-baseline|final/summary.json',
        'caption': '评测与两轮迭代流程：20 条测试集、真实服务调用、自动检查、基线/第一轮/第二轮与回归/稳定性。',
    },
    {
        'id': 'fig9-2', 'file': 'fig9-2-基线-问一问-H06-crop.png', 'rawFile': 'fig9-2-基线-问一问-H06.png', 'kind': 'screenshot',
        'source': 'docs/evidence/lab9/screenshots/baseline.json（基线 Commit db4fcc0，真实模型）',
        'caption': '基线问一问页：H06 把麻辣的麻婆豆腐列为“不吃辣”的可选推荐。',
    },
    {
        'id': 'fig9-3', 'file': 'fig9-3-三版本逐用例对比.png', 'kind': 'chart',
        'source': 'docs/evidence/lab9/compare.json',
        'caption': '基线—第一轮—第二轮逐用例通过/未通过与变化归类。',
    },
    {
        'id': 'fig9-4', 'file': 'fig9-4-通过率与耗时.png', 'kind': 'chart',
        'source': 'docs/evidence/lab9/baseline|round1|round2/summary.json',
        'caption': '三个版本的通过率、平均耗时（含失败与超时）与第一轮 H19 长尾说明。',
    },
    {
        'id': 'fig9-5', 'file': 'fig9-5-最终版-问一问-H06-crop.png', 'rawFile': 'fig9-5-最终版-问一问-H06.png', 'kind': 'screenshot',
        'source': 'docs/evidence/lab9/screenshots/final.json（真实模型 deepseek，headless Edge）',
        'caption': '最终版问一问页：H06 回答遵守“不吃辣”，不把麻婆豆腐列为推荐，引用核对通过。',
    },
    {
        'id': 'fig9-6', 'file': 'fig9-6-稳定性重复.png', 'kind': 'chart',
        'source': 'docs/evidence/lab9/stability-baseline|final/results.jsonl',
        'caption': 'H01/H06/H09/H10 在基线与最终版各重复运行 3 次的通过情况。',
    },
]


def file_info(name):
    path = os.path.join(FIG, name)
    if not os.path.exists(path):
        return None
    with open(path, 'rb') as f:
        digest = hashlib.sha256(f.read()).hexdigest()
    with Image.open(path) as im:
        w, h = im.size
    return {
        'file': name,
        'bytes': os.path.getsize(path),
        'sha256': digest,
        'width': w,
        'height': h,
    }


def main():
    out = {
        'lab': 9,
        'generatedAt': datetime.now().isoformat(timespec='seconds'),
        'figures': [],
    }
    for item in ITEMS:
        info = file_info(item['file'])
        if not info:
            print('缺少图片：', item['file'])
            continue
        row = {**{k: item[k] for k in ('id', 'kind', 'source', 'caption')}, **info}
        if item.get('rawFile'):
            raw = file_info(item['rawFile'])
            if raw:
                row['rawFile'] = raw
        out['figures'].append(row)
    path = os.path.join(FIG, 'manifest-lab9.json')
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print('已写入', os.path.relpath(path, ROOT), '共', len(out['figures']), '张')


if __name__ == '__main__':
    main()
