"""
腾讯 ima 知识库的 Host 侧代理。

## 为什么需要代理

`ima.qq.com` 的 OpenAPI **不允许浏览器跨域调用**（没有 CORS 头）。
浏览器直接 `fetch` 会被拦，所以必须由 Host（Node 侧）转发。

## 凭证怎么走

**Key 存在浏览器本地**（用户要求：只存浏览器本地，换电脑重填）。
所以每次请求都由浏览器带上，Host **不持久化、不记录**：

    浏览器  ──(clientid + apikey)──▶  Host  ──(同样的头)──▶  ima.qq.com

Host 只在内存里转发，写完就丢。

## 接口

    POST /openapi/wiki/v1/search_knowledge_base   列出/搜索知识库
    POST /openapi/wiki/v1/get_knowledge_base      知识库详情
    POST /openapi/wiki/v1/get_knowledge_list      浏览知识库内容
    POST /openapi/wiki/v1/search_knowledge        在库内搜索

凭证放在请求头：

    ima-openapi-clientid: <client_id>
    ima-openapi-apikey:   <api_key>

（这是 ima 官方的头名，见 xuewolai/ima-mcp-server 的实现。）
"""

from __future__ import annotations

from typing import Any

import httpx
from fastapi import APIRouter, Body, Header, HTTPException, status

# ⚠️ 不要再写 `prefix='/ima'` —— main.py 挂载时已经带了
# `{api_prefix}/ima`，两边都写会变成 `/api/ima/ima/wiki/...`（踩过）。
router = APIRouter(tags=['ima'])

IMA_BASE = 'https://ima.qq.com'

# 只允许这几个端点通过 —— 不做一个"任意路径转发"的开放代理，
# 否则任何人拿到我们这个路由就能借道访问任意 ima 接口。
ALLOWED_PATHS = frozenset({
    'openapi/wiki/v1/search_knowledge_base',
    'openapi/wiki/v1/get_knowledge_base',
    'openapi/wiki/v1/get_knowledge_list',
    'openapi/wiki/v1/search_knowledge',
    'openapi/wiki/v1/search_knowledge_by_kb',
})


@router.post('/wiki/{action}')
async def proxy(
    action: str,
    payload: dict[str, Any] = Body(default_factory=dict),
    client_id: str = Header(default='', alias='X-Ima-Client-Id'),
    api_key: str = Header(default='', alias='X-Ima-Api-Key'),
) -> dict:
    """
    把请求转发到 ima OpenAPI 的 `openapi/wiki/v1/<action>`。

    ## 为什么是 `/wiki/{action}` 而不是 `/{path:path}`

    原来写成 `@router.post('/{path:path}')`，路由**注册不上** ——
    请求一直 404。改成显式的 `/wiki/{action}`，只转发 wiki v1 下的动作，
    既修好了路由，也顺带收窄了转发范围（不做开放代理）。

    ## 为什么凭证走**自定义头**而不是标准 Authorization

    浏览器和 Host 之间用 `X-Ima-*`，Host 再翻译成 ima 要求的
    `ima-openapi-*`。这样：
      · 浏览器的 `Authorization` 可以留给小石工自己的登录态
      · ima 的头名不会被浏览器自动附加到别处

    ## 不校验小石工登录

    这个接口本身不读学校数据 —— 它只是替浏览器绕开 CORS，
    真正的权限在 ima 那边（clientid/apikey 无效就拿不到东西）。
    所以没有加 `require_password_changed`，否则还没登录的新老师
    连"配置 Key"这一步都做不了。
    """
    path = f'openapi/wiki/v1/{action}'
    if path not in ALLOWED_PATHS:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f'不支持转发到 {path}',
        )
    if client_id.strip() == '' or api_key.strip() == '':
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='缺少 ima 凭证：请先填写 Client ID 和 API Key。',
        )

    headers = {
        'ima-openapi-clientid': client_id.strip(),
        'ima-openapi-apikey': api_key.strip(),
        'ima-openapi-ctx': 'dsh=shzgczyjsxy-tool',
        'content-type': 'application/json',
    }

    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.post(
                f'{IMA_BASE}/{path}', headers=headers, json=payload)
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=status.HTTP_504_GATEWAY_TIMEOUT,
            detail='连接腾讯 ima 超时，请稍后重试。',
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f'连不上腾讯 ima：{exc}',
        ) from exc

    if response.status_code != 200:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f'腾讯 ima 返回 HTTP {response.status_code}',
        )

    try:
        data = response.json()
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail='腾讯 ima 返回的不是 JSON。',
        ) from exc

    # ima 自己的错误码：code != 0 时把 msg 原样带回去，前端好提示
    if isinstance(data, dict) and data.get('code') not in (None, 0):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"腾讯 ima 报错（{data.get('code')}）：{data.get('msg', '')}",
        )
    return data
