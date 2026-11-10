"""
配置：全部从环境变量读，不在代码里写死密码。

部署时通过 docker-compose.yml 的 environment 传进来，
或者用同目录的 .env 文件。
"""
from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """应用配置。"""

    model_config = SettingsConfigDict(
        env_file='.env',
        env_file_encoding='utf-8',
        extra='ignore',
    )

    # ===== 数据库 =====
    # **必须由环境变量提供**（docker-compose.yml 的 environment，或 .env 文件）。
    #
    # 这里故意不写默认值：代码里出现明文密码，一旦推到公开仓库就泄露了。
    # 没配的话启动时直接报错，比用错默认值连到别的库要好。
    database_url: str = ''

    # ===== 应用 =====
    app_name: str = '小石工 · 学生资料'
    # 接口前缀，nginx 会转发 /api/* 到这里
    api_prefix: str = '/api'
    # 调试模式：报错时返回详细堆栈（生产要关）
    debug: bool = False

    # ===== 照片 =====
    # 照片存在宿主机磁盘，容器里挂载到这个路径
    photo_dir: Path = Path('/app/photos')
    # 单张照片大小上限（MB）
    photo_max_mb: int = 8

    # ===== 字典 =====
    # 保留最近几个字典版本，更早的自动清理
    dict_keep_versions: int = 3

    # ===== 跨域 =====
    # 前端在 shzgczyjsxy-dsh.nobody.icu，API 也在同一个域名下（nginx 转发），
    # 所以生产环境不需要 CORS。开发时如果想从别的地址调，在这里加。
    cors_origins: list[str] = []

    # ===== 登录 =====
    # JWT 签名密钥。**生产必须配**：不配就用进程内随机值，
    # 重启后所有已发出的 token 全部失效（全员掉线）。
    #
    # 通过 `.env`（本地）或 docker-compose 的 environment 传入，
    # 生成方式：python -c "import secrets; print(secrets.token_urlsafe(48))"
    secret_key: str = ''

    # 登录令牌有效期（小时）。老师一天工作 8 小时，12 小时够用一整班。
    token_ttl_hours: int = 12


@lru_cache
def get_settings() -> Settings:
    """进程内单例：配置只读一次。"""
    return Settings()
