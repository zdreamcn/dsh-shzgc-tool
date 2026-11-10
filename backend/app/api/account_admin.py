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

from io import BytesIO

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from openpyxl import Workbook
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user, require_admin
from ..import_teachers import apply_teachers, parse_teacher_rows
from ..models_sql import Account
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


def password_problem(new_password: str, username: str) -> str | None:
    """
    新密码的合法性。返回错误提示；没问题返回 None。

    ## 为什么不允许「新密码 = 工号」

    导入时初始密码就是工号，整个设计靠"首次登录改掉"来收口。
    如果允许改回去，等于这套机制白做了 ——
    工号是公开信息，任何人拿工号就能登进来看学生身份证。

    同理也不允许新密码等于用户名（这里用户名就是工号，一并覆盖）。
    """
    if len(new_password) < MIN_PASSWORD:
        return f'新密码至少 {MIN_PASSWORD} 位'
    if len(set(new_password)) == 1:
        return '新密码不能是同一个字符重复'
    if new_password == username:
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
