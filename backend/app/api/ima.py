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
from pydantic import BaseModel, Field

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
    # 取文件的下载地址（拿到后由 `_fetch_document_text` 下载并抽文字）
    'openapi/wiki/v1/get_media_info',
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


# ---------------------------------------------------------------------------
# 校内问答：搜索 + 抽片段
# ---------------------------------------------------------------------------

# 一次最多返回几份文档。多了下载会很慢，老师也看不过来。
MAX_DOCS = 5

# 每份文档最多抽多少字。原文可能几万字，只取最相关的部分。
MAX_CHARS_PER_DOC = 1500


class AskIn(BaseModel):
    """一次搜索请求。"""

    knowledgeBaseId: str = Field(..., min_length=1)
    question: str = Field(..., min_length=1)


def _ima_headers(client_id: str, api_key: str) -> dict[str, str]:
    return {
        'ima-openapi-clientid': client_id,
        'ima-openapi-apikey': api_key,
        'ima-openapi-ctx': 'dsh=shzgczyjsxy-tool',
        'content-type': 'application/json',
    }


def _extract_text(data: bytes, title: str) -> str:
    """
    从下载到的文件里抽纯文字。

    目前支持 docx（学校文件几乎都是 Word）。其它格式返回空串，
    由调用方给出「这个格式抽不出文字」的说明。
    """
    from io import BytesIO

    lowered = title.lower()
    if lowered.endswith('.docx') or lowered.endswith('.doc'):
        try:
            from docx import Document
            doc = Document(BytesIO(data))
            parts = [p.text for p in doc.paragraphs if p.text.strip()]
            # 表格里的内容也要（办法类文件常把条款放表格里）
            for table in doc.tables:
                for row in table.rows:
                    for cell in row.cells:
                        if cell.text.strip():
                            parts.append(cell.text.strip())
            return '\n'.join(parts)
        except Exception:  # noqa: BLE001
            return ''
    if lowered.endswith('.pdf'):
        try:
            from io import BytesIO as _B
            from pypdf import PdfReader
            reader = PdfReader(_B(data))
            return '\n'.join(page.extract_text() or '' for page in reader.pages)
        except Exception:  # noqa: BLE001
            return ''
    if lowered.endswith('.txt') or lowered.endswith('.md'):
        try:
            return data.decode('utf-8', errors='replace')
        except Exception:  # noqa: BLE001
            return ''
    return ''


def _snippet(text: str, question: str, limit: int = MAX_CHARS_PER_DOC) -> tuple[str, bool]:
    """
    从正文里截出最相关的一段。

    ## 怎么找"最相关"

    用和搜索同一套**拆词**逻辑（`_split_terms`）—— 整句在正文里往往
    一个字都匹配不上（「图书馆借阅期限」在正文里是「借阅…期限，
    教职工可借 30 册」这种断续写法），拆成「图书馆」「借阅」「期限」
    才能定位。

    取命中密度最高的位置往前 200 字、往后 `limit` 字。
    一个都没命中就取开头 —— 至少让老师看到这是个什么文件。

    @return (片段, 是否命中关键词)
    """
    if text == '':
        return '', False

    terms = _split_terms(question)
    if not terms:
        return text[:limit], False

    best_at = -1
    best_hits = 0
    for term in terms:
        start = 0
        while True:
            idx = text.find(term, start)
            if idx < 0:
                break
            window = text[max(0, idx - 200): idx + limit]
            hits = sum(window.count(t) for t in terms)
            if hits > best_hits:
                best_hits = hits
                best_at = idx
            start = idx + len(term)

    if best_at < 0:
        return text[:limit], False
    begin = max(0, best_at - 200)
    return text[begin:begin + limit], True


def _split_terms(question: str) -> list[str]:
    """
    把一句自然语言问题拆成几个搜索关键词。

    ## 为什么要拆

    ima 的 `search_knowledge` 对**长短语匹配很差**（见 `/ask` 里的说明）。
    老师问「图书馆借阅期限是多长」，整句搜是 0 条，拆成
    「图书馆」「借阅」「期限」就有命中。

    ## 拆法（顺序很重要）

    1. **先剥掉疑问词**：「什么时候」「怎么办」「是什么」这类没有检索
       价值的词，留着只会让匹配更差
    2. 按非汉字/字母/数字切开
    3. **从词首**取 4/3/2 字前缀 —— 「图书馆借阅期限」→「图书馆借阅」
       「图书馆」「图书」
    4. 丢掉单字

    ## 为什么不能用滑窗

    之前从每个位置滑 4 字窗口，「图书馆什么时候开门」被切成
    「图书馆什」「书馆什么」「馆什么时」—— **把「图书馆」这个核心词
    切碎了**，7 个词一个都搜不到（踩过，用户截图反馈）。

    @return 去重后的候选词，长的在前
    """
    import re

    # ① 剥疑问 / 语气词（长的先剥，避免「什么时候」被「什么」抢先）
    STOP = (
        '请问', '我想知道', '想知道', '想了解', '了解一下', '查一下', '查询',
        '是什么', '是多少', '有什么', '有哪些', '为什么', '怎么办', '怎么样',
        '什么时候', '怎么', '怎样', '如何', '哪些', '哪个', '多少', '多久',
        '多长', '什么', '是否', '可以', '能不能', '有没有', '需要',
        '的规定', '规定',
        # 「是/有/要 + 疑问词」的连写形式，不剥的话会把前面切碎
        '是多长', '是多少', '是什么', '是多久', '要多久', '要几天',
        '是多', '是有多少',
    )
    cleaned = question
    for word in sorted(STOP, key=len, reverse=True):
        cleaned = cleaned.replace(word, ' ')

    raw = [w for w in re.split(r'[^\u4e00-\u9fa5A-Za-z0-9]+', cleaned) if len(w) >= 2]

    out: list[str] = []
    for word in raw:
        out.append(word)
        # 中文词：**从词首**取 4/3/2 字前缀
        if re.fullmatch(r'[\u4e00-\u9fa5]+', word) is not None:
            for size in (4, 3, 2):
                if len(word) > size:
                    out.append(word[:size])

    # 去重、按长度降序（长词更精准）
    seen: set[str] = set()
    unique: list[str] = []
    for term in out:
        if term in seen:
            continue
        seen.add(term)
        unique.append(term)
    unique.sort(key=len, reverse=True)
    return unique[:8]


@router.post('/ask')
async def ask(
    payload: AskIn,
    client_id: str = Header(default='', alias='X-Ima-Client-Id'),
    api_key: str = Header(default='', alias='X-Ima-Api-Key'),
) -> dict:
    """
    在校内知识库里搜老师的问题，返回命中的文档 + 原文片段。

    ## 为什么是「搜索」不是「AI 回答」

    用户确认：**先不做 AI 总结**。老师提问 → 列出最相关的几份文件
    → 每份附一段正文片段（已定位到关键词附近），老师自己看。

    好处：不用配任何大模型 Key，也不产生费用，马上能用。

    ## 流程

        ① search_knowledge 搜关键词 → 命中的文件列表
        ② 取前 MAX_DOCS 份，逐份 get_media_info 拿下载地址
        ③ 下载 → 抽文字 → 截出最相关的一段
        ④ 返回 [文件名, 片段, 是否命中关键词, 下载链接]

    第 ③ 步任一环节失败（格式不支持、下载超时）都不影响别的文档 ——
    那一条只带文件名回去，前端会提示"预览不了，点开看原文"。
    """
    if client_id.strip() == '' or api_key.strip() == '':
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail='缺少 ima 凭证：请先填写 Client ID 和 API Key。',
        )

    headers = _ima_headers(client_id.strip(), api_key.strip())
    question = payload.question.strip()

    async with httpx.AsyncClient(timeout=60.0) as client:
        # ---- ① 搜索（**多次**：整句 + 拆出来的关键词）----
        #
        # ⚠️ ima 的 `search_knowledge` 对**长短语匹配很差**。实测：
        #     「图书馆借阅」      → 1 份 ✅
        #     「图书馆借阅期限」   → 0 份 ❌
        #     「新媒体」          → 1 份 ✅
        #     「新媒体平台发布审核」→ 0 份 ❌
        # 它更像按「整串词去匹配文件名」，所以老师用自然语言提问会一条都搜不到。
        #
        # 对策：把问题拆成若干关键词，**每个词单独搜一次**，结果按 media_id 去重合并。
        # 整句先搜（命中的排前面），再补拆词的结果。
        queries: list[str] = [question]
        for term in _split_terms(question):
            if term != question and term not in queries:
                queries.append(term)

        seen: set[str] = set()
        items: list[dict[str, Any]] = []
        for query in queries:
            if len(items) >= MAX_DOCS:
                break
            try:
                search = await client.post(
                    f'{IMA_BASE}/openapi/wiki/v1/search_knowledge',
                    headers=headers,
                    json={
                        'query': query,
                        'knowledge_base_id': payload.knowledgeBaseId,
                        'cursor': '',
                    },
                )
                search.raise_for_status()
                search_data = search.json()
            except httpx.HTTPError as exc:
                raise HTTPException(
                    status_code=status.HTTP_502_BAD_GATEWAY,
                    detail=f'搜索失败：{exc}',
                ) from exc

            code = search_data.get('code')
            if code not in (None, 0):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"腾讯 ima 报错（{code}）：{search_data.get('msg', '')}",
                )

            for item in (search_data.get('data') or {}).get('info_list') or []:
                media_id = str(item.get('media_id') or '')
                if media_id == '' or media_id in seen:
                    continue
                seen.add(media_id)
                items.append(item)
                if len(items) >= MAX_DOCS:
                    break

        items = items[:MAX_DOCS]

        # ---- ②③ 逐份下载 + 抽片段 ----
        results: list[dict[str, Any]] = []
        for item in items:
            media_id = str(item.get('media_id') or '')
            title = str(item.get('title') or '')
            entry: dict[str, Any] = {
                'mediaId': media_id,
                'title': title,
                'snippet': '',
                'matched': False,
                'downloadUrl': '',
                'note': '',
            }
            if media_id == '':
                results.append(entry)
                continue

            try:
                info_response = await client.post(
                    f'{IMA_BASE}/openapi/wiki/v1/get_media_info',
                    headers=headers,
                    json={'media_id': media_id},
                )
                info_response.raise_for_status()
                info = info_response.json().get('data') or {}
                url = str((info.get('url_info') or {}).get('url') or '')
                entry['downloadUrl'] = url
                if url == '':
                    entry['note'] = '没有下载地址'
                    results.append(entry)
                    continue

                file_response = await client.get(url)
                file_response.raise_for_status()
                text = _extract_text(file_response.content, title)
                if text == '':
                    entry['note'] = '这个格式暂时抽不出文字，点开看原文'
                else:
                    snippet, matched = _snippet(text, question)
                    entry['snippet'] = snippet
                    entry['matched'] = matched
                    if not matched:
                        entry['note'] = '没匹配到关键词，下面是文件开头'
            except httpx.HTTPError as exc:
                entry['note'] = f'读取失败：{type(exc).__name__}'
            results.append(entry)

    return {
        'ok': True,
        'question': question,
        'total': len(results),
        'documents': results,
    }
