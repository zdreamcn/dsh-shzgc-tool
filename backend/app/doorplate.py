"""
宿舍门牌：把一间宿舍的学生填进学校模板，合成一个 Word 文档。

## 模板

学校给了两份，占用符完全相同，只差表格列数：

    templates/doorplate/学生宿舍门牌（6人）.docx   2 行 × 6 列 = 6 个人
    templates/doorplate/学生宿舍门牌（8人）.docx   2 行 × 8 列 = 8 个人

**按人数自动选**：≤6 人用 6 人版，>6 人用 8 人版（用户确认）。
超过 8 人就用 8 人版分多页（第 1-8 个一页，第 9-10 个又一页）。

## 占位符

    标题行：{@几号楼@} {@宿舍号@} {@班级名称1..3@} @对应班级N的宿舍人数@
    辅导员行：{@辅导员姓名1..3@} {@辅导员N电话@}
    学生格：{@学生姓名@} {@班级职务@} {@学生电话@}

## 和在校证明一样：**只替换文字，不动格式**

用 python-docx 改 run 的文字，字体、字号、表格列宽、页面设置全部保持原样。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

TEMPLATE_DIR = Path(__file__).resolve().parent.parent / 'templates' / 'doorplate'

TEMPLATE_FILES = {
    6: '学生宿舍门牌（6人）.docx',
    8: '学生宿舍门牌（8人）.docx',
}


@dataclass
class DoorplateStudent:
    """门牌上一个格子的内容。"""

    name: str
    duty: str        # 班级职务，空着就留空（用户确认）
    phone: str


@dataclass
class DoorplateClass:
    """标题行里的一个班。"""

    className: str
    count: int
    counselor: str
    counselorPhone: str


@dataclass
class DoorplateRoom:
    """一间宿舍。"""

    building: str
    room: str
    students: list[DoorplateStudent] = field(default_factory=list)
    classes: list[DoorplateClass] = field(default_factory=list)


def _pick_template(count: int) -> int:
    """
    按人数选模板：≤6 用 6 人版，>6 用 8 人版。

    用户确认：超过 6 人就换成 8 人模板。
    """
    return 6 if count <= 6 else 8


def _class_font_size(count: int) -> int:
    """
    班级部分的字号（磅），按班级个数缩小。

    | 班数 | 字号 |
    |---|---|
    | 1 个 | 28（模板原样，不缩） |
    | 2 个 | 23 |
    | 3 个 | 18 |
    | 4 个及以上 | 13 |

    用户确认的是"方案 2"：**房号固定 28 磅，只缩班级那部分** ——
    班越多字越小，才能挤在一行里。

    这里是 WPS 字号下拉里看到的「磅」，写进 docx 时再 x2
    （XML 的 `w:sz` 单位是半磅）。
    """
    if count <= 1:
        return 28
    if count == 2:
        return 23
    if count == 3:
        return 18
    return 13


def _build_replacements(room: DoorplateRoom, students: list[DoorplateStudent]) -> dict[str, str]:
    """
    拼出这一页所有占位符的值。

    ## 学生格是「重复的占位符」

    `{@学生姓名@}` 在一页里出现 6 次或 8 次（每个格子一次）。
    不能简单替换「所有出现」—— 每个格子的值不一样。

    解决办法：按出现顺序**逐个消费**。见 `_fill_page`。
    这里只返回非重复的那些（标题行、辅导员行）。
    """
    values: dict[str, str] = {
        '{@几号楼@}': room.building,
        '{@宿舍号@}': room.room,
        # 学生格的占位符先占位，由 _fill_page 逐个填
        '{@学生姓名@}': '',
        '{@班级职务@}': '',
        '{@学生电话@}': '',
    }

    # 班级按人数从多到少排 —— 人多的班靠前更醒目
    classes = sorted(room.classes, key=lambda item: (-item.count, item.className))

    # ---- 班级那一串（用户要求）----
    #
    # · 班级之间**一个空格**
    # · 班级部分的字号按班数缩小（"方案 2"：房号不变，只缩班级）
    #     1 个班      -> 28 磅（模板原样，不缩）
    #     2 个班      -> 23 磅
    #     3 个班      -> 18 磅
    #     4 个及以上  -> 13 磅
    # · 班级多于 3 个时全部拼进同一个串（模板只有 3 个班级位）
    class_text = ' '.join(f'{item.className}（{item.count}）' for item in classes)
    class_size_pt = _class_font_size(len(classes))

    # 模板只有 3 个班级位：第 1 位放**整串**，其余两位清空（连带括号）。
    #
    # 为什么整串放第 1 位而不是逐位填：字号要对整段班级文字统一
    #（用户要的是班级部分整体缩小），拆成三份就没法一次设一个字号。
    values['{@班级名称1@}（@对应班级1的宿舍人数@）'] = class_text
    values['{@班级名称1@}'] = class_text
    values['@对应班级1的宿舍人数@'] = ''
    for index in (2, 3):
        # 清空后要把括号一起带走 —— 填成空会留下光秃秃的空括号
        values[f'{{@班级名称{index}@}}（@对应班级{index}的宿舍人数@）'] = ''
        values[f'{{@班级名称{index}@}}'] = ''
        values[f'@对应班级{index}的宿舍人数@'] = ''
        values[f'{{@辅导员姓名{index}@}}'] = ''
        values[f'{{@辅导员{index}电话@}}'] = ''

    # 辅导员：按班级顺序对应（一个班一个辅导员）
    for index in (1, 2, 3):
        item = classes[index - 1] if index <= len(classes) else None
        if item is None:
            continue
        values[f'{{@辅导员姓名{index}@}}'] = item.counselor
        values[f'{{@辅导员{index}电话@}}'] = item.counselorPhone

    # 第 4 个班及以后的辅导员：跟在辅导员 3 后面（空两格）
    extra = classes[3:]
    if extra:
        tail = '    ' + '    '.join(
            f'{item.counselor} ({item.counselorPhone})' for item in extra if item.counselor != ''
        )
        if tail.strip() != '':
            values['{@辅导员3电话@}'] = values['{@辅导员3电话@}'] + tail

    # 班级部分的字号（磅）—— 由 _fill_page 用来给那段文字单独设字号
    values['__class_size__'] = str(class_size_pt)

    return values


def _fill_page(document: Any, replacements: dict[str, str], students: list[DoorplateStudent]) -> None:
    """
    把占位符填进**一份文档**（一页门牌）。

    ## 为什么不用 `document.paragraphs`

    python-docx 的 `document.paragraphs` **只返回"顶层、不被表格包着"的段落**，
    而且实测这份模板的标题行读出来是空的（`body` 里确实有那个 `<w:p>`，
    但 `paragraphs` 给了个空串）。用它会漏掉标题行和辅导员行。

    所以这里统一走 **XML 层**：遍历 `body` 下所有 `<w:p>`（包括表格里的），
    逐个做替换。表格里的学生格按出现顺序消费学生列表。

    ## ⚠️ WPS 的 AlternateContent 会让人以为"模板写了两遍"

    这份模板是 WPS 存的，标题行的 run 里包了一个 `mc:AlternateContent`：

        <mc:Choice>   ...{@几号楼@}-{@宿舍号@}...   ← WPS 自己渲染用
        <mc:Fallback> ...{@几号楼@}-{@宿舍号@}...   ← 兼容 Word 用

    **两份内容一模一样**，渲染时只会显示其中一份。但如果直接用
    `iter(w:t)` 遍历，会把两份都拿到 —— 于是以为模板重复了，
    替换时也替换两份，最后印出来就真的变成两行标题（踩过）。

    所以这里**跳过 `mc:Fallback` 里的内容**，只处理 Choice 那一份。

    ## 学生格

    `{@学生姓名@}` 在一页里出现 N 次（每个格子一次，分三段：
    姓名 / 班级职务 / 电话）。按出现顺序逐个填，用完了就填空白
    （用户确认「保留空表格」）。
    """
    from .certificate import _replace_in_paragraph
    from docx.text.paragraph import Paragraph

    W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
    MC = '{http://schemas.openxmlformats.org/markup-compatibility/2006}'

    def _paragraph_text(paragraph: Any) -> str:
        """
        取段落文字，但**跳过 mc:Fallback** —— 那是 Word 的兼容副本，
        和 Choice 内容相同，算进来就会重复。
        """
        parts: list[str] = []
        for node in paragraph._p.iter(f'{W}t'):
            # 祖先里有 mc:Fallback 就跳过
            ancestor = node.getparent()
            skip = False
            while ancestor is not None:
                if ancestor.tag == f'{MC}Fallback':
                    skip = True
                    break
                ancestor = ancestor.getparent()
            if not skip:
                parts.append(node.text or '')
        return ''.join(parts)

    # 非重复的占位符（标题行、辅导员行）
    #
    # `__class_size__` 不是占位符，是给下面拆 run 设字号用的，先摘出来。
    class_size_pt = int(replacements.get('__class_size__', '0') or '0')
    plain = {
        key: value for key, value in replacements.items()
        if key not in ('{@学生姓名@}', '{@班级职务@}', '{@学生电话@}', '__class_size__')
    }
    # 班级整串（用来判断哪一段要缩字号）
    class_text = replacements.get('{@班级名称1@}', '')

    body = document.element.body
    student_index = 0
    # 当前正在填的学生。
    #
    # 姓名 / 班级职务 / 电话 是**三个独立段落**（模板里同一格里换行写的），
    # 所以要跨段落共享同一个学生 —— 只在遇到姓名段落时推进游标。
    current: DoorplateStudent | None = None

    # 按文档顺序遍历所有段落（含表格内的）
    for paragraph_element in body.iter(f'{W}p'):
        paragraph = Paragraph(paragraph_element, document)
        # 用自己写的取法（跳过 mc:Fallback），不能用 paragraph.text ——
        # 那个会把 WPS 的兼容副本也算进来
        text = _paragraph_text(paragraph)

        if text.strip() == '':
            continue

        if '{@学生姓名@}' in text:
            current = (students[student_index] if student_index < len(students)
                       else DoorplateStudent(name='', duty='', phone=''))
            student_index += 1

        if current is not None and any(
            key in text for key in ('{@学生姓名@}', '{@班级职务@}', '{@学生电话@}')
        ):
            _replace_skip_fallback(paragraph, {
                '{@学生姓名@}': current.name,
                '{@班级职务@}': current.duty,
                '{@学生电话@}': current.phone,
            }, W, MC)
            continue

        if any(key in text for key in plain):
            _replace_skip_fallback(paragraph, plain, W, MC)
            # 班级那一串要**单独缩字号**（房号保持模板原样）
            if class_text != '' and class_size_pt > 0:
                _shrink_class_part(paragraph, class_text, class_size_pt, W, MC)


def _shrink_class_part(
    paragraph: Any,
    class_text: str,
    size_pt: int,
    W: str,
    MC: str,
) -> None:
    """
    把标题行里**班级那一段**单独设成 `size_pt` 磅，房号保持原字号。

    用户要的是"方案 2"：

        4号公寓-329室    <- 28 磅（模板原样）
        大数据高25-1班（6） 电商高23班（1）   <- 按班数缩小

    ## 怎么做到"一段字一个字号"

    Word 里字号是**按 run（一段连续文字）**设的。整行现在是一个 run，
    要拆成两个：房号那段保持原字号，班级那段再插一个新 run 并改它的 `w:sz`。

    ## ⚠️ 新 run 必须插到**文本框内部**

    标题是个文本框，真正的段落藏在这里：

        <w:r>
          <mc:AlternateContent>
            <mc:Choice>
              <w:drawing>...<wps:txbx><w:txbxContent>
                <w:p>  <- 文字真正所在的段落
                  <w:r><w:t>4号公寓-329室  大数据高25-1班（6）</w:t></w:r>
                </w:p>
              </w:txbxContent>...</wps:txbx>
            </mc:Choice>
            <mc:Fallback>
              <w:pict>...<v:textbox><w:txbxContent>
                <w:p>  <- 兼容副本里的段落
                  ...

    如果按 `paragraph._p`（顶层段落）去 `addnext`，新 run 会插到文本框
    **外面** —— 渲染出来文字跑到了页面角落还重叠（踩过）。

    所以：找到每个 `<w:t>` 所属的**最近的 `<w:p>`**，在那个段落里插新 run。

    ## 找不到班级文字就啥也不做

    说明这段不是标题行（可能是辅导员行），保持原样。
    """
    from copy import deepcopy

    from lxml import etree

    target_sz = size_pt * 2   # XML 的 w:sz 是半磅

    # 先收集：每个分支里的节点组 + 它所属的内层 run + head/tail
    #
    # ⚠️ 只遍历**外层 run**（直接子节点），不能用 `iter(w:r)` ——
    # 那会把文本框内部的内层 run 也遍历到，同一段文字被处理两次，
    # 结果班级那部分印了两遍（踩过）。
    #
    # 这个函数在 `_replace_skip_fallback` **之后**调用，文字已被替换过，
    # 所以 head/tail 要在这一刻算好（边改边算会导致 `index` 越界）。
    targets: list[tuple[Any, list[Any], str, str]] = []
    for run in paragraph._p.findall(f'{W}r'):
        for nodes in _branch_groups(run, W):
            full = ''.join(node.text or '' for node in nodes)
            if class_text == '' or class_text not in full:
                continue
            index = full.index(class_text)
            targets.append((run, nodes, full[:index], full[index:]))

    for run, nodes, head, tail in targets:
        # 原节点写 head（房号 + 后面的空格），其余清空
        nodes[0].text = head
        nodes[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
        for node in nodes[1:]:
            node.text = ''

        # 内层 run（真正装着 `<w:t>` 的那个）。
        #
        # 外层 `run` 包着整个 `mc:AlternateContent`（甚至整个文本框），
        # 复制它等于复制一个文本框 —— 会渲染出两份门牌。
        inner_run = nodes[0].getparent()
        while inner_run is not None and inner_run.tag != f'{W}r':
            inner_run = inner_run.getparent()
        if inner_run is None:
            continue   # 找不到内层 run 就不拆，保持原样

        # 造一个新 run 装班级部分：复制**内层** run 的格式，再只把字号改小
        new_run = deepcopy(inner_run)
        for child in list(new_run):
            if not child.tag.endswith('}rPr'):
                new_run.remove(child)

        rpr = new_run.find(f'{W}rPr')
        if rpr is None:
            rpr = etree.SubElement(new_run, f'{W}rPr')
            new_run.insert(0, rpr)

        # 改字号。
        #
        # ⚠️ `w:rPr` 里的元素**有固定顺序**（OOXML schema）：
        #     rFonts, b, i, color, ..., sz, szCs, ..., lang
        # 之前"删掉旧的再 append"把 sz 排到了 lang 后面，
        # Word/WPS 会忽略顺序不对的元素 —— 看着改成功了，实际没生效（踩过）。
        # 所以：已有就直接改值，没有才按位置插到 lang 前面。
        for tag in ('sz', 'szCs'):
            old = rpr.find(f'{W}{tag}')
            if old is not None:
                old.set(f'{W}val', str(target_sz))
                continue
            el = etree.SubElement(rpr, f'{W}{tag}')
            el.set(f'{W}val', str(target_sz))
            lang = rpr.find(f'{W}lang')
            if lang is not None:
                lang.addprevious(el)

        # 新的 <w:t>
        t = etree.SubElement(new_run, f'{W}t')
        t.text = tail
        t.set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')

        # 插到**文本框内部**，紧跟原来的内层 run
        inner_run.addnext(new_run)


def _replace_skip_fallback(paragraph: Any, values: dict[str, str], W: str, MC: str) -> None:
    """
    在一个段落里替换占位符。

    ## 文本框（WPS 的 AlternateContent）

    这份门牌模板的标题行是一个**文本框**：

        r
          AlternateContent
            Choice   -> drawing/anchor/graphic   （WPS 自己渲染）
            Fallback -> pict/textbox             （兼容 Word）

    **两份文字是同一份内容的两种表示**，Word 显示时只用其中一份。
    所以这里**两份都替换成同一个值** —— 不管渲染器选哪个都正确。
    （只填一份是错的：Word 用 Fallback 渲染，看到的就是没替换的占位符。）

    注意：不能只改 `paragraph.text` 或 `paragraph.runs` ——
    文本框里的文字不在普通的 `<w:t>` 层级下，用那些 API 读出来是空的。

    ## 为什么按 run 合并再替换

    实测模板把标题拆成了很多个 `<w:t>`：

        t[0] '{@班级名称1@}'
        t[1] '（'
        t[2] '@对应班级1的宿舍人数@'
        t[3] '）'

    占位符和它旁边的括号**不在同一个 `<w:t>` 里**。要「空班级连括号一起去掉」，
    就得把同一个 run 下所有 `<w:t>` 拼成一整串再替换，替换完写回第一个节点、
    其余清空 —— 字体格式跟着第一个节点走（它们本来就是同一段格式）。

    字体字号不受影响 —— 只改 `<w:t>.text`。
    """
    import re

    for run in paragraph._p.iter(f'{W}r'):
        # **按分支分组**：AlternateContent 的 Choice / Fallback 各算一组。
        # 直接 iter(w:t) 会把两份文字拼到一起，替换后两份合并成一个节点，
        # 渲染时标题就变成两行（踩过）。
        for nodes in _branch_groups(run, W):
            if not nodes:
                continue
            original = ''.join(node.text or '' for node in nodes)
            if '{' not in original and '@' not in original:
                continue

            replaced = original
            for key, value in values.items():
                if key in replaced:
                    replaced = replaced.replace(key, value)
            if replaced == original:
                continue

            nodes[0].text = replaced
            nodes[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            for node in nodes[1:]:
                node.text = ''

    # 收拾残留的空括号：
    # `{@班级名称2@}（@对应班级2的宿舍人数@）` 填成空之后会留下 `（）`，
    # 用户要求「整个括号去掉」。上面的整段替换能覆盖大部分情况，
    # 但字体不同时模板会把括号拆到别的 run 里，这里再兜一道。
    _collapse_empty_brackets(paragraph, W)


def _branch_groups(run: Any, W: str) -> list[list[Any]]:
    """
    把一个 `<w:r>` 下的 `<w:t>` 分组，**同时按「分支」和「段落」切**。

    ## 为什么要按分支切

    门牌标题是个文本框，WPS 存成了：

        <w:r>
          <mc:AlternateContent>
            <mc:Choice>   ...<w:t>...</w:t>...   （WPS 渲染用）
            <mc:Fallback> ...<w:t>...</w:t>...   （Word 渲染用）
          </mc:AlternateContent>
        </w:r>

    **两份文字内容相同**，只是两种表示。如果直接 `run.iter(w:t)`，
    会把两份拼成一串 —— 替换/清理后合并进第一个节点，渲染时就变成两行。

    ## 为什么还要按段落切

    文本框里其实有**两个段落**：

        <w:p>4号公寓-329室  大数据高25-1班（6）</w:p>
        <w:p>辅导员:古丽尼尕尔·阿迪力江 (138...)</w:p>

    模板靠这个分段实现换行（没有 `<w:br>`）。
    如果一个组跨了段落，替换时会把两段合并进第一段的第一个节点 ——
    结果班级和辅导员挤在同一行（踩过）。

    所以分组规则：**同一个 `<w:p>` 里的 `<w:t>` 才算一组**。

    @return 每组是一串 `<w:t>` 节点
    """
    def _split_by_paragraph(nodes: list[Any]) -> list[list[Any]]:
        """把一串 `<w:t>` 按所属 `<w:p>` 切开，保持顺序。"""
        result: list[list[Any]] = []
        current: list[Any] = []
        current_para: Any = None
        for node in nodes:
            para = node.getparent()
            while para is not None and para.tag != f'{W}p':
                para = para.getparent()
            if current and para is not current_para:
                result.append(current)
                current = []
            current.append(node)
            current_para = para
        if current:
            result.append(current)
        return result

    groups: list[list[Any]] = []
    loose: list[Any] = []       # 不在 AlternateContent 里的节点

    for child in run:
        if child.tag.split('}')[-1] == 'AlternateContent':
            # 先把攒着的松散节点收一组
            if loose:
                groups.extend(_split_by_paragraph(loose))
                loose = []
            for branch in child:
                nodes = list(branch.iter(f'{W}t'))
                if nodes:
                    # **关键**：分支里的节点还要按段落再切一次
                    groups.extend(_split_by_paragraph(nodes))
        elif child.tag == f'{W}t':
            loose.append(child)
        else:
            found = list(child.iter(f'{W}t'))
            if found:
                loose.extend(found)

    if loose:
        groups.append(loose)
    return groups


def _collapse_empty_brackets(paragraph: Any, W: str) -> None:
    """
    把段落里孤零零的空括号（`（）` 或 `( )`）去掉。

    ## 只在"没有任何内容"时才删

    只删**完全空**的括号对。`（6）` 这种有内容的绝不动 ——
    所以先把整组的文字拼起来判断，再决定改哪个 `<w:t>`。

    ## ⚠️ 必须分 Choice / Fallback 处理

    标题行是文本框，两份文字各存一份。拼在一起会变成两行（踩过）。
    分组逻辑见 `_branch_groups`。
    """
    import re

    for run in paragraph._p.iter(f'{W}r'):
        for nodes in _branch_groups(run, W):
            if not nodes:
                continue
            full = ''.join(node.text or '' for node in nodes)
            if '（' not in full and '(' not in full:
                continue
            cleaned = re.sub(r'[（(]\s*[）)]', '', full)
            if cleaned == full:
                continue
            nodes[0].text = cleaned
            nodes[0].set('{http://www.w3.org/XML/1998/namespace}space', 'preserve')
            for node in nodes[1:]:
                node.text = ''


def build_doorplates(rooms: list[DoorplateRoom]) -> bytes:
    """
    生成宿舍门牌 Word：**每间宿舍一页**，全部合成一个文档。

    @param rooms 已经按「宿舍楼 → 房间号」排好序（调用方负责排序）
    @return docx 的二进制内容
    """
    import io

    from copy import deepcopy

    from docx import Document
    from docx.enum.text import WD_BREAK

    if not rooms:
        raise ValueError('没有可生成的宿舍')

    base: Any = None

    for room in rooms:
        students = list(room.students)
        capacity = _pick_template(len(students))

        # 超员：分多页（第 1-8 个一页，第 9+ 个再一页）
        chunks = [students[i:i + capacity] for i in range(0, len(students), capacity)] or [[]]

        for chunk in chunks:
            path = TEMPLATE_DIR / TEMPLATE_FILES[capacity]
            if not path.exists():
                raise FileNotFoundError(f'模板不存在：{path}')
            page = Document(str(path))
            _fill_page(page, _build_replacements(room, chunk), chunk)

            if base is None:
                base = page
                continue

            # 接在上一页后面：先分页，再把 page 的正文元素搬过来
            base.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
            body = base.element.body
            for child in list(page.element.body):
                if child.tag.endswith('}sectPr'):
                    continue   # 页面设置沿用第一页
                body.insert(len(body) - 1, deepcopy(child))

    if base is None:
        raise ValueError('没有可生成的宿舍')

    buffer = io.BytesIO()
    base.save(buffer)
    return buffer.getvalue()


def rooms_from_students(students: list[Any]) -> list[DoorplateRoom]:
    """
    把学生列表按「宿舍楼 + 房间号」分组，转成 `DoorplateRoom`。

    @param students Student 模型列表（已按权限过滤）
    """
    grouped: dict[tuple[str, str], list[Any]] = {}
    for student in students:
        building = (student.dorm_building or '').strip()
        room = (student.dorm_room or '').strip()
        if building == '' or room == '':
            continue   # 未分配的不印门牌
        grouped.setdefault((building, room), []).append(student)

    result: list[DoorplateRoom] = []
    for (building, room), members in sorted(grouped.items()):
        # 学生按学号排，稳定
        members.sort(key=lambda item: item.student_no)

        # 按班级统计人数 + 取该班的辅导员
        by_class: dict[str, list[Any]] = {}
        for student in members:
            name = (student.class_name or '').strip() or '（未分班）'
            by_class.setdefault(name, []).append(student)

        classes: list[DoorplateClass] = []
        for class_name, class_members in by_class.items():
            counselor = next(
                ((item.counselor or '').strip() for item in class_members
                 if (item.counselor or '').strip() != ''),
                '',
            )
            counselor_phone = ''
            # 辅导员电话不在 student 表上（那是学生的 phone），留空
            classes.append(DoorplateClass(
                className=class_name,
                count=len(class_members),
                counselor=counselor,
                counselorPhone=counselor_phone,
            ))

        result.append(DoorplateRoom(
            building=building,
            room=room,
            students=[
                DoorplateStudent(
                    name=(item.name or '').strip(),
                    duty=(item.class_duty or '').strip(),
                    phone=(item.phone or '').strip(),
                )
                for item in members
            ],
            classes=classes,
        ))

    return result
