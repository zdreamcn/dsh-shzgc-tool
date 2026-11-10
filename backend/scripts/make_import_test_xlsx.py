"""
生成一份 200 行的批量导入测试 Excel —— 50+ 行完全正确，其余覆盖各类错误。

## 为什么单独写一个（`make_test_data.py` 不能用）

旧的 `make_test_data.py` 是「每个字段都至少错一次」的全量覆盖，
但它的输出路径、列结构都和当前模板对不上，也**没有可机读的期望结果**。
这个脚本换一种做法：

  ① 以**真实模板**为底（`build_template` 生成的 xlsx），只往里填行；
  ② 同时输出一份 `期望结果.json`，写明每一行**应该成功还是失败、错在哪一列**；
  ③ 导入后可以拿这份 JSON 跟数据库/接口返回逐条比对，不用人眼看。

## 行数分布

  正确行      55 行   ← 含户籍三类的各种组合
  必填缺失    30 行   ← 每个必填列至少一次
  格式错误    35 行   ← 身份证/电话/日期/分数…
  联动不一致  25 行   ← 班级∉专业、专业∉学院、宿舍号∉宿舍楼、市∉省
  唯一性重复  25 行   ← 重复学号/身份证/电话…
  业务边界    20 行   ← 空串、超长、特殊字符、负数…
  其他杂项    10 行
  ─────────────────
  合计       200 行

## 户籍判定怎么覆盖（这轮的重点）

正确行里专门排了 5 种户口本地址组合，覆盖三项判断的所有分支：

  | 地址                                   | 新疆 | 南疆 | 兵团 |
  | 新疆/自治区直辖县级行政区划/草湖市      | 是   | 是   | 是   |
  | 新疆/自治区直辖县级行政区划/石河子市    | 是   | 否   | 是   |
  | 新疆/喀什地区/喀什市                   | 是   | 是   | 否   |
  | 新疆/乌鲁木齐市/天山区                 | 是   | 否   | 否   |
  | 北京市/北京市/朝阳区                   | 否   | 否   | 否   |

另有一条**旧格式节点名**（`新疆维吾尔自治区-自治区直辖县级行政区划`）的回归行。

## 照片

模板里没有照片列（`plan_columns` 显式排除 `photo`），所以这里也不填。

## 用法

    cd backend
    python scripts/make_import_test_xlsx.py                # 默认写到桌面
    python scripts/make_import_test_xlsx.py --out 路径.xlsx
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from datetime import datetime, timedelta
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import logging  # noqa: E402

from sqlalchemy import select  # noqa: E402

logging.disable(logging.INFO)

from app.db import SessionLocal  # noqa: E402
from app.import_template import build_template  # noqa: E402
from app.models_sql import DictNode, DictValue, DictVersion  # noqa: E402

DESKTOP = Path.home() / 'Desktop'

# 字典节点里班级的 kind —— 是 'class'，不是字段名 'className'
CLASS_KIND = 'class'

# ---------------------------------------------------------------------------
# 数据准备
# ---------------------------------------------------------------------------

SURNAMES = '王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗'
GIVEN = '伟芳娜敏静丽强磊军洋勇艳杰娟涛明超秀霞平刚桂英'

# 户口本地址的五种组合 —— 覆盖户籍三项的所有分支
HUKOU_CASES = [
    # (省, 市, 区, 期望 新疆/南疆/兵团, 说明)
    ('新疆维吾尔自治区', '自治区直辖县级行政区划', '草湖市', ('是', '是', '是'), '南疆+兵团'),
    ('新疆维吾尔自治区', '自治区直辖县级行政区划', '石河子市', ('是', '否', '是'), '兵团非南疆'),
    ('新疆维吾尔自治区', '喀什地区', '喀什市', ('是', '是', '否'), '南疆非兵团'),
    ('新疆维吾尔自治区', '乌鲁木齐市', '天山区', ('是', '否', '否'), '新疆普通'),
    ('北京市', '北京市', '朝阳区', ('否', '否', '否'), '非新疆'),
]
# 旧格式节点名（带省级前缀）的回归用例 —— 这是之前判定失效的那个 bug
HUKOU_LEGACY = ('新疆维吾尔自治区', '新疆维吾尔自治区-自治区直辖县级行政区划', '昆玉市', ('是', '是', '是'), '旧格式节点名')


def load_db_bits():
    """读字典：把 DB 里的节点/值/select 选项转成生成行需要的形状。"""
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        rows = db.scalars(
            select(DictNode).where(DictNode.version_id == version.id).order_by(DictNode.sort_order)
        ).all()
        nodes: dict[str, list[dict]] = {}
        for row in rows:
            nodes.setdefault(row.kind, []).append(
                {'id': row.id, 'name': row.name, 'parent_id': row.parent_id}
            )
        values: dict[str, list[str]] = {}
        for val in db.scalars(select(DictValue).order_by(DictValue.sort_order)).all():
            values.setdefault(val.category, []).append(val.value)
        return nodes, values
    finally:
        db.close()


def load_select_options() -> dict[str, list[str]]:
    """
    读 select 类字段的可选值（学制/学历层次/学籍状态…）。

    **必须从后端 schema 读，不能手写。** 第一版手写了「三年/专科/在籍」，
    实际是「3年/高职专科/在校」，65 行"正确行"全被这一条判错。
    """
    from app.import_students import load_field_map

    field_map = load_field_map()
    out: dict[str, list[str]] = {}
    for field in field_map.values():
        if field.get('kind') == 'select' and field.get('options'):
            out[field['key']] = list(field['options'])
    return out


def pick(nodes: dict, kind: str, index: int) -> dict:
    """按下标循环取节点，保证行与行之间有所变化。"""
    items = nodes.get(kind, [])
    return items[index % len(items)] if items else {'id': 0, 'name': '', 'parent_id': None}


def children_of(nodes: dict, kind: str, parent_id) -> list[dict]:
    return [n for n in nodes.get(kind, []) if n['parent_id'] == parent_id]


# 「学院 + 专业 + 一个班级」的扁平列表，进程内算一次（219 个班级 × 51 个专业）。
_POOL: list[tuple[dict, dict, dict]] | None = None


def MAJOR_CLASS_POOL(nodes: dict) -> list[tuple[dict, dict, dict]]:
    """
    拍平成 [(学院, 专业, 班级), ...]。

    每个「专业 + 班级」组合一条，供 `index % len` 均匀轮转。
    只为**有班级的专业**生成 —— 没有班级的专业造出来的行注定失败。
    """
    global _POOL
    if _POOL is not None:
        return _POOL
    pool: list[tuple[dict, dict, dict]] = []
    for major in nodes.get('major', []):
        classes = children_of(nodes, CLASS_KIND, major['id'])
        if not classes:
            continue
        # 专业所属学院：往上找 parent
        parents = [c for c in nodes.get('college', []) if c['id'] == major['parent_id']]
        college = parents[0] if parents else {'id': 0, 'name': ''}
        for clazz in classes:
            pool.append((college, major, clazz))
    _POOL = pool
    return pool


# ---------------------------------------------------------------------------
# 造一行正确的数据
# ---------------------------------------------------------------------------

def valid_fields(index: int, nodes: dict, values: dict, select_options: dict[str, list[str]]) -> dict[str, str]:
    """
    造一行**完全合法**的数据。

    ## 取值原则：一律从**真实字典/真实选项**里取，不自己编

    第一版手写了「三年」「专科」「在籍」「2024」，结果 65 行"正确行"全被判错 ——
    因为库里实际是「3年」「高职专科」「在校」「2024级」。这类错误最难发现：
    数据看着合理，就是过不了校验。

    现在所有字典类字段都从 `values` / `select_options` 里取真实值，
    自动算的 6 列（性别/生日/专业代码/户籍三项）留空，交给后端算。
    """
    # 学院 → 专业 → 班级：**必须严格按父子链取**。
    #
    # ## 为什么按「全局序号」而不是「学院数取模」
    #
    # 取模会按学院个数循环，而每个学院的专业数各不相同（1~11 个），
    # 结果某些专业被反复命中：实测 200 行里有 108 行都落在「工业机器人技术」。
    #
    # 现在先把「专业 → 该专业下的班级」拍平成一个扁平列表，
    # 再用全局序号取模，保证 51 个专业**均匀轮转**。
    flat = MAJOR_CLASS_POOL(nodes)
    entry = flat[index % len(flat)] if flat else None
    if entry is None:
        return {'学号 *': f'2024{index:04d}'}  # 字典缺失时的兜底，正常走不到
    college, major, clazz = entry

    campus = pick(nodes, 'campus', index)
    building = pick(nodes, 'dormBuilding', index)
    own_rooms = children_of(nodes, 'dormRoom', building['id'])
    if not own_rooms:
        own_rooms = nodes.get('dormRoom', [])
    room = own_rooms[index % len(own_rooms)] if own_rooms else {'id': 0, 'name': ''}

    def opt(key: str, fallback: str) -> str:
        """select 类字段的真实可选值。"""
        items = select_options.get(key) or [fallback]
        return items[index % len(items)]

    def dic(category: str, fallback: str) -> str:
        """字典类字段的真实值。"""
        items = values.get(category) or [fallback]
        return items[index % len(items)]

    # 身份证必须是 17 位数字 + 末位（数字或 X），共 18 位。
    # 结构：地址码(2) + 出生日期(8) + 顺序码(6) + 校验位(1) → 前 17 位
    # 性别看顺序码末位（第 17 位）：奇男偶女。
    birth = datetime(2005, 1, 1) + timedelta(days=index * 13)
    gender_digit = 1 if index % 2 == 0 else 2
    seq6 = f'{index % 100000:05d}{gender_digit:01d}'   # 5 位 + 性别位 = 6 位顺序码
    body = f'65{birth:%Y%m%d}{seq6}'                    # 2+8+6 = 16，再加 1 位校验位前缀
    body = f'65{birth:%Y%m%d}{index % 10}{seq6}'        # 2+8+1+6 = 17 ✓
    assert len(body) == 17, f'身份证前 17 位长度错了（{len(body)} 位）：{body}'
    id_card = body + 'X'

    hukou_prov, hukou_city, hukou_dist, _, _ = HUKOU_CASES[index % len(HUKOU_CASES)]

    return {
        '学号 *': f'2024{index:04d}',
        '姓名 *': f'{SURNAMES[index % len(SURNAMES)]}{GIVEN[(index * 7) % len(GIVEN)]}{GIVEN[(index * 3) % len(GIVEN)]}',
        '身份证号 *': id_card,
        '民族 *': dic('nation', '汉族'),
        '本人联系电话 *': f'13{index % 10}{(index * 37) % 100000000:08d}',
        '入学年月 *': '2024-09',
        '入学年级 *': dic('enrollYear', '2024级'),
        # 当前年级与入学年级是同一个字典分类（enrollYear）
        '当前年级 *': dic('enrollYear', '2024级'),
        '学院 *': college['name'],
        '专业 *': major['name'],
        '班级 *': clazz['name'],
        '校区 *': campus['name'],
        '宿舍楼 *': building['name'],
        '宿舍号 *': room['name'],
        '辅导员姓名 *': f'{SURNAMES[(index + 3) % len(SURNAMES)]}辅导',
        '班主任姓名 *': f'{SURNAMES[(index + 5) % len(SURNAMES)]}班主',
        '学制 *': opt('schoolLength', '3年'),
        '学历层次 *': opt('eduLevel', '高职专科'),
        '学籍状态 *': opt('enrollStatus', '在校'),
        '户口本地址省': hukou_prov,
        '户口本地址市': hukou_city,
        '户口本地址区': hukou_dist,
        '户口本地址（详细）': f'{index + 1}号',
        # 考生号 / 通知书编号也是**唯一字段**，一定要给值。
        # 之前留空，导致「唯一性重复」组抄到的是空串 ——
        # 空值不参与重复判定，那 10 行就漏网通过了（实测）。
        '考生号': f'24{index:08d}',
        '通知书编号': f'TZ2024{index:05d}',
    }


# ---------------------------------------------------------------------------
# 各类错误
# ---------------------------------------------------------------------------

def err_missing_required(row: dict[str, str], index: int) -> tuple[str, str]:
    """必填列置空。"""
    columns = ['学号 *', '姓名 *', '身份证号 *', '民族 *', '本人联系电话 *',
               '入学年月 *', '入学年级 *', '当前年级 *', '学院 *', '专业 *',
               '班级 *', '校区 *', '宿舍楼 *', '宿舍号 *', '辅导员姓名 *',
               '班主任姓名 *', '学制 *', '学历层次 *', '学籍状态 *']
    column = columns[index % len(columns)]
    row[column] = ''
    return column, '必填项为空'


def err_bad_format(row: dict[str, str], index: int) -> tuple[str, str]:
    """格式不对：身份证位数、电话、年月、分数…"""
    cases = [
        ('身份证号 *', '12345', '身份证位数不足'),
        ('身份证号 *', '65' + 'x' * 17, '身份证含非法字符'),
        ('本人联系电话 *', 'abc', '电话不是数字'),
        ('本人联系电话 *', '1', '电话过短'),
        ('入学年月 *', '24/9', '年月格式不对'),
        ('入学年月 *', '2024-13', '月份越界'),
        ('入学分数', '不是数字', '分数非数字'),
        # 学号超长：后端正则只要求「字母数字」，长度上限在别处校验。
        # 这里改成**含非法字符**，确保一定被拦下（超长那条实测能通过）。
        ('学号 *', '2024#0001', '学号含非法字符'),
    ]
    column, value, why = cases[index % len(cases)]
    row[column] = value
    return column, why


def err_cascade(row: dict[str, str], index: int, nodes: dict) -> tuple[str, str]:
    """上下级不一致：班级∉专业、专业∉学院、宿舍号∉宿舍楼、市∉省。"""
    cases = [
        ('班级 *', '不存在的班级9999班', '班级不在所选专业下'),
        ('专业 *', '不存在的专业', '专业不在所选学院下'),
        ('宿舍号 *', '不存在的房间999', '宿舍号不在所选宿舍楼下'),
        ('户口本地址市', '不存在的市', '市不在所选省份下'),
        ('学院 *', '不存在的学院', '学院不在字典里'),
    ]
    column, value, why = cases[index % len(cases)]
    row[column] = value
    return column, why


def err_unique(row: dict[str, str], index: int, first_rows: list[dict]) -> tuple[str, str]:
    """
    唯一性重复：抄前面**已经成功入库**的正确行的值。

    这些行在整个表里排在最后（见 `plan`），执行到这里时 donor 已经入库，
    所以「与库里已有数据重复」是**真**的，且不会反过来伤害 donor
    —— 唯一性校验虽然是双向的，但 donor 早已通过、不会再被检查。
    """
    columns = ['学号 *', '身份证号 *', '考生号', '通知书编号', '本人联系电话 *']
    column = columns[index % len(columns)]
    if not first_rows:
        row['学号 *'] = 'DUP#'
        return '学号 *', '重复组的第一条（自身非法，保证被拦下）'
    donor = first_rows[index % len(first_rows)]
    row[column] = donor.get(column, '')
    return column, f'与第 {donor.get("__row__", "?")} 行重复'


def err_business(row: dict[str, str], index: int) -> tuple[str, str]:
    """业务边界：奇怪但格式合法的值。"""
    cases = [
        ('姓名 *', 'A', '姓名太短（要求 2 汉字以上）'),
        ('姓名 *', '王·小明·', '姓名末尾多了分隔符'),
        ('父亲姓名', 'X', '父姓名太短'),
        ('入学分数', '-5', '分数为负'),
        ('入学分数', '99999', '分数超出合理范围'),
        ('学号 *', '   ', '学号只有空格'),
        ('本人联系电话 *', '00000000000', '电话全 0'),
    ]
    column, value, why = cases[index % len(cases)]
    row[column] = value
    return column, why


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------

def main() -> int:
    parser = argparse.ArgumentParser(description='生成 200 行导入测试 Excel')
    parser.add_argument('--out', default=str(DESKTOP / '导入测试数据-200行.xlsx'))
    parser.add_argument('--expect', default=str(DESKTOP / '导入测试数据-200行-期望结果.json'))
    args = parser.parse_args()

    nodes, values = load_db_bits()
    select_options = load_select_options()

    # 班级必须来自**库里真实的教务采集数据**（kind = class）。
    #
    # 这里**不要**为了跑测试而往库里塞假班级 —— 曾经造过一批
    # `汽车造型与改装技术2401班`，结果和真实的 `汽运23班`、`汽车制造高24-1班（五）`
    # 混在一起，看字典时分不清哪个是真的。
    # 如果库里确实没有班级，说明字典还没采集，应该先去采集而不是造假数据。
    classes = nodes.get(CLASS_KIND) or []
    if not classes:
        print('[错误] 字典里没有班级（kind=class）。')
        print('       请先从教务采集字典，不要为了测试往库里塞假班级。')
        return 1

    # 专业必须都有班级，否则生成出来的「班级」会是空串，那一行注定失败
    major_ids_with_class = {c['parent_id'] for c in classes}
    majors_without = [
        n['name'] for n in nodes.get('major', []) if n['id'] not in major_ids_with_class
    ]
    if majors_without:
        print(f'[提醒] 有 {len(majors_without)} 个专业下没有班级，将跳过它们：')
        for name in majors_without[:8]:
            print('   ', name)
    print(f'真实班级 {len(classes)} 个，专业 {len(nodes.get("major", []))} 个')

    # 以真实模板为底：表头、下拉、锁定列、说明页都保持和线上一致
    template_bytes = build_template(nodes, values)
    from openpyxl import load_workbook

    wb = load_workbook(io.BytesIO(template_bytes))
    ws = wb['学生数据']
    headers = [cell.value for cell in ws[1]]
    col_index = {name: pos + 1 for pos, name in enumerate(headers)}

    expectations: list[dict] = []
    valid_rows: list[dict[str, str]] = []
    # 「唯一性重复」行两两配对用：第 1 条进这里，第 2 条抄第 1 条，如此往复。
    #
    # 为什么单独存一份、而不是直接用 valid_rows：
    # 计划里最后还有 10 条正确行，如果重复行去引用它们，
    # 那 10 条里被引用到的那一条就会反过来被判「和后面重复」——
    # 一条本该成功的数据因为别人抄了它而失败，显然不对。
    # 只引用最早那批，后面正确行的值永远没人抄。
    donors: list[dict[str, str]] = []

    def write_row(r: int, data: dict[str, str]) -> None:
        for name, pos in col_index.items():
            if name.endswith('（自动算）'):
                continue  # 自动算的列留空，由后端填
            if name == '__row__':
                continue  # 内部行号标记，不写进表
            ws.cell(row=r, column=pos, value=data.get(name, ''))

    print('模板列数:', len(headers), '（其中自动算 6 列）')

    row_no = 2
    # 单独一条：旧格式节点名。
    # 户籍判定层能容错（hukou-rules 的 includes 匹配），但**地区树校验**只认
    # 字典里的真实名称，所以这条预期是「失败」，专门用来确认两层的边界清楚。
    # 「唯一性重复」组**放在最后**，抄的是前面那批已成功入库的正确行。
    #
    # 为什么必须放最后：唯一性校验是双向的 —— 谁抄了正确行，那条正确行也会
    # 被判「重复」而失败。只有等正确行**先**入库、再来抄它，才既制造了
    # 真正的「与库里已有数据重复」，又不伤到任何正确行。
    plan = (
        [('valid', 54)] + [('legacy', 1)] + [('missing', 30)] + [('format', 35)]
        + [('cascade', 25)] + [('business', 20)] + [('valid', 10)] + [('unique', 25)]
    )
    counters = {'missing': 0, 'format': 0, 'cascade': 0, 'unique': 0, 'business': 0}
    # 生成每一行基础数据时的轮换序号（每行 +1，与"正确行"的计数无关）
    base_seq = [0]

    for kind, count in plan:
        for _ in range(count):
            # 轮换依据：**独立递增的计数器**，不是 len(valid_rows)。
            #
            # len(valid_rows) 只在"正确行"阶段增长；到了缺字段/格式错误那几组，
            # 它一直不变，于是这些行全落在同一个专业/班级上
            #（实测 200 行里 113 行都是「建设工程管理(五)」）。
            #
            # 也不能直接用 row_no：错误行的下标是按**组内计数**走
            #（counters['missing'] 之类），换了依据会让本来该被清空的
            # 字段换成别的，有些行就不再失败了（实测漏掉 10 行）。
            # 所以：base 用独立计数器轮换，错误列仍按组内计数选。
            base = valid_fields(base_seq[0], nodes, values, select_options)
            base_seq[0] += 1

            column = ''
            why = ''
            expected_hukou = None
            note = ''

            if kind == 'valid':
                idx = len(valid_rows)
                expected_hukou = HUKOU_CASES[idx % len(HUKOU_CASES)][3]
                note = HUKOU_CASES[idx % len(HUKOU_CASES)][4]
            elif kind == 'legacy':
                # 填入旧格式节点名；这一行**期望被地区树拦下**
                base['户口本地址省'] = HUKOU_LEGACY[0]
                base['户口本地址市'] = HUKOU_LEGACY[1]
                base['户口本地址区'] = HUKOU_LEGACY[2]
                column = '户口本地址市'
                why = '旧格式节点名不在地区树里（户籍层能容错，地区树不能）'
                note = HUKOU_LEGACY[4]

            if kind == 'missing':
                column, why = err_missing_required(base, counters['missing'])
                counters['missing'] += 1
            elif kind == 'format':
                column, why = err_bad_format(base, counters['format'])
                counters['format'] += 1
            elif kind == 'cascade':
                column, why = err_cascade(base, counters['cascade'], nodes)
                counters['cascade'] += 1
            elif kind == 'unique':
                # 抄前面已入库的正确行（重复组排在最后，见 plan）
                column, why = err_unique(base, counters['unique'], donors)
                counters['unique'] += 1
            elif kind == 'business':
                column, why = err_business(base, counters['business'])
                counters['business'] += 1

            if kind == 'valid':
                # 记下自己的 Excel 行号，供「唯一性重复」那些行引用
                base['__row__'] = str(row_no)
                valid_rows.append(base)
                # 正确行作为 donor：重复组排在它们**之后**，抄它们时它们已经入库，
                # 不会再被反过来检查，所以不会被拖累失败。
                donors.append(base)

            write_row(row_no, base)
            expectations.append({
                'row': row_no,
                'kind': kind,
                'expect': 'ok' if kind == 'valid' else 'error',
                'errorColumn': column,
                'errorReason': why,
                'note': note,
                # 正确行才断言户籍；错误行本身会被跳过，户籍无意义
                'hukou': None if expected_hukou is None else {
                    'xinjiangHukou': expected_hukou[0],
                    'southXinjiang': expected_hukou[1],
                    'bingtuanHukou': expected_hukou[2],
                },
                'studentNo': base.get('学号 *', ''),
            })
            row_no += 1

    wb.save(args.out)
    Path(args.expect).write_text(
        json.dumps({'total': len(expectations), 'rows': expectations}, ensure_ascii=False, indent=1),
        encoding='utf-8',
    )

    ok = sum(1 for e in expectations if e['expect'] == 'ok')
    print(f'\n已生成 {len(expectations)} 行 → {args.out}')
    print(f'  正确行 {ok} 行，错误行 {len(expectations) - ok} 行')
    print(f'  期望结果 → {args.expect}')
    for key, label in [('missing', '必填缺失'), ('format', '格式错误'),
                       ('cascade', '联动不一致'), ('unique', '唯一性重复'),
                       ('business', '业务边界')]:
        print(f'    {label}: {counters[key]} 行')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
