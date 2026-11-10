"""
登录失败次数限制 —— 防暴力破解。

## 为什么需要

老师的初始密码就是工号，工号是公开信息。即使强制改密，
仍然有人会用「工号 + 生日」「工号 + 123456」去猜别人的账号。
没有限制的话，猜一万次总能中。

## 策略（按账号锁，不按 IP 锁）

| 规则 | 值 |
|---|---|
| 连续失败几次锁定 | 5 |
| 锁多久 | 15 分钟 |
| 成功登录 | 立即清零 |

**为什么不按 IP 锁**：学校内网都在 NAT 后面共用一个出口 IP。
按 IP 锁的话，一个人连续输错，整栋楼的老师都登不进来。

**为什么不写数据库**：这是**临时状态**，重启进程清零正合适 ——
否则某个账号被锁后，运维重启服务也解不开，只能手动改库。

## 存储

进程内字典（单进程部署足够）。多实例部署时要换 Redis，
但当前是单机 docker，不引额外依赖。
"""
from __future__ import annotations

import time
from dataclasses import dataclass, field

# 连续失败几次后锁定
MAX_FAILURES = 5
# 锁定时长（秒）
LOCK_SECONDS = 15 * 60


@dataclass
class _Entry:
    failures: int = 0
    locked_until: float = 0.0
    last_at: float = field(default_factory=time.monotonic)


_entries: dict[str, _Entry] = {}

# 定期清理，避免有人拿随机工号刷爆内存
_last_sweep = 0.0
_SWEEP_INTERVAL = 10 * 60
_SWEEP_MAX_AGE = 60 * 60


def _sweep(now: float) -> None:
    """清掉一小时没动静的记录。"""
    global _last_sweep
    if now - _last_sweep < _SWEEP_INTERVAL:
        return
    _last_sweep = now
    stale = [key for key, entry in _entries.items() if now - entry.last_at > _SWEEP_MAX_AGE]
    for key in stale:
        _entries.pop(key, None)


def _key(username: str) -> str:
    # 账号名大小写不敏感地归一，避免 "Zhang" / "zhang" 各锁一份
    return username.strip().lower()


def locked_remaining(username: str) -> int:
    """
    还剩多少秒解锁。0 表示没锁。

    给登录接口用：>0 时直接返回 429，不要再去验密码 ——
    验密码本身要算 600k 次 PBKDF2，被刷的时候也很费 CPU。
    """
    now = time.monotonic()
    _sweep(now)
    entry = _entries.get(_key(username))
    if entry is None:
        return 0
    remaining = entry.locked_until - now
    return max(0, int(remaining))


def record_failure(username: str) -> int:
    """
    记一次失败。返回**锁定后还剩几次**；0 表示这次刚好被锁定。

    已经锁着的情况下再调这个函数不会延长锁定时间 ——
    否则攻击者可以一直试，把合法用户永久锁死。
    """
    now = time.monotonic()
    key = _key(username)
    entry = _entries.get(key)
    if entry is None:
        entry = _Entry()
        _entries[key] = entry
    entry.last_at = now

    # 已经锁着：不累加、不延长
    if entry.locked_until > now:
        return 0

    entry.failures += 1
    if entry.failures >= MAX_FAILURES:
        entry.locked_until = now + LOCK_SECONDS
        entry.failures = 0
        return 0
    return MAX_FAILURES - entry.failures


def record_success(username: str) -> None:
    """登录成功：清零。"""
    _entries.pop(_key(username), None)


def reset_all() -> None:
    """仅供测试和运维手动解锁。"""
    _entries.clear()


def lock_message(remaining: int) -> str:
    """给用户看的锁定提示。"""
    minutes = max(1, (remaining + 59) // 60)
    return f'密码错误次数过多，账号已锁定，请 {minutes} 分钟后再试。'
