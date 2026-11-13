"""
ima **网页端**问答的 API 路由。

## 和 `/api/ima/*`（官方 OpenAPI）的区别

    /api/ima/*       官方 OpenAPI，只能搜文件名，没有问答
    /api/ima-web/*   网页端私有接口，**能直接出答案**

## 登录态怎么传

**存在浏览器本地**（用户要求）。每次请求由浏览器带上完整 cookie 串，
后端解析成 `ImaWebSession` 用完即丢，**不落库、不写日志**。

请求头：`X-Ima-Cookie: <完整 cookie 串>`

## token 过期怎么办

`token` 只有 2 小时。后端每次调用前检查，快过期就自动用 `refresh_token` 续。
续完的新 token 通过响应头 `X-Ima-Token-Refresh` 带回给前端保存。

`refresh_token` 30 天过期 -> 返回 401 `ima-login-expired` -> 前端弹窗让老师重新扫码。
"""

from __future__ import annotations

from typing import Any

import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Header, HTTPException, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from ..ima_web import (
    ImaWebError,
    ImaWebSession,
    ask as ima_ask,
    ask_stream,
    ensure_fresh,
    init_session,
    list_knowledge_bases,
    parse_cookie_string,
)

router = APIRouter(tags=['ima-web'])


def _session_from_header(raw_cookie: str) -> ImaWebSession:
    """从请求头解析登录态。"""
    if raw_cookie.strip() == '':
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                'code': 'ima-not-bound',
                'message': '还没有绑定 ima 账号，请先扫码绑定。',
            },
        )
    session = parse_cookie_string(raw_cookie)
    if not session.is_bound():
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail={
                'code': 'ima-not-bound',
                'message': 'ima 登录态不完整，请重新扫码绑定。',
            },
        )
    return session


def _raise_ima_error(error: ImaWebError) -> None:
    """把 ima 侧的异常翻译成前端能识别的响应。

    `refresh_token` 过期 = 要重新扫码，前端据此弹窗。
    """
    message = str(error)
    expired = '重新扫码' in message or '30 天' in message
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED if expired else status.HTTP_502_BAD_GATEWAY,
        detail={
            'code': 'ima-login-expired' if expired else 'ima-error',
            'message': message,
        },
    )


class AskIn(BaseModel):
    """一次提问。"""

    knowledgeBaseIds: list[str] = Field(..., min_length=1)
    question: str = Field(..., min_length=1)


def _strip_english_preface(answer: str) -> str:
    """
    去掉答案开头的英文过程说明。

    ima 的模型偶尔会把"我先查一下知识库"这类思考过程用英文吐出来，拼在
    中文答案前面（实测：「I'll search the knowledge base for that.根据…」）。
    规则：如果开头是纯英文句子、并且后面紧跟中文，就把英文部分切掉。

    只处理**开头**，不碰中间的英文（答案里可能引用了英文文件名）。
    """
    import re

    text = answer.lstrip()
    if text == '':
        return ''

    # 找第一个汉字的位置
    match = re.search(r'[\u4e00-\u9fa5]', text)
    if match is None or match.start() == 0:
        return text            # 没有中文，或开头就是中文 -> 原样返回

    head = text[:match.start()]
    # 开头得是英文句子（有字母、没有中文）才认为是过程语
    if not re.search(r'[A-Za-z]', head):
        return text
    return text[match.start():].lstrip()


@router.post('/knowledge-bases')
async def knowledge_bases(
    response: Response,
    x_ima_cookie: str = Header(default='', alias='X-Ima-Cookie'),
) -> dict[str, Any]:
    """
    列出老师的 ima 知识库（**网页端那套数字 ID**）。

    ⚠️ 返回的 `id` 和官方 OpenAPI 的 `ima_kb_xxx` 不是同一个，
    提问时必须用这里的 id。
    """
    session = _session_from_header(x_ima_cookie)
    try:
        refreshed = await ensure_fresh(session)
        items = await list_knowledge_bases(refreshed)
    except ImaWebError as error:
        _raise_ima_error(error)
        return {}

    if refreshed.token != session.token:
        response.headers['X-Ima-Token-Refresh'] = refreshed.cookie()

    return {'ok': True, 'items': items}


@router.post('/ask')
async def ask(
    payload: AskIn,
    response: Response,
    x_ima_cookie: str = Header(default='', alias='X-Ima-Cookie'),
) -> StreamingResponse:
    """
    提问：ima 网页端负责检索 + 生成，**流式**把过程推给前端。

    ## 为什么改成流式

    实测一次问答要 17 秒（HAR 里 `receive` 就占了 17s），之前攒完整条流
    才返回，老师看到的是「点一下、干等 17 秒、答案突然全出来」。

    现在边收边吐：

        event: status    → 正在搜索知识库…
        event: query     → 检索：图书馆 借阅 规定
        event: reading   → 正在浏览资料
        event: delta     → 答案一个字一个字
        event: references → 引用列表
        event: done      → 结束（带完整答案）

    ## 路由仍然是 POST

    前端用 `fetch` + `ReadableStream` 读，不用 `EventSource`
    （EventSource 只能 GET）。

    ## 认证失败时

    在开始流之前就返回 401（`ima-login-expired` / `ima-not-bound`），
    这样前端能弹「重新绑定」的窗；进了流之后出错就只能发 `error` 事件。
    """
    session = _session_from_header(x_ima_cookie)
    question = payload.question.strip()
    knowledge_ids = [item for item in payload.knowledgeBaseIds if item.strip() != '']
    if knowledge_ids == []:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='请先选择一个知识库。',
        )

    # 先确保 token 有效 —— 这一步要在进流之前做完，失败才能返回 401
    try:
        refreshed = await ensure_fresh(session)
        session_id = await init_session(refreshed)
    except ImaWebError as error:
        _raise_ima_error(error)
        raise  # 上面已经抛了 HTTPException，这行不会执行

    if refreshed.token != session.token:
        response.headers['X-Ima-Token-Refresh'] = refreshed.cookie()

    async def event_stream() -> AsyncIterator[str]:
        """把 `ask_stream` 吐出的事件序列化成 SSE。"""
        try:
            async for event in ask_stream(refreshed, session_id, question, knowledge_ids):
                name = str(event.get('type') or 'message')
                payload_text = json.dumps(event, ensure_ascii=False)
                yield f'event: {name}\ndata: {payload_text}\n\n'
        except Exception as error:  # noqa: BLE001
            message = f'生成答案时出错：{error}'
            yield 'event: error\n'
            yield f'data: {json.dumps({"type": "error", "message": message}, ensure_ascii=False)}\n\n'

    return StreamingResponse(
        event_stream(),
        media_type='text/event-stream; charset=utf-8',
        headers={
            'cache-control': 'no-store',
            'x-accel-buffering': 'no',   # 让 nginx 之类的反代也别缓冲
        },
    )
