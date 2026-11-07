"""
验证模板的关键修复点。

重点检查：
  1. 学院名带特殊字符（、（））时，命名区域和公式是否对得上
  2. 所有单元格是否文本格式
  3. 字段改名是否生效
  4. 新疆市名是否已修正
"""
from __future__ import annotations

import io
import json
import re
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from openpyxl import load_workbook  # noqa: E402
from openpyxl.utils import get_column_letter  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.import_template import (  # noqa: E402
    REPLACE_CHARS, load_fields, plan_columns, safe_name,
)
from app.models_sql import DictNode, DictVersion  # noqa: E402

TEMPLATE = Path(r'C:\Users\55185\Desktop\导入模板-v3.xlsx')

PASS = 0
FAIL = 0


def ok(msg: str) -> None:
    global PASS
    PASS += 1
    print(f'  [OK] {msg}')


def bad(msg: str, detail: str = '') -> None:
    global FAIL
    FAIL += 1
    print(f'  [FAIL] {msg}')
    if detail:
        print(f'         {detail}')


def check(cond: bool, msg: str, detail: str = '') -> bool:
    if cond:
        ok(msg)
    else:
        bad(msg, detail)
    return cond


def simulate_substitute(text: str) -> str:
    """模拟 Excel 的嵌套 SUBSTITUTE 行为。"""
    result = text
    for ch in REPLACE_CHARS:
        result = result.replace(ch, '_')
    return result


def main() -> int:
    print('=' * 70)
    print('模板关键修复点验证')
    print('=' * 70)

    wb = load_workbook(TEMPLATE)
    ws = wb['学生数据']
    names = set(wb.defined_names)

    # ---- 1. 学院名带特殊字符时有命名区域 ----
    print('\n[1] 特殊字符学院名的命名区域')
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        colleges = [r.name for r in db.scalars(
            select(DictNode).where(
                DictNode.version_id == version.id,
                DictNode.kind == 'college')
        ).all()]
    finally:
        db.close()

    special = [name for name in colleges if re.search(r'[^\w\u4e00-\u9fa5]', name)]
    print(f'  带特殊字符的学院：{special or "（无）"}')

    for college in special:
        # 命名区域名（用 safe_name 算）
        expected = safe_name(f'联动_major_{college}')
        check(expected in names, f'「{college}」有命名区域 {expected}')

        # 模拟 Excel 公式算出的名字（和命名区域相同的规则）
        simulated = f'联动_major_{simulate_substitute(college)}'
        check(simulated == expected,
              f'「{college}」公式算出的名字和命名区域一致',
              f'公式={simulated}  区域={expected}')

    # ---- 2. 公式里用了嵌套 SUBSTITUTE ----
    print('\n[2] 联动公式')
    major_col = None
    for index in range(1, ws.max_column + 1):
        if str(ws.cell(row=1, column=index).value or '').startswith('专业'):
            major_col = get_column_letter(index)
            break

    found_dv = None
    for dv in ws.data_validations.dataValidation:
        if dv.type == 'list' and major_col and str(dv.sqref).startswith(major_col):
            found_dv = dv
            break

    if check(found_dv is not None, f'专业列（{major_col}）有下拉验证'):
        formula = str(found_dv.formula1)
        substitute_count = formula.count('SUBSTITUTE')
        check(substitute_count >= len(REPLACE_CHARS),
              f'公式里嵌套了 {substitute_count} 层 SUBSTITUTE（应该 >= {len(REPLACE_CHARS)}）')
        check('、' in formula, '公式替换了顿号「、」')
        check('（' in formula, '公式替换了全角括号「（」')

    # ---- 3. 所有单元格是文本格式 ----
    print('\n[3] 单元格文本格式')
    total = 0
    text_fmt = 0
    for row in ws.iter_rows(min_row=1, max_row=20):
        for cell in row:
            total += 1
            if cell.number_format == '@':
                text_fmt += 1
    check(total == text_fmt, f'抽查前 20 行 {total} 个单元格，{text_fmt} 个是文本格式')

    # ---- 4. 字段改名 ----
    print('\n[4] 字段改名')
    headers = [str(ws.cell(row=1, column=i).value or '')
               for i in range(1, ws.max_column + 1)]
    check(any('本人是否原建档立卡户' in h for h in headers),
          '表头有「本人是否原建档立卡户」')
    check(not any('防止返贫' in h for h in headers),
          '表头没有「防止返贫」旧名')

    info = wb['填写说明']
    info_texts = []
    for row in info.iter_rows(min_row=5, values_only=True):
        if row and row[0]:
            info_texts.append(str(row[0]))
    check(any('本人是否原建档立卡户' in t for t in info_texts),
          '「填写说明」里也是新名字')

    # ---- 5. 新疆市名 ----
    print('\n[5] 新疆市名')
    region_file = Path(__file__).parent / 'data' / 'region-3.json'
    regions = json.loads(region_file.read_text(encoding='utf-8'))
    xj = next((p for p in regions if p['name'] == '新疆维吾尔自治区'), None)
    if xj:
        cities = [c['name'] for c in (xj.get('children') or [])]
        check('新疆维吾尔自治区-自治区直辖县级行政区划' not in cities,
              '没有带前缀的旧名字')
        check('自治区直辖县级行政区划' in cities,
              '有「自治区直辖县级行政区划」')

    # ---- 汇总 ----
    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 70)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
