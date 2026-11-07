"""
Excel 批量导入：解析 + 逐行校验 + 只导入正确的行。

## 需求

  ① 上传 .xlsx，逐行校验
  ② **跳过错误行**，把每条错误标注出来（行号 + 字段 + 原因）
  ③ 上下级必须一致（后端校验，不用 VBA）：
       专业 ∈ 学院、班级 ∈ 专业、宿舍号 ∈ 宿舍楼、专业代码 ∈ 专业
       市 ∈ 省、区 ∈ 市
  ④ 5 个计算字段（性别/出生日期/3 个户籍判断）由后端算
  ⑤ 错误明细可下载成 xlsx（标红单元格 + 标黄行）

## 为什么在这里校验而不是 Excel

Excel 的联动下拉只能保证「选得到」，保证不了「改过上级后下级还对不对」
（Excel 不会自动清空下级）。所以一致性必须后端再查一遍。

## 流程

  read_rows()    读 xlsx → 每行一个 dict
  validate_row() 单行校验 → 错误列表
  import_rows()  逐行处理，好的入库，坏的收集
  build_error_report()  把错误做成 xlsx
"""
from __future__ import annotations

import io
import json
import re
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

ROOT = Path(__file__).resolve().parent.parent
FIELD_SCHEMA = ROOT / 'data' / 'field-schema.json'
REGION_FILE = ROOT / 'data' / 'region-3.json'

# 导入模板里「学生数据」sheet 的名字
SHEET_NAME = '学生数据'

# 5 个由系统算的字段
# 导入时每多少行提交一次事务。
#
# 逐行 commit 太慢（125 行 = 125 次往返，实测 200 秒+，前端直接超时）。
# 用 savepoint 保证「单行失败不影响别人」，再按批提交。
BATCH_SIZE = 20

# 由系统自动算的字段（模板里锁定，老师不填）
COMPUTED_KEYS = [
    'gender', 'birthday',
    'xinjiangHukou', 'southXinjiang', 'bingtuanHukou',
    'majorCode',   # 按专业名匹配，匹配不到留空
]

# 地址字段：(key, 标题, 是否有详细地址)
REGION_FIELDS: list[tuple[str, str, bool]] = [
    ('birthplace', '籍贯', False),
    ('examProvince', '高考报名省市区', False),
    ('idCardAddress', '身份证地址', True),
    ('hukouAddress', '户口本地址', True),
    ('homeAddress', '现居住家庭地址', True),
]

# 必填字段（和 schema 一致）
REQUIRED_FIELDS = {
    'studentNo', 'name', 'idCard', 'gender', 'nation', 'phone',
    'enrollMonth', 'enrollYear', 'currentGrade', 'college', 'major',
    'majorCode', 'className', 'campus', 'dormBuilding', 'dormRoom',
    'counselor', 'headTeacher', 'schoolLength', 'eduLevel', 'enrollStatus',
}

# 唯一字段
# 唯一字段清单来自 api/students.py 的 UNIQUE_FIELDS（[(列名, 中文名), ...]），
# 本文件里不要再定义同名变量 —— 会覆盖导入的那份（踩过）。

# 格式校验
PATTERNS = {
    'idCard': (re.compile(r'^\d{17}[\dXx]$'), '应为 18 位，最后一位可为 X'),
    'phone': (re.compile(r'^1[3-9]\d{9}$'), '应为 11 位手机号，1 开头'),
    'fatherPhone': (re.compile(r'^1\d{10}$'), '应为 11 位手机号'),
    'motherPhone': (re.compile(r'^1\d{10}$'), '应为 11 位手机号'),
    'guardianPhone': (re.compile(r'^1\d{10}$'), '应为 11 位手机号'),
    'villagePhone': (re.compile(r'^1\d{10}$'), '应为 11 位手机号'),
    'wechat': (re.compile(r'^[A-Za-z][-_A-Za-z0-9]{5,19}$'), '应为字母开头，6~20 位'),
    'qq': (re.compile(r'^[1-9]\d{4,10}$'), '应为 5~11 位数字，不以 0 开头'),
    'douyin': (re.compile(r'^[a-z0-9_]{4,20}$'), '应为小写字母/数字/下划线，4~20 位'),
    'xiaohongshu': (re.compile(r'^[A-Za-z0-9_]{6,15}$'), '应为字母/数字/下划线，6~15 位'),
    'bankCard': (re.compile(r'^\d{16,19}$'), '应为 16~19 位数字'),
    'bankNo': (re.compile(r'^\d{12}$'), '应为 12 位数字'),
    'studentNo': (re.compile(r'^[A-Za-z0-9]+$'), '只能字母、数字'),
    'enrollMonth': (re.compile(r'^\d{4}-\d{2}$'), '应为 2025-09 这样的年月'),
    # 入学分数：0~1000 的数字。Excel 里有同样的校验，
    # 但导入时也要再查一遍 —— 别人可能绕过模板直接传文件（踩过：9999 被放过）
    'enrollScore': (re.compile(r'^\d+(\.\d+)?$'), '应为数字'),
    'bankName': (re.compile(r'^[\u4e00-\u9fa5]{6,}$'), '应为 6 个以上汉字'),
    'bankName': (re.compile(r'^[\u4e00-\u9fa5]{6,}$'), '应为 6 个以上汉字'),
    'middleSchool': (re.compile(r'^[\u4e00-\u9fa5]{4,}$'), '应为 4 个以上汉字'),
    'name': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    # 姓名字段一堆，用同一套规则（之前漏了 6 个，实测才发现）
    'formerName': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'counselor': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'headTeacher': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'fatherName': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'motherName': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'guardianName': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    'villageName': (re.compile(r'^[\u4e00-\u9fa5·]{2,}$'), '应为 2 个以上汉字'),
    # 日期：只要是 2025-09-01 这种形状就放行（Excel 里也是这么校验的）
    'leagueAt': (re.compile(r'^\d{4}-\d{2}-\d{2}$'), '应为 2025-09-01 这样的日期'),
    'partyAt': (re.compile(r'^\d{4}-\d{2}-\d{2}$'), '应为 2025-09-01 这样的日期'),
    # 考号/通知书编号：字母数字，长度不限
    'examNo': (re.compile(r'^[A-Za-z0-9]+$'), '只能字母、数字'),
    'noticeNo': (re.compile(r'^[A-Za-z0-9]+$'), '只能字母、数字'),
    # 单位/派出所：至少 2 个字（不限定必须是汉字，可能有括号）
    'fatherWork': (re.compile(r'^.{2,}$'), '至少 2 个字'),
    'motherWork': (re.compile(r'^.{2,}$'), '至少 2 个字'),
    'policeStation': (re.compile(r'^.{2,}$'), '至少 2 个字'),
    # 备注：数据库是 VARCHAR(2000)，超了会插库失败，提前拦住
    'note': (re.compile(r'^[\s\S]{0,2000}$'), '最多 2000 字'),
}


@dataclass
class RowError:
    """一条错误。"""
    row: int                      # Excel 里的行号（从 1 开始，表头是 1）
    field: str                    # 字段 label
    column_letter: str            # 列字母（标红用）
    message: str                  # 原因


@dataclass
class ImportResult:
    success: int = 0
    failed: int = 0
    errors: list[RowError] = field(default_factory=list)
    # 成功导入的学生 id
    created_ids: list[str] = field(default_factory=list)
    # 失败行的**原始值**（表头 -> 值），前端据此生成「失败明细.xlsx」
    failed_rows: list[tuple[int, dict[str, str]]] = field(default_factory=list)


# ---------------------------------------------------------------------------
# 数据源
# ---------------------------------------------------------------------------

def load_field_map() -> dict[str, dict[str, Any]]:
    """label → field 定义。模板表头用的是 label。"""
    fields = json.loads(FIELD_SCHEMA.read_text(encoding='utf-8'))
    return {field['label']: field for field in fields}


def load_region_tree() -> dict[str, dict[str, list[str]]]:
    """省 → 市 → 区县。"""
    regions = json.loads(REGION_FILE.read_text(encoding='utf-8'))
    tree: dict[str, dict[str, list[str]]] = {}
    for province in regions:
        cities: dict[str, list[str]] = {}
        for city in (province.get('children') or []):
            cities[city['name']] = [d['name'] for d in (city.get('children') or [])]
        tree[province['name']] = cities
    return tree


# ---------------------------------------------------------------------------
# 读表
# ---------------------------------------------------------------------------

def read_rows(data: bytes) -> list[tuple[int, dict[str, str]]]:
    """
    读 xlsx → [(行号, {表头: 值})]。

    行号按 Excel 的算法（表头是第 1 行，第一条数据是第 2 行）。
    空行跳过。
    """
    wb = load_workbook(io.BytesIO(data), data_only=True)
    if SHEET_NAME not in wb.sheetnames:
        raise ValueError(f'找不到工作表「{SHEET_NAME}」，请用下载的模板填写。')

    ws = wb[SHEET_NAME]
    headers: list[str] = []
    for cell in ws[1]:
        value = str(cell.value or '').strip()
        # 去掉表头上的「 *」和「（自动算）」
        value = value.replace(' *', '').replace('（自动算）', '').strip()
        headers.append(value)

    rows: list[tuple[int, dict[str, str]]] = []
    for row_index, row in enumerate(ws.iter_rows(min_row=2, values_only=True), start=2):
        values: dict[str, str] = {}
        empty = True
        for col_index, value in enumerate(row):
            if col_index >= len(headers):
                break
            header = headers[col_index]
            if header == '':
                continue
            text = '' if value is None else str(value).strip()
            if text != '':
                empty = False
            values[header] = text
        if not empty:
            rows.append((row_index, values))

    return rows


def header_letters(data: bytes) -> dict[str, str]:
    """表头 → 列字母（标红用）。"""
    wb = load_workbook(io.BytesIO(data))
    ws = wb[SHEET_NAME]
    out: dict[str, str] = {}
    for index in range(1, ws.max_column + 1):
        value = str(ws.cell(row=1, column=index).value or '').strip()
        value = value.replace(' *', '').replace('（自动算）', '').strip()
        if value:
            out[value] = get_column_letter(index)
    return out


# ---------------------------------------------------------------------------
# 校验
# ---------------------------------------------------------------------------

# 错误消息里回显原值的最大长度。
#
# 为什么要截断：有个测试用例是「备注填 2500 字」，
# 后端把整段原值塞进错误消息，前端渲染 2516 字的 DOM 直接把这个组件拖垮 ——
# 表现为「点开始校验后弹框消失、屏幕变灰」（踩过）。
# 回显前 40 字足够定位问题，长了没意义。
ECHO_LIMIT = 40


def echo(value: str) -> str:
    """把原值截短再放进错误消息。"""
    text = str(value)
    if len(text) <= ECHO_LIMIT:
        return text
    return f'{text[:ECHO_LIMIT]}…（共 {len(text)} 字）'


def validate_row(
    row: dict[str, str],
    field_map: dict[str, dict[str, Any]],
    region_tree: dict[str, dict[str, list[str]]],
    dict_nodes: dict[str, list[dict[str, Any]]],
    dict_values: dict[str, list[str]],
) -> list[tuple[str, str, str]]:
    """
    校验一行，返回 [(字段 label, 列字母占位, 错误原因)]。

    列字母由调用方补（这里只管「哪个字段错了、为什么」）。
    """
    errors: list[tuple[str, str, str]] = []

    # 字段名 -> 中文 label（多段校验要反查）
    by_key = {field_def['key']: label for label, field_def in field_map.items()}

    def add(label: str, message: str) -> None:
        errors.append((label, '', message))

    # ---- 1. 必填 ----
    #
    # **跳过计算字段**：性别/出生日期/户籍判断由后端算，
    # 老师根本没填（模板里也是锁定的），不能要求它非空（踩过）。
    # 也跳过地区字段（它们拆成了 3 列，标题对不上）。
    for label, field_def in field_map.items():
        key = field_def['key']
        if key not in REQUIRED_FIELDS:
            continue
        if key in COMPUTED_KEYS:
            continue
        if field_def['kind'] == 'region':
            continue
        if row.get(label, '') == '':
            add(label, '必填，不能为空')

    # ---- 2. 格式 ----
    for label, field_def in field_map.items():
        key = field_def['key']
        value = row.get(label, '')
        if value == '' or key not in PATTERNS:
            continue
        pattern, hint = PATTERNS[key]
        if not pattern.match(value):
            add(label, f'「{echo(value)}」格式不对：{hint}')

    # ---- 2b. 数值范围（正则判断不了大小）----
    score_label = by_key.get('enrollScore', '入学分数')
    score_text = row.get(score_label, '')
    if score_text != '':
        try:
            score_value = float(score_text)
            if score_value < 0 or score_value > 1000:
                add(score_label, f'「{echo(score_text)}」超出范围（应该是 0~1000）')
        except ValueError:
            pass   # 格式错误上面已经报过了

    # ---- 3. 字典值必须存在 ----
    for label, field_def in field_map.items():
        value = row.get(label, '')
        if value == '':
            continue
        key = field_def['key']
        options = field_def.get('options')
        if options:
            if value not in options:
                add(label, f'「{echo(value)}」不在可选范围里')
            continue
        category = field_def.get('dictCategory')
        if category and category in dict_values:
            if value not in dict_values[category]:
                add(label, f'「{echo(value)}」不在字典里')

    # ---- 4. 层级一致性（核心：上下级必须匹配）----
    # 字典里的 kind 和前端字段名不完全一样，注意区分：
    #   字典 'class'      ←→ 前端 className
    #   字典 'dormRoom'   ←→ 前端 dormRoom
    #   字典 'majorCode'  ←→ 前端 majorCode
    def names(kind: str) -> list[dict[str, Any]]:
        return dict_nodes.get(kind, [])

    def find(kind: str, name: str) -> dict[str, Any] | None:
        return next((node for node in names(kind) if node['name'] == name), None)

    def find_child(kind: str, name: str, parent_id: str) -> dict[str, Any] | None:
        """
        按「名字 + 父级 id」找节点。

        宿舍号必须这样找 —— 6 栋楼都有「101室」，只按名字会命中别的楼。
        """
        return next((node for node in names(kind)
                     if node['name'] == name and node.get('parentId') == parent_id), None)

    # 校区：也是个层级节点（只有「本校区」），必须存在
    campus_name = row.get(by_key.get('campus', '校区'), '')
    if campus_name and find('campus', campus_name) is None:
        add(by_key.get('campus', '校区'), f'「{campus_name}」不是有效的校区')

    college_name = row.get(by_key.get('college', '学院'), '')
    major_name = row.get(by_key.get('major', '专业'), '')
    class_name = row.get(by_key.get('className', '班级'), '')
    code_name = row.get(by_key.get('majorCode', '专业代码'), '')

    college = find('college', college_name) if college_name else None
    if college_name and college is None:
        add(by_key.get('college', '学院'), f'「{college_name}」不是有效的学院')

    major = find('major', major_name) if major_name else None
    if major_name and major is None:
        add(by_key.get('major', '专业'), f'「{major_name}」不是有效的专业')
    elif major is not None and college is not None and major.get('parentId') != college['id']:
        add(by_key.get('major', '专业'),
            f'「{major_name}」不属于学院「{college_name}」，请重新选')

    if class_name:
        class_node = find('class', class_name)
        if class_node is None:
            add(by_key.get('className', '班级'), f'「{class_name}」不是有效的班级')
        elif major is not None and class_node.get('parentId') != major['id']:
            add(by_key.get('className', '班级'),
                f'「{class_name}」不属于专业「{major_name}」，请重新选')

    if code_name:
        code_node = find('majorCode', code_name)
        if code_node is None:
            add(by_key.get('majorCode', '专业代码'), f'「{code_name}」不是有效的专业代码')
        elif major is not None and code_node.get('parentId') != major['id']:
            add(by_key.get('majorCode', '专业代码'),
                f'「{code_name}」不属于专业「{major_name}」，请重新选')

    # 宿舍楼 → 宿舍号
    building_name = row.get(by_key.get('dormBuilding', '宿舍楼'), '')
    room_name = row.get(by_key.get('dormRoom', '宿舍号'), '')
    if building_name:
        building = find('dormBuilding', building_name)
        if building is None:
            add(by_key.get('dormBuilding', '宿舍楼'), f'「{building_name}」不是有效的宿舍楼')
        elif room_name:
            # 宿舍号必须**按楼找** —— 6 栋楼都有「101室」这类重名（178 个名字重复），
            # 只按名字找会命中别的楼，误报「不属于」（踩过）。
            room = find_child('dormRoom', room_name, building['id'])
            if room is None:
                add(by_key.get('dormRoom', '宿舍号'),
                    f'「{room_name}」不是「{building_name}」的房间')

    # ---- 5. 地区一致性 ----
    for key, title, has_detail in REGION_FIELDS:
        province = row.get(f'{title}省', '')
        city = row.get(f'{title}市', '')
        district = row.get(f'{title}区', '')
        if province == '':
            continue
        if province not in region_tree:
            add(f'{title}省', f'「{province}」不是有效的省')
            continue
        if city == '':
            continue
        cities = region_tree[province]
        if city not in cities:
            add(f'{title}市', f'「{city}」不属于「{province}」')
            continue
        if district == '':
            continue
        districts = cities[city]
        # 有些市没有下级区县（直辖市的部分层级），此时允许区县留空或等于市
        if districts and district not in districts:
            add(f'{title}区', f'「{district}」不属于「{city}」')

    # ---- 6. 年级逻辑 ----
    enroll_year = row.get(by_key.get('enrollYear', '入学年级'), '')
    current_grade = row.get(by_key.get('currentGrade', '当前年级'), '')
    if enroll_year and current_grade:
        def year_of(text: str) -> int | None:
            match = re.match(r'^(\d{4})级?$', text.strip())
            return int(match.group(1)) if match else None
        a, b = year_of(enroll_year), year_of(current_grade)
        if a is not None and b is not None and b < a:
            add(by_key.get('currentGrade', '当前年级'), '不能早于入学年级')

    return errors


# ---------------------------------------------------------------------------
# 计算字段（后端算）
# ---------------------------------------------------------------------------

def parse_id_card(id_card: str) -> dict[str, str]:
    """
    从身份证号算出：性别、出生日期。

    第 17 位奇数是男、偶数是女；第 7~14 位是出生日期。
    解析不出来就返回空串（不阻断导入 —— 可能是外籍学生）。
    """
    out = {'gender': '', 'birthday': ''}
    value = id_card.strip().upper()
    if len(value) != 18 or not value[:17].isdigit():
        return out

    gender_digit = int(value[16])
    out['gender'] = '男' if gender_digit % 2 == 1 else '女'

    ymd = value[6:14]
    try:
        year = int(ymd[0:4])
        month = int(ymd[4:6])
        day = int(ymd[6:8])
        if 1900 <= year <= 2100 and 1 <= month <= 12 and 1 <= day <= 31:
            out['birthday'] = f'{year:04d}-{month:02d}-{day:02d}'
    except ValueError:
        pass
    return out


def parse_hukou_flags(hukou_address: str) -> dict[str, str]:
    """
    从户口本地址算三个户籍判断（和录入界面的规则一致）：

      是否新疆户籍      = 省级 == 新疆维吾尔自治区
      是否南疆四地州户籍 = 省==新疆 且 市 ∈ {和田地区, 喀什地区, 克州, 阿克苏地区}
      是否兵团户籍      = 地址里含「兵团」或「生产建设兵团」

    地址形如「新疆维吾尔自治区/石河子市/东城街道」。
    """
    parts = [item.strip() for item in hukou_address.split('/') if item.strip()]
    province = parts[0] if parts else ''
    city = parts[1] if len(parts) > 1 else ''
    whole = hukou_address

    is_xinjiang = '是' if province.startswith('新疆') else '否'
    south = '否'
    if is_xinjiang == '是' and any(key in city for key in ('和田', '喀什', '克孜勒苏', '阿克苏')):
        south = '是'
    is_bingtuan = '是' if ('兵团' in whole or '生产建设' in whole) else '否'

    return {
        'xinjiangHukou': is_xinjiang,
        'southXinjiang': south,
        'bingtuanHukou': is_bingtuan,
    }


# ---------------------------------------------------------------------------
# 错误报告
# ---------------------------------------------------------------------------

ERROR_FILL = PatternFill('solid', fgColor='FFFFC7CE')      # 标红单元格
ROW_WARN_FILL = PatternFill('solid', fgColor='FFFFF2CC')   # 标黄行

# 出错的格子用**红字**（需求：有问题的字段内容用红色字体显示）。
# 深红比纯红好读，也是 Excel 里表示「错误」的惯用色。
RED_FONT = Font(color='FFC00000')

HEADER_FILL = PatternFill('solid', fgColor='FFF2F2F2')
THIN = Side(style='thin', color='FFCCCCCC')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)


def build_error_report(
    original: bytes,
    errors: list[RowError],
) -> bytes:
    """
    在**老师上传的原文件**上标色，返回新的 xlsx。

    ## 为什么不重新生成一份

    用户的原话：「直接在上传的表格基础上修改是不是更好」。

    重新生成的问题：
      · 列顺序、列宽、字体都要自己对一遍，很容易和模板有偏差
      · 地址字段在模板里拆成「籍贯省/市/区」，前端按字段名取不到值（踩过）
      · 自动算的字段（性别/出生日期…）原表里本来就空，重新生成会显得像丢了数据
      · 行号对不上，老师说「第 10 行」时不知道指哪个

    **直接改原文件就全没这些问题** —— 老师改完直接当导入文件重新上传。

    ## 做什么

      1. 「学生数据」表：出错的**单元格标红字**，问题**整行标黄底**
      2. 在最前面插入「错误说明」sheet，逐条列出「第几行 / 哪个字段 / 什么错」
      3. 其它 sheet（填写说明、选项）**原样不动**，原有的值、格式也都不动

    老师改完「学生数据」直接上传即可 —— 多出来的「错误说明」sheet
    在读取时会被忽略（只读「学生数据」）。
    """
    source = load_workbook(io.BytesIO(original))
    if SHEET_NAME in source.sheetnames:
        ws = source[SHEET_NAME]
    else:
        ws = source.active

    # 表头 -> 列字母（从**原文件**读，不依赖外部传）
    header_letter: dict[str, str] = {}
    for index in range(1, ws.max_column + 1):
        raw = str(ws.cell(row=1, column=index).value or '')
        plain = raw.replace(' *', '').replace('（自动算）', '').strip()
        if plain:
            header_letter[plain] = get_column_letter(index)

    # 按行号分组
    by_row: dict[int, list[RowError]] = {}
    for item in errors:
        by_row.setdefault(item.row, []).append(item)

    # ---- 标色 ----
    for row_number, items in by_row.items():
        # 整行黄底
        for cell in ws[row_number]:
            cell.fill = ROW_WARN_FILL
        # 出错的格子：黄底 + 红字
        for item in items:
            letter = header_letter.get(item.field, '')
            if letter == '':
                continue
            cell = ws[f'{letter}{row_number}']
            cell.fill = ERROR_FILL
            cell.font = RED_FONT

    # ---- 「错误说明」sheet（插在最前面）----
    explain = source.create_sheet('错误说明', 0)
    explain.column_dimensions['A'].width = 10
    explain.column_dimensions['B'].width = 24
    explain.column_dimensions['C'].width = 64

    explain['A1'] = '导入失败明细'
    explain['A1'].font = Font(bold=True, size=14)
    explain.merge_cells('A1:C1')

    explain['A2'] = ('右边「学生数据」表里：**黄色背景**的是有问题的行，'
                     '**红色字体**的格子是具体填错的地方。')
    explain['A2'].font = Font(size=11, color='FF5B6961')
    explain.merge_cells('A2:C2')
    explain['A3'] = ('改完「学生数据」后，直接把这个文件重新上传即可。'
                     '本表和「填写说明」「选项」都不用管。')
    explain['A3'].font = Font(size=11, color='FF5B6961')
    explain.merge_cells('A3:C3')

    for index, title in enumerate(['行号', '字段', '原因'], start=1):
        cell = explain.cell(row=5, column=index, value=title)
        cell.fill = HEADER_FILL
        cell.font = Font(bold=True)
        cell.border = BORDER

    row = 5
    for item in errors:
        row += 1
        explain.cell(row=row, column=1, value=item.row).border = BORDER
        explain.cell(row=row, column=2, value=item.field).border = BORDER
        explain.cell(row=row, column=3, value=item.message).border = BORDER

    explain.freeze_panes = 'A6'

    buffer = io.BytesIO()
    source.save(buffer)
    return buffer.getvalue()


def match_major_code(major_name: str, nodes: dict[str, list[dict[str, Any]]]) -> str:
    """
    按专业名匹配专业代码（和前端 local-nodes.ts 的 matchMajorCode 一致）。

    字典里「专业」和「专业代码」是**两棵独立的树**：
        交通工程学院 → 汽车造型与改装技术     （专业树）
        中职 → 农林牧渔大类 → 农业类 → 610109 烟草栽培与加工   （代码树）

    没有直接的父子关联，只能靠名字比对：
      · 去掉代码前缀「610101 」和括号备注「（五年）」
      · 完全相等优先，其次互相包含

    匹配不到返回空串 —— **不报错**，因为有些专业确实没录代码。
    """
    target = major_name.strip()
    if target == '':
        return ''

    def strip_brackets(text: str) -> str:
        return re.sub(r'[（(][^）)]*[）)]', '', text).strip()

    def pure_name(node_name: str) -> str:
        """「610101 种子生产技术」→「种子生产技术」。"""
        return re.sub(r'^\d{6}[A-Z]*\s+', '', node_name).strip()

    codes = [node['name'] for node in nodes.get('majorCode', [])]
    if not codes:
        return ''

    normalized = strip_brackets(target)

    # 1) 完全相等
    for code in codes:
        if pure_name(code) == normalized:
            return code

    # 2) 互为包含（处理「计算机应用技术」vs「计算机应用技术（五年制）」这类）
    for code in codes:
        name = pure_name(code)
        if name and (name in normalized or normalized in name):
            return code

    return ''


def compute_fields(
    row: dict[str, str],
    nodes: dict[str, list[dict[str, Any]]],
) -> dict[str, str]:
    """
    算出 6 个「老师不填」的字段。

      gender / birthday          ← 身份证号
      xinjiangHukou / southXinjiang / bingtuanHukou  ← 户口本地址
      majorCode                  ← 专业名

    返回值直接合并进要入库的 payload。
    """
    field_map = load_field_map()
    by_key = {field_def['key']: label for label, field_def in field_map.items()}

    id_card = row.get(by_key.get('idCard', '身份证号'), '')
    hukou = '/'.join(filter(None, [
        row.get('户口本地址省', ''),
        row.get('户口本地址市', ''),
        row.get('户口本地址区', ''),
    ]))
    major = row.get(by_key.get('major', '专业'), '')

    computed: dict[str, str] = {}
    computed.update(parse_id_card(id_card))
    computed.update(parse_hukou_flags(hukou))
    computed['majorCode'] = match_major_code(major, nodes)
    return computed


def join_regions(row: dict[str, str]) -> dict[str, str]:
    """
    把拆开的省/市/区拼回数据库要的「省/市/区/详细」格式。

    数据库里 `idCardAddress` 存的是「新疆维吾尔自治区/石河子市/东城街道/1号」
    这种用斜杠分隔的字符串（和前端录入一致）。
    """
    out: dict[str, str] = {}
    for key, title, has_detail in REGION_FIELDS:
        parts = [
            row.get(f'{title}省', '').strip(),
            row.get(f'{title}市', '').strip(),
            row.get(f'{title}区', '').strip(),
        ]
        if has_detail:
            detail = row.get(f'{title}（详细）', '').strip()
            parts.append(detail)
        parts = [item for item in parts if item != '']
        if parts:
            out[key] = '/'.join(parts)
    return out


def build_payload(
    row: dict[str, str],
    nodes: dict[str, list[dict[str, Any]]],
) -> dict[str, Any]:
    """
    把一行的 {表头: 值} 转成入库用的 payload（camelCase 字段名）。
    """
    field_map = load_field_map()
    payload: dict[str, Any] = {}

    for label, field_def in field_map.items():
        key = field_def['key']
        if field_def['kind'] == 'region':
            continue   # 地区单独处理（要拼）
        value = row.get(label, '')
        if value != '':
            payload[key] = value

    # 地区拼回斜杠格式
    payload.update(join_regions(row))

    # 计算字段
    payload.update(compute_fields(row, nodes))

    # 入学分数转数字
    score = payload.get('enrollScore')
    if isinstance(score, str) and score.strip() != '':
        try:
            payload['enrollScore'] = float(score)
        except ValueError:
            payload.pop('enrollScore', None)

    return payload


def to_column_names(payload: dict[str, Any]) -> dict[str, Any]:
    """
    把 payload 的 camelCase 字段名转成数据库列名（snake_case）。

    `Student(**payload)` 用的是**列名**（student_no），
    而前端/模板用的都是 camelCase（studentNo）—— 不转就会报
    "'studentNo' is an invalid keyword argument for Student"（踩过）。
    """
    from .models_sql import Student

    columns = {col.name for col in Student.__table__.columns}
    out: dict[str, Any] = {}
    for key, value in payload.items():
        # camelCase -> snake_case；本来就是列名的原样保留
        snake = re.sub(r'([a-z0-9])([A-Z])', r'\1_\2', key).lower()
        if snake in columns:
            out[snake] = value
        elif key in columns:
            out[key] = value
    return out


def column_to_field(column: str) -> str:
    """
    数据库列名 -> 前端的 camelCase 字段名。

    `student_no` -> `studentNo`，`notice_no` -> `noticeNo`。

    为什么需要：`UNIQUE_FIELDS` 用的是列名，`build_payload` 出的是字段名，
    两边对不上就取不到值（踩过，查重整个失效）。
    """
    head, *rest = column.split("_")
    return head + "".join(word.capitalize() for word in rest)


def load_existing_unique(
    db: Any,
    unique_fields: list[tuple[str, str]],
    student_model: Any,
) -> dict[str, dict[str, str]]:
    """
    把库里**已有的**唯一值读进内存，返回 {列名: {值: "姓名（学号）"}}。

    **只扫一遍表** —— 原来是按字段循环查，10 个唯一字段就把全表扫 10 次。
    """
    from sqlalchemy import select

    students = db.scalars(select(student_model)).all()
    existing: dict[str, dict[str, str]] = {}
    for col, _label in unique_fields:
        bucket: dict[str, str] = {}
        for student in students:
            value = str(getattr(student, col) or '').strip()
            if value != '':
                bucket[value] = f'{student.name}（{student.student_no}）'
        existing[col] = bucket
    return existing


def check_unique(
    payload: dict[str, Any],
    unique_fields: list[tuple[str, str]],
    existing: dict[str, dict[str, str]],
    seen_in_batch: dict[str, dict[str, int]],
    row_number: int,
) -> list[tuple[str, str, str]]:
    """
    查唯一性，返回 [(字段中文名, '', 原因)]。

    `existing`    库里已存在的值
    `seen_in_batch` 本批内已经用过的值（同一份表里别填重复）

    **预览和导入都用这个函数** ——
    否则会出现「预览说 18 行能导、实际只进 8 行」的困惑。

    ## 注意 key 的格式

    `unique_fields` 里的列名是**数据库列名**（`student_no`），
    而 `payload` 是 `build_payload` 出来的 **camelCase**（`studentNo`）。
    直接 `payload.get('student_no')` 永远是 None ——
    结果就是查重整个失效（踩过：18 条合法数据全进，重复的也进）。
    这里统一转成 camelCase 再取。
    """
    errors: list[tuple[str, str, str]] = []
    for col, label in unique_fields:
        value = str(payload.get(column_to_field(col)) or '').strip()
        if value == '':
            continue
        if value in existing.get(col, {}):
            errors.append((label, '', f'「{value}」已被 {existing[col][value]} 使用'))
        elif value in seen_in_batch.get(col, {}):
            errors.append((label, '', f'「{value}」和第 {seen_in_batch[col][value]} 行重复'))
        else:
            seen_in_batch.setdefault(col, {})[value] = row_number
    return errors


def run_import(
    data: bytes,
    db: Any,
    nodes: dict[str, list[dict[str, Any]]],
    values: dict[str, list[str]],
) -> ImportResult:
    """
    执行导入：逐行校验 → 好的入库、坏的收集错误。

    `db` 是 SQLAlchemy Session。**每行单独提交**，
    这样某行失败不会把前面成功的也回滚。
    """
    from sqlalchemy import select

    # students.py 里的 UNIQUE_FIELDS 是 [(列名, 中文名), ...]
    from .api.students import UNIQUE_FIELDS
    from .models_sql import Student

    field_map = load_field_map()
    region_tree = load_region_tree()
    letters = header_letters(data)
    result = ImportResult()

    rows = read_rows(data)

    # 库里已有的唯一值（用于查重）
    #
    # **只查一次**：原来写在 for col 里面，10 个字段就把全表扫 10 遍。
    existing = load_existing_unique(db, UNIQUE_FIELDS, Student)

    # 本批内已用过的值（防同一份表里填重复）
    seen_in_batch: dict[str, dict[str, int]] = {}

    for row_number, row in rows:
        errors = validate_row(row, field_map, region_tree, nodes, values)

        payload = build_payload(row, nodes)

        # ---- 唯一性 ----
        #
        # **只有「这一行本身合法」时才让它的值占位**。
        #
        # 之前不管三七二十一，只要值非空就记进 seen_in_batch ——
        # 结果一条因为「缺姓名」而失败的行，它的学号仍然占着位置，
        # 后面真正完整、学号相同的那行反而被判「和第 X 行重复」，
        # 于是本该导入的行被一条废行挡住了（用户实测发现：18 条只进 8 条）。
        #
        # 现在：先看单行校验过没过；过了才查重并占位。
        if not errors:
            errors.extend(check_unique(
                payload, UNIQUE_FIELDS, existing, seen_in_batch, row_number))

        if errors:
            result.failed += 1
            # 原样存下这一行，前端生成「失败明细.xlsx」时要显示原值。
            #
            # **顺便把自动算出来的字段填上** —— 性别/出生日期/专业代码/
            # 三个户籍判断老师本来就不填，原表里是空的。
            # 失败明细要和模板 1:1 对齐（84 列），那 6 列全空会让人以为数据丢了。
            #
            # 注意 key 要转：`compute_fields` 返回 camelCase（gender），
            # 而 `row` 的键是中文标签（性别）。
            merged_row = dict(row)
            by_key = {field_def['key']: label for label, field_def in field_map.items()}
            for key, computed_value in compute_fields(row, nodes).items():
                label = by_key.get(key, key)
                if merged_row.get(label, '') == '' and computed_value != '':
                    merged_row[label] = computed_value
            result.failed_rows.append((row_number, merged_row))
            for label, _letter, message in errors:
                result.errors.append(RowError(
                    row=row_number,
                    field=label,
                    column_letter=letters.get(label, ''),
                    message=message,
                ))
            continue

        # ---- 入库 ----
        #
        # **用 savepoint 而不是每行 commit**。
        #
        # 原来每行 `db.commit()`：125 行就是 125 次网络往返 + fsync，
        # 实测慢到前端超时（一次 200+ 秒）。
        # 改成：每行套一个 savepoint（出错只回滚这一行），
        # 每 BATCH_SIZE 行 flush + commit 一次。
        try:
            with db.begin_nested():
                student = Student(**to_column_names(payload))
                db.add(student)
            db.flush()
            result.success += 1
            result.created_ids.append(str(student.id))

            # 立刻加进「已存在」，后续行能查到重
            for col, _label in UNIQUE_FIELDS:
                value = str(getattr(student, col) or '').strip()
                if value != '':
                    existing.setdefault(col, {})[value] = (
                        f'{student.name}（{student.student_no}）')

            if result.success % BATCH_SIZE == 0:
                db.commit()
        except Exception as exc:  # noqa: BLE001
            # savepoint 已经回滚了这一行，外层事务还能继续
            result.failed += 1
            result.errors.append(RowError(
                row=row_number, field='（整行）', column_letter='',
                message=f'入库失败：{exc}',
            ))

    db.commit()
    return result
