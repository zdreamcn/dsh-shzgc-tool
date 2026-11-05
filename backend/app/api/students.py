"""
学生资料的增删改查。

## 认证

现在**未加认证**（`current_user` 返回 None）。所有路由都挂了
`Depends(get_current_user)`，以后实现认证只改 `deps.py`，这里不用动。

## 唯一性

数据库有 10 个部分唯一索引（空值不算重复）。这里在写入前**先查一次**，
给出友好提示「学号「2025001」已被 张三（2025002）使用」，
而不是把数据库的 IntegrityError 直接抛给用户。

并发下仍可能撞上（两个人同时提交同一学号），所以**还要捕获 IntegrityError** 兜底。

## 字典 ID 自动填充

前端只传名字快照（`className: '大数据高25-1班'`），
服务端按名字去**当前字典版本**里反查 ID 填进去。
这样前端不用管 ID，字典换了版本也不用改前端。
"""
from __future__ import annotations

import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from sqlalchemy import and_, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..audit import write_audit
from ..db import get_db
from ..deps import get_current_user
from ..models_sql import DictNode, DictVersion, Student
from ..schemas import (
    StudentCreateSchema, StudentListOut, StudentOutSchema, StudentQuerySchema,
    StudentUpdateSchema,
)

router = APIRouter(prefix='/students', tags=['students'])

# 唯一字段 → (数据库列, 中文名)
UNIQUE_FIELDS: list[tuple[str, str]] = [
    ('student_no', '学号'),
    ('id_card', '身份证号'),
    ('phone', '本人联系电话'),
    ('wechat', '微信号'),
    ('qq', 'QQ号'),
    ('douyin', '抖音号'),
    ('xiaohongshu', '小红书账号'),
    ('exam_no', '考生号'),
    ('notice_no', '通知书编号'),
    ('bank_card', '本人社保卡/银行卡号'),
]

# 名字快照 → 对应的字典 kind 与外键列
DICT_FIELDS: list[tuple[str, str, str]] = [
    # (学生表的名字列, 字典 kind, 学生表的 id 列)
    ('campus', 'campus', 'campus_id'),
    ('college', 'college', 'college_id'),
    ('major', 'major', 'major_id'),
    ('class_name', 'class', 'class_id'),
    ('dorm_building', 'dormBuilding', 'dorm_building_id'),
    ('dorm_room', 'dormRoom', 'dorm_room_id'),
    ('major_code', 'majorCode', 'major_code_id'),
]


def _current_version(db: Session) -> DictVersion | None:
    return db.scalar(select(DictVersion).where(DictVersion.is_current.is_(True)))


def _fill_dict_ids(db: Session, payload: dict) -> None:
    """
    按名字快照反查字典 ID，写回 payload。

    查不到就置 None —— 不报错。因为字典可能还没导入，
    或者本地录的班级名教务里没有（真实会发生）。
    """
    version = _current_version(db)
    for name_col, kind, id_col in DICT_FIELDS:
        name_value = (payload.get(name_col) or '').strip()
        if name_value == '' or version is None:
            payload[id_col] = None
            continue
        stmt = select(DictNode.id).where(
            DictNode.version_id == version.id,
            DictNode.kind == kind,
            DictNode.name == name_value,
        ).limit(1)
        payload[id_col] = db.scalar(stmt)


def _check_unique(db: Session, payload: dict, exclude_id: uuid.UUID | None = None) -> None:
    """
    检查 10 个唯一字段。发现重复直接抛 400，并说清是哪个字段、被谁占用。

    空值跳过 —— 多个学生都没填 QQ 是合法的。
    """
    for col, label in UNIQUE_FIELDS:
        value = (payload.get(col) or '').strip()
        if value == '':
            continue
        stmt = select(Student).where(getattr(Student, col) == value)
        if exclude_id is not None:
            stmt = stmt.where(Student.id != exclude_id)
        existing = db.scalar(stmt.limit(1))
        if existing is not None:
            who = f'{existing.name}（{existing.student_no}）'
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'{label}「{value}」已被 {who} 使用',
            )


def _check_dorm(db: Session, payload: dict, exclude_id: uuid.UUID | None = None) -> None:
    """
    宿舍校验：
      ① 房间所属楼的性别限制要与学生性别一致
      ② 房间不能超过床位数（需求：满了不许分配）

    只有填了宿舍号才检查。
    """
    room_id = payload.get('dorm_room_id')
    if room_id is None:
        return

    room = db.get(DictNode, room_id)
    if room is None or room.kind != 'dormRoom':
        return

    # ① 性别限制：房间继承所属宿舍楼
    building = db.get(DictNode, room.parent_id) if room.parent_id else None
    limit = (building.gender_limit or '') if building is not None else ''
    gender = (payload.get('gender') or '').strip()
    if limit != '' and gender != '' and gender != limit:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'{building.name}限{limit}生，当前学生性别为{gender}',
        )

    # ② 床位上限
    if room.capacity is not None and room.capacity > 0:
        stmt = select(func.count()).select_from(Student).where(Student.dorm_room_id == room_id)
        if exclude_id is not None:
            stmt = stmt.where(Student.id != exclude_id)
        occupied = db.scalar(stmt) or 0
        if occupied >= room.capacity:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f'{room.name}已满（{occupied}/{room.capacity}）',
            )


@router.get('', response_model=StudentListOut)
def list_students(
    q: StudentQuerySchema = Depends(),
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> StudentListOut:
    """
    列表查询（分页 + 6 项筛选）。

    筛选规则和易班界面一致：学院/专业/班级精确匹配，学号/姓名/身份证**模糊匹配**。
    空值不参与筛选。
    """
    conditions = []
    if q.college.strip():
        conditions.append(Student.college == q.college.strip())
    if q.major.strip():
        conditions.append(Student.major == q.major.strip())
    if q.class_name.strip():
        conditions.append(Student.class_name == q.class_name.strip())
    # 模糊匹配：用 ilike（大小写不敏感），身份证里的 X 也能命中
    if q.student_no.strip():
        conditions.append(Student.student_no.ilike(f'%{q.student_no.strip()}%'))
    if q.name.strip():
        conditions.append(Student.name.ilike(f'%{q.name.strip()}%'))
    if q.id_card.strip():
        conditions.append(Student.id_card.ilike(f'%{q.id_card.strip()}%'))

    where = and_(*conditions) if conditions else None

    total = db.scalar(
        select(func.count()).select_from(Student).where(where) if where is not None
        else select(func.count()).select_from(Student)
    ) or 0

    stmt = select(Student).order_by(Student.student_no)
    if where is not None:
        stmt = stmt.where(where)
    stmt = stmt.offset((q.page - 1) * q.page_size).limit(q.page_size)
    rows = db.scalars(stmt).all()

    return StudentListOut(
        total=total,
        page=q.page,
        page_size=q.page_size,
        items=[StudentOutSchema.model_validate(row) for row in rows],
    )


@router.post('', response_model=StudentOutSchema, status_code=status.HTTP_201_CREATED)
def create_student(
    body: StudentCreateSchema,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
) -> StudentOutSchema:
    """新增学生。"""
    payload = body.model_dump()
    _fill_dict_ids(db, payload)
    _check_unique(db, payload)
    _check_dorm(db, payload)

    student = Student(**payload)
    db.add(student)
    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        # 并发下仍可能撞上（两个人同时提交同一学号）
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'保存失败：有字段重复（{_explain_integrity(exc)}）',
        ) from exc

    write_audit(
        db, user, action='student.create',
        target_id=student.id,
        target_label=f'{student.name}（{student.student_no}）',
        detail={'snapshot': _snapshot(student)},
        ip=_client_ip(request),
    )
    db.commit()
    db.refresh(student)
    return StudentOutSchema.model_validate(student)


@router.get('/{student_id}', response_model=StudentOutSchema)
def get_student(
    student_id: uuid.UUID,
    db: Session = Depends(get_db),
    _user=Depends(get_current_user),
) -> StudentOutSchema:
    """单个学生详情。"""
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')
    return StudentOutSchema.model_validate(student)


@router.patch('/{student_id}', response_model=StudentOutSchema)
def update_student(
    student_id: uuid.UUID,
    body: StudentUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
) -> StudentOutSchema:
    """
    修改学生（只传要改的字段）。

    修改前先记下旧值，改完把 diff 写进操作日志 —— 这是审计的核心。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')

    changes = body.model_dump(exclude_unset=True)
    if not changes:
        return StudentOutSchema.model_validate(student)

    # 记旧值（只记实际变了的）
    before = {k: getattr(student, k) for k in changes}
    merged = {col: getattr(student, col) for col, _ in UNIQUE_FIELDS}
    merged.update(changes)

    _fill_dict_ids(db, changes)
    _check_unique(db, merged, exclude_id=student_id)
    _check_dorm(db, merged, exclude_id=student_id)

    for key, value in changes.items():
        setattr(student, key, value)

    try:
        db.flush()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'保存失败：有字段重复（{_explain_integrity(exc)}）',
        ) from exc

    diff = {
        k: {'old': _jsonable(before[k]), 'new': _jsonable(getattr(student, k))}
        for k in changes
        if _jsonable(before[k]) != _jsonable(getattr(student, k))
    }
    if diff:
        write_audit(
            db, user, action='student.update',
            target_id=student.id,
            target_label=f'{student.name}（{student.student_no}）',
            detail=diff,
            ip=_client_ip(request),
        )
    db.commit()
    db.refresh(student)
    return StudentOutSchema.model_validate(student)


@router.delete('/{student_id}', status_code=status.HTTP_200_OK)
def delete_student(
    student_id: uuid.UUID,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
) -> dict:
    """
    删除学生。

    **删除前记完整快照** —— 万一误删，能从日志里把记录恢复回来。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')

    snapshot = _snapshot(student)
    label = f'{student.name}（{student.student_no}）'

    db.delete(student)
    write_audit(
        db, user, action='student.delete',
        target_id=student_id, target_label=label,
        detail={'snapshot': snapshot},
        ip=_client_ip(request),
    )
    db.commit()
    return {'ok': True, 'deleted': label}


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------

def _snapshot(student: Student) -> dict:
    """把学生记录转成可存 JSON 的 dict（用于日志还原）。"""
    out = {}
    for col in Student.__table__.columns:
        out[col.name] = _jsonable(getattr(student, col.name))
    return out


def _jsonable(value):
    """UUID / Decimal / datetime 转成 JSON 能存的形式。"""
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Decimal):
        return str(value)
    if hasattr(value, 'isoformat'):
        return value.isoformat()
    return value


def _client_ip(request: Request) -> str:
    """取客户端 IP；经 nginx 转发时优先用 X-Forwarded-For。"""
    forwarded = request.headers.get('x-forwarded-for', '')
    if forwarded:
        return forwarded.split(',')[0].strip()
    return request.client.host if request.client else ''


def _explain_integrity(exc: IntegrityError) -> str:
    """从 IntegrityError 里认出是哪个约束（给用户看的）。"""
    text = str(exc.orig) if exc.orig is not None else str(exc)
    mapping = {
        'uniq_student_no': '学号',
        'uniq_student_idcard': '身份证号',
        'uniq_student_phone': '本人联系电话',
        'uniq_student_wechat': '微信号',
        'uniq_student_qq': 'QQ号',
        'uniq_student_douyin': '抖音号',
        'uniq_student_xhs': '小红书账号',
        'uniq_student_exam': '考生号',
        'uniq_student_notice': '通知书编号',
        'uniq_student_bank': '本人社保卡/银行卡号',
    }
    for constraint, label in mapping.items():
        if constraint in text:
            return f'{label}重复'
    return '数据冲突'
