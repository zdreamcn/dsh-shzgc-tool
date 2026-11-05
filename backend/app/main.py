"""
FastAPI 应用入口。

## 路由前缀

所有接口都在 `/api` 下（`settings.api_prefix`）。
Nginx 把 `https://shzgczyjsxy-dsh.nobody.icu/api/*` 转发到这里的 8000 端口。

## 文档

启动后可以直接访问：

  http://127.0.0.1:8000/api/docs     交互式文档（能直接点按钮测试）
  http://127.0.0.1:8000/api/redoc    另一种风格的文档

**注意**：文档页面默认对公网开放，上线后应该关掉或加密码。
"""
from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from .api import dicts, photos, students
from .config import get_settings
from .db import engine

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    启动时检查数据库连通性 —— 连不上就直接报错，
    别等到用户点第一下才 500。
    """
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))
    yield


app = FastAPI(
    title=settings.app_name,
    version='1.0.0',
    lifespan=lifespan,
    # 文档挂在 /api/docs 下，和接口同一个前缀
    docs_url=f'{settings.api_prefix}/docs',
    redoc_url=f'{settings.api_prefix}/redoc',
    openapi_url=f'{settings.api_prefix}/openapi.json',
)

# 生产环境同源（Nginx 转发），不需要 CORS；开发时可以在配置里加
if settings.cors_origins:
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=['*'],
        allow_headers=['*'],
    )

# 业务路由
app.include_router(students.router, prefix=settings.api_prefix)
app.include_router(dicts.router, prefix=settings.api_prefix)
app.include_router(photos.router, prefix=settings.api_prefix)


@app.get(f'{settings.api_prefix}/health')
def health() -> dict:
    """
    健康检查。Nginx / 监控可以用它探活。

    返回数据库是否连通，以及当前字典版本（方便确认数据状态）。
    """
    with engine.connect() as conn:
        version = conn.execute(
            text('SELECT id, created_at FROM dict_version WHERE is_current = true LIMIT 1')
        ).fetchone()

    return {
        'ok': True,
        'database': 'connected',
        'dictVersion': version[0] if version is not None else None,
        'dictVersionCreatedAt': version[1].isoformat() if version is not None else None,
    }
