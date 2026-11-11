"""
SQLAlchemy 模型（对应 schema.sql 的 6 张表）。

## 和 schema.sql 的关系

`schema.sql` 是**权威**：表、索引、约束都在那里定义。
这里的模型只是 Python 侧的映射，**不负责建表**（不用 Base.metadata.create_all）。

好处：索引和约束只会有一份定义（在 SQL 里），不会出现「模型改了但库里没改」。

## 命名

数据库用 snake_case，模型属性也用 snake_case。
API 层通过 Pydantic 的 alias 转成前端习惯的 camelCase。
"""
from __future__ import annotations

import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    BigInteger, Boolean, DateTime, ForeignKey, Integer, Numeric, SmallInteger, String, Text,
    UniqueConstraint, func,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID as PgUUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    """所有模型的基类。"""


class DictVersion(Base):
    """字典版本：每次采集/导入生成一个新版本。"""

    __tablename__ = 'dict_version'

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())
    # jw=教务采集 / excel=宿舍导入 / catalog=专业目录
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    note: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    # 全表只有一个 true（靠 uniq_dict_current 保证）
    is_current: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)

    nodes: Mapped[list[DictNode]] = relationship(
        back_populates='version', cascade='all, delete-orphan')


class DictNode(Base):
    """字典节点：校区/学院/专业/班级/宿舍楼/宿舍号/专业代码四层。"""

    __tablename__ = 'dict_node'

    id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True,
                                          default=uuid.uuid4)
    version_id: Mapped[int] = mapped_column(
        BigInteger, ForeignKey('dict_version.id', ondelete='CASCADE'), nullable=False)

    # campus / college / major / class / dormBuilding / dormRoom
    # majorSection / majorCategory / majorClass / majorCode
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    parent_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='CASCADE'), nullable=True)

    external_id: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    # 仅宿舍号：床位数
    capacity: Mapped[int | None] = mapped_column(SmallInteger, nullable=True)
    # 仅宿舍楼：'男' / '女' / ''（房间继承所属楼）
    gender_limit: Mapped[str | None] = mapped_column(String(8), nullable=True)

    version: Mapped[DictVersion] = relationship(back_populates='nodes')


class Student(Base):
    """学生资料主表。"""

    __tablename__ = 'student'

    id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True,
                                          default=uuid.uuid4)

    # ===== 字典关联 =====
    campus_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    college_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    major_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    class_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    dorm_building_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    dorm_room_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)
    major_code_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='SET NULL'), nullable=True)

    # ===== 名字快照 =====
    campus: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    college: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    major: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    class_name: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    dorm_building: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    dorm_room: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    major_code: Mapped[str] = mapped_column(String(64), nullable=False, default='')

    # ===== 基础信息 =====
    student_no: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    former_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    id_card: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    gender: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    nation: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    birthday: Mapped[str] = mapped_column(String(16), nullable=False, default='')
    political: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    phone: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    photo: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    counselor: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    head_teacher: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    class_duty: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    school_length: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    edu_level: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    enroll_status: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    league_at: Mapped[str] = mapped_column(String(16), nullable=False, default='')
    party_at: Mapped[str] = mapped_column(String(16), nullable=False, default='')

    # ===== 招生信息 =====
    exam_province: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    source_kind: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    admit_kind: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    middle_school: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    enroll_score: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    exam_no: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    notice_no: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    enroll_month: Mapped[str] = mapped_column(String(16), nullable=False, default='')
    enroll_year: Mapped[str] = mapped_column(String(16), nullable=False, default='')
    current_grade: Mapped[str] = mapped_column(String(16), nullable=False, default='')

    # ===== 户籍与地址 =====
    id_card_address: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    hukou_address: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    home_address: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    birthplace: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    hukou_kind: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    police_station: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    xinjiang_hukou: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    south_xinjiang: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    bingtuan_hukou: Mapped[str] = mapped_column(String(8), nullable=False, default='')

    # ===== 家校联系 =====
    family_kind: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    father_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    father_phone: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    father_work: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    mother_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    mother_phone: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    mother_work: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    guardian_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    guardian_phone: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    village_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    village_phone: Mapped[str] = mapped_column(String(32), nullable=False, default='')

    # ===== 社媒 =====
    wechat: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    qq: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    douyin: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    xiaohongshu: Mapped[str] = mapped_column(String(64), nullable=False, default='')

    # ===== 资助与缴费 =====
    bank_card: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    bank_no: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    bank_name: Mapped[str] = mapped_column(String(128), nullable=False, default='')
    tuition_fee: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    dorm_fee: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    book_fee: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    disabled: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    dibao: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    poverty_monitor: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    veteran: Mapped[str] = mapped_column(String(8), nullable=False, default='')
    difficulty_level: Mapped[str] = mapped_column(String(32), nullable=False, default='')
    grant_level: Mapped[str] = mapped_column(String(32), nullable=False, default='')

    # ===== 备注 =====
    note: Mapped[str] = mapped_column(Text, nullable=False, default='')

    # ===== 审计 =====
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())
    updated_by: Mapped[uuid.UUID | None] = mapped_column(PgUUID(as_uuid=True), nullable=True)

    photos: Mapped[list[Photo]] = relationship(
        back_populates='student', cascade='all, delete-orphan')


class Account(Base):
    """
    小石工账号（老师和管理员）。

    ## role

    | 值 | 能做什么 |
    |---|---|
    | `'admin'`   | 管账号、分配班级；数据上**不做班级限制** |
    | `'teacher'` | 只能看/改被分配班级的学生 |

    ## password_hash

    格式 `pbkdf2_sha256$迭代次数$盐$哈希`（见 `app/security.py`）。
    用标准库 `hashlib.pbkdf2_hmac`，不引入 bcrypt 之类要编译的依赖。
    """

    __tablename__ = 'account'

    id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True,
                                          default=uuid.uuid4)
    username: Mapped[str] = mapped_column(String(64), nullable=False)
    password_hash: Mapped[str] = mapped_column(String(256), nullable=False)
    display_name: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    role: Mapped[str] = mapped_column(String(16), nullable=False, default='teacher')
    disabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # 首次登录必须改密码。
    #
    # 批量导入建的号用系统生成的随机初始密码，那份密码清单要经微信转发，
    # 属于"传过手的密码"。所以第一次登录必须改成自己的 —— 用完即废。
    must_change_password: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default='false')
    # 账号来源：`manual` 界面/脚本创建，`import` 批量导入
    source: Mapped[str] = mapped_column(
        String(32), nullable=False, default='', server_default='')
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())
    last_login_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True)


class AccountClass(Base):
    """
    账号 ↔ 班级 的授权关系。

    ## 为什么存 `dict_node.id` 而不是班级名

    `student.class_name` 存的是**名字快照**（「大数据高25-1班」），
    因为导出给人看时直接可读。但它会随班级改名而失效 ——
    如果权限也按名字关联，学校改个班名，老师的权限就悄悄没了。

    所以这里存 `dict_node.id`（班级节点的 UUID）。
    查询时先把这个 id 翻译成当前的名字，再拿去过滤 `student.class_name`。

    ## 一个老师多个班

    一对多：同一个 account_id 可以有多行。
    """

    __tablename__ = 'account_class'

    id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True,
                                          default=uuid.uuid4)
    account_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('account.id', ondelete='CASCADE'), nullable=False)
    # 班级节点 id —— **dict_node.id 是 UUID**（实测确认，不是自增整数）
    class_node_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('dict_node.id', ondelete='CASCADE'), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())


class Photo(Base):
    """照片元数据；文件存磁盘。"""

    __tablename__ = 'photo'
    id: Mapped[uuid.UUID] = mapped_column(PgUUID(as_uuid=True), primary_key=True,
                                          default=uuid.uuid4)
    student_id: Mapped[uuid.UUID] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('student.id', ondelete='CASCADE'), nullable=False)
    object_key: Mapped[str] = mapped_column(String(256), nullable=False)
    mime_type: Mapped[str] = mapped_column(String(64), nullable=False, default='image/jpeg')
    size_bytes: Mapped[int] = mapped_column(BigInteger, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())

    student: Mapped[Student] = relationship(back_populates='photos')


class AuditLog(Base):
    """操作日志：只记写操作，不记查询。"""

    __tablename__ = 'audit_log'

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    account_id: Mapped[uuid.UUID | None] = mapped_column(
        PgUUID(as_uuid=True), ForeignKey('account.id', ondelete='SET NULL'), nullable=True)
    username: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    target_id: Mapped[uuid.UUID | None] = mapped_column(PgUUID(as_uuid=True), nullable=True)
    target_label: Mapped[str] = mapped_column(String(256), nullable=False, default='')
    detail: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    ip: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())

class DormCapacity(Base):
    """
    宿舍容量覆盖值。

    ## 为什么单独一张表，而不是给 911 个房间都写一行

    「每个宿舍单独设」是用户选的方案，但绝大多数房间都是标准的，
    真正特殊的没几间（教师发展中心可能是 2 人间）。
    所以**只存被显式改过的那些**，其余按 `DEFAULT_CAPACITY` 算。

    ## 为什么存名称而不是 dict_node 外键

    `student.dorm_building` / `dorm_room` 本来就是名称快照，
    而且是手输进来的（外键会被清成 NULL）。挂外键的话，
    "给一个字典里没有的房间设容量"会直接失败。
    保持和 student 表同一套写法，比对时不用做任何转换。
    """

    __tablename__ = 'dorm_capacity'
    __table_args__ = (
        UniqueConstraint('building', 'room', name='dorm_capacity_unique'),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    building: Mapped[str] = mapped_column(String(64), nullable=False)
    room: Mapped[str] = mapped_column(String(64), nullable=False)
    capacity: Mapped[int] = mapped_column(Integer, nullable=False)
    # 最后修改人（审计用）
    updated_by: Mapped[str] = mapped_column(String(64), nullable=False, default='')
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())


# 没设过容量的房间按这个数算（用户确认默认 6 人）
DEFAULT_CAPACITY = 6


class DictValue(Base):
    """扁平字典：民族 / 入学年级 / 当前年级。

    没有层级，只是一个值列表 —— 所以不放在 dict_node 里。
    也不参与教务采集的整批替换（那些只换 dict_node）。
    """

    __tablename__ = 'dict_value'

    category: Mapped[str] = mapped_column(String(32), primary_key=True)
    value: Mapped[str] = mapped_column(String(64), primary_key=True)
    sort_order: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now())
