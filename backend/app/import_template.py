"""
导入模板生成器：Excel 带联动下拉、格式校验、输入提示。

## 需求（逐条落实）

  ① 联动下拉：学院→专业→班级、宿舍楼→宿舍号、专业→专业代码、校区
  ② 5 个计算字段（性别/出生日期/三个户籍判断）留空 + 标灰 + 锁定
  ③ 入学年月不做下拉，只校验格式 xxxx-xx
  ④ 5 个地址字段拆成 15 列（省/市/区三级联动）
  ⑤ 入团/入党时间用 Excel 日期控件
  ⑥ 学号/姓名/身份证/电话加格式校验

## 三个 sheet

  「学生数据」  82 列，老师填这里
  「填写说明」  每字段要求 + 示例
  「选项」      隐藏，存下拉数据 + 命名区域
"""
from __future__ import annotations

import io
import json
import re
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Protection, Side
from openpyxl.utils import get_column_letter
from openpyxl.workbook.defined_name import DefinedName
from openpyxl.worksheet.datavalidation import DataValidation
from openpyxl.worksheet.protection import SheetProtection

ROOT = Path(__file__).resolve().parent.parent
FIELD_SCHEMA = ROOT / 'data' / 'field-schema.json'
REGION_FILE = ROOT / 'data' / 'region-3.json'

DATA_ROWS = 500

HEADER_FILL = PatternFill('solid', fgColor='FFE8F5E9')
HEADER_FONT = Font(bold=True, size=11, color='FF1F4E2C')
REQUIRED_FONT = Font(bold=True, size=11, color='FFC0362C')
COMPUTED_FILL = PatternFill('solid', fgColor='FFF2F2F2')
COMPUTED_FONT = Font(size=10, color='FF999999', italic=True)
THIN = Side(style='thin', color='FFBFCEC7')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

# 由系统自动算的字段：模板里标灰 + 锁定，老师不用填。
#
#   gender / birthday          <- 身份证号
#   xinjiangHukou / southXinjiang / bingtuanHukou  <- 户口本地址
#   majorCode                  <- 专业名（字典里两棵树没有直接关联，
#                                 只能按名字匹配；匹配不到就留空，不报错）
COMPUTED_KEYS = {
    'gender', 'birthday', 'xinjiangHukou', 'southXinjiang', 'bingtuanHukou',
    'majorCode',
}

REGION_FIELDS: list[tuple[str, str, bool]] = [
    ('birthplace', '籍贯', False),
    ('examProvince', '高考报名省市区', False),
    ('idCardAddress', '身份证地址', True),
    ('hukouAddress', '户口本地址', True),
    ('homeAddress', '现居住家庭地址', True),
]

# ---------------------------------------------------------------------------
# 模板列顺序（需求方给的清单，**不是** field-schema.json 的顺序）
# ---------------------------------------------------------------------------
#
# 为什么单独维护一份：
#   前端的录入表单沿用的是历史顺序（联系电话、社媒号都排在后面），
#   而教务处要求的纸质/电子表顺序不一样（联系电话紧跟政治面貌）。
#   模板要按教务处的顺序来，所以这里显式写死。
#
# 格式：字段 key，按列出现的先后。
# 照片不在里面（照片走「批量导入个人照片」独立入口）。
#
# **下面 6 个是自动算的，统一挪到最后一组**（见 AUTO_TAIL），
# 在 COLUMN_ORDER 里先不写，生成时自动追加。
COLUMN_ORDER = [
    'studentNo',      # 学号
    'name',           # 姓名
    'formerName',     # 曾用名
    'idCard',         # 身份证号
    'nation',         # 民族
    'political',      # 政治面貌
    'phone',          # 本人联系电话
    'enrollMonth',    # 入学年月
    'enrollYear',     # 入学年级
    'currentGrade',   # 当前年级
    'college',        # 学院
    'major',          # 专业
    'className',      # 班级
    'campus',         # 校区
    'dormBuilding',   # 宿舍楼
    'dormRoom',       # 宿舍号
    'counselor',      # 辅导员姓名
    'headTeacher',    # 班主任姓名
    'classDuty',      # 班级职务
    'schoolLength',   # 学制
    'eduLevel',       # 学历层次
    'enrollStatus',   # 学籍状态
    'leagueAt',       # 入团时间
    'partyAt',        # 入党时间
    'wechat',         # 微信号
    'qq',             # QQ号
    'douyin',         # 抖音号
    'xiaohongshu',    # 小红书账号
    'examProvince',   # 高考报名省市区
    'sourceKind',     # 生源类型
    'admitKind',      # 高考录取方式
    'middleSchool',   # 中学校名
    'enrollScore',    # 入学分数
    'examNo',         # 考生号
    'noticeNo',       # 通知书编号
    'idCardAddress',  # 身份证地址
    'hukouAddress',   # 户口本地址
    'homeAddress',    # 现居住家庭地址
    'birthplace',     # 籍贯
    'hukouKind',      # 户口性质
    'policeStation',  # 户口所在地派出所名称
    'familyKind',     # 家庭类别
    'fatherName',     # 父亲姓名
    'fatherPhone',    # 父亲电话
    'fatherWork',     # 父亲工作单位
    'motherName',     # 母亲姓名
    'motherPhone',    # 母亲电话
    'motherWork',     # 母亲工作单位
    'guardianName',   # 监护人姓名
    'guardianPhone',  # 监护人电话
    'villageName',    # 村干部（社区）姓名
    'villagePhone',   # 村干部（社区）联系电话
    'bankCard',       # 本人社保卡/银行卡号
    'bankNo',         # 开户行行号
    'bankName',       # 开户行名称
    'tuitionFee',     # 学费缴纳情况
    'dormFee',        # 住宿费缴纳情况
    'bookFee',        # 书本费缴纳情况
    'disabled',       # 是否残疾学生
    'dibao',          # 是否低保学生
    'povertyMonitor', # 本人是否原建档立卡户
    'veteran',        # 是否退役士兵
    'difficultyLevel',# 困难生等级
    'grantLevel',     # 助学金等级
    'note',           # 备注
]

# 自动算的字段：模板里也有列，但**放在最后**、标灰、锁定。
# 老师不用填，导入时后端从身份证/专业名/户口本地址算出来。
AUTO_TAIL = [
    'gender',          # 性别      ← 身份证第 17 位
    'birthday',        # 出生日期   ← 身份证第 7~14 位
    'majorCode',       # 专业代码   ← 专业名匹配
    'xinjiangHukou',   # 是否新疆户籍      ← 户口本地址
    'southXinjiang',   # 是否南疆四地州户籍  ← 户口本地址
    'bingtuanHukou',   # 是否兵团户籍      ← 户口本地址
]

# 联动：子字段 → 父字段。
#
# **key 必须和 field-schema.json 里的一致** —— 班组的 key 是 className
# 不是 class，之前写成 'class' 导致班级这一列没有下拉（踩过）。
LINK_PARENT = {
    'major': 'college',
    'className': 'major',
    'dormRoom': 'dormBuilding',
    'majorCode': 'major',
}

SIMPLE_NODE = {
    'college': 'college',
    'campus': 'campus',
    'dormBuilding': 'dormBuilding',
}


# 命名区域名里需要被替换掉的字符。
#
# Excel 的 SUBSTITUTE 一次只能替换一个字符，所以要在公式里嵌套多层。
# 学院名里可能有「、」「（）」这类全角标点（实际就有两个：
# 「人工智能学院、经济管理学院」「水利学院（建筑工程学院）」），
# 只替换空格会导致命名区域对不上 → INDIRECT 返回 #REF! → 下拉空白。
#
# 这个列表必须和 safe_name() 的替换规则一致，否则两边算出不同的名字。
REPLACE_CHARS = [' ', '、', '（', '）', '(', ')', '&', '·', '-', '/', '，', ',', '.']


def substitute_formula(cell_ref: str) -> str:
    """
    生成把 cell_ref 里所有特殊字符替换成下划线的 Excel 公式。

    形如：
      SUBSTITUTE(SUBSTITUTE(SUBSTITUTE(," ","_"),"、","_"),"（","_")

    嵌套层数 = len(REPLACE_CHARS)，Excel 上限 64 层，这里 13 层没问题。
    """
    expr = cell_ref
    for ch in REPLACE_CHARS:
        expr = f'SUBSTITUTE({expr},"{ch}","_")'
    return expr


def safe_name(text: str) -> str:
    cleaned = re.sub(r'[^\w\u4e00-\u9fa5]', '_', text)
    if cleaned == '' or cleaned[0].isdigit():
        cleaned = '_' + cleaned
    return cleaned[:200]


def load_fields() -> list[dict[str, Any]]:
    return json.loads(FIELD_SCHEMA.read_text(encoding='utf-8'))


def load_regions() -> list[dict[str, Any]]:
    return json.loads(REGION_FILE.read_text(encoding='utf-8'))


def plan_columns(fields: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """
    把字段清单（含地址拆分）折算成最终的列清单。

    ## 顺序

    **按 COLUMN_ORDER 走**（教务处给的清单顺序），
    然后把 6 个自动算字段按 AUTO_TAIL 追加到最末尾。

    注意：不是 field-schema.json 的顺序。前端的录入表单沿用历史顺序，
    和纸质表不一样，以教务处的清单为准。

    ## 照片

    不在模板里 —— Excel 塞图片既不可靠也不好校验，
    照片走「批量导入个人照片」那个独立入口。
    """
    region_keys = {item[0] for item in REGION_FIELDS}
    by_key = {field['key']: field for field in fields}
    columns: list[dict[str, Any]] = []

    # COLUMN_ORDER 没写到的字段（以后 schema 新加的）也要出现在表里，
    # 否则老师填不了。按 schema 顺序补在自动算字段前面。
    ordered_keys = list(COLUMN_ORDER) + list(AUTO_TAIL)
    leftover = [
        field['key'] for field in fields
        if field['key'] not in ordered_keys and field['key'] != 'photo'
    ]
    sequence = list(COLUMN_ORDER) + leftover + list(AUTO_TAIL)

    for key in sequence:
        field = by_key.get(key)
        if field is None:
            # schema 里没有这个 key（清单写错了），跳过但留个记录
            continue
        label = field['label']
        required = bool(field.get('required'))

        if key in region_keys:
            title = next(item[1] for item in REGION_FIELDS if item[0] == key)
            need_detail = next(item[2] for item in REGION_FIELDS if item[0] == key)
            for part, suffix in [('province', '省'), ('city', '市'), ('district', '区')]:
                columns.append({
                    'key': f'{key}__{part}', 'label': f'{title}{suffix}',
                    'required': required, 'kind': 'region',
                    'computed': False, 'region_part': part,
                    'region_root': key, 'parent_key': None,
                    'options': None, 'dict_category': None, 'field': field,
                })
            if need_detail:
                columns.append({
                    'key': f'{key}__detail', 'label': f'{title}（详细）',
                    'required': False, 'kind': 'text',
                    'computed': False, 'region_part': 'detail',
                    'region_root': key, 'parent_key': None,
                    'options': None, 'dict_category': None, 'field': field,
                })
            continue

        columns.append({
            'key': key, 'label': label, 'required': required,
            'kind': field['kind'], 'computed': key in COMPUTED_KEYS,
            'region_part': None, 'region_root': None,
            'parent_key': LINK_PARENT.get(key),
            'options': field.get('options'),
            'dict_category': field.get('dictCategory'),
            'field': field,
        })

    return columns


def dv_list(formula: str, title: str, prompt: str, error: str) -> DataValidation:
    return DataValidation(
        type='list', formula1=formula, allow_blank=True,
        showDropDown=False, showInputMessage=True, showErrorMessage=True,
        errorStyle='stop',
        promptTitle=title[:32], prompt=prompt[:255],
        errorTitle=f'{title}不正确'[:32], error=error[:255],
    )


def dv_custom(formula: str, title: str, prompt: str, error: str) -> DataValidation:
    """
    公式校验：**填错就不许进**（errorStyle='stop'）。

    需求：规则验证要真的拦住，不能只弹个「要继续吗」让老师点掉。

    allowBlank=True：留空不拦 —— 选填字段本来就允许空，
    必填项的空值由后端导入时校验，Excel 里不重复挡。
    """
    return DataValidation(
        type='custom', formula1=formula, allow_blank=True,
        showInputMessage=True, showErrorMessage=True,
        errorStyle='stop',
        promptTitle=title[:32], prompt=prompt[:255],
        errorTitle=f'{title}格式不对'[:32], error=error[:255],
    )



def dv_info(title: str, prompt: str) -> DataValidation:
    return DataValidation(
        allow_blank=True, showInputMessage=True,
        promptTitle=title[:32], prompt=prompt[:255],
    )


def build_template(
    nodes: dict[str, list[dict[str, Any]]],
    values: dict[str, list[str]],
) -> bytes:
    """生成模板并返回 xlsx 字节。"""
    fields = load_fields()
    regions = load_regions()
    columns = plan_columns(fields)

    wb = Workbook()

    # ---- Sheet1 表头 ----
    ws = wb.active
    ws.title = '学生数据'

    for index, column in enumerate(columns, start=1):
        cell = ws.cell(row=1, column=index)
        label = column['label']
        if column['computed']:
            label += '（自动算）'
        elif column['required']:
            label += ' *'
        cell.value = label
        cell.fill = COMPUTED_FILL if column['computed'] else HEADER_FILL
        if column['computed']:
            cell.font = COMPUTED_FONT
        elif column['required']:
            cell.font = REQUIRED_FONT
        else:
            cell.font = HEADER_FONT
        cell.border = BORDER
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        ws.column_dimensions[get_column_letter(index)].width = min(
            34, max(10, len(label) * 2 + 4))

    ws.freeze_panes = 'A2'
    ws.row_dimensions[1].height = 28

    # ---- Sheet3 选项（隐藏）----
    opt = wb.create_sheet('选项')
    opt.sheet_state = 'hidden'
    cursor = [1]

    def write_column(title: str, items: list[str]) -> str:
        letter = get_column_letter(cursor[0])
        opt.cell(row=1, column=cursor[0], value=title)
        for row_index, item in enumerate(items, start=2):
            opt.cell(row=row_index, column=cursor[0], value=item)
        ref = f"选项!${letter}$2:${letter}${max(2, 1 + len(items))}"
        cursor[0] += 1
        return ref

    def define(name: str, ref: str) -> None:
        quoted = ref.replace('选项!', "'选项'!")
        wb.defined_names[name] = DefinedName(name, attr_text=quoted)

    # 固定选项
    fixed_refs: dict[str, str] = {}
    for field in fields:
        if field['kind'] == 'select' and field.get('options'):
            ref = write_column(field['label'], list(field['options']))
            fixed_refs[field['key']] = ref
            define(safe_name(f'固定_{field["key"]}'), ref)

    # 扁平字典
    dict_refs: dict[str, str] = {}
    for category, items in values.items():
        if items:
            ref = write_column(category, list(items))
            dict_refs[category] = ref
            define(safe_name(f'字典_{category}'), ref)

    # 层级节点
    by_id = {node['id']: node for items in nodes.values() for node in items}

    def parent_name(node: dict[str, Any]) -> str:
        parent = by_id.get(node.get('parentId') or '')
        return parent['name'] if parent else ''

    node_refs: dict[str, str] = {}
    for key, kind in SIMPLE_NODE.items():
        items = [node['name'] for node in nodes.get(kind, [])]
        if items:
            ref = write_column(kind, items)
            node_refs[key] = ref
            define(safe_name(f'列表_{kind}'), ref)

    # 联动：每个父节点一列存子节点，命名区域用**字段名**（不是字典 kind）。
    #
    # 字典里班级的 kind 是 'class'，而字段名是 'className'。
    # 如果直接用 kind 去 nodes.get()，班级这一组一个都取不到，
    # 结果「班级」下拉永远空白（踩过）。
    LINK_KIND = {
        'major': 'major',
        'className': 'class',      # 字典 kind 是 class
        'dormRoom': 'dormRoom',
        'majorCode': 'majorCode',
    }
    for field_key, kind in LINK_KIND.items():
        grouped: dict[str, list[str]] = {}
        for node in nodes.get(kind, []):
            grouped.setdefault(parent_name(node), []).append(node['name'])
        for parent, items in grouped.items():
            if not items:
                continue
            # 选项 sheet 的列标题用 kind，命名区域用 field_key
            ref = write_column(f'{kind}@{parent}', items)
            define(safe_name(f'联动_{field_key}_{parent}'), ref)

    # 地区
    provinces = [item['name'] for item in regions]
    define(safe_name('地区_省'), write_column('省', provinces))

    for province in regions:
        pname = province['name']
        cities = [c['name'] for c in (province.get('children') or [])]
        if cities:
            define(safe_name(f'地区_市_{pname}'), write_column(f'市@{pname}', cities))
        for city in (province.get('children') or []):
            cname = city['name']
            districts = [d['name'] for d in (city.get('children') or [])]
            if districts:
                define(safe_name(f'地区_区_{pname}_{cname}'),
                       write_column(f'区@{pname}/{cname}', districts))

    # ---- 数据验证 ----
    col_letter: dict[str, str] = {
        column['key']: get_column_letter(index)
        for index, column in enumerate(columns, start=1)
    }

    for column in columns:
        key = column['key']
        letter = col_letter[key]
        label = column['label']
        target = f'{letter}2:{letter}{DATA_ROWS + 1}'

        if column['computed']:
            dv = dv_info(label, '这一列不用填 —— 保存后系统会根据身份证号/户口本地址自动算。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if key in fixed_refs:
            dv = dv_list(f'={fixed_refs[key]}', label,
                         f'从下拉列表选择{label}。\n不能手动输入。',
                         f'只能从下拉列表里选{label}。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if column['dict_category'] and column['dict_category'] in dict_refs:
            dv = dv_list(f'={dict_refs[column["dict_category"]]}', label,
                         f'从下拉列表选择{label}。\n不能手动输入。',
                         f'只能从下拉列表里选{label}。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if key in node_refs:
            dv = dv_list(f'={node_refs[key]}', label,
                         f'从下拉列表选择{label}。\n不能手动输入。',
                         f'只能从下拉列表里选{label}。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        parent = column['parent_key']
        if parent is not None and parent in col_letter:
            parent_letter = col_letter[parent]
            parent_label = next(
                (c['label'] for c in columns if c['key'] == parent), parent)
            dv = dv_list(
                f'=INDIRECT("联动_{key}_"&{substitute_formula(f"${parent_letter}2")})',
                label,
                f'必须先选「{parent_label}」，这里才会出现可选项。\n不能手动输入。',
                f'请先在「{parent_label}」那一列选好，再来选{label}。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        part = column['region_part']
        if part == 'province':
            dv = dv_list('=地区_省', label,
                         '从下拉列表选择省份。\n选了省，「市」才有选项。',
                         '只能从下拉列表里选省。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if part == 'city':
            root = column['region_root']
            pl = col_letter[f'{root}__province']
            dv = dv_list(
                f'=INDIRECT("地区_市_"&{substitute_formula(f"${pl}2")})', label,
                '必须先选「省」，这里才会出现可选项。',
                '请先在同一行的「省」那一列选好。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if part == 'district':
            root = column['region_root']
            pl = col_letter[f'{root}__province']
            cl = col_letter[f'{root}__city']
            dv = dv_list(
                '=INDIRECT("地区_区_"'
                f'&{substitute_formula(f"${pl}2")}&"_"&{substitute_formula(f"${cl}2")})',
                label,
                '必须先选「省」和「市」，这里才会出现可选项。',
                '请先在同一行选好「省」和「市」。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if part == 'detail':
            dv = dv_info(label, '街道/村/门牌号等详细地址。\n例：东城街道1号')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        if key in ('leagueAt', 'partyAt'):
            # 需求：**所有字段都是文本格式**，所以这里不用日期控件
            # （日期控件要求单元格是日期格式，和文本格式冲突）。
            # 改成公式校验：拦「2025-09-01」这种形状，填错弹提示但允许继续填。
            cell_ref = f'${letter}2'
            formula = (
                f'=OR({cell_ref}="",AND(LEN({cell_ref})=10,'
                f'MID({cell_ref},5,1)="-",MID({cell_ref},8,1)="-",'
                f'ISNUMBER(--LEFT({cell_ref},4)),'
                f'ISNUMBER(--MID({cell_ref},6,2)),'
                f'ISNUMBER(--RIGHT({cell_ref},2))))'
            )
            dv = dv_custom(
                formula, label,
                '按 2025-09-01 的格式手填（年-月-日）。',
                '日期格式应该是 2025-09-01 这样。')
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        formula = format_formula(key, letter)
        if formula is not None:
            dv = dv_custom(formula, label, format_hint(key, label),
                           format_error(key, label))
            ws.add_data_validation(dv)
            dv.add(target)
            continue

        hint = build_hint(column['field'])
        if hint:
            dv = dv_info(label, hint)
            ws.add_data_validation(dv)
            dv.add(target)

    # ---- 锁定：表头 + 计算列；同时**整格设成文本格式** ----
    #
    # 需求：所有单元格都是文本。
    #
    # number_format='@' 是 Excel 的「文本」格式。设了它之后：
    #   · 学号 0123 的前导 0 不会被吃掉
    #   · 身份证 18 位不会变成 6.50102E+17
    #   · 电话不会变成数字
    # 老师填写时就按文本存，不用事后改格式。
    #
    # **所有列都是文本**（需求）—— 包括日期列。
    # 日期控件（type='date'）要求单元格是日期格式，和文本格式冲突，
    # 所以日期改成「公式校验格式」，不用日历（老师手填 2025-09-01）。
    computed_cols = {
        index for index, column in enumerate(columns, start=1) if column['computed']
    }
    for row in ws.iter_rows(min_row=1, max_row=DATA_ROWS + 1):
        for cell in row:
            cell.number_format = '@'
            if cell.row == 1:
                cell.protection = Protection(locked=True)
            elif cell.column in computed_cols:
                cell.protection = Protection(locked=True)
                cell.fill = COMPUTED_FILL
            else:
                cell.protection = Protection(locked=False)

    ws.protection = SheetProtection(
        sheet=True, insertRows=False, deleteRows=False,
        formatCells=False, selectLockedCells=False, selectUnlockedCells=False,
    )

    # ---- Sheet2 填写说明 ----
    info = wb.create_sheet('填写说明', 1)
    for letter, width in [('A', 24), ('B', 10), ('C', 50), ('D', 26)]:
        info.column_dimensions[letter].width = width

    info['A1'] = '填写说明'
    info['A1'].font = Font(bold=True, size=14)
    info.merge_cells('A1:D1')

    info['A2'] = ('① 只在「学生数据」表里填，一行一个学生；② 带 * 的必须填；'
                  '③ 有下拉箭头的地方只能选，不能手打；④ 灰色「（自动算）」的列不用填。')
    info['A2'].font = Font(size=11, color='FF5B6961')
    info.merge_cells('A2:D2')

    for index, title in enumerate(['字段', '是否必填', '填写要求', '示例'], start=1):
        cell = info.cell(row=4, column=index, value=title)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.border = BORDER

    row = 4
    for column in columns:
        row += 1
        required_text = ('自动算' if column['computed']
                         else ('必填' if column['required'] else '选填'))
        info.cell(row=row, column=1, value=column['label']).border = BORDER
        info.cell(row=row, column=2, value=required_text).border = BORDER
        info.cell(row=row, column=3, value=describe_column(column)).border = BORDER
        info.cell(row=row, column=4, value=sample_for(column)).border = BORDER

    info.freeze_panes = 'A5'

    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def format_formula(key: str, letter: str) -> str | None:
    cell = f'${letter}2'
    if key == 'idCard':
        return (f'=OR({cell}="",AND(LEN({cell})=18,ISNUMBER(--LEFT({cell},17)),'
                f'OR(ISNUMBER(--RIGHT({cell},1)),UPPER(RIGHT({cell},1))="X")))')
    if key == 'phone':
        return f'=OR({cell}="",AND(LEN({cell})=11,LEFT({cell},1)="1",ISNUMBER(--{cell})))'
    if key in ('fatherPhone', 'motherPhone', 'guardianPhone', 'villagePhone'):
        return f'=OR({cell}="",AND(LEN({cell})=11,ISNUMBER(--{cell})))'
    if key == 'bankCard':
        return (f'=OR({cell}="",AND(LEN({cell})>=16,LEN({cell})<=19,'
                f'ISNUMBER(--{cell})))')
    if key == 'studentNo':
        # Excel 公式没有正则，没法校验「只能字母数字」。
        # 这里只拦最明显的问题（空、太长），
        # **真正的格式校验放在后端导入时做**。
        return f'=OR({cell}="",AND(LEN({cell})>=1,LEN({cell})<=32))'
    if key == 'enrollMonth':
        return (f'=OR({cell}="",AND(LEN({cell})=7,MID({cell},5,1)="-",'
                f'ISNUMBER(--LEFT({cell},4)),ISNUMBER(--RIGHT({cell},2))))')
    if key == 'enrollScore':
        return f'=OR({cell}="",AND(ISNUMBER(--{cell}),--{cell}>=0,--{cell}<=1000))'
    if key in ('name', 'formerName', 'counselor', 'headTeacher',
               'fatherName', 'motherName', 'guardianName', 'villageName'):
        # 姓名类：至少 2 个字（汉字宽度算，LEN 对中文也是 1 个字符）
        return f'=OR({cell}="",LEN({cell})>=2)'
    if key == 'bankNo':
        return f'=OR({cell}="",AND(LEN({cell})=12,ISNUMBER(--{cell})))'
    return None


def format_hint(key: str, label: str) -> str:
    hints = {
        'idCard': '18 位身份证号，最后一位可以是字母 X。\n例：650102200501011234',
        'phone': '11 位手机号，1 开头。\n例：13800138001',
        'fatherPhone': '11 位手机号。留空表示没填。',
        'motherPhone': '11 位手机号。留空表示没填。',
        'guardianPhone': '11 位手机号。留空表示没填。',
        'villagePhone': '11 位手机号。留空表示没填。',
        'bankCard': '16~19 位纯数字。',
        'studentNo': '字母或数字。\n例：2025001',
        'enrollMonth': '必须是 xxxx-xx 格式。\n例：2025-09',
        'enrollScore': '数字，0~1000 之间。\n例：485.5',
        'name': '至少 2 个汉字，可以有「·」。',
        'bankNo': '12 位纯数字。',
    }
    return hints.get(key, f'按实际填写{label}。')


def format_error(key: str, label: str) -> str:
    errors = {
        'idCard': '身份证号应该是 18 位（最后一位可以是 X）。',
        'phone': '手机号应该是 11 位、以 1 开头。',
        'fatherPhone': '手机号应该是 11 位。',
        'motherPhone': '手机号应该是 11 位。',
        'guardianPhone': '手机号应该是 11 位。',
        'villagePhone': '手机号应该是 11 位。',
        'bankCard': '银行卡号应该是 16~19 位数字。',
        'studentNo': '学号不能为空。',
        'enrollMonth': '请填成 2025-09 这样的年月格式。',
        'enrollScore': '分数应该是 0~1000 之间的数字。',
        'name': '姓名至少 2 个字。',
        'bankNo': '开户行行号应该是 12 位数字。',
    }
    return errors.get(key, f'{label}格式可能不对。')


def build_hint(field: dict[str, Any]) -> str | None:
    kind = field['kind']
    if kind == 'textarea':
        return '随便填，最长 2000 字。'
    if kind == 'text':
        return f'按实际填写{field["label"]}。'
    return None


def describe_column(column: dict[str, Any]) -> str:
    if column['computed']:
        return '不用填 —— 保存后系统自动计算'
    key = column['key']
    part = column['region_part']
    if part == 'province':
        return '从下拉列表选择省份'
    if part == 'city':
        return '选完省后从下拉列表选择市'
    if part == 'district':
        return '选完省、市后从下拉列表选择区县'
    if part == 'detail':
        return '街道/村/门牌号等，手填'
    if key in ('college', 'campus', 'dormBuilding'):
        return '从下拉列表选择，不能手打'
    if key == 'major':
        return '先选学院，再从下拉列表选专业'
    if key == 'class':
        return '先选专业，再从下拉列表选班级'
    if key == 'dormRoom':
        return '先选宿舍楼，再从下拉列表选房间'
    if key == 'majorCode':
        return '先选专业，再从下拉列表选代码'
    if column['options']:
        return '从下拉列表选择，不能手打'
    if column['dict_category']:
        return '从下拉列表选择，不能手打'
    return format_hint(key, column['label']).replace('\n', ' ')


def sample_for(column: dict[str, Any]) -> str:
    if column['computed']:
        return '（自动）'
    key = column['key']
    part = column['region_part']
    if part == 'province':
        return '新疆维吾尔自治区'
    if part == 'city':
        return '石河子市'
    if part == 'district':
        return '东城街道'
    if part == 'detail':
        return '1 号'
    samples = {
        'studentNo': '2025001', 'name': '张三', 'formerName': '张三丰',
        'idCard': '650102200501011234', 'nation': '汉族',
        'political': '共青团员', 'phone': '13800138001',
        'enrollMonth': '2025-09', 'enrollYear': '2025级', 'currentGrade': '2025级',
        'college': '交通工程学院', 'major': '汽车造型与改装技术',
        'majorCode': '500210 汽车造型与改装技术', 'class': '汽车改装高23班',
        'className': '汽车改装高23班', 'campus': '本校区',
        'dormBuilding': '1号公寓', 'dormRoom': '101室',
        'counselor': '李老师', 'headTeacher': '王老师',
        'schoolLength': '3年', 'eduLevel': '高职专科', 'enrollStatus': '在校',
        'leagueAt': '2020-05-04', 'partyAt': '2024-06-30',
        'sourceKind': '普通高中生', 'admitKind': '基于高考直接招生',
        'middleSchool': '乌鲁木齐第一中学', 'enrollScore': '485.5',
        'examNo': '24650001123456', 'noticeNo': 'T2025001',
        'hukouKind': '城镇', 'policeStation': '东城派出所',
        'familyKind': '正常家庭', 'fatherName': '张大明',
        'fatherPhone': '13900139001', 'fatherWork': '石河子市某公司',
        'motherName': '李小华', 'motherPhone': '13900139002',
        'motherWork': '石河子市某学校', 'guardianName': '张大明',
        'guardianPhone': '13900139001', 'villageName': '张大明',
        'villagePhone': '13900139001', 'wechat': 'zhangsan_2025',
        'qq': '55185294', 'douyin': 'zhangsan2025',
        'xiaohongshu': 'zhangsan2025', 'bankCard': '6222021234567890123',
        'bankNo': '123456789012', 'bankName': '中国工商银行石河子分行',
        'tuitionFee': '已缴清', 'dormFee': '已缴清', 'bookFee': '已缴清',
        'difficultyLevel': '不困难', 'grantLevel': '一等助学金',
        'classDuty': '班长', 'note': '班级干部',
    }
    if column['options']:
        return str(column['options'][0])
    return samples.get(key, '')
