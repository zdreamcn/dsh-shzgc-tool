"""
操作日志写入。

## 为什么单独一个文件

日志的写入规则（什么动作记什么、detail 存什么结构）集中在这里，
业务代码只调 `write_audit(...)`，不用关心细节。

## 只记写操作

登录、新增、修改、删除、导入、采集 —— 这些记。
**查询不记**：400 个老师天天翻列表，全记会把库撑爆。

## 不 commit

`write_audit` 只 `db.add()`，**不 commit** ——
让业务代码在同一个事务里提交，保证「数据改了 + 日志记了」要么都成、要么都不成。
"""
from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy.orm import Session

from .models_sql import Account, AuditLog


def write_audit(
    db: Session,
    account: Account | None,
    *,
    action: str,
    target_id: uuid.UUID | None = None,
    target_label: str = '',
    detail: dict[str, Any] | None = None,
    ip: str = '',
) -> None:
    """
    记一条操作日志。

    参数：
      account       当前操作的账号（未登录时为 None）
      action        动作类型，如 `student.update`
      target_id     对象主键
      target_label  可读标识，如「张三（2025001）」
      detail        变更明细。update 存字段 diff，delete 存完整快照
      ip            客户端 IP
    """
    db.add(AuditLog(
        account_id=account.id if account is not None else None,
        # 冗余存用户名：账号被删后日志仍可读
        username=account.username if account is not None else '',
        action=action,
        target_id=target_id,
        target_label=target_label,
        detail=detail,
        ip=ip,
    ))
