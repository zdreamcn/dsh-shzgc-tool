"""
权限控制 —— 小石工云端数据的每一处访问都要过这里。

## 设计原则（这段话说清了整个实现）

用户要求：**来自云端数据的每一步操作，都要验证「已登录」和「有没有这个班的权限」**。

这类需求最常见的翻车方式不是算法写错，而是**某个接口忘了写校验**。
所以这里不用「每个接口自己 if 一下」，而是：

1. `get_current_user` 先从请求头拿到登录态（FastAPI 依赖注入，全路由强制）；
2. `require_classes` 算出**当前用户能访问哪些班级**（管理员 = 全部）；
3. 查询/写入时把这份班级清单**拼进 SQL 条件**，而不是查出来再过滤 ——
   后者一旦某处忘了过滤，就是越权。

## 两种身份

| role | 能看到什么 |
|---|---|
| `admin`   | 全部班级（不受限），用来管账号和跨班数据 |
| `teacher` | **只能**被 `account_class` 分配的班级 |

## 为什么班级用「名字」过滤

`student.class_name` 存的是名字快照。授权表存的是 `dict_node.id`，
所以每次请求都要先把 id 翻成**当前**名字 —— 这样学校改班名时权限跟着走。
"""
from __future__ import annotations

import uuid
from dataclasses import dataclass
from typing import Any

from fastapi import Depends, Header, HTTPException, status
from sqlalchemy import false, select
from sqlalchemy.orm import Session

from .db import get_db
from .models_sql import Account, AccountClass, DictNode, DictVersion


# ---------------------------------------------------------------------------
# 当前用户
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class CurrentUser:
    """已登录用户。`classes` 是能访问的班级名（管理员为空集合，表示不限）。"""

    id: uuid.UUID
    username: str
    display_name: str
    role: str
    # 授权班级的**名字**（管理员不用它 —— 看 is_admin）
    classes: frozenset[str]
    # 授权班级的 dict_node.id（前端下拉要用）
    class_node_ids: frozenset[int]
    # 首次登录还没改密码。
    #
    # 批量导入的账号初始密码 = 工号，工号是公开信息，
    # 所以在改掉之前**不能拿数据**（见 require_password_changed）。
    must_change_password: bool = False

    @property
    def is_admin(self) -> bool:
        return self.role == 'admin'


def load_account_classes(db: Session, account_id: uuid.UUID) -> tuple[frozenset[str], frozenset[uuid.UUID]]:
    """
    读某个账号被授权的班级：返回 (班级名集合, 节点 id 集合)。

    班级名要取**当前字典版本**里的名字：授权表存的是 id，
    学校改了班名之后，权限应该跟着新名字走，而不是断掉。
    """
    node_ids = db.scalars(
        select(AccountClass.class_node_id).where(AccountClass.account_id == account_id)
    ).all()
    if not node_ids:
        return frozenset(), frozenset()

    names = db.scalars(
        select(DictNode.name).where(DictNode.id.in_(list(node_ids)))
    ).all()
    return frozenset(names), frozenset(node_ids)


def build_current_user(db: Session, account: Account) -> CurrentUser:
    """把账号模型转成权限上下文。管理员不加载班级（不受限）。"""
    if account.role == 'admin':
        return CurrentUser(
            id=account.id,
            username=account.username,
            display_name=account.display_name or account.username,
            role=account.role,
            classes=frozenset(),
            class_node_ids=frozenset(),
            must_change_password=account.must_change_password,
        )
    classes, node_ids = load_account_classes(db, account.id)
    return CurrentUser(
        id=account.id,
        username=account.username,
        display_name=account.display_name or account.username,
        role=account.role,
        classes=classes,
        class_node_ids=node_ids,
        must_change_password=account.must_change_password,
    )


# ---------------------------------------------------------------------------
# 依赖：必须是已登录用户
# ---------------------------------------------------------------------------


def get_current_user(
    authorization: str = Header('', description='Bearer <token>'),
    db: Session = Depends(get_db),
) -> CurrentUser:
    """
    从 `Authorization: Bearer <token>` 解析出当前用户。

    **所有数据接口都必须挂这个依赖**。它是唯一的登录校验入口，
    漏挂一个接口就等于那个接口不需要登录。

    ## 为什么参数直接带 `Depends`（而不是拆成两个函数）

    项目里所有既有路由都已经写了 `Depends(get_current_user)`。
    如果这里拆成「普通函数 + 依赖包装」两层，
    那些路由引用的还是会变成普通函数，FastAPI 会去解析它的 `Session` 参数
    并报「Session is not a valid Pydantic field type」（踩过）。

    所以直接把注入写在这个签名上。单测要传假 db 时用 `build_current_user`，
    或者用 TestClient 走真实请求 —— 两条路都通。

    ## 401 的两种原因分开报

      · 没带 token      → 「请先登录」（前端该弹登录框）
      · token 无效/过期 → 「登录已过期，请重新登录」
    """
    from .security import InvalidTokenError, decode_token

    token = authorization.removeprefix('Bearer ').strip()
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail='请先登录',
            headers={'WWW-Authenticate': 'Bearer'},
        )
    try:
        payload = decode_token(token)
    except InvalidTokenError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail=str(exc),
            headers={'WWW-Authenticate': 'Bearer'},
        ) from exc

    account_id = str(payload.get('sub') or '')
    try:
        account = db.get(Account, uuid.UUID(account_id))
    except (ValueError, TypeError):
        account = None
    if account is None or account.disabled:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail='账号不存在或已停用',
            headers={'WWW-Authenticate': 'Bearer'},
        )
    return build_current_user(db, account)


def require_password_changed(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    """
    要求「已经改过初始密码」。

    ## 为什么需要这一层

    批量导入的账号**初始密码就是工号**。工号是公开信息
    （课表、通知、同事之间都知道），所以「密码=工号」等于没有密码。

    这套设计能成立，全靠这里：
      · 导入时 `must_change_password = True`
      · 改密码前，**所有拿数据的接口**都被这个依赖挡下（403）
      · 改密码时不允许改回工号（见 `api/account_admin.py::password_problem`）

    老师第一次登录能进系统，但除了「改密码」什么都做不了，改完立刻放行。

    ## 哪些接口**不**挂这个

      · 登录 / 登出
      · 改密码本身
      · 查自己的登录状态（前端要靠它知道"该弹改密框"）
    """
    if user.must_change_password:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='请先修改初始密码（初始密码就是你的工号，为安全必须更换）',
        )
    return user


def require_admin(user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    """
    要求管理员身份。

    给「管账号、分配班级」这类接口用 —— 普通老师若能给自己加班级授权，
    班级隔离就形同虚设。
    """
    if not user.is_admin:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='只有管理员可以执行这个操作',
        )
    return user


# ---------------------------------------------------------------------------
# 依赖：班级权限
# ---------------------------------------------------------------------------


def require_class_access(classes: frozenset[str], user: CurrentUser, class_name: str) -> None:
    """
    校验「这个用户能不能操作这个班」。不能就 403。

    管理员的 `classes` 是空集合但有豁免，所以先判 is_admin。
    """
    if user.is_admin:
        return
    if class_name.strip() not in classes:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f'无权操作「{class_name}」这个班级的学生',
        )


def require_student_access(user: CurrentUser, class_name: str | None) -> None:
    """
    按行校验：这条学生记录所在的班，当前用户能不能碰。

    给**详情 / 修改 / 删除**这类「已经拿到具体记录」的场景用。
    列表那种场景用 `class_scope_condition` 拼进 SQL，不用这个。

    ## 为什么越权返回 403 而不是 404

    404（"不存在"）看起来更"安全" —— 不泄露这条记录是否存在。
    但实际用起来老师会说「我从列表点进去就报不存在？」，
    而我们又不能靠列表掩盖（列表里确实看不到）。

    直接 403 + 说明是哪个班，老师能立刻明白「这不是我的班」，
    管理员也能据此排查授权问题。

    @param class_name 学生记录上的班级名；为空（脏数据）时只有管理员能碰
    """
    if user.is_admin:
        return
    name = (class_name or '').strip()
    if name == '':
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail='这条记录没有班级，只有管理员可以操作',
        )
    if name not in user.classes:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f'无权操作「{name}」这个班级的学生',
        )


def scoped_class_names(user: CurrentUser) -> list[str] | None:
    """
    返回「当前用户能看的班级名列表」。

    - 管理员 → `None`（表示**不加限制**，调用方据此跳过班级条件）
    - 老师   → 授权班级名列表（可能是空列表，那就一条数据都看不到）

    用 `None` 而不是「全校班级列表」：管理员遇到新加的班级时不用等字典刷新。
    """
    if user.is_admin:
        return None
    return sorted(user.classes)


def class_scope_condition(column: Any, user: CurrentUser) -> Any | None:
    """
    生成「只允许看授权班级」的 SQL 条件。

    ## 为什么返回条件，而不是查出来再过滤

    这是整个权限设计的关键点：

      · 查出来再 `[x for x in rows if x.class_name in classes]` ——
        分页会错（`total` 算的是全校，页里只剩几条），
        而且**任何一处忘写就是越权**
      · 把条件拼进 `WHERE` —— 分页、count、排序全部自动正确，
        也只需要在查询入口写一次

    @param column 学生表上的班级列（`Student.class_name`）
    @param user   当前用户
    @returns 需要 AND 进去的条件；管理员返回 None（不加限制）

    ## 老师没有授权班级时

    返回一个**恒假**条件（`IN ()` 语义），而不是返回 None ——
    后者等于放行全部，是个致命漏洞。用 `false()` 显式表达"什么都看不到"。
    """
    if user.is_admin:
        return None
    if not user.classes:
        # 没分配班级 = 什么都不能看（不是"不限"）
        return false()
    return column.in_(list(user.classes))


def current_dict_version_id(db: Session) -> int | None:
    """当前字典版本 id（给需要按版本查节点的调用方用）。"""
    return db.scalar(select(DictVersion.id).where(DictVersion.is_current.is_(True)))
