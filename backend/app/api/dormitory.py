"""
宿舍管理接口。

## 功能

| 方法 | 路径 | 说明 |
|---|---|---|
| GET  | `/overview` | 按宿舍楼 → 房间分组，列出我分管的学生 |
| POST | `/move`     | 批量换宿舍（只改宿舍楼 + 房间号） |
| POST | `/export`   | 导出宿舍门牌（Excel） |

## 权限

全部走 `require_password_changed` + `class_scope_condition`：
**老师只能看/改自己班的学生**，和别人共用同一套班级权限。

## 数据来源

直接读学生表上已有的字段：

    student.dorm_building  宿舍楼名称（如「4号公寓」）
    student.dorm_room      房间号（如「524室」）

**不另建「宿舍」表** —— 宿舍是学生的属性，不是独立实体。
换宿舍 = 改这两个字段，学生资料那边立刻同步（同一行数据）。
"""
from __future__ import annotations

import uuid
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..audit import write_audit
from ..db import get_db
from ..deps import require_admin, require_password_changed
from ..models_sql import DEFAULT_CAPACITY, DormCapacity, Student
from ..permissions import class_scope_condition

router = APIRouter(tags=['dormitory'])

# 「未分配」这个值既是分组标题，也是字典里的一个真实节点名
# （老师新增学生时可以在下拉里选它）。
UNASSIGNED = '未分配宿舍'
UNASSIGNED_LABEL = '未分配'


def load_capacities(db: Session) -> dict[tuple[str, str], int]:
    """
    读所有「设过容量」的房间 → {(宿舍楼, 房间): 容量}。

    没出现在这里的房间按 `DEFAULT_CAPACITY`（6 人）算 ——
    不给 911 个房间都写一行，只存被显式改过的那些。
    """
    rows = db.scalars(select(DormCapacity)).all()
    return {(row.building.strip(), row.room.strip()): row.capacity for row in rows}


def _check_gender_conflict(
    db: Session,
    building: str,
    room: str,
    moving_in: list[Student],
    user,
) -> None:
    """
    男女不能住同一间宿舍（用户要求）。冲突就抛 400。

    ## 规则

    - 目标宿舍**已有**学生的性别，和**要调进去**的学生的性别不能冲突
    - **减少人数不受限制**：把学生从混住宿舍里调出去，不触发这个检查
      （否则混住的宿舍永远清理不掉）

    ## 为什么用「跳过自己」的方式算现有性别

    老师可能把 301 的张三从 301 调到 301（重选一次）。
    这时张三不该算进"现有住户"里，否则他自己就把宿舍算成有某个性别了。
    所以计算现有的性别时**排除本次要调入的人**。

    ## 数据没填性别怎么办

    有些学生 `gender` 是空的（脏数据）。这种人**不参与判断** ——
    否则整间宿舍都会因为一个空值变得谁都不能住。
    真正要管的是「明确男 + 明确女」混住。
    """
    moving_ids = {student.id for student in moving_in}

    # 「未分配」不是一间真实的宿舍 —— 它是"还没安排"的占位值。
    # 一堆男女学生都可以是"未分配"，这不算混住；把某人从「未分配」
    # 调走、或把某人调回「未分配」，都不该被性别规则拦。
    if building == UNASSIGNED_LABEL or room == UNASSIGNED_LABEL:
        return

    # 目标宿舍现在的住户（排除本次要调进去的）
    residents = db.scalars(
        select(Student).where(
            Student.dorm_building == building,
            Student.dorm_room == room,
        )
    ).all()
    resident_genders = {
        item.gender.strip()
        for item in residents
        if item.id not in moving_ids and item.gender.strip() != ''
    }

    # 要调进去的人自己带什么性别
    incoming_genders = {student.gender.strip() for student in moving_in if student.gender.strip() != ''}

    if not resident_genders or not incoming_genders:
        return   # 一边为空（没住户 / 没填性别）就不拦

    # 调完之后这间宿舍会出现的全部性别
    combined = resident_genders | incoming_genders
    if '男' in combined and '女' in combined:
        resident_text = '、'.join(sorted(resident_genders))
        incoming_text = '、'.join(sorted(incoming_genders))
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f'{building} {room} 现在是{resident_text}生宿舍，'
                f'不能把{incoming_text}生调进去。'
                '男女不能住同一间宿舍。'
            ),
        )


def _is_unassigned(student: Student) -> bool:
    """
    这个学生算不算「没安排宿舍」。

    两种情况都算（用户确认过）：
      ① 宿舍楼或房间号**为空**（任一为空）
      ② 宿舍楼或房间号存的是字典里的特殊值「未分配」

    为什么两条都要：老师可能在新增学生时直接选了「未分配」（存成字符串），
    也可能压根没填（存成空串）。对使用者来说这两种是一回事 ——
    都是「还没安排」，不该一个混进正常宿舍树、一个进空值分组。

    放在服务端判断的好处：宿舍管理、导出**共用一处逻辑**，
    不会出现"列表里算未分配、导出时又当成真宿舍"的矛盾。
    """
    building = student.dorm_building.strip()
    room = student.dorm_room.strip()
    if building == '' or room == '':
        return True
    return building == UNASSIGNED_LABEL or room == UNASSIGNED_LABEL


def _brief(student: Student) -> dict[str, Any]:
    return {
        'id': str(student.id),
        'studentNo': student.student_no,
        'name': student.name,
        'className': student.class_name,
        'college': student.college,
        'major': student.major,
        'nation': student.nation,
        'gender': student.gender,
        'phone': student.phone,
        'dormBuilding': student.dorm_building,
        'dormRoom': student.dorm_room,
    }


@router.get('/overview')
def overview(
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> dict:
    """
    按宿舍楼 → 房间分组的学生名单。

    返回结构（前端直接渲染折叠树）：

        {
          'buildings': [
            {
              'building': '4号公寓',
              'total': 23,
              'rooms': [
                {
                  'room': '331室',
                  'total': 2,
                  'classes': [            # 房间内按班级分组
                    {'className': '大数据高25-1班', 'students': [...]}
                  ]
                }
              ]
            }
          ],
          'unassigned': {'total': 3, 'students': [...]}   # 任一为空的学生
        }

    ## 为什么在服务端分组

    学生几百上千条，前端分组要先把全部数据拉过去再算 ——
    服务端用一条 SQL 排好序、直接给出分组结构，省一次循环，
    而且「未分配」的判断（任一为空）逻辑只在一处。
    """
    query = select(Student)
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)
    students = list(db.scalars(
        query.order_by(Student.dorm_building, Student.dorm_room, Student.class_name, Student.student_no)
    ).all())

    # building -> room -> className -> [student]
    tree: dict[str, dict[str, dict[str, list[Student]]]] = {}
    unassigned: list[Student] = []

    for student in students:
        if _is_unassigned(student):
            unassigned.append(student)
            continue
        building = student.dorm_building.strip()
        room = student.dorm_room.strip()
        class_name = student.class_name.strip() or '（未分班）'
        tree.setdefault(building, {}).setdefault(room, {}).setdefault(class_name, []).append(student)

    # 各房间的容量覆盖值（只查有记录的，其余按 DEFAULT_CAPACITY）
    capacities = load_capacities(db)

    buildings: list[dict[str, Any]] = []
    for building in sorted(tree.keys()):
        rooms_out: list[dict[str, Any]] = []
        building_total = 0
        for room in sorted(tree[building].keys()):
            groups = tree[building][room]
            room_total = sum(len(items) for items in groups.values())
            building_total += room_total

            # 房间内出现的所有性别（去掉空值）。
            # 同时出现「男」和「女」→ 混住。
            genders = {
                item.gender.strip()
                for items in groups.values()
                for item in items
                if item.gender.strip() != ''
            }
            is_mixed = '男' in genders and '女' in genders

            capacity = capacities.get((building, room), DEFAULT_CAPACITY)

            rooms_out.append({
                'room': room,
                'total': room_total,
                'capacity': capacity,
                # 超员：人数 > 容量（等于不算）
                'overCapacity': room_total > capacity,
                'isMixed': is_mixed,
                'genders': sorted(genders),
                'classes': [
                    {
                        'className': class_name,
                        'students': [_brief(item) for item in groups[class_name]],
                    }
                    for class_name in sorted(groups.keys())
                ],
            })
        buildings.append({
            'building': building,
            'total': building_total,
            'rooms': rooms_out,
        })

    return {
        'ok': True,
        'total': len(students),
        'buildings': buildings,
        'unassigned': {
            'total': len(unassigned),
            'students': [_brief(item) for item in sorted(unassigned, key=lambda s: (s.class_name, s.student_no))],
        },
    }


class MoveIn(BaseModel):
    ids: list[str] = Field(..., min_length=1)
    building: str = Field(..., min_length=1)
    room: str = Field(..., min_length=1)


@router.post('/move')
def move(
    payload: MoveIn,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> dict:
    """
    批量换宿舍：**只改宿舍楼和房间号**。

    用户确认：床号和住宿费不动（`dorm_fee` 不碰）。

    ## 权限

    和查看一样 —— 只有自己班的学生能被改。
    ids 里混进别人的学生时，那些直接跳过并在 `skipped` 里报出来，
    不让整批失败（老师可能界面刷新慢，勾到了旧数据）。
    """
    building = payload.building.strip()
    room = payload.room.strip()
    if building == '' or room == '':
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='宿舍楼和房间号都不能为空',
        )
    if len(building) > 64 or len(room) > 64:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='宿舍楼或房间号太长（最多 64 字）',
        )

    wanted: list[uuid.UUID] = []
    for raw in payload.ids:
        try:
            wanted.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError):
            continue
    if not wanted:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='没有有效的学生')

    query = select(Student).where(Student.id.in_(wanted))
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)
    students = list(db.scalars(query).all())

    allowed = {student.id for student in students}
    skipped = [str(item) for item in wanted if item not in allowed]

    # ---- 男女不能混住（用户要求）----
    #
    # 分三步判断：
    #   ① 目标宿舍**已经有人住**：看他们是什么性别
    #   ② 要调进去的人自己有性别
    #   ③ 两者冲突 → 拒绝
    #
    # **减少人数不受限制**（用户确认）：如果一个宿舍已经混住了，
    # 允许把人调出去清理，只有"往里加人"才检查性别。
    _check_gender_conflict(db, building, room, students, user)

    # 记下**原值**再改 —— 审计日志里带 before/after。
    #
    # 这次踩过的坑：写测试时直接改库、先记 id 再"恢复"时硬编码了房间号，
    # 把两个学生的原房间覆盖没了，事后查遍数据库和日志都找不回来。
    # 所以换宿舍必须留痕，改错了能照着恢复。
    changes: list[dict[str, str]] = []
    for student in students:
        before = f'{student.dorm_building} {student.dorm_room}'.strip()
        after = f'{building} {room}'
        if before == after:
            continue   # 本来就在这，不算改动
        changes.append({
            'studentNo': student.student_no,
            'name': student.name,
            'from': before,
            'to': after,
        })
        student.dorm_building = building
        student.dorm_room = room
        # dorm_building_id / dorm_room_id 是字典外键，这里**不猜** ——
        # 手输的房间号在字典里未必存在，写一个错的 id 反而更糟。
        student.dorm_building_id = None
        student.dorm_room_id = None

    if changes:
        write_audit(
            db, user,
            action='dorm.move',
            target_label=f'{len(changes)} 名学生 → {building} {room}',
            detail={'building': building, 'room': room, 'changes': changes},
        )

    db.commit()

    return {
        'ok': True,
        'moved': len(students),
        'changed': len(changes),
        'skipped': skipped,
        'message': f'{len(students)} 名学生已调到 {building} {room}',
    }


class CapacityIn(BaseModel):
    building: str = Field(..., min_length=1)
    room: str = Field(..., min_length=1)
    capacity: int = Field(..., ge=1, le=50)


@router.post('/set-capacity')
def set_capacity(
    payload: CapacityIn,
    db: Session = Depends(get_db),
    # **只有管理员能改容量**（用户确认）——
    # 容量是客观事实（401 就是 6 人间），不该随老师个人想法变。
    user=Depends(require_admin),
    _=Depends(require_password_changed),
) -> dict:
    """
    设置某个房间的容量上限。

    ## 为什么不给 911 个房间都存一行

    绝大多数房间是标准的（默认 6 人），只有少数特殊
    （比如教师发展中心可能是 2 人间）。所以只存**被改过的**那些，
    其余走 `DEFAULT_CAPACITY`。

    ## 传给默认值 = 删除覆盖

    capacity 传 6（默认值）时清掉这条记录，让它回到默认 ——
    免得表里堆一堆"设成 6 人"的无意义行。
    """
    building = payload.building.strip()
    room = payload.room.strip()

    existing = db.scalar(
        select(DormCapacity).where(
            DormCapacity.building == building,
            DormCapacity.room == room,
        )
    )

    if payload.capacity == DEFAULT_CAPACITY:
        # 回到默认：删掉覆盖值
        if existing is not None:
            db.delete(existing)
            write_audit(
                db, user, action='dorm.capacity',
                target_label=f'{building} {room} 恢复默认 {DEFAULT_CAPACITY} 人',
                detail={'building': building, 'room': room, 'capacity': DEFAULT_CAPACITY},
            )
            db.commit()
        return {
            'ok': True,
            'capacity': DEFAULT_CAPACITY,
            'message': f'{building} {room} 恢复默认（{DEFAULT_CAPACITY} 人）',
        }

    if existing is None:
        existing = DormCapacity(building=building, room=room, capacity=payload.capacity,
                                updated_by=user.username)
        db.add(existing)
    else:
        existing.capacity = payload.capacity
        existing.updated_by = user.username

    write_audit(
        db, user, action='dorm.capacity',
        target_label=f'{building} {room} 容量设为 {payload.capacity} 人',
        detail={'building': building, 'room': room, 'capacity': payload.capacity},
    )
    db.commit()

    return {
        'ok': True,
        'capacity': payload.capacity,
        'message': f'{building} {room} 最多住 {payload.capacity} 人',
    }


class ExportRoom(BaseModel):
    """导出时选中的一间宿舍。"""

    building: str = Field(..., min_length=1)
    room: str = Field(..., min_length=1)


class ExportIn(BaseModel):
    # 选中的宿舍（用户要求：导出前先选，不是一次性全导）
    #
    # 每项是 (宿舍楼, 房间号)。空列表 = 什么都不导（前端会拦住，后端也兜一道）。
    rooms: list[ExportRoom] = Field(default_factory=list)
    # 辅导员电话：班级名 → 电话。
    #
    # **不落库**（用户明确要求"不保存"）—— 每次导出时前端弹窗让老师填，
    # 填完随请求传上来，只用于这一次生成。
    counselorPhones: dict[str, str] = Field(default_factory=dict)


@router.get('/counselors')
def list_counselors(
    building: str | None = None,
    room: str | None = None,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> dict:
    """
    列出「导出时可能需要填辅导员电话」的班级。

    导出前前端调一次，弹窗里列出来让老师填电话。

    ## 可以按宿舍过滤

    用户要求「辅导员电话列表跟着选中的宿舍变」：
    勾了 4号公寓 329室，就只列出那间宿舍里出现的班。
    `building` / `room` 都不传时返回全部（弹窗刚打开、还没勾任何宿舍时用）。

    同一个班有多个人、辅导员写了不同名字时，取**第一个非空**的
    —— 一个班一个辅导员（用户确认）。
    """
    query = select(Student)
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)
    if building is not None and building.strip() != '':
        query = query.where(Student.dorm_building == building.strip())
    if room is not None and room.strip() != '':
        query = query.where(Student.dorm_room == room.strip())
    students = list(db.scalars(query).all())

    by_class: dict[str, str] = {}
    for student in students:
        # 未分配的学生不印门牌，他们的班也不用填电话
        if _is_unassigned(student):
            continue
        class_name = (student.class_name or '').strip()
        if class_name == '':
            continue
        if class_name not in by_class:
            by_class[class_name] = ''
        if by_class[class_name] == '':
            by_class[class_name] = (student.counselor or '').strip()

    return {
        'ok': True,
        'classes': [
            {'className': name, 'counselor': by_class[name]}
            for name in sorted(by_class)
        ],
    }


@router.post('/export')
def export(
    payload: ExportIn,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
):
    """
    导出「宿舍门牌」—— 用学校的 Word 模板，**每间宿舍一页**，合成一个文档。

    ## 只导出选中的宿舍（用户要求）

    不是一次性全导 —— 老师先在弹窗里勾宿舍，勾哪几间就导哪几间。
    `rooms` 为空时直接报错，不静默导全部。

    ## 为什么是 Word 不是 Excel

    门牌是贴在宿舍门上的，学校给了固定版式（A4 横向、照片格 + 姓名职务电话）。
    用户要求「所有宿舍合成一个 word」，打印一次、剪开贴。

    ## 按人数自动选模板

    ≤6 人用 `学生宿舍门牌（6人）.docx`，>6 人用 `（8人）.docx`（用户确认）。
    超过 8 人就用 8 人版分多页。

    ## 顺序

    宿舍楼 → 房间号（用户确认）—— 打印出来按楼分好叠，方便去贴。

    ## 未分配的学生不印

    「未分配」不是一间真实的宿舍，没有门牌可贴。
    """
    from urllib.parse import quote

    from ..doorplate import build_doorplates, rooms_from_students

    # 选中的宿舍：(楼, 房间) 集合
    wanted = {
        (item.building.strip(), item.room.strip())
        for item in payload.rooms
        if item.building.strip() != '' and item.room.strip() != ''
    }
    if not wanted:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='请至少选择一间宿舍再生成门牌。',
        )

    query = select(Student)
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        query = query.where(scope)
    # 只取选中楼里的学生（楼可能有多间，用 in_ 收窄一次）
    buildings = {building for building, _ in wanted}
    query = query.where(Student.dorm_building.in_(buildings))

    students = list(db.scalars(
        query.order_by(Student.dorm_building, Student.dorm_room, Student.student_no)
    ).all())

    # 再按 (楼, 房间) 精确过滤 —— 上面只收窄了楼
    students = [
        item for item in students
        if (item.dorm_building.strip(), item.dorm_room.strip()) in wanted
    ]

    # 未分配的跳过（没门牌可贴）
    printable = [item for item in students if not _is_unassigned(item)]
    if not printable:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='选中的宿舍里没有学生，无法生成门牌。',
        )

    rooms = rooms_from_students(printable)

    # 把前端弹窗里填的辅导员电话塞进去。
    #
    # 电话是**本次导出临时填的**，不落库。没填的班级保持空字符串。
    for room in rooms:
        for item in room.classes:
            phone = (payload.counselorPhones.get(item.className) or '').strip()
            if phone != '':
                item.counselorPhone = phone

    try:
        content = build_doorplates(rooms)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f'生成门牌失败：{exc}',
        ) from exc

    # 文件名用**选中的间数** —— 老师一次可能只导几间，
    # 用间数比用楼名更容易区分批次。
    filename = f'宿舍门牌-{len(wanted)}间.docx'
    return Response(
        content=content,
        media_type='application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        headers={
            'content-disposition': f"attachment; filename*=UTF-8''{quote(filename)}",
            'cache-control': 'no-store',
        },
    )
