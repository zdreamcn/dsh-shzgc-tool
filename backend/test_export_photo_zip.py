"""造一个带照片和地址的学生，验证 photos/ 打包。"""
import io
import shutil
import sys
import uuid
import zipfile
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select

from app.config import get_settings
from app.db import SessionLocal
from app.export_students import build_export_zip
from app.models_sql import Student

PASS = 0
FAIL = 0

PNG = bytes.fromhex(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4'
    '890000000a49444154789c6360000002000100ffff03000006000557bfabd400'
    '00000049454e44ae426082')


def check(cond: bool, msg: str, detail: str = '') -> bool:
    global PASS, FAIL
    if cond:
        PASS += 1
        print(f'  [OK] {msg}')
    else:
        FAIL += 1
        print(f'  [FAIL] {msg}')
        if detail:
            print(f'         {detail}')
    return cond


def main() -> int:
    print('=' * 72)
    print('照片打包验证')
    print('=' * 72)

    photo_root = Path(get_settings().photo_dir)
    photo_root.mkdir(parents=True, exist_ok=True)

    tag = uuid.uuid4().hex[:6].upper()
    photo_key = f'TEST{tag}.png'
    (photo_root / photo_key).write_bytes(PNG)

    db = SessionLocal()
    try:
        # 造一个学生：带照片 + 完整地址
        student = Student(
            student_no=f'Z{tag}',
            name='照片测试',
            id_card=f'65010220050101{int(tag, 16) % 10000:04d}',
            nation='汉族',
            phone=f'138{int(tag, 16) % 100000000:08d}',
            college='交通工程学院', major='汽车造型与改装技术',
            class_name='汽车改装高23班', campus='本校区',
            dorm_building='1号公寓', dorm_room='101室',
            counselor='张老师', head_teacher='李老师',
            school_length='3年', edu_level='高职专科', enroll_status='在校',
            enroll_month='2025-09', enroll_year='2025级', current_grade='2025级',
            photo=photo_key,
            birthplace='新疆维吾尔自治区/石河子市/东城街道',
            id_card_address='新疆维吾尔自治区/石河子市/东城街道/1号',
        )
        db.add(student)
        db.commit()

        print(f'\n[1] 造了 1 个学生（照片 {photo_key}）')

        data, photos, missing = build_export_zip([student])
        print(f'  zip {len(data) // 1024} KB，照片 {photos} 张，缺 {missing} 张')

        check(photos == 1, f'打包了 1 张照片（实际 {photos}）')
        check(missing == 0, f'没有缺失（实际 {missing}）')

        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            names = archive.namelist()
            print(f'  内容：{names}')
            check(f'photos/{photo_key}' in names,
                  f'photos/{photo_key} 在 zip 里')

            photo_bytes = archive.read(f'photos/{photo_key}')
            check(photo_bytes == PNG, '照片内容和原文件一致')

        print('\n[2] 地址拆分')
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            content = archive.read('学生数据.xlsx')

        from openpyxl import load_workbook
        wb = load_workbook(io.BytesIO(content))
        ws = wb['学生数据']
        row = {
            str(ws.cell(row=1, column=i).value or '').replace(' *', '').replace('（自动算）', '').strip():
            ws.cell(row=2, column=i).value
            for i in range(1, ws.max_column + 1)
        }
        for col, expect in [('籍贯省', '新疆维吾尔自治区'),
                            ('籍贯市', '石河子市'),
                            ('籍贯区', '东城街道'),
                            ('身份证地址（详细）', '1号')]:
            check(row.get(col) == expect, f'{col} = {row.get(col)!r}（期望 {expect!r}）')

        # 清理
        db.delete(student)
        db.commit()
    finally:
        db.close()
        (photo_root / photo_key).unlink(missing_ok=True)
        print('\n  （已清理测试数据）')

    print('\n' + '=' * 72)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 72)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
