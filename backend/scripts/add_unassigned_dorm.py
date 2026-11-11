"""
给字典加上「未分配」宿舍楼 / 宿舍号。

## 为什么需要

学生资料里的宿舍楼、宿舍号都是**从字典选**的（导入模板、新增表单、
导出都一样）。老师给新生建档案时常常还不知道住哪 ——
没有「未分配」这个值，就只能瞎填一个房间，或者干脆卡住不填。

用户要求：「宿舍数据库添加 宿舍楼 宿舍号，都叫未分配，
并且位置在下拉列表第一个。」

## 做了什么

1. 在 `dormBuilding` 下加一个名为「未分配」的节点，`sort_order` 排最靠前
2. 在 `dormRoom` 下加一个名为「未分配」的节点，parent 指向上面那个楼

## 幂等

重复跑不会加出多个 —— 已存在就跳过。
清库重建后重新跑一遍即可。

用法：

    python backend/scripts/add_unassigned_dorm.py
"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from sqlalchemy import select  # noqa: E402

from app.db import SessionLocal  # noqa: E402
from app.models_sql import DictNode, DictVersion  # noqa: E402

LABEL = '未分配'

# 排在所有真实宿舍楼前面
BUILDING_SORT = -100
ROOM_SORT = -100


def main() -> None:
    db = SessionLocal()
    try:
        version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
        if version is None:
            print('[错误] 没有当前字典版本，请先导入字典')
            raise SystemExit(1)

        print(f'字典版本: id={version.id} source={version.source}')

        # ---- 宿舍楼 ----
        building = db.scalar(
            select(DictNode).where(
                DictNode.version_id == version.id,
                DictNode.kind == 'dormBuilding',
                DictNode.name == LABEL,
            )
        )
        if building is None:
            building = DictNode(
                version_id=version.id,
                kind='dormBuilding',
                name=LABEL,
                parent_id=None,
                sort_order=BUILDING_SORT,
            )
            db.add(building)
            db.flush()
            print(f'  + 新增宿舍楼「{LABEL}」 id={building.id}')
        else:
            # 已存在：把排序挪到最前面（可能是上次手工加在后面的）
            if building.sort_order != BUILDING_SORT:
                building.sort_order = BUILDING_SORT
                print(f'  ~ 宿舍楼「{LABEL}」重排到最前')
            else:
                print(f'  = 宿舍楼「{LABEL}」已存在，跳过')

        # ---- 宿舍号 ----
        room = db.scalar(
            select(DictNode).where(
                DictNode.version_id == version.id,
                DictNode.kind == 'dormRoom',
                DictNode.name == LABEL,
                DictNode.parent_id == building.id,
            )
        )
        if room is None:
            room = DictNode(
                version_id=version.id,
                kind='dormRoom',
                name=LABEL,
                parent_id=building.id,
                sort_order=ROOM_SORT,
            )
            db.add(room)
            print(f'  + 新增宿舍号「{LABEL}」 id={room.id}（挂在「{LABEL}」楼下）')
        else:
            print(f'  = 宿舍号「{LABEL}」已存在，跳过')

        db.commit()

        # ---- 复核 ----
        print('\n复核 —— 宿舍楼顺序（前 5 个）：')
        for node in db.scalars(
            select(DictNode)
            .where(DictNode.version_id == version.id, DictNode.kind == 'dormBuilding')
            .order_by(DictNode.sort_order, DictNode.name)
            .limit(5)
        ).all():
            print(f'  {node.sort_order:>6}  {node.name}')

        print('\n复核 —— 「未分配」楼下的房间：')
        for node in db.scalars(
            select(DictNode)
            .where(DictNode.version_id == version.id, DictNode.kind == 'dormRoom',
                   DictNode.parent_id == building.id)
            .order_by(DictNode.sort_order, DictNode.name)
        ).all():
            print(f'  {node.sort_order:>6}  {node.name}')

    finally:
        db.close()


if __name__ == '__main__':
    main()
