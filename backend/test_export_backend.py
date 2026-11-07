"""
验证后端导出：84 列 + photos/ 文件夹。
"""
import io
import sys
import zipfile
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select

from app.db import SessionLocal
from app.export_students import build_export_zip
from app.import_template import load_fields, plan_columns
from app.models_sql import Student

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
    print('后端导出：84 列 + photos/')
    print('=' * 72)

    template_cols = [col['label'] for col in plan_columns(load_fields())]
    print(f'\n[1] 模板：{len(template_cols)} 列')

    db = SessionLocal()
    try:
        students = list(db.scalars(select(Student).limit(5)).all())
        if not students:
            print('  库里没有学生，跳过')
            return 0
        print(f'  取 {len(students)} 个学生')

        print('\n[2] 生成 zip')
        data, photos, missing = build_export_zip(students)
        print(f'  zip {len(data) // 1024} KB，照片 {photos} 张，缺 {missing} 张')
        check(len(data) > 1000, 'zip 有内容')

        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            print(f'  内容：{names[:8]}{"..." if len(names) > 8 else ""}')

            check('学生数据.xlsx' in names, '有「学生数据.xlsx」')

            photo_entries = [n for n in names if n.startswith('photos/')]
            print(f'  photos/：{len(photo_entries)} 个')
            if photos > 0:
                check(len(photo_entries) == photos,
                      f'photos/ 里的文件数 == 成功打包数（{photos}）')
            else:
                print('  （这些学生都没有照片）')

            # 有照片的学生，photos/ 应该有东西
            with_photo = [s for s in students if s.photo]
            if with_photo:
                check(len(photo_entries) > 0,
                      f'{len(with_photo)} 个学生有照片记录，photos/ 应该有文件')

            content = archive.read('学生数据.xlsx')

        print('\n[3] xlsx 列对比')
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

        mismatch = [i + 1 for i, (a, b) in enumerate(zip(template_cols, export_cols))
                    if a != b]
        check(mismatch == [], '列顺序一致', f'不一致：{mismatch[:5]}')

        print(f'\n  前 8 列：{export_cols[:8]}')
        print(f'  最后 6 列：{export_cols[-6:]}')

        # 数据行数
        check(ws.max_row == len(students) + 1,
              f'数据行数 = 学生数 + 表头（{ws.max_row} == {len(students) + 1}）')

        # 抽查第一个学生的地址拆开了
        if len(students) > 0 and export_cols:
            first_row = {
                str(ws.cell(row=1, column=i).value).replace(' *', '').replace('（自动算）', '').strip():
                ws.cell(row=2, column=i).value
                for i in range(1, ws.max_column + 1)
            }
            print('\n[4] 抽查第 1 行')
            for col in ('学号', '姓名', '籍贯省', '籍贯市'):
                print(f'  {col} = {first_row.get(col)!r}')
    finally:
        db.close()

    print('\n' + '=' * 72)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 72)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
