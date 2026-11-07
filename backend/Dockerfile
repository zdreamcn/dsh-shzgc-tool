# FastAPI 镜像
#
# 用 3.12：服务器系统自带 Python 3.6.9 太旧（FastAPI 要 3.8+），
# 而且 Ubuntu 18.04 已停止维护，不适合动系统 Python。用容器隔离最省事。
FROM python:3.12-slim

# 时区设成北京时间，日志时间才对
ENV TZ=Asia/Shanghai \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app

# 先装依赖（利用 Docker 层缓存：代码改了不用重装依赖）
COPY requirements.txt .

# 用清华镜像源装依赖 —— 国内直连 PyPI 经常超时
# 如果清华源也不稳定，可以换成阿里云：
#   https://mirrors.aliyun.com/pypi/simple/
RUN pip install --no-cache-dir \
    -i https://pypi.tuna.tsinghua.edu.cn/simple \
    --trusted-host pypi.tuna.tsinghua.edu.cn \
    -r requirements.txt

# 再拷代码
COPY app ./app
COPY scripts ./scripts

# 启动时自动执行的迁移（app/db.py 的 run_migrations 会扫这个目录）
COPY migrations ./migrations

# 导入模板要用的数据：
#   field-schema.json  72 个字段的定义（从 src/local-student-schema.ts 导出）
#   region-3.json      省/市/区三级行政区划（Excel 模板的地区联动下拉用它）
COPY data ./data

# 照片目录（实际会挂载宿主机目录覆盖）
RUN mkdir -p /app/photos

EXPOSE 8000

# 2 个 worker：
#   原来用 1 个，实测「导入 Excel」这类 CPU 密集请求会把唯一的 worker 占死
#   —— 处理 125 行的表期间，/api/health 都 25 秒没响应，整个服务假死。
#   现在同步操作都丢线程池了，但留 2 个 worker 更保险（一个跑导入，另一个还能响应别的）。
#   4G 内存跑 2 个 worker 完全够（每个约 150 MB）。
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "2", "--proxy-headers"]
