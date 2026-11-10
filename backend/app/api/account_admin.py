"""
账号管理接口：批量导入老师、改密码、查账号列表。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET  | `/template`       | 下载老师导入模板（3 列：工号/姓名/班级） |
| POST | `/import`         | 批量导入老师账号（multipart，xlsx） |
| POST | `/change-password`| 老师自己改密码（首次登录强制走这里） |

批量导入**只有管理员能用** —— 普通老师若能建号，班级隔离就形同虚设。

## 改密码为什么要单独一个接口

因为「密码 = 工号」的账号必须能改成别的，而且**不能改回工号**。
登录接口只管验密码，改密码是另一回事，混在一起会让两边的校验规则打架。
"""
from __future__ import annotations

import uuid
from io import BytesIO

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from openpyxl import Workbook
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user, require_admin
from ..import_teachers import apply_teachers, parse_teacher_rows
from ..models_sql import Account, AccountClass, DictNode
from ..security import hash_password, verify_password

router = APIRouter(tags=['account-admin'])

MAX_UPLOAD_BYTES = 5 * 1024 * 1024
MIN_PASSWORD = 8


# ---------------------------------------------------------------------------
# 模板下载
# ---------------------------------------------------------------------------


@router.get('/template')
def download_teacher_template(_admin=Depends(require_admin)):
    """
    老师导入模板。

    只放表头 + 一行示例。示例用「0000」这种明显不是真工号的值，
    避免管理员忘了删示例、把示例账号导进去。
    """
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = '老师名单'
    sheet.append(['工号', '姓名', '班级'])
    sheet.append(['2024001', '张老师', '学前高25-2班'])
    sheet.append(['2024001', '张老师', '康养高26班'])
    sheet.append(['2024002', '李老师', '汽车制造高25班'])
    sheet.column_dimensions['A'].width = 16
    sheet.column_dimensions['B'].width = 14
    sheet.column_dimensions['C'].width = 28

    buffer = BytesIO()
    workbook.save(buffer)
    from fastapi.responses import Response
    return Response(
        content=buffer.getvalue(),
        media_type='application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        headers={'content-disposition': "attachment; filename*=UTF-8''"
                                        + __import__('urllib.parse', fromlist=['quote']).quote('老师账号导入模板.xlsx')},
    )


# ---------------------------------------------------------------------------
# 批量导入
# ---------------------------------------------------------------------------


@router.post('/import')
async def import_teachers(
    file: UploadFile = File(...),
    dry_run: str = '',
    db: Session = Depends(get_db),
    admin=Depends(require_admin),
):
    """
    批量导入老师账号。

    ## 规则

    | 情况 | 处理 |
    |---|---|
    | 工号不存在 | 建号，**初始密码 = 工号**，标记首次登录必须改密 |
    | 工号已存在 | 更新姓名、补齐班级，**不动密码** |
    | 班级名对不上 | 报错，并列出最像的几个班名 |
    | 同工号姓名不一致 | 报错（不猜哪个对） |

    ## `dry_run`

    传 `1` 时只解析和校验，**不写库** —— 给界面做预览用。
    管理员能先看到"将新增 198 / 更新 12 / 失败 3"再决定。
    """
    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail='文件太大（超过 5 MB），请拆成几份导入。',
        )

    preview = dry_run not in ('', '0', 'false', 'False')
    # 管理员本来就不受限；这里传 allowed 是为了将来做"院系管理员"时能直接用
    teachers, parse_errors = parse_teacher_rows(data, db)

    result = apply_teachers(teachers, db, dry_run=preview)

    errors = [
        {'row': item.row, 'message': item.message}
        for item in [*parse_errors, *result.errors]
    ]

    return {
        'ok': True,
        'preview': preview,
        'created': result.created,
        'updated': result.updated,
        'unchanged': result.unchanged,
        # 失败数 = 解析阶段就失败的行 + 写库阶段失败的
        'failed': len(errors),
        'errors': errors,
        # 每个账号带哪几个班，界面用来展示
        'granted': result.granted,
        # 提示：初始密码就是工号，登录后必须改
        'initialPasswordIsStudentNo': True,
    }


# ---------------------------------------------------------------------------
# 改密码
# ---------------------------------------------------------------------------


class ChangePasswordIn(BaseModel):
    oldPassword: str = Field(min_length=1, max_length=128)
    newPassword: str = Field(min_length=1, max_length=128)


def password_problem(
    new_password: str,
    username: str,
    *,
    allow_same_as_username: bool = False,
) -> str | None:
    """
    新密码的合法性。返回错误提示；没问题返回 None。

    ## 为什么默认不允许「新密码 = 工号」

    导入时初始密码就是工号，整个设计靠"首次登录改掉"来收口。
    如果允许改回去，等于这套机制白做了 ——
    工号是公开信息，任何人拿工号就能登进来看学生身份证。

    ## 但「管理员设初始密码」是例外

    管理员建号 / 重置密码时**默认就是用工号当初始密码**
    （老师在微信里听一句"密码还是工号"最省事）。
    这种情况必须放行，否则管理员建号直接报错。

    安全性不受影响：那两个接口都会把 must_change_password
    设成 True，老师第一次登录只能改密码；改密码走这条函数时
    **不带** allow_same_as_username —— 那时就改不回工号了。

    @param allow_same_as_username 管理员设初始密码时传 True
    """
    if len(new_password) < MIN_PASSWORD:
        return f'新密码至少 {MIN_PASSWORD} 位'
    if len(set(new_password)) == 1:
        return '新密码不能是同一个字符重复'
    if not allow_same_as_username and new_password == username:
        return '新密码不能和工号相同，请换一个只有你自己知道的密码'
    return None


@router.post('/change-password')
def change_password(
    payload: ChangePasswordIn,
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
) -> dict:
    """
    改自己的密码。

    ## 为什么必须先验旧密码

    令牌（token）存在 Host 的会话文件里。如果机器被别人碰到、
    DSH 又是登录状态，不验旧密码的话对方能直接把密码改走，
    然后把真正的老师锁在外面。

    ## 改完 `must_change_password` 就清掉

    之后除登录外的接口才放行（见 `permissions.require_password_changed`）。
    """
    account = db.get(Account, user.id)
    if account is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail='账号不存在')

    if not verify_password(payload.oldPassword, account.password_hash):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='当前密码不正确',
        )

    problem = password_problem(payload.newPassword, account.username)
    if problem is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=problem)

    if payload.newPassword == payload.oldPassword:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='新密码不能和当前密码相同',
        )

    account.password_hash = hash_password(payload.newPassword)
    account.must_change_password = False
    db.commit()

    return {'ok': True}


# ---------------------------------------------------------------------------
# 账号列表（给管理界面用）
# ---------------------------------------------------------------------------


@router.get('/list')
def list_accounts(
    db: Session = Depends(get_db),
    _admin=Depends(require_admin),
) -> dict:
    """
    所有账号 + 各自带的班。

    ## 为什么不返回密码

    数据库里存的是 PBKDF2 哈希，**本来就不可逆**。
    管理员想看密码只能重置 —— 这是刻意的：
    一个能查所有人密码的管理员账号，是最大的单点风险。
    """
    from ..models_sql import AccountClass, DictNode

    accounts = db.scalars(select(Account).order_by(Account.role, Account.username)).all()
    items = []
    for account in accounts:
        classes = db.execute(
            select(DictNode.name)
            .join(AccountClass, AccountClass.class_node_id == DictNode.id)
            .where(AccountClass.account_id == account.id)
            .order_by(DictNode.name)
        ).scalars().all()
        items.append({
            'username': account.username,
            'displayName': account.display_name,
            'role': account.role,
            'disabled': account.disabled,
            'mustChangePassword': account.must_change_password,
            'source': account.source,
            'classes': list(classes),
        })
    return {'ok': True, 'items': items}
# ---------------------------------------------------------------------------
# 停用 / 启用
# ---------------------------------------------------------------------------


class DisableIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    disabled: bool


@router.post('/disable')
def set_disabled(
    payload: DisableIn,
    db: Session = Depends(get_db),
    admin=Depends(require_admin),
) -> dict:
    """
    停用 / 启用账号。

    ## 停用 = 保留一切数据，只是不让登录

    离职老师带过的学生、他做过的操作日志、班级授权关系**全部保留** ——
    那是历史事实，删掉就没法追查"这个学生是谁改的"。

    ## 两道自锁保护

    停用是**即时生效**的（`get_current_user` 每次请求都会检查 `disabled`），
    所以管理员误操作会当场把自己的权限锁死。这里挡两种情况：

      1. 不能停用自己
      2. 不能停用最后一个可用管理员

    第二条尤其重要：把最后一个管理员停掉，就再也没人能进后台解开了。
    """
    from sqlalchemy import func

    target = db.scalar(select(Account).where(Account.username == payload.username.strip()))
    if target is None:
        raise HTTPException(status_code=404, detail='账号不存在')

    if payload.disabled:
        if target.id == admin.id:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail='不能停用自己的账号',
            )
        if target.role == 'admin':
            active_admins = db.scalar(
                select(func.count()).select_from(Account)
                .where(Account.role == 'admin', Account.disabled.is_(False))
            ) or 0
            if active_admins <= 1:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail='这是最后一个可用管理员，停用后将无法管理账号',
                )

    target.disabled = payload.disabled
    db.commit()

    # 停用后立刻踢下线：清掉该账号已发的 token 也没用（JWT 无状态），
    # 但 get_current_user 每次都会查库确认 disabled —— 下次请求就被拒了。
    return {'ok': True, 'username': target.username, 'disabled': target.disabled}


# ---------------------------------------------------------------------------
# 重置密码
# ---------------------------------------------------------------------------


class ResetPasswordIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    # 不给就用工号（老师最容易记，反正下次登录必须改）
    password: str = Field('', max_length=128)


@router.post('/reset-password')
def reset_password(
    payload: ResetPasswordIn,
    db: Session = Depends(get_db),
    admin=Depends(require_admin),
) -> dict:
    """
    管理员重置某个账号的密码。

    ## 默认重置成工号

    不传 `password` 就重置成工号 —— 管理员不用编临时密码，
    在微信里说一句「你的密码还是工号，进去改一下」就行。

    ## 必须强制下次改

    `must_change_password = True`。因为：
      · 工号是公开信息，重置成工号后任何人都能登
      · 管理员设的临时密码也经过第三方渠道（微信/口头）传递过

    所以重置后**第一次登录只能改密码**，改完才放行数据。
    """
    target = db.scalar(select(Account).where(Account.username == payload.username.strip()))
    if target is None:
        raise HTTPException(status_code=404, detail='账号不存在')

    new_password = payload.password.strip() or target.username
    # 管理员设初始密码：允许等于工号（随之强制下次改密）
    problem = password_problem(new_password, target.username, allow_same_as_username=True)
    if problem is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=problem)

    target.password_hash = hash_password(new_password)
    # 重置即"临时密码"，强制改掉
    target.must_change_password = True
    db.commit()

    # 顺手把登录失败计数清零 —— 否则刚重置完还被锁着，管理员要等 15 分钟
    from ..login_throttle import record_success
    record_success(target.username)

    return {
        'ok': True,
        'username': target.username,
        'usedStudentNo': new_password == target.username,
    }


# ---------------------------------------------------------------------------
# 调整班级
# ---------------------------------------------------------------------------


class SetClassesIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    # 最终要保留的班级名列表（**全量**，不是增量）
    classes: list[str] = []


@router.post('/set-classes')
def set_classes(
    payload: SetClassesIn,
    db: Session = Depends(get_db),
    admin=Depends(require_admin),
) -> dict:
    """
    设置某个老师带的班级（**全量覆盖**）。

    ## 为什么传全量而不是增删

    界面是一个勾选列表，用户勾完点保存。传「最终状态」比传
    「加了哪几个、删了哪几个」简单，也不会出现"两边都改过导致互相覆盖"。

    ## 班级按名字传入，内部翻译成 dict_node.id

    管理员不该需要知道 UUID。名字对不上的直接报错并列出最像的，
    和批量导入保持同一套提示。
    """
    from ..import_teachers import _suggest, load_class_index
    from ..models_sql import AccountClass

    target = db.scalar(select(Account).where(Account.username == payload.username.strip()))
    if target is None:
        raise HTTPException(status_code=404, detail='账号不存在')

    class_index, class_names = load_class_index(db)
    wanted: list[uuid.UUID] = []
    missing: list[str] = []
    for name in payload.classes:
        clean = name.strip()
        if clean == '':
            continue
        node_id = class_index.get(clean)
        if node_id is None:
            hint = _suggest(clean, class_names)
            missing.append(f'「{clean}」' + (f'（你是不是想写：{hint}）' if hint else ''))
            continue
        if node_id not in wanted:
            wanted.append(node_id)

    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='这些班级不存在：' + '；'.join(missing),
        )

    # 全量覆盖：先删后加
    db.execute(delete(AccountClass).where(AccountClass.account_id == target.id))
    for node_id in wanted:
        db.add(AccountClass(account_id=target.id, class_node_id=node_id))
    db.commit()

    # 回读一次，返回最终生效的班级名（按字典顺序）
    names = db.execute(
        select(DictNode.name)
        .join(AccountClass, AccountClass.class_node_id == DictNode.id)
        .where(AccountClass.account_id == target.id)
        .order_by(DictNode.name)
    ).scalars().all()
    return {'ok': True, 'username': target.username, 'classes': list(names)}


@router.get('/classes')
def list_all_classes(
    db: Session = Depends(get_db),
    _admin=Depends(require_admin),
) -> dict:
    """
    全部班级名（给「调整班级」的勾选列表用）。

    管理员不受班级限制，所以这里返回字典里所有班级。
    """
    from ..import_teachers import load_class_index

    _index, names = load_class_index(db)
    return {'ok': True, 'classes': names}


# ---------------------------------------------------------------------------
# 手动添加账号
# ---------------------------------------------------------------------------


class CreateAccountIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    displayName: str = Field(min_length=1, max_length=64)
    role: str = Field('teacher')
    # 不给就用工号，并强制下次登录改
    password: str = Field('', max_length=128)
    classes: list[str] = []


@router.post('/create')
def create_account(
    payload: CreateAccountIn,
    db: Session = Depends(get_db),
    admin=Depends(require_admin),
) -> dict:
    """
    手动建一个账号（不靠 Excel）。

    批量导入适合开学时一次建几百个；日常零星加人（新来的老师、
    临时代课）用这个更顺手。

    规则和批量导入保持一致：
      · 不填密码 → 用工号，并强制下次登录改
      · 填了密码 → 也要强制改（临时密码经过第三方渠道传递过）
      · 班级名对不上直接报错
    """
    from ..import_teachers import _suggest, load_class_index
    from ..models_sql import AccountClass

    username = payload.username.strip()
    if db.scalar(select(Account).where(Account.username == username)) is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='这个工号已存在')

    if payload.role not in ('teacher', 'admin'):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='角色只能是老师或管理员')

    password = payload.password.strip() or username
    # 管理员设初始密码：允许等于工号（随之强制下次改密）
    problem = password_problem(password, username, allow_same_as_username=True)
    if problem is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=problem)

    class_index, class_names = load_class_index(db)
    node_ids: list[uuid.UUID] = []
    missing: list[str] = []
    for name in payload.classes:
        clean = name.strip()
        if clean == '':
            continue
        node_id = class_index.get(clean)
        if node_id is None:
            hint = _suggest(clean, class_names)
            missing.append(f'「{clean}」' + (f'（你是不是想写：{hint}）' if hint else ''))
            continue
        if node_id not in node_ids:
            node_ids.append(node_id)
    if missing:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='这些班级不存在：' + '；'.join(missing),
        )

    account = Account(
        username=username,
        password_hash=hash_password(password),
        display_name=payload.displayName.strip(),
        role=payload.role,
        # 手动建的号也强制改密：和批量导入一条规则，不留例外
        must_change_password=True,
        source='manual',
    )
    db.add(account)
    db.flush()
    for node_id in node_ids:
        db.add(AccountClass(account_id=account.id, class_node_id=node_id))
    db.commit()

    return {
        'ok': True,
        'username': account.username,
        'usedStudentNo': password == username,
    }
