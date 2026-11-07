"""
生成模板 + 逐个字段验证下拉覆盖。

这是防止「漏做下拉」的守门测试 —— 之前就是因为判断逻辑有洞，
学院/班级/校区/宿舍楼没下拉，用户填表才发现。
"""
from __future__ import annotations

import io
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from openpyxl import load_workbook  # noqa: E402
from openpyxl.utils import get_column_letter  # noqa: E402
from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.import_template import plan_columns, load_fields, build_template  # noqa: E402
from app.models_sql import DictNode, DictValue, DictVersion  # noqa: E402

OUT = Path(r'C:\Users\55185\Desktop\导入模板-v3.xlsx')


def load_dict():
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        nodes: dict[str, list[dict]] = {}
        if version is not None:
            for row in db.scalars(
                select(DictNode).where(DictNode.version_id == version.id)
            ).all():
                nodes.setdefault(row.kind, []).append({
                    'id': str(row.id), 'name': row.name,
                    'parentId': str(row.parent_id) if row.parent_id else '',
                    'sortOrder': row.sort_order,
                })
            for items in nodes.values():
                items.sort(key=lambda n: (n['sortOrder'], n['name']))

        values: dict[str, list[str]] = {}
        for row in db.scalars(select(DictValue).order_by(
                DictValue.category, DictValue.sort_order)).all():
            values.setdefault(row.category, []).append(row.value)
        return nodes, values
    finally:
        db.close()


def main() -> int:
    nodes, values = load_dict()
    data = build_template(nodes, values)
    OUT.write_bytes(data)

    columns = plan_columns(load_fields())
    print(f'生成：{OUT}（{len(data) // 1024} KB）')
    print(f'列数：{len(columns)}\n')

    # ---- 检查每个字段的验证类型 ----
    wb = load_workbook(OUT)
    ws = wb['学生数据']

    dv_by_col: dict[str, list] = {}
    for dv in ws.data_validations.dataValidation:
        for rng in str(dv.sqref).split():
            col = ''.join(ch for ch in rng.split(':')[0] if ch.isalpha())
            dv_by_col.setdefault(col, []).append(dv)

    # 表头 → 列字母
    header_to_letter = {}
    for index in range(1, ws.max_column + 1):
        value = ws.cell(row=1, column=index).value
        if value:
            header_to_letter[str(value)] = get_column_letter(index)

    # 期望：哪些字段必须有不同的验证类型
    expect_list = []      # 应该是下拉
    expect_custom = []    # 应该是公式校验
    expect_date = []      # 应该是日期控件
    expect_info = []      # 只提示

    for column in columns:
        label = column['label']
        if column['computed']:
            expect_info.append(label)
            continue
        key = column['key']
        part = column['region_part']

        if part in ('province', 'city', 'district'):
            expect_list.append(label)
        elif part == 'detail':
            expect_info.append(label)
        elif key in ('leagueAt', 'partyAt'):
            # 需求：全部文本格式，日期不用控件，改成公式校验
            expect_custom.append(label)
        elif column['options'] or column['dict_category']:
            expect_list.append(label)
        elif key in ('college', 'campus', 'dormBuilding', 'major', 'class',
                     'dormRoom', 'majorCode'):
            expect_list.append(label)
        elif key in ('idCard', 'phone', 'fatherPhone', 'motherPhone',
                     'guardianPhone', 'villagePhone', 'bankCard', 'studentNo',
                     'enrollMonth', 'enrollScore', 'name', 'bankNo'):
            expect_custom.append(label)
        else:
            expect_info.append(label)

    failures: list[str] = []

    def check(label: str, want: str, who: str) -> None:
        header = label if label in header_to_letter else f'{label} *'
        if header not in header_to_letter:
            # 带 * 或不带的都试一次
            candidates = [k for k in header_to_letter
                          if k.replace(' *', '').replace('（自动算）', '') == label]
            if not candidates:
                failures.append(f'{label}: 表头找不到')
                return
            header = candidates[0]
        letter = header_to_letter[header]
        dvs = dv_by_col.get(letter, [])
        kinds = {d.type for d in dvs if d.type}
        if want not in kinds:
            failures.append(f'{label}（{letter}）: 期望 {want}，实际 {kinds or "无"}')

    print('=== 检查下拉 ===')
    for label in expect_list:
        check(label, 'list', 'list')
    print(f'  {len(expect_list)} 个字段应该下拉')

    print('\n=== 检查日期控件 ===')
    for label in expect_date:
        check(label, 'date', 'date')
    print(f'  {len(expect_date)} 个字段应该是日期控件')

    print('\n=== 检查格式校验 ===')
    for label in expect_custom:
        check(label, 'custom', 'custom')
    print(f'  {len(expect_custom)} 个字段应该有公式校验')

    print('\n=== 只提示（不校验）===')
    print(f'  {len(expect_info)} 个字段')

    if failures:
        print(f'\n✗ 有 {len(failures)} 个字段的验证类型不对：')
        for item in failures:
            print(f'    {item}')
        return 1

    print('\n✓ 全部字段的验证类型都正确')

    # 统计
    counts: dict[str, int] = {}
    for dvs in dv_by_col.values():
        for dv in dvs:
            key = dv.type or 'info'
            counts[key] = counts.get(key, 0) + 1
    print('\n验证类型统计：')
    for kind, count in sorted(counts.items()):
        print(f'  {kind:<8} {count} 条')

    print(f'\n命名区域：{len(wb.defined_names)} 个')
    print(f'选项 sheet 状态：{wb["选项"].sheet_state}')

    return 0


if __name__ == '__main__':
    raise SystemExit(main())
