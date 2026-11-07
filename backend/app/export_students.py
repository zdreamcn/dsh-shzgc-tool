"""
批量导出：学生数据 + 照片，打成一个 zip。

## 为什么放在后端

照片在**云端服务器磁盘**上（`/app/photos`）。以前 Host 在本地扮演「读本机 photos
目录」，结果一张都读不到（本机根本没有这些文件），zip 里只有 xlsx，没有照片。

放后端就简单了：照片就在身边，直接读、直接打包。

## 产物

    学生数据.zip
      ├─ 学生数据.xlsx      ← 列和导入模板**一模一样**（84 列）
      └─ photos/
           ├─ 650102200501011234.jpg
           └─ ...

xlsx 的列由 `import_template.plan_columns()` 生成 —— 和下载的模板共用同一套逻辑，
所以两边永远一致（用户需求：「批量导出的模板也应该和导入的模板统一」）。

## 字段可选

前端传 `fields`（逗号分隔的字段 key），只导这些。不传就全导。
**个人照片不在可选范围里** —— 模板 84 列里没有它，照片作为附件放在 photos/。
"""
from __future__ import annotations

import io
import zipfile
from pathlib import Path
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill, Side, Border
from openpyxl.utils import get_column_letter

from .config import get_settings
from .import_template import (
    AUTO_TAIL, COLUMN_ORDER, REGION_FIELDS, plan_columns, load_fields,
)

# 表头样式（和导入模板保持一致，导出的表看起来一样）
HEADER_FILL = PatternFill('solid', fgColor='FFE8F5E9')
HEADER_FONT = Font(bold=True, size=11, color='FF1F4E2C')
THIN = Side(style='thin', color='FFBFCEC7')
BORDER = Border(left=THIN, right=THIN, top=THIN, bottom=THIN)

# 地址字段：数据库里存一列「省/市/区/详细」，导出要拆开
REGION_KEYS = {item[0] for item in REGION_FIELDS}


def build_students_xlsx(
    students: list[Any],
    fields: list[str] | None = None,
) -> bytes:
    """
    把学生记录生成 xlsx（列和导入模板一致）。

    `fields` 是字段 key 列表；为空表示全导。
    """
    all_columns = plan_columns(load_fields())

    if fields:
        # 地址字段的 key 是 `xxx__province` 这种，要按「根字段」判断
        wanted_roots = set(fields)
        columns = [
            col for col in all_columns
            if _root_key(col['key']) in wanted_roots
        ]
    else:
        columns = all_columns

    wb = Workbook()
    ws = wb.active
    ws.title = '学生数据'

    for index, column in enumerate(columns, start=1):
        label = column['label']
        if column['computed']:
            label += '（自动算）'
        elif column['required']:
            label += ' *'
        cell = ws.cell(row=1, column=index, value=label)
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.border = BORDER
        cell.alignment = Alignment(horizontal='center', vertical='center', wrap_text=True)
        ws.column_dimensions[get_column_letter(index)].width = min(
            34, max(10, len(column['label']) * 2 + 4))

    ws.freeze_panes = 'A2'
    ws.row_dimensions[1].height = 28

    for row_index, student in enumerate(students, start=2):
        for col_index, column in enumerate(columns, start=1):
            value = _cell_value(student, column)
            cell = ws.cell(row=row_index, column=col_index, value=value)
            # 全部按文本存：身份证 18 位不会变科学计数，学号前导 0 不丢
            cell.number_format = '@'

    # 空表也把数据区的格式设好（老师可能直接在上面加行）
    buffer = io.BytesIO()
    wb.save(buffer)
    return buffer.getvalue()


def _root_key(key: str) -> str:
    """`birthplace__province` -> `birthplace`。"""
    if '__' in key:
        return key.split('__', 1)[0]
    return key


def _cell_value(student: Any, column: dict[str, Any]) -> str:
    """
    取一个格子要写的值。

    地址字段：数据库存 `新疆维吾尔自治区/石河子市/东城街道`，
    导出的 `省/市/区` 列各取一段。
    """
    key = column['key']
    part = column.get('region_part')

    if part is not None:
        root = column['region_root']
        raw = str(getattr(student, _snake(root), '') or '')
        pieces = [piece.strip() for piece in raw.split('/')]
        index = {'province': 0, 'city': 1, 'district': 2, 'detail': 3}.get(part, 0)
        return pieces[index] if index < len(pieces) else ''

    value = getattr(student, _snake(key), None)
    if value is None:
        return ''
    if isinstance(value, bool):
        return '是' if value else '否'
    if hasattr(value, 'isoformat'):
        text = value.isoformat()
        # 日期去掉时间部分（模板里是 2025-09-01 这种）
        return text[:10] if len(text) >= 10 else text
    return str(value)


def _snake(key: str) -> str:
    """camelCase -> snake_case（和数据库列名对上）。"""
    out = []
    for char in key:
        if char.isupper():
            out.append('_')
            out.append(char.lower())
        else:
            out.append(char)
    return ''.join(out)


def build_export_zip(
    students: list[Any],
    fields: list[str] | None = None,
) -> tuple[bytes, int, int]:
    """
    打包导出。

    @returns (zip 字节, 成功打包的照片数, 缺失的照片数)
    """
    entries: list[tuple[str, bytes]] = []
    entries.append(('学生数据.xlsx', build_students_xlsx(students, fields)))

    photo_root = Path(get_settings().photo_dir)
    photos = 0
    missing = 0
    seen: set[str] = set()

    for student in students:
        key = str(getattr(student, 'photo', '') or '').strip()
        if key == '':
            continue
        # 同一张照片被多条记录引用时只打一次
        if key in seen:
            continue
        seen.add(key)

        path = photo_root / key
        if not path.is_file():
            missing += 1
            continue
        try:
            entries.append((f'photos/{key}', path.read_bytes()))
            photos += 1
        except OSError:
            missing += 1

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        # xlsx 放最前，解压后一眼能看到
        for name, data in entries:
            archive.writestr(name, data)

    return buffer.getvalue(), photos, missing


def available_field_keys() -> list[str]:
    """可选的字段 key（模板的 71 个字段，不含照片）。"""
    return list(COLUMN_ORDER) + list(AUTO_TAIL)
