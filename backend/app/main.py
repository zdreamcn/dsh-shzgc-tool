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

from fastapi import FastAPI, HTTPException, status
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from .api import (
    account, account_admin, certificates, dicts, dormitory, ima, ima_web_api, imports,
    photos, students,
)
from .config import get_settings
from .db import engine, run_migrations

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """
    启动时：
      ① 检查数据库连通性 —— 连不上就直接报错，
        别等到用户点第一下才 500。
      ② 跑 migrations/*.sql（都是幂等的 `IF NOT EXISTS`）——
        新版本加了表，容器重启就自动补上，不用手工执行 SQL。
    """
    with engine.connect() as conn:
        conn.execute(text('SELECT 1'))

    run_migrations()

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
app.include_router(imports.router, prefix=settings.api_prefix)
app.include_router(account.router, prefix=f'{settings.api_prefix}/xiaoshigong-auth')
app.include_router(account_admin.router, prefix=f'{settings.api_prefix}/account-admin')
app.include_router(certificates.router, prefix=f'{settings.api_prefix}/certificates')
app.include_router(dormitory.router, prefix=f'{settings.api_prefix}/dormitory')
app.include_router(ima.router, prefix=f'{settings.api_prefix}/ima')
app.include_router(ima_web_api.router, prefix=f'{settings.api_prefix}/ima-web')


@app.get('/photos/{name}')
def serve_photo(name: str):
    """
    直接按文件名取照片。

    ## 为什么需要这条

    前端拼照片地址用的是 `${baseUrl}/photos/xxx.png`（见 cloud-api.ts 的
    photoUrl）。线上由 Nginx 的 `location ^~ /photos/` 直接发文件，走不到这里；
    **本地开发没有 Nginx**，不加这条就是 404 —— 照片全显示不出来（踩过）。

    加这条之后：
      • 线上：Nginx 优先级更高，照旧直接发文件（快）
      • 本地：落到这里，由 Python 发文件（慢一点，但能看）

    ## 安全

    只接受纯文件名，拒绝路径分隔符 —— 防止 `../` 穿越读到别的文件。
    """
    from fastapi.responses import FileResponse

    # 拒绝任何路径穿越尝试
    if '/' in name or '\\' in name or name in ('', '.', '..'):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail='文件名不合法')

    root = get_settings().photo_dir
    path = root / name
    if not path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail='照片不存在')

    return FileResponse(path)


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
