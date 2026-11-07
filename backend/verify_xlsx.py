"""用 openpyxl（真正的 Excel 解析器）验证生成的 xlsx 是否合法。"""
import io
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

import openpyxl

files = [
    Path(r'C:\Users\55185\Desktop\导出测试-全字段.xlsx'),
    Path(r'C:\Users\55185\Desktop\导出测试-5字段.xlsx'),
]

for path in files:
    print(f'\n=== {path.name} ===')
    if not path.exists():
        print('  文件不存在')
        continue

    wb = openpyxl.load_workbook(path)
    ws = wb.active
    print(f'  工作表: {ws.title}')
    print(f'  尺寸: {ws.max_row} 行 × {ws.max_column} 列')

    # 表头
    header = [c.value for c in ws[1]]
    print(f'  表头前 6 个: {header[:6]}')

    # 第 2 行（张三）
    row2 = [c.value for c in ws[2]]
    idx = {h: i for i, h in enumerate(header) if h}

    checks = []
    if '学号' in idx:
        value = row2[idx['学号']]
        checks.append(('学号前导 0 保留', value == '0123', repr(value)))
    if '身份证号' in idx:
        value = row2[idx['身份证号']]
        checks.append(('身份证 18 位完整', value == '650102200501011234', repr(value)))
    if '本人联系电话' in idx:
        value = row2[idx['本人联系电话']]
        checks.append(('电话是文本', isinstance(value, str) and value == '13800138001', repr(value)))
    if '入学分数' in idx:
        value = row2[idx['入学分数']]
        checks.append(('分数也存成文本', isinstance(value, str) and value == '85.5', repr(value)))

    # 第 3 行特殊字符
    if ws.max_row >= 3:
        row3 = [c.value for c in ws[3]]
        if '备注' in idx:
            note = row3[idx['备注']]
            checks.append(('特殊字符完好', note is not None and '"' in note and '<' in note, repr(note)))

    for name, passed, actual in checks:
        print(f'    {"OK  " if passed else "FAIL"} {name}: {actual}')

    # 检查单元格的数据类型（都是文本 = s）
    types = set()
    for row in ws.iter_rows(min_row=2, max_row=min(3, ws.max_row)):
        for cell in row:
            if cell.value is not None:
                types.add(cell.data_type)
    print(f'  数据单元格类型: {types}（s=字符串）')

    # 冻结窗格
    print(f'  冻结窗格: {ws.freeze_panes}')
    # 列宽
    widths = {k: round(v.width, 1) for k, v in list(ws.column_dimensions.items())[:3]}
    print(f'  前三列宽度: {widths}')

print('\n' + '=' * 60)
print('如果上面都显示 OK，说明 xlsx 能被 Excel 正常打开')
