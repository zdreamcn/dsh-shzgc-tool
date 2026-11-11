"""
Pydantic 模型（API 层）。

## 和 models.py 的区别

- `models.py` 是**数据库表结构**的 Python 映射（SQLAlchemy）
- 这个文件是 **API 请求/响应**的形状（Pydantic）

两者分开是因为：
  • API 用 camelCase（前端习惯），数据库用 snake_case
  • API 不返回 `password_hash` 这类内部字段
  • API 的校验规则比数据库更丰富（正则、必填等）
"""
from __future__ import annotations

import re
import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

# ---------------------------------------------------------------------------
# 校验规则（和前端 local-student-schema.ts 一一对应）
# ---------------------------------------------------------------------------

NAME_PATTERN = re.compile(r'^[\u4e00-\u9fa5·]{2,}$')
# 本人电话：1 开头、第二位 3~9（严格）
PHONE_PATTERN = re.compile(r'^1[3-9]\d{9}$')
# 家属电话：只要求 1 开头 11 位（宽松，和前端一致）
PHONE_LOOSE_PATTERN = re.compile(r'^1\d{10}$')
ID_CARD_PATTERN = re.compile(r'^\d{17}[\dXx]$')
WECHAT_PATTERN = re.compile(r'^[A-Za-z][-_A-Za-z0-9]{5,19}$')
QQ_PATTERN = re.compile(r'^[1-9]\d{4,10}$')
DOUYIN_PATTERN = re.compile(r'^[a-z0-9_]{4,20}$')
# 小红书号：6~15 位字母/数字/下划线（**和前端 local-student-schema.ts 保持一致**）
XHS_PATTERN = re.compile(r'^[A-Za-z0-9_]{6,15}$')
BANK_CARD_PATTERN = re.compile(r'^\d{16,19}$')
ALNUM_PATTERN = re.compile(r'^[A-Za-z0-9]+$')
# 开户行行号：12 位数字（和前端一致）
BANK_NO_PATTERN = re.compile(r'^\d{12}$')
# 开户行名称：6 个以上汉字
BANK_NAME_PATTERN = re.compile(r'^[\u4e00-\u9fa5]{6,}$')
# 中学校名：4 个以上汉字
MIDDLE_SCHOOL_PATTERN = re.compile(r'^[\u4e00-\u9fa5]{4,}$')
# 入学分数：非负数字，可带小数
SCORE_PATTERN = re.compile(r'^\d+(\.\d+)?$')


class StudentBaseSchema(BaseModel):
    """
    学生资料的业务字段。

    字段名用 camelCase（alias），前端直接传 `className` 也行、
    传 `class_name` 也行（`populate_by_name=True`）。
    """

    model_config = ConfigDict(
        str_strip_whitespace=True,
        extra='forbid',
        populate_by_name=True,
    )

    # ===== 字典名字快照 =====
    # 必填（需求）：校区
    campus: str = Field(..., min_length=1)
    # 必填（需求）：学院
    college: str = Field(..., min_length=1)
    # 必填（需求）：专业
    major: str = Field(..., min_length=1)
    class_name: str = Field(..., alias='className', min_length=1)
    dorm_building: str = Field(..., alias='dormBuilding', min_length=1)
    dorm_room: str = Field(..., alias='dormRoom', min_length=1)
    major_code: str = Field(..., alias='majorCode', min_length=1)

    # ===== 基础信息 =====
    student_no: str = Field(..., alias='studentNo', min_length=1, max_length=32)
    name: str = Field(..., min_length=1, max_length=64)
    former_name: str = Field('', alias='formerName', max_length=64)
    id_card: str = Field(..., alias='idCard', min_length=1, max_length=32)
    # 必填（需求）：性别由身份证算出，不能为空
    gender: str = Field(..., min_length=1, max_length=8)
    # 必填（需求）：民族
    nation: str = Field(..., min_length=1)
    birthday: str = ''
    political: str = ''
    # 必填（需求）：本人联系电话不能为空
    phone: str = Field(..., min_length=1, max_length=32)
    photo: str = ''
    # 必填（需求）：辅导员/班主任姓名
    counselor: str = Field(..., min_length=1)
    head_teacher: str = Field(..., alias='headTeacher', min_length=1)
    class_duty: str = Field('', alias='classDuty')
    # 必填（需求）：学制/学历/学籍状态
    school_length: str = Field(..., alias='schoolLength', min_length=1)
    edu_level: str = Field(..., alias='eduLevel', min_length=1)
    enroll_status: str = Field(..., alias='enrollStatus', min_length=1)
    league_at: str = Field('', alias='leagueAt')
    party_at: str = Field('', alias='partyAt')

    # ===== 招生信息 =====
    exam_province: str = Field('', alias='examProvince')
    source_kind: str = Field('', alias='sourceKind')
    admit_kind: str = Field('', alias='admitKind')
    middle_school: str = Field('', alias='middleSchool')
    enroll_score: Decimal | None = Field(None, alias='enrollScore')
    exam_no: str = Field('', alias='examNo')
    notice_no: str = Field('', alias='noticeNo')
    # 必填（需求）：入学年月/入学年级/当前年级
    enroll_month: str = Field(..., alias='enrollMonth', min_length=1)
    enroll_year: str = Field(..., alias='enrollYear', min_length=1)
    current_grade: str = Field(..., alias='currentGrade', min_length=1)

    # ===== 户籍与地址 =====
    id_card_address: str = Field('', alias='idCardAddress', max_length=256)
    hukou_address: str = Field('', alias='hukouAddress', max_length=256)
    home_address: str = Field('', alias='homeAddress', max_length=256)
    birthplace: str = ''
    hukou_kind: str = Field('', alias='hukouKind')
    police_station: str = Field('', alias='policeStation')
    xinjiang_hukou: str = Field('', alias='xinjiangHukou')
    south_xinjiang: str = Field('', alias='southXinjiang')
    bingtuan_hukou: str = Field('', alias='bingtuanHukou')

    # ===== 家校联系 =====
    family_kind: str = Field('', alias='familyKind')
    father_name: str = Field('', alias='fatherName')
    father_phone: str = Field('', alias='fatherPhone')
    father_work: str = Field('', alias='fatherWork')
    mother_name: str = Field('', alias='motherName')
    mother_phone: str = Field('', alias='motherPhone')
    mother_work: str = Field('', alias='motherWork')
    guardian_name: str = Field('', alias='guardianName')
    guardian_phone: str = Field('', alias='guardianPhone')
    village_name: str = Field('', alias='villageName')
    village_phone: str = Field('', alias='villagePhone')

    # ===== 社媒 =====
    wechat: str = ''
    qq: str = ''
    douyin: str = ''
    xiaohongshu: str = ''

    # ===== 资助与缴费 =====
    bank_card: str = Field('', alias='bankCard')
    bank_no: str = Field('', alias='bankNo')
    bank_name: str = Field('', alias='bankName')
    tuition_fee: str = Field('', alias='tuitionFee')
    dorm_fee: str = Field('', alias='dormFee')
    book_fee: str = Field('', alias='bookFee')
    disabled: str = ''
    dibao: str = ''
    poverty_monitor: str = Field('', alias='povertyMonitor')
    veteran: str = ''
    difficulty_level: str = Field('', alias='difficultyLevel')
    grant_level: str = Field('', alias='grantLevel')

    # ===== 备注 =====
    note: str = ''

    # -----------------------------------------------------------------------
    # 校验
    # -----------------------------------------------------------------------

    @field_validator('student_no')
    @classmethod
    def _v_student_no(cls, v: str) -> str:
        if not ALNUM_PATTERN.match(v):
            raise ValueError('学号只能输入字母、数字')
        return v

    @field_validator('name')
    @classmethod
    def _v_name(cls, v: str) -> str:
        if not NAME_PATTERN.match(v):
            raise ValueError('至少 2 个汉字，只能输入汉字和「·」')
        return v

    @field_validator('former_name', 'father_name', 'mother_name', 'guardian_name',
                     'village_name', 'counselor', 'head_teacher')
    @classmethod
    def _v_optional_name(cls, v: str) -> str:
        if v == '':
            return v
        if not NAME_PATTERN.match(v):
            raise ValueError('至少 2 个汉字，只能输入汉字和「·」')
        return v

    @field_validator('id_card')
    @classmethod
    def _v_id_card(cls, v: str) -> str:
        if not ID_CARD_PATTERN.match(v):
            raise ValueError('身份证号应为 18 位，最后一位可为 X')
        return v.upper()

    @field_validator('phone')
    @classmethod
    def _v_phone(cls, v: str) -> str:
        """本人联系电话：**必填**，要求 1 开头、第二位 3~9。"""
        if v == '':
            raise ValueError('本人联系电话不能为空')
        if not PHONE_PATTERN.match(v):
            raise ValueError('本人联系电话应为 11 位，1 开头且第二位为 3~9')
        return v

    @field_validator('father_phone', 'mother_phone', 'guardian_phone', 'village_phone')
    @classmethod
    def _v_family_phone(cls, v: str) -> str:
        """家属电话：选填，只要求 1 开头 11 位（和前端一致，比本人电话宽松）。"""
        if v == '':
            return v
        if not PHONE_LOOSE_PATTERN.match(v):
            raise ValueError('手机号应为 11 位，1 开头')
        return v

    @field_validator('wechat')
    @classmethod
    def _v_wechat(cls, v: str) -> str:
        if v == '':
            return v
        if not WECHAT_PATTERN.match(v):
            raise ValueError('微信号应为字母开头，6~20 位')
        return v

    @field_validator('qq')
    @classmethod
    def _v_qq(cls, v: str) -> str:
        if v == '':
            return v
        if not QQ_PATTERN.match(v):
            raise ValueError('QQ 号应为 5~12 位数字')
        return v

    @field_validator('douyin')
    @classmethod
    def _v_douyin(cls, v: str) -> str:
        if v == '':
            return v
        if not DOUYIN_PATTERN.match(v):
            raise ValueError('抖音号应为字母、数字、下划线或点，2~30 位')
        return v

    @field_validator('xiaohongshu')
    @classmethod
    def _v_xhs(cls, v: str) -> str:
        if v == '':
            return v
        if not XHS_PATTERN.match(v):
            raise ValueError('小红书号应为字母或数字，2~30 位')
        return v

    @field_validator('bank_card')
    @classmethod
    def _v_bank_card(cls, v: str) -> str:
        if v == '':
            return v
        if not BANK_CARD_PATTERN.match(v):
            raise ValueError('银行卡号应为 16~19 位数字')
        return v

    @field_validator('exam_no', 'notice_no')
    @classmethod
    def _v_alnum(cls, v: str) -> str:
        if v == '':
            return v
        if not ALNUM_PATTERN.match(v):
            raise ValueError('只能输入字母、数字')
        return v

    @field_validator('bank_no')
    @classmethod
    def _v_bank_no(cls, v: str) -> str:
        """开户行行号：12 位数字（和前端 local-student-schema.ts 一致）。"""
        if v == '':
            return v
        if not BANK_NO_PATTERN.match(v):
            raise ValueError('开户行行号应为 12 位数字')
        return v

    @field_validator('bank_name')
    @classmethod
    def _v_bank_name(cls, v: str) -> str:
        """开户行名称：至少 6 个汉字（和前端一致）。"""
        if v == '':
            return v
        if not BANK_NAME_PATTERN.match(v):
            raise ValueError('开户行名称应为 6 个以上汉字')
        return v

    @field_validator('middle_school')
    @classmethod
    def _v_middle_school(cls, v: str) -> str:
        """中学校名：至少 4 个汉字（和前端一致）。"""
        if v == '':
            return v
        if not MIDDLE_SCHOOL_PATTERN.match(v):
            raise ValueError('中学校名应为 4 个以上汉字')
        return v

    @field_validator('enroll_score', mode='before')
    @classmethod
    def _v_enroll_score(cls, v: object) -> object:
        """入学分数：空串当成「没填」。

        前端把整张表单发过来，没填的数字字段是空字符串 ——
        直接交给 Pydantic 会报 "Input should be a valid decimal"。
        这里把 '' / 纯空白转成 None，其余原样交给 Decimal 校验。
        """
        if v is None:
            return None
        if isinstance(v, str) and v.strip() == '':
            return None
        return v

    @model_validator(mode='after')
    def _v_grade(self) -> StudentBaseSchema:
        """
        当前年级不能早于入学年级。

        支持「2026级」和「2026」两种写法；其它格式跳过检查。
        """
        def year_of(text: str) -> int | None:
            m = re.match(r'^(\d{4})级?$', text.strip())
            return int(m.group(1)) if m else None

        enroll = year_of(self.enroll_year)
        current = year_of(self.current_grade)
        if enroll is not None and current is not None and current < enroll:
            raise ValueError('当前年级不能早于入学年级')
        return self


class StudentCreateSchema(StudentBaseSchema):
    """新增学生。字典 ID 由服务端按名字反查，前端不用传。"""


class StudentUpdateSchema(BaseModel):
    """
    修改学生：所有字段可选，只传要改的。

    校验规则在应用层复用 StudentBaseSchema（见 students.py 的 merged）。
    这里只负责「只更新传了的字段」。
    """

    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid', populate_by_name=True)

    campus: str | None = None
    college: str | None = None
    major: str | None = None
    class_name: str | None = Field(None, alias='className')
    dorm_building: str | None = Field(None, alias='dormBuilding')
    dorm_room: str | None = Field(None, alias='dormRoom')
    major_code: str | None = Field(None, alias='majorCode')

    student_no: str | None = Field(None, alias='studentNo')
    name: str | None = None
    former_name: str | None = Field(None, alias='formerName')
    id_card: str | None = Field(None, alias='idCard')
    gender: str | None = None
    nation: str | None = None
    birthday: str | None = None
    political: str | None = None
    phone: str | None = None
    photo: str | None = None
    counselor: str | None = None
    head_teacher: str | None = Field(None, alias='headTeacher')
    class_duty: str | None = Field(None, alias='classDuty')
    school_length: str | None = Field(None, alias='schoolLength')
    edu_level: str | None = Field(None, alias='eduLevel')
    enroll_status: str | None = Field(None, alias='enrollStatus')
    league_at: str | None = Field(None, alias='leagueAt')
    party_at: str | None = Field(None, alias='partyAt')

    exam_province: str | None = Field(None, alias='examProvince')
    source_kind: str | None = Field(None, alias='sourceKind')
    admit_kind: str | None = Field(None, alias='admitKind')
    middle_school: str | None = Field(None, alias='middleSchool')
    enroll_score: Decimal | None = Field(None, alias='enrollScore')
    exam_no: str | None = Field(None, alias='examNo')
    notice_no: str | None = Field(None, alias='noticeNo')
    enroll_month: str | None = Field(None, alias='enrollMonth')
    enroll_year: str | None = Field(None, alias='enrollYear')
    current_grade: str | None = Field(None, alias='currentGrade')

    id_card_address: str | None = Field(None, alias='idCardAddress')
    hukou_address: str | None = Field(None, alias='hukouAddress')
    home_address: str | None = Field(None, alias='homeAddress')
    birthplace: str | None = None
    hukou_kind: str | None = Field(None, alias='hukouKind')
    police_station: str | None = Field(None, alias='policeStation')
    xinjiang_hukou: str | None = Field(None, alias='xinjiangHukou')
    south_xinjiang: str | None = Field(None, alias='southXinjiang')
    bingtuan_hukou: str | None = Field(None, alias='bingtuanHukou')

    family_kind: str | None = Field(None, alias='familyKind')
    father_name: str | None = Field(None, alias='fatherName')
    father_phone: str | None = Field(None, alias='fatherPhone')
    father_work: str | None = Field(None, alias='fatherWork')
    mother_name: str | None = Field(None, alias='motherName')
    mother_phone: str | None = Field(None, alias='motherPhone')
    mother_work: str | None = Field(None, alias='motherWork')
    guardian_name: str | None = Field(None, alias='guardianName')
    guardian_phone: str | None = Field(None, alias='guardianPhone')
    village_name: str | None = Field(None, alias='villageName')
    village_phone: str | None = Field(None, alias='villagePhone')

    wechat: str | None = None
    qq: str | None = None
    douyin: str | None = None
    xiaohongshu: str | None = None

    bank_card: str | None = Field(None, alias='bankCard')
    bank_no: str | None = Field(None, alias='bankNo')
    bank_name: str | None = Field(None, alias='bankName')
    tuition_fee: str | None = Field(None, alias='tuitionFee')
    dorm_fee: str | None = Field(None, alias='dormFee')
    book_fee: str | None = Field(None, alias='bookFee')
    disabled: str | None = None
    dibao: str | None = None
    poverty_monitor: str | None = Field(None, alias='povertyMonitor')
    veteran: str | None = None
    difficulty_level: str | None = Field(None, alias='difficultyLevel')
    grant_level: str | None = Field(None, alias='grantLevel')

    note: str | None = None

    @field_validator('enroll_score', mode='before')
    @classmethod
    def _v_enroll_score(cls, v: object) -> object:
        """入学分数：空串当成「没填」。

        编辑界面改任何字段都会把整张表单发过来，
        没填的数字字段是 '' —— 直接给 Decimal 会报
        "Input should be a valid decimal"。
        """
        if v is None:
            return None
        if isinstance(v, str) and v.strip() == '':
            return None
        return v


class StudentOutSchema(StudentBaseSchema):
    """返回给前端的学生（含 id 和时间戳）。"""

    id: uuid.UUID
    created_at: datetime | None = Field(None, alias='createdAt')
    updated_at: datetime | None = Field(None, alias='updatedAt')

    model_config = ConfigDict(
        from_attributes=True, populate_by_name=True, extra='forbid',
        str_strip_whitespace=True,
    )


class StudentListOut(BaseModel):
    """分页列表。"""

    total: int
    page: int
    page_size: int = Field(..., alias='pageSize')
    items: list[StudentOutSchema]

    model_config = ConfigDict(populate_by_name=True)


class StudentQuerySchema(BaseModel):
    """列表筛选条件。

    **全部可选** —— 不传就是「不按这个筛」，传空串也是不筛。
    这和 StudentBaseSchema 里「必填」的语义完全不同，
    别把两处的规则搞混（踩过一次：批量改必填时误改到这里，
    导致列表请求一律 400，界面上所有下拉框都是空的）。
    """

    model_config = ConfigDict(str_strip_whitespace=True, extra='forbid', populate_by_name=True)

    college: str = ''
    major: str = ''
    class_name: str = Field('', alias='className')
    student_no: str = Field('', alias='studentNo')
    name: str = ''
    id_card: str = Field('', alias='idCard')

    page: int = Field(1, ge=1)
    # 一次最多 500 条：在校证明那边老师要一次给 8~9 个班开证明，
    # 200 条不够用（一个年级几百人）。
    page_size: int = Field(15, ge=1, le=500, alias='pageSize')


# ---------------------------------------------------------------------------
# 字典
# ---------------------------------------------------------------------------

NodeKind = Literal[
    'campus', 'college', 'major', 'class',
    'dormBuilding', 'dormRoom',
    'majorSection', 'majorCategory', 'majorClass', 'majorCode',
]


class DictNodeOut(BaseModel):
    """一个字典节点。"""

    id: uuid.UUID
    kind: NodeKind
    name: str
    parent_id: uuid.UUID | None = Field(None, alias='parentId')
    sort_order: int = Field(0, alias='sortOrder')
    capacity: int | None = None
    gender_limit: str | None = Field(None, alias='genderLimit')

    model_config = ConfigDict(from_attributes=True, populate_by_name=True)


class DictTreeOut(BaseModel):
    """整棵字典树（一次返回，前端缓存）。"""

    version_id: int = Field(..., alias='versionId')
    created_at: datetime = Field(..., alias='createdAt')
    source: str
    nodes: list[DictNodeOut]

    model_config = ConfigDict(populate_by_name=True)


class DictImportRequest(BaseModel):
    """
    导入字典（从教务采集 / Excel / 专业目录）。

    一次传完整的一棵树；服务端生成新版本并切换 current。
    旧的版本保留（只留最近 N 个）。
    """

    source: Literal['jw', 'excel', 'catalog'] = 'jw'
    note: str = ''
    # 每个节点：{kind, name, parentId(可选，用客户端给的临时 id), capacity?, genderLimit?}
    nodes: list[dict]


class DictImportResult(BaseModel):
    """导入结果。"""

    version_id: int = Field(..., alias='versionId')
    campuses: int = 0
    colleges: int = 0
    majors: int = 0
    classes: int = 0
    dorm_buildings: int = Field(0, alias='dormBuildings')
    dorm_rooms: int = Field(0, alias='dormRooms')
    major_sections: int = Field(0, alias='majorSections')
    major_categories: int = Field(0, alias='majorCategories')
    major_classes: int = Field(0, alias='majorClasses')
    major_codes: int = Field(0, alias='majorCodes')
    pruned_versions: int = Field(0, alias='prunedVersions')

    model_config = ConfigDict(populate_by_name=True)
