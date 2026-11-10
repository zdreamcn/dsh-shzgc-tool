"""
密码哈希与 JWT —— 小石工账号体系的密码学部分。

## 为什么不用 bcrypt / passlib

`bcrypt` 是 C 扩展，Windows 上装它要编译工具链，服务器上也是额外的环节。
标准库的 `hashlib.pbkdf2_hmac` 是同一类算法（PBKDF2-HMAC-SHA256），
OWASP 至今仍认可，而且**零依赖** —— 部署时少一个装不上的风险。

参数取 OWASP 建议的 **600,000 次迭代**（SHA-256）。
本地库几万条账号也用不上，登录一次几十毫秒，可接受。

## 哈希格式

     pbkdf2_sha256$600000$<base64盐>$<base64哈希>

把算法和迭代次数写进哈希串本身，将来提高迭代次数时**老密码仍然能验证**：
校验时按串里写的次数算，不需要一次性全部重置。

## JWT

用 PyJWT。密钥从环境变量 `SECRET_KEY` 读；
没有配就用一个**进程内随机值**并在启动时打警告 —— 这样本地开发不用配，
但重启后所有 token 失效（rebuild 时正好提醒你去配正式的）。
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any

import jwt

# ---------------------------------------------------------------------------
# 密码哈希
# ---------------------------------------------------------------------------

ALGORITHM = 'pbkdf2_sha256'
ITERATIONS = 600_000
SALT_BYTES = 16


def hash_password(password: str) -> str:
    """把明文密码转成可入库的哈希串。"""
    if not password:
        raise ValueError('密码不能为空')
    salt = secrets.token_bytes(SALT_BYTES)
    digest = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, ITERATIONS)
    return '$'.join([
        ALGORITHM,
        str(ITERATIONS),
        base64.b64encode(salt).decode('ascii'),
        base64.b64encode(digest).decode('ascii'),
    ])


def verify_password(password: str, stored: str) -> bool:
    """
    校验密码。

    用 `hmac.compare_digest` 做**常数时间比较** —— 普通 `==` 会在第一个
    不同的字节就返回，攻击者能根据耗时逐字节猜出哈希（时序攻击）。

    哈希串损坏、算法不认识时一律返回 False，**不抛异常** ——
    登录接口不该因为一条脏数据把 500 抛给前端。
    """
    try:
        algorithm, iterations_text, salt_b64, digest_b64 = stored.split('$')
        if algorithm != ALGORITHM:
            return False
        iterations = int(iterations_text)
        salt = base64.b64decode(salt_b64)
        expected = base64.b64decode(digest_b64)
    except (ValueError, TypeError):
        return False

    actual = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, iterations)
    return hmac.compare_digest(actual, expected)


# ---------------------------------------------------------------------------
# JWT
# ---------------------------------------------------------------------------

JWT_ALGORITHM = 'HS256'
# 登录后多久要重新登录。老师一天工作 8 小时，给 12 小时够用一整班。
TOKEN_TTL = timedelta(hours=12)

_warned = False


def _secret_key() -> str:
    """
    取签名密钥。

    优先级：**环境变量 `SECRET_KEY` → `.env` 里的 `secret_key` → 进程内随机**。

    为什么环境变量优先于 `.env`：容器部署时 docker-compose 的 environment
    通常比镜像里的 .env 更权威（.env 可能被误打包进镜像）。

    **正式部署必须配**：不配就用进程内随机值，重启后所有已发出的 token
    立即失效（全校老师掉线）。本地开发不配也能跑 —— 只是重启要重新登录。
    """
    global _warned
    from .config import get_settings

    key = os.environ.get('SECRET_KEY', '').strip()
    if key:
        return key
    configured = get_settings().secret_key.strip()
    if configured:
        return configured

    if not _warned:
        _warned = True
        print('[警告] 没有配置 SECRET_KEY，使用进程内随机密钥：'
              '重启后所有登录会失效。正式部署请在 .env 或环境变量里设置 SECRET_KEY。')
    # 进程级固定：同一个进程内后续请求仍能验签
    cached = getattr(_secret_key, '_cached', None)
    if cached is None:
        cached = secrets.token_urlsafe(48)
        _secret_key._cached = cached  # type: ignore[attr-defined]
    return cached


def create_token(account_id: str, username: str, role: str) -> str:
    """签发登录令牌。有效期取配置里的 `token_ttl_hours`（默认 12 小时）。"""
    from .config import get_settings

    now = datetime.now(timezone.utc)
    ttl = timedelta(hours=max(1, get_settings().token_ttl_hours))
    payload: dict[str, Any] = {
        'sub': account_id,
        'username': username,
        'role': role,
        'iat': int(now.timestamp()),
        'exp': int((now + ttl).timestamp()),
    }
    return jwt.encode(payload, _secret_key(), algorithm=JWT_ALGORITHM)


class InvalidTokenError(Exception):
    """令牌无效 / 过期。"""


def decode_token(token: str) -> dict[str, Any]:
    """
    验证并解出载荷。

    过期、签名不符、结构损坏都转成 `InvalidTokenError`，
    调用方统一返回 401 —— 不把 jwt 库的异常类型漏到接口层。
    """
    try:
        return jwt.decode(token, _secret_key(), algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError as exc:
        raise InvalidTokenError('登录已过期，请重新登录') from exc
    except jwt.PyJWTError as exc:
        raise InvalidTokenError('登录状态无效，请重新登录') from exc
