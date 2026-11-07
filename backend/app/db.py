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


def run_migrations() -> None:
    """
    启动时执行 `migrations/*.sql`（按文件名排序）。

    ## 为什么要这个

    以前加表（比如 `dict_value`）要手工连数据库执行 SQL，
    换台机器部署就容易忘。

    ## 约定

    所有迁移脚本**必须是幂等的** —— 用 `CREATE TABLE IF NOT EXISTS`、
    `CREATE INDEX IF NOT EXISTS`。这样重复执行不会报错，
    也就不需要记录「哪个脚本跑过了」。

    ## 失败怎么办

    某个脚本出错**只打日志不抛异常** ——
    否则一个历史遗留问题会让整个服务起不来，
    宁可少一张表也不要全站 500。真正需要表的功能会自己报错。
    """
    import logging
    from pathlib import Path

    logger = logging.getLogger('shzgc.migrate')
    folder = Path(__file__).resolve().parent.parent / 'migrations'
    if not folder.is_dir():
        logger.info('没有 migrations 目录，跳过')
        return

    # 只跑 NNN-名字.sql 这种编号脚本 ——
    # 目录里还有手工排错用的 restore-unique.sql（含 SELECT、要人看着跑），
    # 无条件执行会报错（踩过）。
    for script in sorted(folder.glob('[0-9][0-9][0-9]-*.sql')):
        sql = script.read_text(encoding='utf-8')
        try:
            with engine.begin() as conn:
                conn.exec_driver_sql(sql)
            logger.info('迁移已执行：%s', script.name)
        except Exception as exc:  # noqa: BLE001
            logger.warning('迁移失败（%s）：%s', script.name, exc)
