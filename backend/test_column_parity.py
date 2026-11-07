"""
验证：失败明细的列 == 模板的列（1:1），且数据都有值。

用户需求：「按照上传的模板一比一反馈给我」
"""
import io
import json
import sys
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent))

from sqlalchemy import select

from app.db import SessionLocal
from app.api.imports import _load_dict, _serialize_result
from app.import_students import run_import
from app.models_sql import Student
from app.import_template import load_fields, plan_columns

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
    print('=' * 70)
    print('失败明细 = 模板（1:1）')
    print('=' * 70)

    # 模板的列
    template_cols = [col['label'] for col in plan_columns(load_fields())]
    print(f'\n[1] 模板列清单')
    print(f'  模板 {len(template_cols)} 列')

    # 前端读的 JSON
    json_path = Path(__file__).parent.parent / 'src' / 'data' / 'template-columns.json'
    if json_path.exists():
        front_cols = json.loads(json_path.read_text(encoding='utf-8'))
        check(front_cols == template_cols,
              f'前端 JSON 和模板完全一致（{len(front_cols)} 列）',
              f'差异：{set(front_cols) ^ set(template_cols)}')
    else:
        bad(f'前端 JSON 不存在：{json_path}')

    # 真跑一次导入
    print('\n[2] 跑一次导入，看 values 里的键')
    data = Path(r'C:\Users\55185\Desktop\导入测试数据-全量.xlsx').read_bytes()
    db = SessionLocal()
    try:
        for student in db.scalars(select(Student).where(
                Student.note.like('%测试数据%'))).all():
            db.delete(student)
        db.commit()

        nodes, values = _load_dict(db)
        result = run_import(data, db, nodes, values)
        payload = _serialize_result(result)
        print(f'  成功 {payload["success"]}  失败 {payload["failed"]}')

        first = payload['errors'][0]
        row_values = first['values']

        # 每一列都要在 values 里有键
        missing_keys = [col for col in template_cols if col not in row_values]
        check(missing_keys == [],
              f'模板的 {len(template_cols)} 列在 values 里都有键',
              f'缺：{missing_keys[:10]}')

        # 抽查几个关键列
        print('\n[3] 抽查（第 1 条失败行）')
        for col in ('学号', '姓名', '籍贯省', '籍贯市', '籍贯区',
                    '身份证地址省', '性别', '出生日期', '专业代码'):
            value = row_values.get(col, '<缺>')
            print(f'  {col:<14} = {value!r}')

        check(row_values.get('籍贯省', '') != '', '籍贯省有值（不是空）')
        check(row_values.get('身份证地址省', '') != '', '身份证地址省有值')
        check(row_values.get('出生日期', '') != '', '出生日期有值（自动算的）')

        # 清理
        for student in db.scalars(select(Student).where(
                Student.note.like('%测试数据%'))).all():
            db.delete(student)
        db.commit()
        print('\n  （已清理测试数据）')
    finally:
        db.close()

    print('\n' + '=' * 70)
    print(f'通过 {PASS} 项，失败 {FAIL} 项')
    print('=' * 70)
    return 0 if FAIL == 0 else 1


if __name__ == '__main__':
    raise SystemExit(main())
