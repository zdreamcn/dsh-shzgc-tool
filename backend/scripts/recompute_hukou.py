"""
重算存量学生的三项户籍判断（一次修数据用，可重复执行）。

## 为什么要这个脚本

户籍判定有两个历史 bug，已经修在代码里：

  ① 前端把「自治区直辖县级行政区划」的**完整名字**写死在常量里，
     这一层显示名改过（去掉上级前缀），于是兵团与南疆再也算不出来；
  ② 后端导入用的是另一套规则（地址里找「兵团」二字），
     户口本地址里根本没有这两个字，**导入的兵团市学生从来没判对过**。

代码修好之后，**已经入库的错误数据不会自己变**。这个脚本按户口本地址
把它们重新算一遍覆盖回去。

## 幂等

只改「算出来的值和库里不一样」的行，重复跑结果不变；
加 `--dry-run` 只打印不写库，可以先看看会改多少。

## 用法

    cd backend
    python scripts/recompute_hukou.py --dry-run     # 先看
    python scripts/recompute_hukou.py               # 真写

脚本要连数据库，所以必须和后端同一套环境变量（`app/config.py`）。
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.import_students import parse_hukou_flags  # noqa: E402
from app.models_sql import Student  # noqa: E402

# 数据库列 ← 判定结果里的键
COLUMNS = {
    'xinjiang_hukou': 'xinjiangHukou',
    'south_xinjiang': 'southXinjiang',
    'bingtuan_hukou': 'bingtuanHukou',
}

# 中文列名，打印时看得懂
LABELS = {
    'xinjiang_hukou': '是否新疆户籍',
    'south_xinjiang': '是否南疆四地州户籍',
    'bingtuan_hukou': '是否兵团户籍',
}


def main() -> int:
    parser = argparse.ArgumentParser(description='按户口本地址重算三项户籍判断')
    parser.add_argument('--dry-run', action='store_true', help='只打印要改什么，不写库')
    parser.add_argument('--limit', type=int, default=0, help='最多处理多少条（0 = 全部）')
    args = parser.parse_args()

    db = SessionLocal()
    changed_rows = 0
    changed_cells = 0
    # 每项判断改了多少条，最后汇总
    per_field = {key: 0 for key in COLUMNS}

    try:
        stmt = select(Student).order_by(Student.id)
        if args.limit > 0:
            stmt = stmt.limit(args.limit)
        students = db.execute(stmt).scalars().all()
        print(f'共 {len(students)} 名学生，开始比对…')

        for student in students:
            expected = parse_hukou_flags(student.hukou_address or '')
            diff = {
                column: expected[key]
                for column, key in COLUMNS.items()
                if (student.__getattribute__(column) or '') != expected[key]
            }
            if not diff:
                continue

            changed_rows += 1
            changed_cells += len(diff)
            for column in diff:
                per_field[column] += 1

            if args.dry_run:
                before = ' / '.join(f'{LABELS[c]}={student.__getattribute__(c) or "空"}' for c in diff)
                after = ' / '.join(f'{LABELS[c]}={diff[c]}' for c in diff)
                name = f'{student.name}({student.student_no})'
                print(f'  {name}: {before}  →  {after}')

            if not args.dry_run:
                for column, value in diff.items():
                    setattr(student, column, value)

        if not args.dry_run and changed_rows > 0:
            db.commit()

    finally:
        db.close()

    mode = '（dry-run，未写库）' if args.dry_run else '（已写库）'
    print()
    print(f'处理完成{mode}：{changed_rows} 名学生、{changed_cells} 个字段被修正')
    for column, count in per_field.items():
        print(f'  {LABELS[column]}: {count} 条')
    if changed_rows == 0:
        print('  数据已经是对的，无需修改。')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
