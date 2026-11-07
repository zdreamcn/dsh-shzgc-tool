"""
测试导入校验逻辑（不经过 HTTP，直接调函数）。

覆盖：
  1. 必填校验
  2. 格式校验
  3. 字典值校验
  4. **层级一致性**（专业必须属于学院、班级必须属于专业…）
  5. 地区一致性
  6. 计算字段（性别/出生日期/户籍）
  7. 错误报告生成
"""
from __future__ import annotations

import io
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.import_students import (  # noqa: E402
    build_error_report, load_field_map, load_region_tree,
    parse_hukou_flags, parse_id_card, validate_row, RowError,
)
from app.models_sql import DictNode, DictValue, DictVersion  # noqa: E402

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


def load_dict():
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        nodes: dict[str, list[dict]] = {}
        for row in db.scalars(
            select(DictNode).where(DictNode.version_id == version.id)
        ).all():
            nodes.setdefault(row.kind, []).append({
                'id': str(row.id), 'name': row.name,
                'parentId': str(row.parent_id) if row.parent_id else '',
            })
        values: dict[str, list[str]] = {}
        for row in db.scalars(select(DictValue)).all():
            values.setdefault(row.category, []).append(row.value)
        return nodes, values
    finally:
        db.close()


def full_row() -> dict[str, str]:
    """一份完整合法的行。"""
    return {
        '学号': '2025001', '姓名': '张三', '身份证号': '650102200501011234',
        '民族': '汉族', '本人联系电话': '13800138001',
        '入学年月': '2025-09', '入学年级': '2025级', '当前年级': '2025级',
        '学院': '', '专业': '', '专业代码': '',
        '班级': '', '校区': '本校区',
        '宿舍楼': '', '宿舍号': '',
        '辅导员姓名': '张老师', '班主任姓名': '李老师',
        '学制': '3年', '学历层次': '高职专科', '学籍状态': '在校',
    }


def main() -> int:
    print('=' * 70)
    print('导入校验逻辑测试')
    print('=' * 70)

    field_map = load_field_map()
    region_tree = load_region_tree()
    nodes, values = load_dict()

    # ---- 0. 找一组完整可用的数据（有班级的专业 + 有房间的宿舍楼）----
    by_id = {}
    for items in nodes.values():
        for node in items:
            by_id[node['id']] = node

    class_majors = {n['parentId'] for n in nodes.get('class', []) if n['parentId']}
    major = next((n for n in nodes.get('major', []) if n['id'] in class_majors), None)
    classes = ([n['name'] for n in nodes.get('class', [])
                if n['parentId'] == major['id']] if major else [])
    college = by_id.get(major['parentId']) if major else None

    building = nodes.get('dormBuilding', [None])[0]
    rooms = ([n['name'] for n in nodes.get('dormRoom', [])
              if n['parentId'] == building['id']] if building else [])

    def good_row() -> dict[str, str]:
        """一份能通过校验的完整数据。"""
        row = full_row()
        row['学院'] = college['name'] if college else ''
        row['专业'] = major['name'] if major else ''
        row['班级'] = classes[0] if classes else ''
        row['宿舍楼'] = building['name'] if building else ''
        row['宿舍号'] = rooms[0] if rooms else ''
        return row

    # ---- 1. 完整数据应该通过 ----
    print('\n[1] 合法数据')
    # 填真实的专业代码/班级（从字典里找该专业的）
    major = next((n for n in nodes.get('major', [])
                  if n['name'] == '汽车造型与改装技术'), None)
    if major:
        codes = [n['name'] for n in nodes.get('majorCode', [])
                 if n['parentId'] == major['id']]
        classes = [n['name'] for n in nodes.get('class', [])
                   if n['parentId'] == major['id']]
        # 宿舍楼和宿舍号都是必填，也要填真实值
        building = nodes.get('dormBuilding', [None])[0]
        rooms = ([n['name'] for n in nodes.get('dormRoom', [])
                  if n['parentId'] == building['id']] if building else [])

        row = good_row()
        row['专业代码'] = codes[0] if codes else ''
        row['班级'] = classes[0] if classes else ''
        row['宿舍楼'] = building['name'] if building else ''
        row['宿舍号'] = rooms[0] if rooms else ''
        errors = validate_row(row, field_map, region_tree, nodes, values)
        check(len(errors) == 0, '完整合法数据 → 无错误',
              '; '.join(f'{e[0]}: {e[2]}' for e in errors[:5]))

    # ---- 2. 必填 ----
    print('\n[2] 必填校验')
    row = good_row()
    del row['姓名']
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '姓名' and '必填' in e[2] for e in errors), '缺姓名 → 报必填')

    row = good_row()
    del row['学号']
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '学号' for e in errors), '缺学号 → 报错')

    # ---- 3. 格式 ----
    print('\n[3] 格式校验')
    for key, value, expect in [
        ('身份证号', '12345', '18 位'),
        ('本人联系电话', '123', '11 位'),
        ('学号', '中文', '字母、数字'),
        ('入学年月', '2025/09', '年月'),
    ]:
        row = good_row()
        row[key] = value
        errors = validate_row(row, field_map, region_tree, nodes, values)
        # 只看到对应字段的错误
        hit = [e for e in errors if e[0] == key]
        check(len(hit) > 0, f'{key}={value!r} → 报错（{expect}）',
              str(errors[:2]))

    # ---- 4. 字典值 ----
    print('\n[4] 字典值校验')
    row = good_row()
    row['民族'] = '不存在的民族'
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '民族' for e in errors), '不存在的民族 → 报错')

    row = good_row()
    row['学制'] = '10年'
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '学制' and '不在可选范围' in e[2] for e in errors),
          '学制填非法值 → 报错')

    # ---- 5. 层级一致性（核心）----
    print('\n[5] 层级一致性（后端校验替代 VBA）')

    # 5a. 专业不属于学院
    other_college = next((n for n in nodes.get('college', [])
                          if n['name'] != '交通工程学院'), None)
    if other_college and major:
        row = good_row()
        row['学院'] = other_college['name']   # 学院改了，专业没改
        errors = validate_row(row, field_map, region_tree, nodes, values)
        check(any(e[0] == '专业' and '不属于' in e[2] for e in errors),
              f'学院改成「{other_college["name"]}」，专业没改 → 报错',
              str([e for e in errors if e[0] == '专业']))

    # 5b. 班级不属于专业
    other_major = next((n for n in nodes.get('major', [])
                        if n['name'] != '汽车造型与改装技术'), None)
    if other_major and major:
        classes = [n['name'] for n in nodes.get('class', [])
                   if n['parentId'] == major['id']]
        if classes:
            row = good_row()
            row['专业'] = other_major['name']   # 专业改了，班级没改
            errors = validate_row(row, field_map, region_tree, nodes, values)
            hit = any(e[0] == '班级' for e in errors)
            check(hit, '专业改了，班级没改 → 报错',
                  str([e for e in errors if e[0] in ('班级', '专业')]))

    # 5c. 不存在的学院
    row = good_row()
    row['学院'] = '不存在的学院'
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '学院' and '不是有效' in e[2] for e in errors),
          '不存在的学院 → 报错')

    # 5d. 宿舍号不属于宿舍楼
    buildings = nodes.get('dormBuilding', [])
    if len(buildings) >= 2:
        b1, b2 = buildings[0], buildings[1]
        rooms_b1 = {n['name'] for n in nodes.get('dormRoom', [])
                    if n['parentId'] == b1['id']}
        # 必须选一个 b1 里**没有**的房间名 —— 两栋楼可能都有「101室」，
        # 那样填了反而是合法的（踩过）
        rooms_b2_only = [n['name'] for n in nodes.get('dormRoom', [])
                         if n['parentId'] == b2['id'] and n['name'] not in rooms_b1]
        if rooms_b2_only:
            row = good_row()
            row['宿舍楼'] = b1['name']
            row['宿舍号'] = rooms_b2_only[0]   # 只属于 b2 的房间
            errors = validate_row(row, field_map, region_tree, nodes, values)
            check(any(e[0] == '宿舍号' and ('不属于' in e[2] or '不是' in e[2]) for e in errors),
                  f'宿舍号「{rooms_b2_only[0]}」不属于「{b1["name"]}」→ 报错',
                  str([e for e in errors if e[0] == '宿舍号']))
        else:
            print('  跳过：两栋楼的房间名完全重叠，没法测')

    # ---- 6. 地区一致性 ----
    print('\n[6] 地区一致性')
    row = good_row()
    row['籍贯省'] = '新疆维吾尔自治区'
    row['籍贯市'] = '北京市'          # 不属于新疆
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '籍贯市' and '不属于' in e[2] for e in errors),
          '籍贯市不属于籍贯省 → 报错')

    row = good_row()
    row['籍贯省'] = '不存在的省'
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(any(e[0] == '籍贯省' for e in errors), '不存在的省 → 报错')

    # 正确的地区应该通过
    row = good_row()
    row['籍贯省'] = '新疆维吾尔自治区'
    row['籍贯市'] = '自治区直辖县级行政区划'
    row['籍贯区'] = '石河子市'
    errors = validate_row(row, field_map, region_tree, nodes, values)
    check(not any(e[0].startswith('籍贯') for e in errors),
          '新疆/自治区直辖县级行政区划/石河子市 → 通过',
          str([e for e in errors if e[0].startswith('籍贯')]))

    # ---- 7. 计算字段 ----
    print('\n[7] 计算字段')
    parsed = parse_id_card('650102200501011234')
    # 第 17 位是 3（奇数）→ 男
    check(parsed['gender'] == '男', f'身份证算出性别 = {parsed["gender"]}')
    check(parsed['birthday'] == '2005-01-01', f'算出出生日期 = {parsed["birthday"]}')

    parsed = parse_id_card('650102200501011245')
    check(parsed['gender'] == '女', f'第 17 位偶数 → {parsed["gender"]}')

    parsed = parse_id_card('abc')
    check(parsed['gender'] == '' and parsed['birthday'] == '',
          '无效身份证 → 不报错，返回空')

    flags = parse_hukou_flags('新疆维吾尔自治区/石河子市/东城街道')
    check(flags['xinjiangHukou'] == '是', '新疆户籍 → 是')
    check(flags['southXinjiang'] == '否', '石河子不算南疆 → 否')

    flags = parse_hukou_flags('新疆维吾尔自治区/喀什地区/喀什市')
    check(flags['southXinjiang'] == '是', '喀什算南疆 → 是')

    flags = parse_hukou_flags('北京市/北京市/朝阳区')
    check(flags['xinjiangHukou'] == '否', '北京 → 不是新疆户籍')

    flags = parse_hukou_flags('新疆维吾尔自治区/石河子市/兵团一四三团')
    check(flags['bingtuanHukou'] == '是', '地址含「兵团」→ 是兵团户籍')

    # ---- 8. 错误报告 ----
    print('\n[8] 错误报告生成')
    errors = [
        RowError(row=2, field='身份证号', column_letter='E', message='格式不对'),
        RowError(row=2, field='姓名', column_letter='C', message='必填'),
        RowError(row=5, field='学院', column_letter='Z', message='不存在'),
    ]
    # 造一个最小的 xlsx 用来套报告
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = '学生数据'
    ws.append(['学号', '姓名', '学院', '身份证号'])
    for _ in range(5):
        ws.append(['2025001', '张三', '交通工程学院', '650102200501011234'])
    buffer = io.BytesIO()
    wb.save(buffer)
    original = buffer.getvalue()

    letter_map = {'学号': 'A', '姓名': 'B', '学院': 'C', '身份证号': 'D'}
    report = build_error_report(original, errors, letter_map)
    check(len(report) > 0, f'生成了错误报告（{len(report) // 1024} KB）')

    # 读回来检查
    from openpyxl import load_workbook
    check_wb = load_workbook(io.BytesIO(report))
    check('错误说明' in check_wb.sheetnames, '有「错误说明」sheet')
    sheet = check_wb['学生数据']
    # 第 2 行（张三）应该被标黄
    check(sheet['A2'].fill.start_color.rgb == '00FFF2CC'
          or 'FFF2CC' in str(sheet['A2'].fill.start_color.rgb),
          '第 2 行被标黄', str(sheet['A2'].fill.start_color.rgb))

    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 70)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
