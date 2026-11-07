"""
验证：导出 = 84 列（和模板一致） + photos/ 文件夹。
"""
import io
import subprocess
import sys
import zipfile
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
    print('导出 = 模板列 + photos 文件夹')
    print('=' * 72)

    sys.path.insert(0, str(ROOT / 'backend'))
    from app.import_template import load_fields, plan_columns  # noqa: E402

    template_cols = [col['label'] for col in plan_columns(load_fields())]
    print(f'\n[1] 模板：{len(template_cols)} 列')

    # 造一条带照片的记录，导出时应该被装进 photos/
    print('\n[2] 跑一次 exportStudents')
    script = ROOT / 'backend' / '_probe2.mjs'
    script.write_text('''
import { writeFileSync } from 'node:fs'
import { exportStudents } from '../src/local-export.ts'

const rows = [{
  id: '1', studentNo: 'T001', name: '张三',
  birthplace: '新疆维吾尔自治区/石河子市/东城街道',
  idCardAddress: '新疆维吾尔自治区/石河子市/东城街道/1号',
  photo: 'photos/T001.jpg',
}]
const result = exportStudents(rows)
writeFileSync('C:/Users/55185/Desktop/_export2.zip', result.zip)
console.log(JSON.stringify({ students: result.students, photos: result.photos,
  missingPhotos: result.missingPhotos }))
''', encoding='utf-8')

    result = subprocess.run(
        [NODE, '--experimental-strip-types', str(script)],
        cwd=str(ROOT), capture_output=True, text=True, encoding='utf-8')
    script.unlink(missing_ok=True)
    if result.returncode != 0:
        bad('导出失败', result.stderr[:400])
        return 1
    print(f'  结果：{result.stdout.strip()}')

    zip_path = Path(r'C:\Users\55185\Desktop\_export2.zip')
    with zipfile.ZipFile(zip_path) as archive:
        names = archive.namelist()
        print(f'  zip 内容：{names}')
        xlsx_name = next((n for n in names if n.endswith('.xlsx')), None)
        check(xlsx_name == '学生数据.xlsx', f'xlsx 叫「学生数据.xlsx」（实际 {xlsx_name}）')
        # 照片文件不存在（本地没有 T001.jpg），应该记进 missingPhotos
        photos = [n for n in names if n.startswith('photos/')]
        print(f'  photos/ 里 {len(photos)} 个（本地没这张图，应该是 0）')

        content = archive.read(xlsx_name)

    zip_path.unlink(missing_ok=True)

    # 读表头
    print('\n[3] 对比列')
    from openpyxl import load_workbook
    wb = load_workbook(io.BytesIO(content))
    ws = wb['学生数据']
    export_cols = []
    for index in range(1, ws.max_column + 1):
        raw = str(ws.cell(row=1, column=index).value or '')
        plain = raw.replace(' *', '').replace('（自动算）', '').strip()
        if plain:
            export_cols.append(plain)

    check(len(export_cols) == len(template_cols),
          f'列数一致（{len(export_cols)} == {len(template_cols)}）')

    mismatch = [i + 1 for i, (a, b) in enumerate(zip(template_cols, export_cols)) if a != b]
    check(mismatch == [], '每一列顺序都一致', f'不一致的位置：{mismatch[:5]}')

    check('个人照片' not in export_cols, '不含「个人照片」列（和模板一致）')

    print('\n' + '=' * 72)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 72)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
