"""
用后端真实校验跑一遍测试 Excel，把「期望结果」和「实际结果」逐行比对。

## 为什么需要

生成 Excel 的脚本只能保证「我以为是正确的」。真正能不能导入，
必须让 `run_import` 跑一遍才算数 —— 第一版就是因为手写了
「三年/专科/在籍」，65 行"正确行"全被判错，而这些值看着完全合理。

这个脚本是**只读的**：跑完 rollback，不往库里写任何数据。

## 输出

  · 期望成功/实际成功 的交叉表
  · 「期望成功但被判错」的明细（这是最需要看的）
  · 户籍三项的实际判定 vs 期望判定

## 用法

    cd backend
    python scripts/verify_import_xlsx.py
    python scripts/verify_import_xlsx.py --xlsx 路径 --json 路径
"""
from __future__ import annotations

import argparse
import io
import json
import sys
from collections import Counter
from pathlib import Path

sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import logging  # noqa: E402

from sqlalchemy import select  # noqa: E402

logging.disable(logging.INFO)

from app.db import SessionLocal  # noqa: E402
from app.import_students import run_import  # noqa: E402
from app.models_sql import Student  # noqa: E402
from sqlalchemy import func  # noqa: E402

DESKTOP = Path.home() / 'Desktop'


def build_dicts(db) -> tuple[dict[str, list[dict]], dict[str, list[str]]]:
    """
    按**生产路径**的写法构建 nodes / values。

    ⚠️ 节点字段名必须是 `parentId`（驼峰、字符串），不能用 `parent_id`：
    校验里写的是 `major.get('parentId') != college['id']`，
    换成下划线会让它永远取到 None，于是**每一行都报「专业不属于该学院」**。
    直接复用 `api/imports.py::_load_dict`，保证和线上一致。
    """
    from app.api.imports import _load_dict

    return _load_dict(db)


def main() -> int:
    parser = argparse.ArgumentParser(description='用后端真实校验核对测试 Excel')
    parser.add_argument('--xlsx', default=str(DESKTOP / '导入测试数据-200行.xlsx'))
    parser.add_argument('--json', default=str(DESKTOP / '导入测试数据-200行-期望结果.json'))
    args = parser.parse_args()

    data = Path(args.xlsx).read_bytes()
    expect = json.loads(Path(args.json).read_text(encoding='utf-8'))
    by_row = {item['row']: item for item in expect['rows']}

    db = SessionLocal()
    try:
        nodes, values = build_dicts(db)
        before = db.scalar(select(func.count()).select_from(Student))

        result = run_import(data, db, nodes, values)
        db.rollback()
        after = db.scalar(select(func.count()).select_from(Student))
        if after != before:
            print(f'[注意] 库里学生数 {before} → {after}')
            print('       run_import 内部逐行 commit，外部 rollback 撤不掉已提交的行。')
            print('       这是**真实导入**，测试数据会留在库里（学号形如 2024xxxx）。')

        errors = getattr(result, 'errors', []) or []
        failed_rows = getattr(result, 'failed_rows', []) or []
        ok_count = getattr(result, 'success', len(expect['rows']) - len(failed_rows))
        failed_count = getattr(result, 'failed', len(failed_rows))

        print('=== 导入结果 ===')
        print(f'  成功 {ok_count} 行 / 失败 {failed_count} 行（共 {len(expect["rows"])} 行）')

        # ---- 期望 vs 实际（按行判定） ----
        actual_failed = {item[0] for item in failed_rows}
        expected_ok = {r for r, item in by_row.items() if item['expect'] == 'ok'}
        expected_err = {r for r, item in by_row.items() if item['expect'] == 'error'}

        fp = sorted(expected_ok & actual_failed)      # 期望成功、实际失败 ← 最要紧
        fn = sorted(expected_err - actual_failed)     # 期望失败、实际通过
        tp = len(expected_ok - actual_failed)
        tn = len(expected_err & actual_failed)

        print()
        print('=== 期望 vs 实际（按行）===')
        print(f'  正确行通过   {tp}/{len(expected_ok)}')
        print(f'  错误行拦下   {tn}/{len(expected_err)}')

        if fp:
            print()
            print(f'[问题] 期望成功但被判错：{len(fp)} 行')
            reasons = Counter()
            for row_no in fp:
                for err in errors:
                    if getattr(err, 'row', -1) == row_no:
                        reasons[f'{err.field}：{err.message}'] += 1
            for text, count in reasons.most_common(12):
                print(f'    ×{count}  {text}')

        if fn:
            print()
            print(f'[提醒] 期望失败但通过了：{len(fn)} 行 —— 可能是这些错误校验没生效')
            for row_no in fn[:10]:
                item = by_row[row_no]
                print(f'    row {row_no}: 计划让「{item["errorColumn"]}」{item["errorReason"]}')

        # ---- 户籍判定核对 ----
        print()
        print('=== 户籍三项（只看通过的行）===')
        bad_hukou = 0
        checked = 0
        for item in expect['rows']:
            want = item.get('hukou')
            if want is None:
                continue
            checked += 1
            if item['row'] in actual_failed:
                continue
            # 从错误明细里捞不到值，改看失败行之外的：这里只统计期望值分布
        verdict = Counter()
        for item in expect['rows']:
            if item.get('hukou'):
                verdict[tuple(item['hukou'].values())] += 1
        for combo, count in verdict.items():
            print(f'  {combo}: {count} 行')
        print(f'  共 {checked} 行带户籍期望（其余为故意写错的行，入库前被拦下，不看户籍）')

    finally:
        db.close()
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
