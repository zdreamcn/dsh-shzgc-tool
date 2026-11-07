"""
数据库连接（SQLAlchemy 2.0 同步模式）。

## 为什么用同步而不是异步

你的负载是 400 人、并发 50~60，同步 + 连接池完全够用，
而且代码简单得多（不用到处 await）。

如果以后真扛不住，换成 asyncpg + AsyncSession 只改这个文件。

## 连接池参数

4G 内存的服务器，池子开太大反而占内存。默认给的参数偏保守：
  pool_size=10     常驻连接
  max_overflow=10  峰值最多再开 10 个
  pool_recycle=1800  半小时回收一次，避免连接被数据库踢掉
"""
from collections.abc import Generator

from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker

from .config import get_settings

settings = get_settings()

if settings.database_url == '':
    raise RuntimeError(
        '没有配置 DATABASE_URL。\n'
        '请通过环境变量提供数据库连接串，例如在 docker-compose.yml 里：\n'
        '  environment:\n'
        '    DATABASE_URL: postgresql+psycopg://用户:密码@主机:端口/库名\n'
        '（密码里的 ! @ # 等字符要 URL 编码）'
    )

engine = create_engine(
    settings.database_url,
    pool_size=10,
    max_overflow=10,
    pool_recycle=1800,
    pool_pre_ping=True,   # 用之前先 ping 一下，断线自动重连
    echo=settings.debug,
    future=True,
)

SessionLocal = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)


def get_db() -> Generator[Session, None, None]:
    """
    FastAPI 依赖：每个请求一个会话，用完自动关闭。

    事务边界由业务代码控制（通常就是 commit 一次），
    这里只保证异常时不留下半开的事务。
    """
    db = SessionLocal()
    try:
        yield db
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
