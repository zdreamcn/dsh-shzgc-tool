"""
小石工账号接口：登录 / 退出 / 查当前登录状态。

## 路由

| 方法 | 路径 | 说明 |
|---|---|---|
| GET  | `?mode=status` | 当前登录状态 + 被授权的班级（**不返回 token**） |
| POST | `?mode=login`  | `{username, password}` → token 在**响应体**里给 Host |
| POST | `?mode=logout` | 前端调用时由 Host 清掉本地 token，这里无状态 |

## token 在哪

**只在 Host 手里。** 这个接口返回的 token 是给 Host 存起来的，
Host 后续请求云端时自动加 `Authorization: Bearer`。
浏览器（插件前端）永远拿不到 token —— 和教务/易班凭据一个模式。

## 为什么登录失败不区分「账号不存在」和「密码错」

都返回「账号或密码不正确」。区分开等于告诉攻击者「这个账号存在，
继续猜密码」。这是登录接口的基本要求。

（唯一例外是**账号已停用**：那说明账号是对的，必须告诉用户找管理员，
否则他会一直试密码。）
"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import get_db
from ..deps import get_current_user
from ..models_sql import Account
from ..permissions import load_account_classes
from ..security import create_token, verify_password

router = APIRouter(tags=['account'])


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=128)


class StatusOut(BaseModel):
    """登录状态。**没有 token 字段** —— 前端不该拿到它。"""

    ok: bool = True
    loggedIn: bool
    username: str = ''
    displayName: str = ''
    role: str = ''
    # 首次登录还没改密码（批量导入的账号初始密码 = 工号）。
    # 前端靠它弹「请修改初始密码」，而不是让老师对着一堆加载失败发呆。
    mustChangePassword: bool = False
    # 被授权的班级名（管理员为空 —— 表示不受限，不是"没有班级"）
    classes: list[str] = []


class LoginOut(BaseModel):
    ok: bool = True
    # 给 **Host** 用的，不是给浏览器
    token: str
    username: str
    displayName: str
    role: str
    classes: list[str] = []
    mustChangePassword: bool = False


def _find_account(db: Session, username: str) -> Account | None:
    return db.scalar(select(Account).where(Account.username == username.strip()))


@router.get('/status', response_model=StatusOut)
def read_status(
    db: Session = Depends(get_db),
    user=Depends(get_current_user),
) -> StatusOut:
    """
    当前登录用户 + 被授权的班级。

    `get_current_user` 已经校验过 token，能走到这里就说明是已登录的。
    前端用它来：
      · 侧栏那盏「小石工」灯亮不亮
      · 学生资料页要不要拦住
      · 显示「可管理 N 个班级」
    """
    classes = [] if user.is_admin else sorted(user.classes)
    return StatusOut(
        loggedIn=True,
        username=user.username,
        displayName=user.display_name,
        role=user.role,
        classes=classes,
        mustChangePassword=user.must_change_password,
    )


@router.post('/login', response_model=LoginOut)
def login(payload: LoginIn, db: Session = Depends(get_db)) -> LoginOut:
    """
    账号密码登录，返回 JWT。

    ⚠️ 这个 token 是**给 Host** 的。Host 存进 profile 文件，
    之后所有云端请求由 Host 自动带上它。浏览器拿不到。

    ## 失败次数限制

    连续失败 5 次锁 15 分钟（按账号，不按 IP —— 学校内网共用一个出口）。
    锁定期间直接 429，**不验密码**：验一次要算 600k 次 PBKDF2，
    被刷的时候也是笔 CPU 账。
    """
    from ..login_throttle import (
        lock_message, locked_remaining, record_failure, record_success,
    )

    # 先看有没有被锁 —— 锁着就别白算哈希了
    remaining = locked_remaining(payload.username)
    if remaining > 0:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail=lock_message(remaining),
        )

    account = _find_account(db, payload.username)

    # 账号不存在和密码错，返回**同一句**，不给人试探空间
    if account is None or not verify_password(payload.password, account.password_hash):
        left = record_failure(payload.username)
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=(
                '账号或密码不正确'
                if left > 0
                else lock_message(15 * 60)
            ),
        )
    # 停用要单独说：账号是对的，让用户直接去找管理员，别再试密码
    if account.disabled:
        # 密码对了但账号停用：清掉失败计数，免得管理员启用后还被锁
        record_success(payload.username)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='该账号已停用，请联系管理员',
        )

    # 登录成功：清零失败计数
    record_success(payload.username)

    # 记一下登录时间（排查"谁什么时候登过"用）
    from datetime import datetime, timezone
    account.last_login_at = datetime.now(timezone.utc)
    db.commit()

    classes, _ids = load_account_classes(db, account.id)
    token = create_token(str(account.id), account.username, account.role)
    return LoginOut(
        token=token,
        username=account.username,
        displayName=account.display_name or account.username,
        role=account.role,
        classes=[] if account.role == 'admin' else sorted(classes),
        mustChangePassword=account.must_change_password,
    )


@router.post('/logout')
def logout() -> dict:
    """
    退出登录。

    JWT 是无状态的，服务端没有要清的东西 —— 真正要清的是 **Host 本地存的 token**。
    前端调这个接口，Host 顺手把文件删掉。
    这里返回 ok 只是让调用方有个明确的成功信号。
    """
    return {'ok': True}
