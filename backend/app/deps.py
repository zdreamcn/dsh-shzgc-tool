"""
FastAPI 依赖：当前登录用户。

## 这个文件现在的职责

**只是一个转发层**。真正的实现在 `permissions.py`：

  · `permissions.get_current_user`  —— 核心逻辑（验 JWT + 加载班级权限）
  · `permissions.current_user`       —— 路由用的依赖形态（声明 Header）

留这一层是因为**所有既有路由已经写了 `Depends(get_current_user)`**
（当时是占位实现，永远返回 None）。现在把这些导入指到真实现上，
路由代码一行都不用改 —— 这正是当初留这个文件的目的。

## 注意

以前这里的占位实现返回 `None`，**所有接口都不校验登录**。
现在改成真实现后，**所有挂了 `get_current_user` 的接口都会要求登录**。
如果某个接口还没准备好，要显式去掉它的 `Depends`，而不是让它悄悄放行。
"""
from __future__ import annotations

from .permissions import (
    CurrentUser,
    get_current_user,
    require_admin,
    require_password_changed,
)

__all__ = [
    'CurrentUser',
    'get_current_user',
    'require_admin',
    'require_password_changed',
]
