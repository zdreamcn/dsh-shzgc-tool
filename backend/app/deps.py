"""
FastAPI 依赖：目前只有「当前用户」占位。

## 为什么先留空

需求：先不考虑登录权限，最后再解决。

所以 `get_current_user` 现在返回 None，所有接口都能直接调。
但**所有路由都已经挂了 `Depends(get_current_user)`** ——
以后实现认证时，只改这个文件，业务代码一行都不用动。

## 以后怎么改

```python
def get_current_user(
    authorization: str = Header(''),
    db: Session = Depends(get_db),
) -> Account:
    token = authorization.removeprefix('Bearer ').strip()
    if not token:
        raise HTTPException(401, '未登录')
    payload = decode_jwt(token)          # 校验签名和过期
    account = db.get(Account, payload['sub'])
    if account is None or account.disabled:
        raise HTTPException(401, '账号无效')
    return account
```
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from fastapi import Depends

if TYPE_CHECKING:
    from .models_sql import Account


def get_current_user() -> 'Account | None':
    """
    当前登录用户。

    **现在是占位实现**：永远返回 None（不做校验）。
    真实认证在最后阶段补上，届时只改这个函数。
    """
    return None
