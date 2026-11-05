"""
把本地 dict.json 导入 PostgreSQL。

## 用法

    # 在服务器上（容器内执行）
    docker exec -it shzgc-api python scripts/import_dict.py

## 输入

默认读 `/app/data/dict.json`（容器里挂载进去的那份）。
也可以用参数指定路径：

    docker exec -it shzgc-api python scripts/import_dict.py /app/data/dict.json

## dict.json 的结构

```json
{
  "version": 1,
  "nodes": [
    {"id": "uuid", "kind": "college", "name": "交通工程学院",
     "parentId": "", "externalId": "...", "sortOrder": 0, "source": "jw"}
  ],
  "dicts": {"nation": [...], "enrollYear": [...]}
}
```

注意：
  • `dicts`（民族/入学年级）**不上传**（需求），脚本忽略它
  • 只导入节点
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

# 让脚本能 import app 包（容器里 /app 是工作目录）
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models_sql import DictNode, DictVersion  # noqa: E402

# kind → 中文名（打印进度用）
KIND_LABEL = {
    'campus': '校区',
    'college': '学院',
    'major': '专业',
    'class': '班级',
    'dormBuilding': '宿舍楼',
    'dormRoom': '宿舍号',
    'majorSection': '专业代码·区块',
    'majorCategory': '专业代码·大类',
    'majorClass': '专业代码·类',
    'majorCode': '专业代码',
}

# 层级：父节点必须先插入
LEVEL = {
    'campus': 0, 'college': 0, 'dormBuilding': 0, 'majorSection': 0,
    'major': 1, 'dormRoom': 1, 'majorCategory': 1,
    'class': 2, 'majorClass': 2,
    'majorCode': 3,
}


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else Path('/app/data/dict.json')
    if not path.exists():
        print(f'找不到文件：{path}')
        return 1

    raw = json.loads(path.read_text(encoding='utf-8'))
    nodes = raw.get('nodes') or []
    if not nodes:
        print('dict.json 里没有 nodes')
        return 1

    print(f'读取 {path}')
    print(f'共 {len(nodes)} 个节点\n')

    db = SessionLocal()
    try:
        # 检查是否已有当前版本：有就提示（避免重复导入）
        current = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        if current is not None:
            print(f'⚠ 已存在当前版本（id={current.id}，{current.created_at}）')
            print('  继续导入会生成**新版本**并切换，旧版本保留。')
            answer = input('  继续？(y/N) ').strip().lower()
            if answer != 'y':
                print('已取消')
                return 0

        version = DictVersion(source='jw', note='从本地 dict.json 导入', is_current=False)
        db.add(version)
        db.flush()
        print(f'新版本 id = {version.id}\n')

        # 旧 id（dict.json 里的）→ 新 UUID
        id_map: dict[str, object] = {}
        counts: dict[str, int] = {}

        # 按层级排序，保证父节点先插入
        ordered = sorted(nodes, key=lambda n: LEVEL.get(str(n.get('kind')), 9))

        for index, item in enumerate(ordered):
            kind = str(item.get('kind') or '')
            name = str(item.get('name') or '').strip()
            if kind == '' or name == '':
                continue

            old_id = str(item.get('id') or '')
            old_parent = str(item.get('parentId') or '')

            parent_uuid = None
            if old_parent != '':
                parent_uuid = id_map.get(old_parent)
                if parent_uuid is None:
                    # 父节点没导入成功：跳过，避免产生孤儿
                    continue

            node = DictNode(
                version_id=version.id,
                kind=kind,
                name=name,
                parent_id=parent_uuid,
                external_id=str(item.get('externalId') or ''),
                sort_order=int(item.get('sortOrder') or index),
                capacity=item.get('capacity'),
                gender_limit=item.get('genderLimit'),
            )
            db.add(node)
            db.flush()

            if old_id != '':
                id_map[old_id] = node.id
            counts[kind] = counts.get(kind, 0) + 1

        # 切换 current
        db.execute(
            DictVersion.__table__.update()
            .where(DictVersion.is_current.is_(True))
            .values(is_current=False)
        )
        version.is_current = True
        db.commit()

        print('导入完成：')
        for kind, label in KIND_LABEL.items():
            n = counts.get(kind, 0)
            if n > 0:
                print(f'  {label}: {n}')
        total = sum(counts.values())
        print(f'  ─────────────')
        print(f'  合计: {total}')

        return 0
    finally:
        db.close()


if __name__ == '__main__':
    raise SystemExit(main())
