"""
验证：导出的 xlsx 列 == 模板列（84 列，1:1）。

用户需求：「批量导出的模板也是应该和导入的模板统一的」
         「和模板一模一样，顺序、字段啥的」
"""
import io
import json
import subprocess
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')

ROOT = Path(r'C:\Users\55185\Desktop\dsh_ui\shzgczyjsxy-tool')
NODE = r'C:\Users\55185\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'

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


def main() -> int:
    print('=' * 72)
    print('导出列 == 模板列')
    print('=' * 72)

    # ---- 模板列（后端给的真值）----
    sys.path.insert(0, str(ROOT / 'backend'))
    from app.import_template import load_fields, plan_columns  # noqa: E402

    template_cols = [col['label'] for col in plan_columns(load_fields())]
    print(f'\n[1] 模板')
    print(f'  {len(template_cols)} 列')

    # ---- 跑一次真实导出，取出 xlsx 的表头 ----
    print('\n[2] 跑一次导出')
    script = Path(ROOT / 'backend' / '_export_probe.mjs')
    script.write_text('''
import { writeFileSync } from 'node:fs'
import { buildXlsx } from '../src/local-export.ts'

const rows = [{
  id: '1', studentNo: 'T001', name: '张三',
  birthplace: '新疆维吾尔自治区/石河子市/东城街道',
  idCardAddress: '新疆维吾尔自治区/石河子市/东城街道/1号',
  hukouAddress: '新疆维吾尔自治区/石河子市/东城街道/2号',
  homeAddress: '新疆维吾尔自治区/石河子市/东城街道/3号',
  examProvince: '新疆维吾尔自治区/石河子市/东城街道',
}]
writeFileSync('C:/Users/55185/Desktop/_export_probe.zip', buildXlsx(rows))
console.log('ok')
''', encoding='utf-8')

    result = subprocess.run(
        [NODE, '--experimental-strip-types', str(script)],
        cwd=str(ROOT), capture_output=True, text=True, encoding='utf-8')
    script.unlink(missing_ok=True)
    if result.returncode != 0:
        bad('导出执行失败', result.stderr[:400])
        print('\n' + '=' * 72)
        return 1

    # ---- 解 zip 取 xlsx，读表头 ----
    import zipfile
    from openpyxl import load_workbook

    zip_path = Path(r'C:\Users\55185\Desktop\_export_probe.zip')
    if not zip_path.exists():
        bad('没生成导出文件')
        return 1

    # buildXlsx 直接返回**xlsx 本身**（它就是个 zip），不用再往里找
    content = zip_path.read_bytes()
    print(f'  xlsx：{len(content) // 1024} KB')
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        print(f'  内部条目：{len(names)} 个')

    wb = load_workbook(io.BytesIO(content))
    ws = wb['学生数据']
    export_cols = []
    for index in range(1, ws.max_column + 1):
        raw = str(ws.cell(row=1, column=index).value or '')
        plain = raw.replace(' *', '').replace('（自动算）', '').strip()
        if plain:
            export_cols.append(plain)

    print(f'\n[3] 对比')
    print(f'  模板 {len(template_cols)} 列，导出 {len(export_cols)} 列')

    if len(template_cols) != len(export_cols):
        bad(f'列数不一致')
        print('  模板有、导出没有：', set(template_cols) - set(export_cols))
        print('  导出有、模板没有：', set(export_cols) - set(template_cols))
    else:
        ok(f'列数一致（{len(export_cols)}）')

        mismatch = [
            (i + 1, want, got)
            for i, (want, got) in enumerate(zip(template_cols, export_cols))
            if want != got
        ]
        check(mismatch == [],
              '每一列的顺序都一致',
              '；'.join(f'第 {i} 位 期望 {w} 实际 {g}' for i, w, g in mismatch[:5]))

    # ---- 地址字段真的拆开了、有值 ----
    print('\n[4] 地址字段（抽查第 1 行数据）')
    row2 = {str(ws.cell(row=1, column=i).value): ws.cell(row=2, column=i).value
            for i in range(1, ws.max_column + 1)}
    for col in ('籍贯省', '籍贯市', '籍贯区',
                '身份证地址省', '身份证地址（详细）',
                '户口本地址市', '现居住家庭地址区'):
        value = row2.get(col)
        check(value not in (None, ''), f'{col} = {value!r}')

    zip_path.unlink(missing_ok=True)

    print('\n' + '=' * 72)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 72)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
