"""
腾讯 ima **网页端**接口客户端。

## 为什么不用官方 OpenAPI

官方 OpenAPI（`openapi/wiki/v1/*`）只开放了「文件名搜索」，**没有问答能力**。
实测结论（2026-11-13）：

    search_knowledge 只匹配文件名
    「图书馆」→ 命中，「还书」「逾期」→ 0 条
    highlight_content 字段永远为空

而 ima 网页端有一套完整的 RAG 问答链路（Query 改写 + 双路召回 + RRF + 大模型），
它调的是 `/cgi-bin/*` 下的私有接口。本项目直连这套接口。

## 五个接口

    ① POST /cgi-bin/auth_login/login                          扫码登录换 token
    ② POST /cgi-bin/auth_login/refresh                        续期
    ③ POST /cgi-bin/knowledge_tab_reader/search_knowledge_base 列知识库
    ④ POST /cgi-bin/session_logic/init_session                建会话
    ⑤ POST /cgi-bin/assistant/qa                              提问（SSE 流）

## 认证

两条路：
  · 已经登录过 → 用 `IMA-TOKEN` 等 cookie 字段自己拼 `x-ima-cookie`
  · 首次绑定 → 老师微信扫码拿 `code`，换 token

`x-ima-cookie` 需要的字段（从 HAR 实测）：

    PLATFORM=H5; CLIENT-TYPE=256053; WEB-VERSION=999.999.999;
    IMA-GUID=<guid>; IMA-Q36=<qimei36>; IMA-IUA=<ua>;
    IMA-UID=<user_id>; IMA-TOKEN=<token>;
    IMA-REFRESH-TOKEN=<refresh_token>;
    UID-TYPE=2; TOKEN-TYPE=14

`x-ima-bkn` 是个固定数字（`2025813061`），不是哈希。

## token 生命周期（实测）

    token            2 小时
    refresh_token    30 天

所以每 2 小时自动 refresh 一次，30 天才需要老师重新扫码。

## ⚠️ 稳定性

这是**私有接口**，腾讯改版就会失效。所有调用都做了异常兜底，
失败时返回明确的中文提示，不抛裸异常给前端。
"""

from __future__ import annotations

import json
import time
import uuid
from dataclasses import dataclass, field
from typing import Any

import httpx

IMA_BASE = 'https://ima.qq.com'

# 网页端固定的业务常量（从 HAR 实测）
ROBOT_TYPE = 10000
INTERACT_TYPE = 2
TOKEN_TYPE = 14
UID_TYPE = '2'
PLATFORM = 'H5'
CLIENT_TYPE = '256053'
WEB_VERSION = '999.999.999'

def compute_bkn(token: str) -> str:
    """
    由 `IMA-TOKEN` 算出 `x-ima-bkn`。

    ## 这是怎么找出来的

    一开始以为是固定值，从 HAR 里硬编码了 `633021925` / `2025813061`。
    隔一天就全失效了 —— ima 回「服务繁忙」。

    抓了新的 HAR 对比才看明白：**每次登录 bkn 都变**，而且变化和
    `IMA-TOKEN` 同步。试了腾讯的标准 bkn 算法（对 skey 做 `hash * 33 + c`）：

        hash = 5381
        for ch in skey:
            hash = hash * 33 + ord(ch)
        return hash & 0x7fffffff

    用 cookie 里的 `IMA-TOKEN` 代入，**精确命中** 690984409。

    ## 所以

    bkn 完全由当前 token 决定，不需要硬编码、也不需要分接口 ——
    每次请求前用当前 token 算一遍就行。token 续期后 bkn 自然跟着变。
    """
    hash_value = 5381
    for ch in token:
        hash_value += (hash_value << 5) + ord(ch)
    return str(hash_value & 0x7fffffff)

# 微信开放平台 appid（ima 自己的）
# 扫码换 code 时要用；我们从 ima 登录页跳转拿 code，不需要自己注册应用。
IMA_AUTH_APPID = 'wx0d63f5de059f1d52'

# token 提前多久续期（秒）。2 小时有效期，提前 10 分钟续。
REFRESH_AHEAD = 600

UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36')


@dataclass
class ImaWebSession:
    """一个老师的 ima 网页端登录态。"""

    user_id: str = ''
    token: str = ''
    refresh_token: str = ''
    guid: str = ''
    qimei36: str = ''
    # token 到期时间（unix 秒）；0 表示未知
    token_expire_at: float = 0.0
    # refresh_token 到期时间
    refresh_expire_at: float = 0.0

    # 手动粘贴进来的原始 cookie 串。
    # 有它就直接用 —— 因为 `IMA-IUA` 的值里**含分号**（User-Agent），
    # 自己拼会把 cookie 切断，服务端解析出错（踩过：返回「参数错误」）。
    raw_cookie: str = ''

    def cookie(self) -> str:
        """拼出 `x-ima-cookie`。"""
        if self.raw_cookie != '':
            return self.raw_cookie
        # ⚠️ IMA-IUA 必须把分号换成逗号，否则 cookie 串会被切断
        iua = UA.replace(';', ',')
        return '; '.join([
            f'PLATFORM={PLATFORM}',
            f'CLIENT-TYPE={CLIENT_TYPE}',
            f'WEB-VERSION={WEB_VERSION}',
            f'IMA-GUID={self.guid}',
            f'IMA-Q36={self.qimei36 or self.guid}',
            f'IMA-IUA={iua}',
            f'IMA-UID={self.user_id}',
            f'IMA-TOKEN={self.token}',
            f'IMA-REFRESH-TOKEN={self.refresh_token}',
            f'UID-TYPE={UID_TYPE}',
            f'TOKEN-TYPE={TOKEN_TYPE}',
        ])

    def needs_refresh(self) -> bool:
        """token 是否快过期了。"""
        if self.token_expire_at <= 0:
            return False        # 不知道有效期就不主动续
        return time.time() >= self.token_expire_at - REFRESH_AHEAD

    def refresh_expired(self) -> bool:
        """refresh_token 是否已过期（需要重新扫码）。"""
        if self.refresh_expire_at <= 0:
            return False
        return time.time() >= self.refresh_expire_at

    def to_dict(self) -> dict[str, Any]:
        return {
            'userId': self.user_id,
            'token': self.token,
            'refreshToken': self.refresh_token,
            'guid': self.guid,
            'qimei36': self.qimei36,
            'tokenExpireAt': self.token_expire_at,
            'refreshExpireAt': self.refresh_expire_at,
            'rawCookie': self.raw_cookie,
        }

    @classmethod
    def from_dict(cls, data: dict[str, Any]) -> ImaWebSession:
        return cls(
            user_id=str(data.get('userId') or ''),
            token=str(data.get('token') or ''),
            refresh_token=str(data.get('refreshToken') or ''),
            guid=str(data.get('guid') or ''),
            qimei36=str(data.get('qimei36') or ''),
            token_expire_at=float(data.get('tokenExpireAt') or 0),
            refresh_expire_at=float(data.get('refreshExpireAt') or 0),
            raw_cookie=str(data.get('rawCookie') or ''),
        )

    def is_bound(self) -> bool:
        return self.user_id != '' and self.token != ''


class ImaWebError(Exception):
    """ima 网页端调用失败。消息是给用户看的中文。"""


def _headers(
    session: ImaWebSession,
    sse: bool = False,
) -> dict[str, str]:
    """拼请求头。

    ## content-type 按接口区分（实测）

    只有 `/cgi-bin/assistant/qa` 用 `text/plain;charset=UTF-8`，
    其它接口（列知识库、建会话）必须用 `application/json` ——
    否则返回「参数错误」。

    `sse=True` 表示走问答流，同时切换 accept 和 content-type。
    """
    return {
        'accept': 'text/event-stream' if sse else 'application/json',
        'content-type': 'text/plain;charset=UTF-8' if sse else 'application/json',
        'origin': IMA_BASE,
        'referer': f'{IMA_BASE}/',
        'user-agent': UA,
        # bkn 由当前 token 算出来，续期后自动跟着变
        'x-ima-bkn': compute_bkn(session.token),
        'x-ima-cookie': session.cookie(),
        # 缺了这个头会 401（实测）
        'from_browser_ima': '1',
    }


# ---------------------------------------------------------------------------
# 登录 / 续期
# ---------------------------------------------------------------------------

async def login_with_code(code: str, guid: str) -> ImaWebSession:
    """
    用微信扫码拿到的 `code` 换 token。

    @param code  微信 OAuth 授权码（从 ima 登录页跳转回来时带在 URL 里）
    @param guid  设备 GUID（`guid-xxxx`），首次绑定自己生成一个
    """
    body = {
        'account_type': 2,
        'code': code,
        'auth_appid': IMA_AUTH_APPID,
        'client_info': {'guid': guid, 'platform': 4, 'qimei36': guid},
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(
            f'{IMA_BASE}/cgi-bin/auth_login/login',
            headers={
                'accept': 'application/json',
                'content-type': 'text/plain;charset=UTF-8',
                'origin': IMA_BASE,
                'referer': f'{IMA_BASE}/',
                'user-agent': UA,
            },
            content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        )
    if response.status_code != 200:
        raise ImaWebError(f'登录失败（HTTP {response.status_code}）')

    data = response.json()
    if data.get('code') not in (0, None):
        raise ImaWebError(f"登录失败：{data.get('msg', '未知错误')}")

    now = time.time()
    return ImaWebSession(
        user_id=str(data.get('user_id') or ''),
        token=str(data.get('token') or ''),
        refresh_token=str(data.get('refresh_token') or ''),
        guid=guid,
        qimei36=guid,
        token_expire_at=now + float(data.get('token_valid_time') or 7200),
        refresh_expire_at=now + float(data.get('refresh_token_valid_time') or 2592000),
    )


async def refresh_session(session: ImaWebSession) -> ImaWebSession:
    """
    用 refresh_token 换新的 token。

    token 只有 2 小时，所以这个函数会被频繁调用（每次问答前检查）。
    """
    if session.refresh_expired():
        raise ImaWebError('ima 登录已超过 30 天，需要重新扫码绑定。')

    body = {
        'user_id': session.user_id,
        'refresh_token': session.refresh_token,
        'token_type': TOKEN_TYPE,
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(
            f'{IMA_BASE}/cgi-bin/auth_login/refresh',
            headers=_headers(session),
            content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        )
    if response.status_code != 200:
        raise ImaWebError(f'刷新登录态失败（HTTP {response.status_code}）')

    data = response.json()
    if data.get('code') not in (0, None):
        raise ImaWebError(
            f"刷新登录态失败：{data.get('msg', '需要重新扫码绑定 ima')}")

    session.token = str(data.get('token') or session.token)
    session.token_expire_at = time.time() + float(data.get('token_valid_time') or 7200)
    return session


async def ensure_fresh(session: ImaWebSession) -> ImaWebSession:
    """确保 token 有效（快过期就续）。"""
    if session.needs_refresh():
        return await refresh_session(session)
    return session


# ---------------------------------------------------------------------------
# 知识库
# ---------------------------------------------------------------------------

async def list_knowledge_bases(session: ImaWebSession) -> list[dict[str, Any]]:
    """
    列出老师的知识库（网页端那套数字 ID）。

    ⚠️ 注意：这里的 `id` 和 OpenAPI 的 `ima_kb_xxx` **不是同一个 ID**。
    问答接口 `assistant/qa` 必须用这里的数字 ID。
    """
    body = {
        'query': '',
        'limit': 50,
        'cursor': '',
        'support_types': [1001, 1002, 1004, 1005],
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(
            f'{IMA_BASE}/cgi-bin/knowledge_tab_reader/search_knowledge_base',
            headers=_headers(session),
            content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        )
    if response.status_code != 200:
        raise ImaWebError(f'读取知识库失败（HTTP {response.status_code}）')

    data = response.json()
    if data.get('code') not in (0, None):
        raise ImaWebError(f"读取知识库失败：{data.get('msg', '')}")

    result = []
    for item in data.get('searched_knowledge_bases') or []:
        # new_type: 1001 个人 / 1002 共享 / 1004 订阅 / 1005 其他
        result.append({
            'id': str(item.get('id') or ''),
            'name': str(item.get('name') or ''),
            'description': str(item.get('description') or ''),
            'newType': item.get('new_type'),
            'coverUrl': str(item.get('cover_url') or ''),
        })
    return result


# ---------------------------------------------------------------------------
# 流式问答
# ---------------------------------------------------------------------------

async def ask_stream(
    session: ImaWebSession,
    session_id: str,
    question: str,
    knowledge_ids: list[str],
) -> AsyncIterator[dict[str, Any]]:
    """
    向 ima 提问，**一边收一边吐**事件。

    ## 为什么要流式

    实测 ima 一次问答要 17 秒左右（HAR 里 `receive` 就占了 17s），
    而且是**边想边吐**的。之前我们把整条流攒完才返回给前端，
    老师就是"点一下、干等 17 秒、答案突然全出来"。

    改成流式后，前端可以：
      · 立刻显示「正在搜索…」
      · 收到 `fileList` 就显示检索词
      · 收到 `fileContent` 就显示正在读哪个文件
      · 收到 `blockMessage` 就逐字追加答案

    ## 吐出的事件（dict，由上层序列化成 SSE）

        {'type': 'status',    'stage': 'connecting'|'searching'}
        {'type': 'query',     'text': '图书馆 借阅 规定'}
        {'type': 'reading',   'text': '正在浏览资料'}   # ima 只说"正在浏览"
        {'type': 'delta',     'text': '根据'}           # 答案片段
        {'type': 'references','items': [...]}          # 引用
        {'type': 'done',      'answer': '...'}         # 结束（带完整答案）
        {'type': 'error',     'message': '...'}

    ## 注意

    `data:` 行有时是对象、有时是数组（踩过，两种都要处理）。
    """
    body = {
        'session_id': session_id,
        'robot_type': ROBOT_TYPE,
        'question': question,
        'question_type': 2,
        'client_id': str(uuid.uuid4()),
        'command_info': {
            'type': 14,
            'knowledge_qa_info': {'knowledge_ids': knowledge_ids},
        },
        'model_info': {
            'model_id': 'official_3',
            'model_type': 3,
            'enable_enhancement': True,
        },
        'history_info': {},
        'device_info': {
            'uskey': '',
            'uskey_bus_infos_input': f'{session.qimei36 or session.guid}_0',
        },
        'client_tools': [],
    }

    texts: list[str] = []
    references: list[dict[str, str]] = []
    # 已经吐过的检索词/阅读提示，避免重复刷屏
    seen_queries: set[str] = set()
    seen_reading: set[str] = set()

    yield {'type': 'status', 'stage': 'searching'}

    try:
        async with httpx.AsyncClient(timeout=180.0) as client:
            async with client.stream(
                'POST',
                f'{IMA_BASE}/cgi-bin/assistant/qa',
                headers=_headers(session, sse=True),
                content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
            ) as response:
                if response.status_code != 200:
                    yield {
                        'type': 'error',
                        'message': f'提问失败（HTTP {response.status_code}）',
                    }
                    return

                async for raw in response.aiter_lines():
                    line = raw.strip()
                    if line == '' or not line.startswith('data: '):
                        continue
                    try:
                        payload = json.loads(line[6:])
                    except ValueError:
                        continue

                    items = payload if isinstance(payload, list) else [payload]
                    for item in items:
                        if not isinstance(item, dict):
                            continue
                        block_type = item.get('Type')
                        data = item.get('Data') or {}

                        if block_type == 'blockMessage':
                            text = (data.get('text_message') or {}).get('Text') or ''
                            if text:
                                texts.append(text)
                                yield {'type': 'delta', 'text': text}

                        elif block_type == 'fileList':
                            desc = (data.get('file_list') or {}).get('description') or ''
                            if desc and desc not in seen_queries:
                                seen_queries.add(desc)
                                yield {'type': 'query', 'text': desc}

                        elif block_type == 'fileContent':
                            desc = (data.get('file_content') or {}).get('description') or ''
                            # 「已浏览」只是 ima 的收尾提示，不是"正在读某个文件"，
                            # 透给前端会让进度区多一行没信息量的话（踩过）
                            if desc in ('已浏览', '已浏览资料', ''):
                                continue
                            if desc not in seen_reading:
                                seen_reading.add(desc)
                                yield {'type': 'reading', 'text': desc}

                        elif block_type == 'referenceIndexes':
                            _collect_references(data, references)

    except httpx.TimeoutException:
        yield {'type': 'error', 'message': 'ima 响应超时，请重试。'}
        return
    except httpx.HTTPError as exc:
        yield {'type': 'error', 'message': f'连接 ima 失败：{exc}'}
        return

    answer = strip_english_preface(''.join(texts).strip())
    if answer == '':
        yield {
            'type': 'error',
            'message': 'ima 没有返回内容，请重试。如果一直这样，可能需要重新扫码绑定。',
        }
        return

    if references:
        yield {'type': 'references', 'items': references}
    yield {'type': 'done', 'answer': answer}


# ---------------------------------------------------------------------------
# 问答
# ---------------------------------------------------------------------------

async def init_session(session: ImaWebSession) -> str:
    """建一个 ima 会话，返回 session_id。"""
    body = {
        'name': '',
        'sessionType': 0,
        'envInfo': {'robotType': ROBOT_TYPE, 'interactType': INTERACT_TYPE},
        'msgsLimit': 10,
    }
    async with httpx.AsyncClient(timeout=30.0) as client:
        response = await client.post(
            f'{IMA_BASE}/cgi-bin/session_logic/init_session',
            headers=_headers(session),
            content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        )
    if response.status_code != 200:
        raise ImaWebError(f'创建会话失败（HTTP {response.status_code}）')

    data = response.json()
    if data.get('code') not in (0, None):
        raise ImaWebError(f"创建会话失败：{data.get('msg', '')}")
    session_id = str(data.get('session_id') or '')
    if session_id == '':
        raise ImaWebError('创建会话失败：没有返回 session_id')
    return session_id


def strip_english_preface(answer: str) -> str:
    """
    去掉答案开头的英文过程说明。

    ima 的模型偶尔会把「我先查一下知识库」这类思考过程用英文吐出来，
    拼在中文答案前面（实测：`I'll search the knowledge base for that.根据…`）。
    规则：开头是纯英文句子、并且后面紧跟中文，就把英文部分切掉。

    只处理**开头**，不碰中间的英文（答案里可能引用了英文文件名）。
    """
    import re

    text = answer.lstrip()
    if text == '':
        return ''

    match = re.search(r'[\u4e00-\u9fa5]', text)
    if match is None or match.start() == 0:
        return text

    head = text[:match.start()]
    if not re.search(r'[A-Za-z]', head):
        return text
    return text[match.start():].lstrip()


@dataclass
class AskResult:
    """一次问答的结果。"""

    answer: str = ''
    # 引用的资料
    references: list[dict[str, str]] = field(default_factory=list)
    # 检索用的 query（ima 自己改写的）
    search_queries: list[str] = field(default_factory=list)


async def ask(
    session: ImaWebSession,
    session_id: str,
    question: str,
    knowledge_ids: list[str],
) -> AskResult:
    """
    向 ima 提问，自动读完 SSE 流并拼出答案。

    ## SSE 事件（实测）

        QA_START            开始
        SESSION_START       会话建立
        STRUCTURED_BLOCK    内容块，`blockMessage` 里的 `text_message.Text` 是答案片段
                            `fileList` 里的 `description` 是检索用的 query
        HEARTBEAT           心跳
        SUGGEST_QUESTION    推荐追问
        COMPLETED / CLOSE   结束

    ## 注意

    `data:` 行有时是对象、有时是数组，两种都要处理（踩过）。
    """
    body = {
        'session_id': session_id,
        'robot_type': ROBOT_TYPE,
        'question': question,
        'question_type': 2,
        'client_id': str(uuid.uuid4()),
        'command_info': {
            'type': 14,
            'knowledge_qa_info': {'knowledge_ids': knowledge_ids},
        },
        'model_info': {
            'model_id': 'official_3',
            'model_type': 3,
            'enable_enhancement': True,
        },
        'history_info': {},
        'device_info': {
            'uskey': '',
            'uskey_bus_infos_input': f'{session.qimei36 or session.guid}_0',
        },
        'client_tools': [],
    }

    result = AskResult()
    texts: list[str] = []

    async with httpx.AsyncClient(timeout=180.0) as client:
        async with client.stream(
            'POST',
            f'{IMA_BASE}/cgi-bin/assistant/qa',
            headers=_headers(session, sse=True),
            content=json.dumps(body, ensure_ascii=False).encode('utf-8'),
        ) as response:
            if response.status_code != 200:
                raise ImaWebError(f'提问失败（HTTP {response.status_code}）')

            async for raw in response.aiter_lines():
                line = raw.strip()
                if line == '' or not line.startswith('data: '):
                    continue
                try:
                    payload = json.loads(line[6:])
                except ValueError:
                    continue

                items = payload if isinstance(payload, list) else [payload]
                for item in items:
                    if not isinstance(item, dict):
                        continue
                    block_type = item.get('Type')
                    data = item.get('Data') or {}
                    if block_type == 'blockMessage':
                        text = (data.get('text_message') or {}).get('Text') or ''
                        if text:
                            texts.append(text)
                    elif block_type == 'fileList':
                        desc = (data.get('file_list') or {}).get('description') or ''
                        if desc:
                            result.search_queries.append(desc)
                    elif block_type == 'referenceIndexes':
                        _collect_references(data, result.references)

    result.answer = ''.join(texts).strip()
    return result


def _collect_references(data: dict[str, Any], target: list[dict[str, str]]) -> None:
    """
    收集引用信息。

    ## ima 的引用结构（实测）

        STRUCTURED_BLOCK → referenceIndexes
        {"reference_indexes": {"indexes": {
            "1": {"type": 2,
                  "title": "石工程院发〔2026〕109号 …管理办法.docx",
                  "content": "（四）借阅册数含已借出但未归还的全部图书…",
                  "source": "WORD",
                  "kb_name": "石工程教师知识库",
                  "logo_url": "https://img.ima.qq.com/…png",
                  "media_id": "word_cls1_…"},
            "2": {…}
        }}}

    答案正文里的 `[1](@index-ref?id=1)` 里的 **`id` 就是这里的 key**。
    所以前端可以把 `[N](@index-ref?id=N)` 渲染成一个上标，
    hover 时用 `indexes[N]` 的内容显示卡片。

    ## 同一个 key 可能来多次

    ima 会随答案流式推进**重复发** referenceIndexes（内容逐渐完整）。
    这里按 key 覆盖，后面的覆盖前面的。
    """
    indexes = (data.get('reference_indexes') or {}).get('indexes') or {}
    if not isinstance(indexes, dict):
        return

    by_key = {item['index']: item for item in target}
    for key, raw in indexes.items():
        if not isinstance(raw, dict):
            continue
        entry = {
            'index': str(key),
            'title': str(raw.get('title') or ''),
            'content': str(raw.get('content') or ''),
            'source': str(raw.get('source') or ''),
            'knowledgeBase': str(raw.get('kb_name') or ''),
            'logoUrl': str(raw.get('logo_url') or ''),
        }
        by_key[str(key)] = entry

    target.clear()
    for key in sorted(by_key, key=lambda value: (len(value), value)):
        target.append(by_key[key])


def parse_cookie_string(raw: str) -> ImaWebSession:
    """
    从浏览器复制的 `x-ima-cookie` 字符串里解析出登录态。

    给"手动粘贴 cookie"这条兜底路径用（开发调试 / 扫码失败时）。
    """
    parts: dict[str, str] = {}
    for segment in raw.split(';'):
        segment = segment.strip()
        if '=' not in segment:
            continue
        key, _, value = segment.partition('=')
        parts[key.strip()] = value.strip()

    now = time.time()
    return ImaWebSession(
        user_id=parts.get('IMA-UID', ''),
        token=parts.get('IMA-TOKEN', ''),
        refresh_token=parts.get('IMA-REFRESH-TOKEN', ''),
        guid=parts.get('IMA-GUID', ''),
        qimei36=parts.get('IMA-Q36', ''),
        token_expire_at=now + 3600,          # 保守估计 1 小时（不知道真实剩余）
        refresh_expire_at=now + 30 * 86400,
        raw_cookie=raw.strip(),              # 原样保留，避免 IMA-IUA 被切断
    )
