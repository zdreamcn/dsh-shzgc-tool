"""
存量照片迁移：把按学号命名的旧照片改成按**身份证号**命名（需求）。

## 什么时候需要跑

照片命名规则从「学号.png」改成「身份证号.png」。
之前上传的照片还是旧名字 —— 虽然**数据库里记的是实际文件名，照片照样能显示**，
但按身份证号在磁盘上找不到，导出/备份时不好对。

## 做什么

  1. 遍历所有有照片的学生
  2. 如果文件名 != 身份证号 + 扩展名 → 改成新名字
  3. 同步更新数据库的 student.photo

## 安全

  • `--dry-run` 只看不改（默认行为）
  • `--apply` 真的执行
  • 目标文件已存在时**不覆盖**，跳过并报告
  • 找不到文件的（数据库有路径但磁盘没有）单独列出

## 用法

    # 先看会改什么
    python scripts/migrate_photos.py

    # 确认无误再执行
    python scripts/migrate_photos.py --apply
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import select  # noqa: E402

from app.config import get_settings  # noqa: E402
from app.db import SessionLocal  # noqa: E402
from app.models_sql import Photo, Student  # noqa: E402


def main() -> int:
    apply = '--apply' in sys.argv

    db = SessionLocal()
    root = Path(get_settings().photo_dir)

    try:
        if not root.is_dir():
            print(f'照片目录不存在：{root}')
            return 1

        rows = db.scalars(
            select(Student).where(Student.photo != '')
        ).all()

        print(f'照片目录：{root}')
        print(f'有照片的学生：{len(rows)} 个')
        print(f'模式：{"真改（--apply）" if apply else "只看不改（加 --apply 才执行）"}')
        print('=' * 78)

        renamed = 0
        skipped_ok = 0
        conflicts: list[str] = []
        missing: list[str] = []
        no_idcard: list[str] = []

        for student in rows:
            current = student.photo
            old_path = root / current

            if not old_path.is_file():
                missing.append(f'{student.name}（{student.student_no}）→ {current}')
                continue

            if not student.id_card:
                no_idcard.append(f'{student.name}（{student.student_no}）→ {current}')
                continue

            new_key = f'{student.id_card}{old_path.suffix}'
            if new_key == current:
                skipped_ok += 1
                continue

            new_path = root / new_key
            if new_path.exists():
                conflicts.append(f'{current} → {new_key}（目标已存在，跳过）')
                continue

            print(f'  {current}  →  {new_key}')
            if apply:
                try:
                    old_path.replace(new_path)
                except OSError as exc:
                    conflicts.append(f'{current} → {new_key}（改名失败：{exc}）')
                    continue

                student.photo = new_key
                for photo in db.scalars(
                    select(Photo).where(Photo.student_id == student.id)
                ).all():
                    photo.object_key = new_key

            renamed += 1

        if apply and renamed > 0:
            db.commit()

        print('=' * 78)
        print(f'{"已改名" if apply else "待改名"}：{renamed}')
        print(f'已经是新命名：{skipped_ok}')

        if conflicts:
            print(f'\n跳过（目标冲突/改名失败）：{len(conflicts)}')
            for item in conflicts[:20]:
                print(f'  ! {item}')

        if missing:
            print(f'\n数据库有记录但磁盘没文件：{len(missing)}')
            for item in missing[:20]:
                print(f'  ? {item}')

        if no_idcard:
            print(f'\n学生没填身份证号，无法按规则命名：{len(no_idcard)}')
            for item in no_idcard[:20]:
                print(f'  ? {item}')

        if not apply and renamed > 0:
            print('\n以上只是预览。确认无误后加 --apply 执行：')
            print('  python scripts/migrate_photos.py --apply')

        return 0
    finally:
        db.close()


if __name__ == '__main__':
    raise SystemExit(main())
