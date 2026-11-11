"""
字段值清理：去掉空白和不可见字符。

## 需求

用户反馈：录入的数据里常带空格 ——

    "张 梦想"        →  "张梦翔"     （中间的空格）
    "  张梦翔"       →  "张梦翔"     （首尾）
    "张梦翔  "       →  "张梦翔"     （尾随）

这些空格肉眼很难发现，但会让「张三」和「张 三」变成两个人，
搜索匹配不上、唯一性校验也失效。

## 清理什么

不只普通空格。实际粘贴数据里常见这些「看不见但会捣乱」的字符：

| 字符 | 名字 | 来源 |
|---|---|---|
| `' '` | 半角空格 | 键盘 |
| `'　'` (U+3000) | 全角空格 | 中文输入法、Excel |
| `'\\t'` | 制表符 | 从表格复制 |
| `'\\n'` `'\\r'` | 换行 | 多行粘贴 |
| U+00A0 | 不间断空格 | 网页复制 |
| U+200B~U+200D | 零宽空格/连接符 | 网页复制 |
| U+FEFF | BOM | CSV/Excel 导出 |

## 例外：备注

`note` 字段**完全不动** —— 连首尾空格都不去（用户确认）。

理由：备注是老师写的一段话，可能有换行和缩进格式，
清理会把多行压成一坨，反而毁掉内容。
"""
from __future__ import annotations

import re
from typing import Any

# 「看不见但会捣乱」的空白字符。
#
# `\s` 已经覆盖普通空格、制表符、换行、U+00A0 等；
# U+3000（全角空格）和另外几个零宽字符 \s 不一定包含，单独列出来。
_INVISIBLE = '\u3000\u200b\u200c\u200d\u2060\ufeff'

# 匹配「一个或多个」空白/不可见字符
_STRIP_RE = re.compile(f'[\\s{_INVISIBLE}]+')

# **完全不动**的字段。
#
# 备注是自由文本，可能有换行和缩进 —— 清理会把格式毁掉。
PRESERVE_FIELDS = frozenset({'note'})


def clean_text(value: Any) -> str:
    """
    去掉字符串里**所有**空白和不可见字符。

    @returns 清理后的字符串；非字符串返回原值的字符串形式

    >>> clean_text('张 梦想')
    '张梦翔'
    >>> clean_text('  张梦翔  ')
    '张梦翔'
    >>> clean_text('张\u3000梦翔')
    '张梦翔'
    """
    if value is None:
        return ''
    if not isinstance(value, str):
        value = str(value)
    return _STRIP_RE.sub('', value)


def clean_payload(payload: dict[str, Any], *, preserve: set[str] | None = None) -> dict[str, Any]:
    """
    清理一整份字段字典，返回新字典（不改原对象）。

    @param payload 字段名 → 值
    @param preserve 额外要跳过的字段（和 `PRESERVE_FIELDS` 合并）
    """
    skip = PRESERVE_FIELDS | (preserve or set())
    result: dict[str, Any] = {}
    for key, value in payload.items():
        if key in skip:
            result[key] = value
        elif isinstance(value, str):
            result[key] = clean_text(value)
        else:
            # None / 数字 / 列表等原样保留 —— 由各自的校验负责
            result[key] = value
    return result


def strip_outer(value: Any) -> str:
    """
    只去掉**首尾**空白和不可见字符，中间保留。

    给少数「中间空格有意义」的场景用（目前没有字段用到，
    留着给以后可能需要的地方，比如自由文本的标题）。
    """
    if value is None:
        return ''
    if not isinstance(value, str):
        value = str(value)
    return value.strip(f' \t\r\n{_INVISIBLE}')
