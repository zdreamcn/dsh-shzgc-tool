"""
字典接口。

## 核心设计：版本化

教务每次采集得到一整份快照。**不删旧数据，而是插入一个新版本，然后切换 current。**

好处：
  • 采集失败不影响现有数据（事务回滚，旧版本还在）
  • 能回滚（把 current 指回旧版本）
  • 学生的 class_id 指向旧版本也不崩（有名字快照兜底）

## 保留策略

只留最近 N 个版本（默认 3），更早的自动删掉。
删的时候 `ON DELETE CASCADE` 会连带删掉节点，学生的 `*_id` 因
`ON DELETE SET NULL` 自动置空 —— 但名字快照还在，数据不丢。
"""
from __future__ import annotations

import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..config import get_settings
from ..db import get_db
from ..deps import get_current_user, require_password_changed
from ..models_sql import DictNode, DictVersion
from ..schemas import DictImportRequest, DictImportResult, DictNodeOut, DictTreeOut

router = APIRouter(prefix='/dict', tags=['dict'])

# kind → 计数用的字段名
KIND_FIELDS = {
    'campus': 'campuses',
    'college': 'colleges',
    'major': 'majors',
    'class': 'classes',
    'dormBuilding': 'dorm_buildings',
    'dormRoom': 'dorm_rooms',
    'majorSection': 'major_sections',
    'majorCategory': 'major_categories',
    'majorClass': 'major_classes',
    'majorCode': 'major_codes',
}


@router.get('/nodes', response_model=DictTreeOut)
def get_dict_tree(
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> DictTreeOut:
    """
    取**当前版本**的整棵字典树。

    约 3000 个节点、500 KB 左右。字典不常变，前端一次拉走缓存起来
    最省事 —— 不用每选一次下拉就请求一次。

    ## 老师只看得到自己班

    老师拉到的树里**班级节点只剩自己被授权的那些**。
    否则班级下拉里会列出全校几百个班，选一个查一下就是空的，
    老师会以为是系统坏了。

    学院 / 专业 / 宿舍这些**不裁剪** —— 它们是新增学生时的必填项，
    裁掉了老师就没法填表。
    """
    version = db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))
    if version is None:
        # 还没导入过字典 —— 返回空树而不是报错，让前端能正常显示空状态
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail='字典尚未初始化，请先导入',
        )

    nodes = db.scalars(
        select(DictNode)
        .where(DictNode.version_id == version.id)
        .order_by(DictNode.kind, DictNode.sort_order, DictNode.name)
    ).all()

    if not user.is_admin:
        # 只留被授权的班级节点；其它 kind 一律保留
        nodes = [
            node for node in nodes
            if node.kind != 'class' or node.name in user.classes
        ]

    return DictTreeOut(
        versionId=version.id,
        createdAt=version.created_at,
        source=version.source,
        nodes=[DictNodeOut.model_validate(node) for node in nodes],
    )


@router.post('/import', response_model=DictImportResult)
def import_dict(
    body: DictImportRequest,
    db: Session = Depends(get_db),
    _user=Depends(require_password_changed),
) -> DictImportResult:
    """
    导入一整份字典快照。

    ## 流程

    1. 建新版本（先不设 current）
    2. 按父节点拓扑顺序批量插入节点
       —— 客户端用**临时 id**（字符串）表达父子关系，服务端换成真 UUID
    3. 把 current 切到新版本
    4. 清理超过保留数量的旧版本

    ## 为什么先不设 current

    如果插入中途失败，事务回滚，current 还指向旧版本 —— 线上数据不受影响。
    """
    if not body.nodes:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='nodes 不能为空')

    version = DictVersion(source=body.source, note=body.note, is_current=False)
    db.add(version)
    db.flush()   # 拿到 version.id

    # 类型校验：kind 必须是认识的
    valid_kinds = set(KIND_FIELDS)
    for raw in body.nodes:
        kind = raw.get('kind')
        if kind not in valid_kinds:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'未知的 kind：{kind}',
            )

    # 按层级排序：父节点必须先插入（否则 parent_id 找不到）
    # 顺序：campus/college/dormBuilding/majorSection → major/dormRoom/majorCategory
    #      → class/majorClass → majorCode
    level = {
        'campus': 0, 'college': 0, 'dormBuilding': 0, 'majorSection': 0,
        'major': 1, 'dormRoom': 1, 'majorCategory': 1,
        'class': 2, 'majorClass': 2,
        'majorCode': 3,
    }
    ordered = sorted(body.nodes, key=lambda n: level.get(str(n.get('kind')), 9))

    # 临时 id → 真实 UUID
    id_map: dict[str, uuid.UUID] = {}
    counts: dict[str, int] = {field: 0 for field in KIND_FIELDS.values()}

    for index, raw in enumerate(ordered):
        kind = str(raw.get('kind'))
        name = str(raw.get('name', '')).strip()
        if name == '':
            continue

        temp_id = raw.get('id')
        temp_id_str = str(temp_id) if temp_id is not None else ''

        parent_temp = raw.get('parentId')
        parent_uuid: uuid.UUID | None = None
        if parent_temp is not None and str(parent_temp) != '':
            parent_uuid = id_map.get(str(parent_temp))
            # 父节点没找到：跳过这个节点，避免脏数据
            if parent_uuid is None:
                continue

        capacity = raw.get('capacity')
        gender_limit = raw.get('genderLimit')

        node = DictNode(
            version_id=version.id,
            kind=kind,
            name=name,
            parent_id=parent_uuid,
            external_id=str(raw.get('externalId') or ''),
            sort_order=int(raw.get('sortOrder') or index),
            capacity=int(capacity) if capacity is not None else None,
            gender_limit=str(gender_limit) if gender_limit else None,
        )
        db.add(node)
        db.flush()   # 拿 node.id

        if temp_id_str != '':
            id_map[temp_id_str] = node.id
        counts[KIND_FIELDS[kind]] += 1

    # 切换 current：旧的先置 false，新的置 true（靠唯一索引保证只有一个）
    db.execute(
        DictVersion.__table__.update()
        .where(DictVersion.is_current.is_(True))
        .values(is_current=False)
    )
    version.is_current = True

    db.flush()

    # 清理旧版本：只留最近 N 个（含当前这个）
    pruned = _prune_versions(db, get_settings().dict_keep_versions)

    db.commit()

    return DictImportResult(
        versionId=version.id,
        prunedVersions=pruned,
        **counts,
    )


def _prune_versions(db: Session, keep: int) -> int:
    """
    只保留最近 `keep` 个版本，更早的删掉。

    **当前版本永远保留**（即使它不在「最近 N 个」里，虽然逻辑上不可能）。

    删除时 CASCADE 会连带删节点；学生的 *_id 因 ON DELETE SET NULL 自动置空。
    """
    keep = max(1, keep)
    rows = db.scalars(
        select(DictVersion).order_by(DictVersion.created_at.desc())
    ).all()
    if len(rows) <= keep:
        return 0

    to_delete = [
        version.id for version in rows[keep:]
        if not version.is_current
    ]
    if not to_delete:
        return 0

    db.execute(delete(DictVersion).where(DictVersion.id.in_(to_delete)))
    return len(to_delete)


@router.get('/versions')
def list_versions(
    db: Session = Depends(get_db),
    _user=Depends(require_password_changed),
) -> list[dict]:
    """列出所有字典版本（含节点数量），用于排查和回滚。"""
    rows = db.execute(
        select(
            DictVersion.id,
            DictVersion.created_at,
            DictVersion.source,
            DictVersion.note,
            DictVersion.is_current,
            func.count(DictNode.id).label('node_count'),
        )
        .outerjoin(DictNode, DictNode.version_id == DictVersion.id)
        .group_by(DictVersion.id)
        .order_by(DictVersion.created_at.desc())
    ).all()

    return [
        {
            'id': row.id,
            'createdAt': row.created_at.isoformat() if row.created_at else '',
            'source': row.source,
            'note': row.note,
            'isCurrent': row.is_current,
            'nodeCount': row.node_count,
        }
        for row in rows
    ]


# ---------------------------------------------------------------------------
# 扁平字典（民族 / 入学年级 / 当前年级）
# ---------------------------------------------------------------------------

@router.get('/values')
def get_dict_values(
    db: Session = Depends(get_db),
    _user=Depends(require_password_changed),
) -> dict:
    """取全部扁平字典，按类别分组。

    返回形如：
      {"nation": ["汉族", "维吾尔族", ...],
       "enrollYear": ["2024级", "2025级", "2026级"],
       "currentGrade": [...]}

    一次返回全部 —— 数据量很小（几十条），没必要分开请求。
    """
    from ..models_sql import DictValue

    rows = db.scalars(
        select(DictValue).order_by(DictValue.category, DictValue.sort_order, DictValue.value)
    ).all()

    grouped: dict[str, list[str]] = {}
    for row in rows:
        grouped.setdefault(row.category, []).append(row.value)
    return grouped


@router.post('/values')
def set_dict_values(
    body: dict,
    db: Session = Depends(get_db),
    _user=Depends(require_password_changed),
) -> dict:
    """整批替换某个类别的值列表。

    body: {"category": "nation", "values": ["汉族", "维吾尔族", ...]}

    用**整批替换**而不是逐个增删：
    民族就 56 个固定值，一次改全量最简单，也不会出现重复。
    """
    from ..models_sql import DictValue

    category = str(body.get('category') or '').strip()
    values = body.get('values')
    if category == '' or not isinstance(values, list):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='需要 category 和 values 两个字段',
        )

    db.execute(delete(DictValue).where(DictValue.category == category))
    seen: set[str] = set()
    for index, raw in enumerate(values):
        text = str(raw).strip()
        if text == '' or text in seen:
            continue
        seen.add(text)
        db.add(DictValue(category=category, value=text, sort_order=index))

    db.commit()
    return {'ok': True, 'category': category, 'count': len(seen)}
