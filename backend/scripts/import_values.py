"""
把本地 dict.json 里的扁平字典（民族 / 入学年级）导入 PostgreSQL。

## 用法

    docker exec -it shzgc-api python scripts/import_values.py

## 背景

这几项原本留在客户端 `dict.json`（需求：不上传），后来改成上云 ——
多个老师共享同一份数据，本机各存一份会出现「我这里有、你那里没有」。

这个脚本把它们一次性搬进 `dict_value` 表。跑一次就行。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import delete, select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models_sql import DictValue  # noqa: E402

# 类别 → 中文名（打印进度用）
CATEGORY_LABEL = {
    'nation': '民族',
    'enrollYear': '入学年级',
}


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/app/data/dict.json')
    if not path.exists():
        print(f'找不到文件：{path}')
        return 1

    raw = json.loads(path.read_text(encoding='utf-8'))
    dicts = raw.get('dicts') or {}
    if not dicts:
        print('dict.json 里没有 dicts')
        return 1

    db = SessionLocal()
    try:
        total = 0
        for category, values in dicts.items():
            if not isinstance(values, list) or not values:
                continue

            label = CATEGORY_LABEL.get(category, category)
            existing = db.scalar(
                select(DictValue).where(DictValue.category == category).limit(1)
            )
            if existing is not None:
                print(f'⚠ {label}（{category}）云端已有数据，跳过')
                print(f"  要覆盖请先执行：DELETE FROM dict_value WHERE category = '{category}';")
                continue

            # 整批插入（脚本只在空表时跑，不做 delete）
            seen: set[str] = set()
            count = 0
            for index, item in enumerate(values):
                text = str(item).strip()
                if text == '' or text in seen:
                    continue
                seen.add(text)
                db.add(DictValue(category=category, value=text, sort_order=index))
                count += 1

            db.commit()
            print(f'  {label}: {count} 条')
            total += count

        print(f'\n导入完成，共 {total} 条')
        return 0
    finally:
        db.close()


if __name__ == '__main__':
    raise SystemExit(main())
