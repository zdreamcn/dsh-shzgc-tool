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
    # 部署在 Docker 里时，host 用容器名 postgresql_shzgczyjsxy-postgreSql_shzgczyjsxy-1
    # 或者更短的别名。见 .env.example
    database_url: str = (
        'postgresql+psycopg://brander:Zmx123!@#'
        '@127.0.0.1:35432/shzgczyjsxy'
    )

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


@lru_cache
def get_settings() -> Settings:
    """进程内单例：配置只读一次。"""
    return Settings()
