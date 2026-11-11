"""
学生资料的增删改查。

## 认证

现在**未加认证**（`current_user` 返回 None）。所有路由都挂了
`Depends(require_password_changed)`，以后实现认证只改 `deps.py`，这里不用动。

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
from ..deps import get_current_user, require_password_changed
from ..permissions import class_scope_condition, require_student_access
from ..models_sql import DictNode, DictVersion, Student
from ..text_clean import clean_payload
from ..schemas import (
    StudentCreateSchema, StudentListOut, StudentOutSchema, StudentQuerySchema,
    StudentUpdateSchema,
)

router = APIRouter(prefix='/students', tags=['students'])

# 唯一字段 → (数据库列, 中文名)
#
# 需求清单里标了「数据库唯一」的 10 个字段。
# 空值不参与检查（多个学生都没填微信号是合法的）。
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

# 必填字段 → 中文名（需求清单）
#
# 新增时由 Pydantic 的 StudentCreateSchema 拦（Field(...)）；
# **修改时要单独检查** —— PATCH 的字段全是可选的，
# 传 `{"gender": ""}` 能把必填字段清空。
REQUIRED_FIELDS: list[tuple[str, str]] = [
    ('student_no', '学号'),
    ('name', '姓名'),
    ('id_card', '身份证号'),
    ('gender', '性别'),
    ('nation', '民族'),
    ('phone', '本人联系电话'),
    ('enroll_month', '入学年月'),
    ('enroll_year', '入学年级'),
    ('current_grade', '当前年级'),
    ('college', '学院'),
    ('major', '专业'),
    ('major_code', '专业代码'),
    ('class_name', '班级'),
    ('campus', '校区'),
    ('dorm_building', '宿舍楼'),
    ('dorm_room', '宿舍号'),
    ('counselor', '辅导员姓名'),
    ('head_teacher', '班主任姓名'),
    ('school_length', '学制'),
    ('edu_level', '学历层次'),
    ('enroll_status', '学籍状态'),
]


def _check_required(merged: dict) -> None:
    """检查必填字段没有空值。给 PATCH 用（新增由 Pydantic 拦）。"""
    missing = [
        label for col, label in REQUIRED_FIELDS
        if str(merged.get(col) or '').strip() == ''
    ]
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f'以下必填字段不能为空：{"、".join(missing)}',
        )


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
    user=Depends(require_password_changed),
) -> StudentListOut:
    """
    列表查询（分页 + 6 项筛选）。

    筛选规则和易班界面一致：学院/专业/班级精确匹配，学号/姓名/身份证**模糊匹配**。
    空值不参与筛选。

    ## 权限

    老师**只能看到被授权班级**的学生。这个条件拼进 `WHERE`，
    而不是查出来再过滤 —— 否则 `total` 会算全校、分页也会乱，
    而且一旦某处忘了过滤就是越权。
    """
    conditions = []
    # 班级权限：管理员返回 None（不限），老师返回授权班级条件
    scope = class_scope_condition(Student.class_name, user)
    if scope is not None:
        conditions.append(scope)
    if q.college.strip():
        conditions.append(Student.college == q.college.strip())
    if q.major.strip():
        conditions.append(Student.major == q.major.strip())
    if q.class_name.strip():
        # **支持多选**：逗号分隔。「大数据25班,大数据24-1班」
        #
        # 在校证明那边老师常常要一次给 8~9 个班开证明，
        # 一个一个班查太慢。这里把多选拆开用 IN 一次查完。
        #
        # 单个班级的老用法（不带逗号）走同一条路，只是列表长度是 1。
        wanted = [item.strip() for item in q.class_name.split(',') if item.strip() != '']
        if len(wanted) == 1:
            conditions.append(Student.class_name == wanted[0])
        elif wanted:
            conditions.append(Student.class_name.in_(wanted))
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
    user=Depends(require_password_changed),
) -> StudentOutSchema:
    """新增学生。"""
    # **先清理再校验** —— 否则「张 梦想」和「张梦翔」会被当成两个不同的人，
    # 唯一性校验、班级匹配、字典匹配全部对不上（用户反馈的实际问题）。
    payload = clean_payload(body.model_dump())
    # 只能往自己被授权的班里加人，否则老师能往任何班里塞学生
    require_student_access(user, str(payload.get('class_name') or ''))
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
    user=Depends(require_password_changed),
) -> StudentOutSchema:
    """单个学生详情。"""
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')
    # 越权返回 403 而不是 404：老师才知道「这不是我的班」，见 require_student_access
    require_student_access(user, student.class_name)
    return StudentOutSchema.model_validate(student)


@router.patch('/{student_id}', response_model=StudentOutSchema)
def update_student(
    student_id: uuid.UUID,
    body: StudentUpdateSchema,
    request: Request,
    db: Session = Depends(get_db),
    user=Depends(require_password_changed),
) -> StudentOutSchema:
    """
    修改学生（只传要改的字段）。

    修改前先记下旧值，改完把 diff 写进操作日志 —— 这是审计的核心。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')
    # ① 原有班级必须在授权范围内
    require_student_access(user, student.class_name)

    changes = body.model_dump(exclude_unset=True)
    if not changes:
        return StudentOutSchema.model_validate(student)
    # **先清理再算 diff** —— 这样操作日志里记的就是清理后的值，
    # 不会出现「改前 '张 梦翔'、改后 '张梦翔'」这种看着像真改了什么的噪音。
    changes = clean_payload(changes)
    # ② 如果要把学生改到**别的班**，目标班也必须在授权范围内 ——
    #    否则老师能把学生"挪"进自己班再改，等于绕过隔离
    if 'class_name' in changes:
        require_student_access(user, str(changes.get('class_name') or ''))

    # 先记下**用户真正传的字段**的旧值。
    #
    # 必须在 _fill_dict_ids 之前取 —— 那个函数会往 changes 里追加
    # campus_id / class_id 这类字典外键，它们不在用户请求里，
    # 如果之后再用 changes 的键去 before 里取，就会 KeyError: 'campus_id'（踩过）。
    user_fields = list(changes.keys())
    before = {k: getattr(student, k) for k in user_fields}

    # 「改完之后这条记录长什么样」—— 用**全部列**的现值打底，再盖上新值。
    #
    # 不能只装唯一字段：_check_required 要读 name/gender/nation 这些，
    # 只装唯一字段会让它们全部「缺失」，误报「必填字段不能为空」（踩过）。
    merged = {col.name: getattr(student, col.name) for col in Student.__table__.columns}
    merged.update(changes)

    _fill_dict_ids(db, changes)
    _check_required(merged)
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

    # 身份证号变了 → 照片文件要跟着改名（照片按身份证号命名，需求）。
    #
    # 只在「本来就有照片」且「身份证号真的变了」时才动，
    # 改名失败不影响保存（数据库里的 photo 字段仍指向能读到的文件）。
    if 'id_card' in user_fields and before.get('id_card') != student.id_card and student.photo:
        _rename_photo_for_new_id_card(student, str(before.get('id_card') or ''))

    # 变更明细只记**用户改的字段**，不记内部外键的自动刷新 ——
    # 那些是派生的，记进日志只会让审计看不懂。
    diff = {
        k: {'old': _jsonable(before[k]), 'new': _jsonable(getattr(student, k))}
        for k in user_fields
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
    user=Depends(require_password_changed),
) -> dict:
    """
    删除学生。

    **删除前记完整快照** —— 万一误删，能从日志里把记录恢复回来。

    同时删掉磁盘上的**照片文件**（需求）：数据库记录级联删了，
    文件留着只会越积越多。注意这意味着照片**无法从日志恢复**，
    只能恢复学生资料本身。
    """
    student = db.get(Student, student_id)
    if student is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='学生不存在')
    # 删别人的学生是最容易出事的一步：必须校验班级
    require_student_access(user, student.class_name)

    snapshot = _snapshot(student)
    label = f'{student.name}（{student.student_no}）'
    photo_key = student.photo

    db.delete(student)
    write_audit(
        db, user, action='student.delete',
        target_id=student_id, target_label=label,
        detail={'snapshot': snapshot},
        ip=_client_ip(request),
    )
    db.commit()

    # 数据库提交成功后再删文件 ——
    # 反过来的话，万一提交失败，文件没了但记录还在，照片就永久丢了。
    _remove_photo_file(photo_key)

    return {'ok': True, 'deleted': label}


# ---------------------------------------------------------------------------
# 辅助
# ---------------------------------------------------------------------------

def _remove_photo_file(key: str) -> None:
    """
    删掉照片文件。文件不存在 / 删不掉都不报错 ——
    删除学生这个动作本身已经成功了，不能因为文件问题让用户看到失败。
    """
    if not key:
        return

    from pathlib import Path

    from ..config import get_settings

    try:
        path = Path(get_settings().photo_dir) / key
        path.unlink(missing_ok=True)
    except OSError:
        pass


def _rename_photo_for_new_id_card(student: Student, old_id_card: str) -> None:
    """
    身份证号改了 → 照片文件跟着改成新的身份证号命名（需求）。

    ## 为什么需要

    照片按身份证号命名（`650102...1234.jpg`）。身份证号一改，
    文件名就对不上了 —— 以后按身份证号找照片会找不到。

    ## 失败不影响保存

    改名只是「让文件名和身份证号对齐」，名字没对上照片**照样能显示**
    （数据库里 `student.photo` 记的是实际文件名）。
    所以这里所有异常都吞掉，只写一条日志 ——
    不能因为改名失败就把用户的保存整个回滚。
    """
    from pathlib import Path

    from ..config import get_settings

    current = student.photo
    if not current:
        return

    root = get_settings().photo_dir
    old_path = Path(root) / current
    if not old_path.is_file():
        return

    suffix = old_path.suffix
    new_key = f'{student.id_card}{suffix}'
    if new_key == current:
        return

    new_path = Path(root) / new_key
    try:
        # 目标已存在（极少见：身份证号被清空后重建）→ 覆盖
        old_path.replace(new_path)
    except OSError:
        return

    student.photo = new_key
    # 顺带更新 photo 表里的记录，保持一致
    for row in student.photos:
        row.object_key = new_key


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
