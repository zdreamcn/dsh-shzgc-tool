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

# 照片目录（实际会挂载宿主机目录覆盖）
RUN mkdir -p /app/photos

EXPOSE 8000

# 单 worker：4G 内存的机器，多 worker 反而抢内存。
# 实测单 worker 处理几百 QPS 没问题，你的峰值只有几十。
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1", "--proxy-headers"]
