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

from fastapi import APIRouter, Header, HTTPException, Response, status
from pydantic import BaseModel, Field

from ..ima_web import (
    ImaWebError,
    ImaWebSession,
    ask as ima_ask,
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
) -> dict[str, Any]:
    """
    提问：ima 网页端负责检索 + 生成，直接返回答案和引用。

    ## 流程

        ① 确保 token 有效（快过期就先 refresh）
        ② init_session 建会话（每次提问一个新会话，不保留上下文）
        ③ /cgi-bin/assistant/qa 提问，读完 SSE 流拼出答案

    ## 为什么每次新建会话

    老师的问题是独立的，不需要跨问题记住上下文。每次新建避免
    ima 那边累积历史影响检索质量。
    """
    session = _session_from_header(x_ima_cookie)
    question = payload.question.strip()
    knowledge_ids = [item for item in payload.knowledgeBaseIds if item.strip() != '']
    if knowledge_ids == []:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='请先选择一个知识库。',
        )

    try:
        refreshed = await ensure_fresh(session)
        session_id = await init_session(refreshed)
        result = await ima_ask(refreshed, session_id, question, knowledge_ids)
    except ImaWebError as error:
        _raise_ima_error(error)
        return {}

    if refreshed.token != session.token:
        response.headers['X-Ima-Token-Refresh'] = refreshed.cookie()

    # ima 的模型有时会在答案开头漏出英文思考过程，例如
    #   「I'll search the knowledge base for that.根据知识库中的《…》…」
    # 这类句子对老师没用，去掉。
    answer = _strip_english_preface(result.answer)

    if answer == '':
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail={
                'code': 'ima-empty-answer',
                'message': 'ima 没有返回内容，请重试。如果一直这样，可能需要重新扫码绑定。',
            },
        )

    return {
        'ok': True,
        'answer': answer,
        'searchQueries': result.search_queries,
        # 引用：[{index, title, content, source, knowledgeBase, logoUrl}]
        # 答案正文里的 `[N](@index-ref?id=N)` 用 index 去这里查
        'references': result.references,
    }
