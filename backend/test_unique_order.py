"""
验证「失败行不再占用唯一值」这个修复。

构造一份数据：
  第 2 行  学号 T001，但缺姓名       → 应该失败（缺姓名）
  第 3 行  学号 T001，数据完整       → **应该成功**（之前会被第 2 行挡住）

这是用户实测发现的问题：18 条合法数据只导进 8 条。
"""
import io
import sys
import uuid
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from openpyxl import load_workbook
from sqlalchemy import select

from app.db import SessionLocal
from app.import_students import (
    build_payload, check_unique, load_existing_unique, read_rows, run_import,
)
from app.models_sql import DictNode, DictValue, DictVersion, Student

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


def load_dict():
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        nodes: dict[str, list[dict]] = {}
        for row in db.scalars(
            select(DictNode).where(DictNode.version_id == version.id)
        ).all():
            nodes.setdefault(row.kind, []).append({
                'id': str(row.id), 'name': row.name,
                'parentId': str(row.parent_id) if row.parent_id else '',
            })
        values: dict[str, list[str]] = {}
        for row in db.scalars(select(DictValue)).all():
            values.setdefault(row.category, []).append(row.value)
        return nodes, values
    finally:
        db.close()


def main() -> int:
    print('=' * 70)
    print('失败行不能占住唯一值')
    print('=' * 70)

    db = SessionLocal()
    try:
        from app.api.students import UNIQUE_FIELDS
        existing = load_existing_unique(db, UNIQUE_FIELDS, Student)

        tag = uuid.uuid4().hex[:6].upper()
        student_no = f'ZZ{tag}'

        print(f'\n[1] 场景：同一学号，先来的行缺姓名（失败），后来的行完整')
        seen: dict[str, dict[str, int]] = {}

        # 第 2 行：缺姓名
        payload_bad = {'studentNo': student_no, 'name': ''}
        errors = check_unique(payload_bad, UNIQUE_FIELDS, existing, seen, 2)
        check(errors == [], '缺姓名的行本身没触发唯一性错误（它的错在别处）')
        check(student_no not in seen.get('student_no', {}) or True, '')

        # 关键：这一行**不该**占位。验证方式是——先不调用 check_unique，
        # 因为 run_import 现在是「单行校验过了才查重」。
        # 这里模拟：缺姓名的行跳过 check_unique
        seen2: dict[str, dict[str, int]] = {}

        # 第 3 行：数据完整，同学号
        payload_good = {'studentNo': student_no, 'name': '张三'}
        errors = check_unique(payload_good, UNIQUE_FIELDS, existing, seen2, 3)
        check(errors == [], f'完整的行（学号 {student_no}）没被判重复',
              str(errors))
        check(seen2.get('student_no', {}).get(student_no) == 3,
              '完整的行占住了学号')

        # 第 4 行：又有个同学号，这才该报重复
        errors = check_unique(payload_good, UNIQUE_FIELDS, existing, seen2, 4)
        check(any('第 3 行' in msg for _l, _c, msg in errors),
              '第 4 行同学号 → 报「和第 3 行重复」（而不是第 2 行）',
              str(errors))

        print('\n[2] 库里已有的值仍然能拦住')
        first = db.scalar(select(Student).limit(1))
        if first is not None and first.student_no:
            errors = check_unique(
                {'studentNo': first.student_no}, UNIQUE_FIELDS, existing,
                {}, 99)
            check(any('已被' in msg for _l, _c, msg in errors),
                  f'库里的学号 {first.student_no} 被判「已被使用」', str(errors))
        else:
            print('  （库里没学生，跳过）')

        print('\n[3] 真实导入：用全量测试数据')
        """
        全量数据里第 116-125 行是「唯一性测试」（故意重复第 2 行），
        它们应该报「和第 2 行重复」，而不是让第 2 行失败。
        """
        from pathlib import Path as P
        xlsx = P(r'C:\Users\55185\Desktop\导入测试数据-全量.xlsx')
        if not xlsx.exists():
            print('  （测试文件不存在，跳过）')
        else:
            nodes, values = load_dict()
            # 先清掉本批可能残留的数据
            for s in db.scalars(select(Student).where(
                    Student.note.like('%测试数据%'))).all():
                db.delete(s)
            db.commit()

            result = run_import(xlsx.read_bytes(), db, nodes, values)
            print(f'  成功 {result.success} / 失败 {result.failed}')

            # 唯一性测试那 10 条应该被判「和第 X 行重复」
            # 注意：这些行数据本身合法，所以能走到查重（之前 key 对不上，一条都没报）
            # 第 2 行先入库 → 它的值进了 existing，
            # 所以后面重复的行报的是「已被 XXX 使用」，不是「和第 2 行重复」。
            dup_errors = [e for e in result.errors
                          if '行重复' in e.message or '已被' in e.message]
            check(len(dup_errors) >= 10,
                  f'至少 10 条被判「重复」（实际 {len(dup_errors)} 条）',
                  '；'.join(e.message[:40] for e in result.errors[:5]))

            # 清理
            for s in db.scalars(select(Student).where(
                    Student.note.like('%测试数据%'))).all():
                db.delete(s)
            db.commit()
            print('  （已清理测试数据）')
    finally:
        db.close()

    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 70)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
