#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fill_lesson_plan.py —— 石河子工程职业技术学院教案模板填充工具

以 skill 内置模板（assets/石河子工程职业技术学院教案模板.docx）为唯一基准，
把生成好的教学内容写入 docx，**不改动任何原有格式**（字号、行高、列宽、
合并单元格、页边距全部保持原样），只做四件事：

1. 填值：占位符 {@\\名称@} / {*\\名称*} 均可识别，跨 run 还原，沿用占位符原有格式。
2. 西文规范：字母、数字、半角符号拆成独立 run，字体设为 **Times New Roman**
   （ascii / hAnsi），中文字体（eastAsia）与**字号**一律保持原值。如需强制西文字号，
   用 `--latin-size 24`（24 半磅 = 小四）。`--no-latin` 关闭。
3. 软换行：值中的 \\n 转为单元格内 <w:br/>，不新增段落、不改行高设置。
4. 缩号：`shrink` 列出的字段（默认 授课班级）在原字号基础上固定下调 2pt（下限 6pt），
   防止多班级顿号拼接后撑破单元格；不改单元格边距、不改行距、不拉宽表格。

另外会统计每次课「教师活动」的合计字数（不含空白），低于下限（默认 1000）时告警；
配合 `--strict` 会以退出码 2 结束，用于把"教师活动写太短"挡在交付前。

用法：
    python fill_lesson_plan.py --list                                  列出模板占位符
    python fill_lesson_plan.py --data lesson.json --check --strict       只校验
    python fill_lesson_plan.py --data lesson.json --out "张三-《Python》-教案.docx" --strict
    python fill_lesson_plan.py --data lesson.json --out x.docx --latin-size 24  西文强制小四
    python fill_lesson_plan.py --data lesson.json --check --min-teacher-chars 0  不查字数

data.json 结构见 references/template-structure.md。
"""

import argparse
import copy
import json
import os
import re
import sys
import zipfile
import xml.etree.ElementTree as ET

MAIN_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
XML_NS = "http://www.w3.org/XML/1998/namespace"
W = "{%s}" % MAIN_NS

PLACEHOLDER_RE = re.compile(r"\{([@*])\\?\s*([^{}@*\\]+?)\s*[@*]\}")
# 可打印 ASCII（不含空格）：字母、数字、半角符号
LATIN_RE = re.compile(r"[!-~]+")

LATIN_FONT = "Times New Roman"
SHRINK_STEP = 4          # 缩号步长：4 半磅 = 2pt
MIN_SZ = 12              # 字号下限：12 半磅 = 6pt
DEFAULT_MIN_TEACHER_CHARS = 1000   # 每次课「教师活动」合计字数下限

RPR_ORDER = [
    "rStyle", "rFonts", "b", "bCs", "i", "iCs", "caps", "smallCaps", "strike",
    "dstrike", "outline", "shadow", "emboss", "imprint", "noProof", "snapToGrid",
    "spacing", "w", "kern", "position", "sz", "szCs", "highlight", "u", "effect",
    "bdr", "shd", "fitText", "vertAlign", "rtl", "cs", "em", "lang",
    "eastAsianLayout", "specVanish", "oMath",
]
PPR_ORDER = [
    "pStyle", "keepNext", "keepLines", "pageBreakBefore", "framePr",
    "widowControl", "numPr", "suppressLineNumbers", "pBdr", "shd", "tabs",
    "suppressAutoHyphens", "kinsoku", "wordWrap", "overflowPunct", "topLinePunct",
    "autoSpaceDE", "autoSpaceDN", "bidi", "adjustRightInd", "snapToGrid", "spacing",
    "ind", "contextualSpacing", "mirrorIndents", "suppressOverlap", "jc",
    "textDirection", "textAlignment", "textboxTightWrap", "outlineLvl", "divId",
    "cnfStyle", "rPr", "sectPr", "pPrChange",
]

DEFAULT_TEMPLATE = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "assets", "石河子工程职业技术学院教案模板.docx",
)


# --------------------------------------------------------------------------
# 基础 XML 工具
# --------------------------------------------------------------------------
def _register_namespaces(xml_bytes):
    """保留原始 XML 的命名空间前缀，避免序列化后出现 ns0: 前缀。"""
    head = xml_bytes[:6000]
    for m in re.finditer(rb'xmlns:([A-Za-z0-9_]+)="([^"]+)"', head):
        try:
            ET.register_namespace(m.group(1).decode("utf-8"), m.group(2).decode("utf-8"))
        except Exception:
            pass
    m = re.search(rb'\sxmlns="([^"]+)"', head)
    if m:
        try:
            ET.register_namespace("", m.group(1).decode("utf-8"))
        except Exception:
            pass


def para_text(p):
    return "".join(t.text or "" for t in p.iter(W + "t"))


def row_text(tr):
    return "".join(t.text or "" for t in tr.iter(W + "t"))


def _set_preserve(t):
    t.set("{%s}space" % XML_NS, "preserve")


def _insert_ordered(parent, child, order=RPR_ORDER):
    """按 OOXML schema 顺序把 child 插入 parent。"""
    name = child.tag.split("}")[-1]
    try:
        want = order.index(name)
    except ValueError:
        parent.append(child)
        return child
    pos = len(parent)
    for i, elem in enumerate(parent):
        n = elem.tag.split("}")[-1]
        if n in order and order.index(n) > want:
            pos = i
            break
    parent.insert(pos, child)
    return child


def _rPr(run):
    rPr = run.find(W + "rPr")
    if rPr is None:
        rPr = ET.Element(W + "rPr")
        run.insert(0, rPr)
    return rPr


def set_run_sz(run, sz):
    rPr = _rPr(run)
    for tag in ("sz", "szCs"):
        el = rPr.find(W + tag)
        if el is None:
            el = ET.Element(W + tag)
            _insert_ordered(rPr, el, RPR_ORDER)
        el.set(W + "val", str(int(sz)))


def get_run_sz(run, default=24):
    el = run.find(W + "rPr/" + W + "sz")
    if el is None:
        return default
    try:
        return int(el.get(W + "val"))
    except (TypeError, ValueError):
        return default


def set_run_font(run, ascii_font=None, sz=None, hAnsi_font=None):
    """设置西文字体（ascii / hAnsi），中文字体 eastAsia 保持原值；sz 为 None 时不改字号。"""
    rPr = _rPr(run)
    rf = rPr.find(W + "rFonts")
    if rf is None:
        rf = ET.Element(W + "rFonts")
        _insert_ordered(rPr, rf, RPR_ORDER)
    if ascii_font:
        rf.set(W + "ascii", ascii_font)
        rf.set(W + "hAnsi", hAnsi_font or ascii_font)
    if sz:
        set_run_sz(run, sz)


def get_run_font(run):
    rf = run.find(W + "rPr/" + W + "rFonts")
    if rf is None:
        return None, None
    return rf.get(W + "ascii"), rf.get(W + "hAnsi")


def set_page_break_before(p):
    """让该段落另起一页（多课次合订时，每次课从新页开始）。"""
    pPr = p.find(W + "pPr")
    if pPr is None:
        pPr = ET.Element(W + "pPr")
        p.insert(0, pPr)
    if pPr.find(W + "pageBreakBefore") is None:
        _insert_ordered(pPr, ET.Element(W + "pageBreakBefore"), PPR_ORDER)


def _new_run_like(src):
    """复制 run 的外观（保留 rPr），清空内容。"""
    r = copy.deepcopy(src)
    for c in list(r):
        if c.tag != W + "rPr":
            r.remove(c)
    return r


# --------------------------------------------------------------------------
# 段落级替换（跨 run 安全）
# --------------------------------------------------------------------------
def split_latin(text):
    """把文本切成 [('cjk'|'lat', 片段), ...]。"""
    out, pos = [], 0
    for m in LATIN_RE.finditer(text):
        if m.start() > pos:
            out.append(("cjk", text[pos:m.start()]))
        out.append(("lat", m.group(0)))
        pos = m.end()
    if pos < len(text):
        out.append(("cjk", text[pos:]))
    return out


def _pieces_of(val, pre="", post=""):
    """值 → 片段序列；('br','') 表示单元格内软换行。pre/post 挂到首尾文本片。"""
    pieces = []
    for i, line in enumerate(val.split("\n")):
        if i:
            pieces.append(("br", ""))
        for kind, seg in split_latin(line):
            if seg:
                pieces.append((kind, seg))
    # 去掉首尾空行产生的 br
    while pieces and pieces[0][0] == "br":
        pieces.pop(0)
    while pieces and pieces[-1][0] == "br":
        pieces.pop()

    if pre:
        k, s = pieces[0]
        pieces[0] = (k, pre + s)
    if post:
        for i in range(len(pieces) - 1, -1, -1):
            if pieces[i][0] != "br":
                pieces[i] = (pieces[i][0], pieces[i][1] + post)
                break
        else:
            pieces.append(("cjk", post))
    return pieces


def emit_value(container, parents, run, t, pre, post, val, latin=True, latin_sz=None):
    """把 val 写入 run/t（保留 pre/post），\\n → <w:br/>，西文段单独成 run 并设 Times New Roman。"""
    pieces = _pieces_of(val, pre, post)
    if not pieces:
        t.text = pre + post
        _set_preserve(t)
        return [run]

    holder = parents.get(run, container)
    idx = list(holder).index(run)
    base_ascii, base_hAnsi = get_run_font(run)

    kind0, seg0 = pieces[0]
    t.text = seg0
    _set_preserve(t)
    if latin and kind0 == "lat":
        set_run_font(run, LATIN_FONT, latin_sz)

    runs = [run]
    for kind, seg in pieces[1:]:
        nr = _new_run_like(run)
        if kind == "br":
            # br 放在本 run 的文本之前，保证 "行1<br/>行2<br/>行3" 的顺序
            nr.append(ET.Element(W + "br"))
        else:
            nt = ET.Element(W + "t")
            nt.text = seg
            _set_preserve(nt)
            nr.append(nt)
            if latin:
                if kind == "lat":
                    set_run_font(nr, LATIN_FONT, latin_sz)
                elif base_ascii:
                    set_run_font(nr, base_ascii, latin_sz, base_hAnsi)
        idx += 1
        holder.insert(idx, nr)
        runs.append(nr)
    return runs


def latinize_paragraph(p, latin_sz=None):
    """全文西文规范：段落内 run 的西文段拆出，字体设为 Times New Roman（字号不变）。"""
    parents = {c: par for par in p.iter() for c in par}
    for run in list(p.iter(W + "r")):
        ts = list(run.iter(W + "t"))
        if len(ts) != 1:
            continue
        t = ts[0]
        text = t.text or ""
        if not text:
            continue
        pieces = split_latin(text)
        if all(k == "cjk" for k, _ in pieces):
            continue
        base_ascii, base_hAnsi = get_run_font(run)
        kind0, seg0 = pieces[0]
        t.text = seg0
        _set_preserve(t)
        if kind0 == "lat":
            set_run_font(run, LATIN_FONT, latin_sz)
        holder = parents.get(run, p)
        idx = list(holder).index(run)
        for kind, seg in pieces[1:]:
            if not seg:
                continue
            nr = _new_run_like(run)
            nt = ET.Element(W + "t")
            nt.text = seg
            _set_preserve(nt)
            nr.append(nt)
            if kind == "lat":
                set_run_font(nr, LATIN_FONT, latin_sz)
            elif base_ascii:
                set_run_font(nr, base_ascii, latin_sz, base_hAnsi)
            idx += 1
            holder.insert(idx, nr)


def shrink_runs(runs, base_sz):
    """缩号：在原字号基础上下调 2pt，不低于 6pt。不改字体、不改边距。"""
    target = max(MIN_SZ, base_sz - SHRINK_STEP)
    for r in runs:
        cur = get_run_sz(r, base_sz)
        set_run_sz(r, max(MIN_SZ, min(cur, target)))


def replace_in_paragraph(p, values, shrink_keys, missing, hits, latin=True, latin_sz=None):
    t_nodes = list(p.iter(W + "t"))
    if not t_nodes:
        return
    full = "".join(t.text or "" for t in t_nodes)
    if "{" not in full:
        return

    owner, spans, pos = [], [], 0
    for i, t in enumerate(t_nodes):
        s = t.text or ""
        spans.append((pos, pos + len(s)))
        owner.extend([i] * len(s))
        pos += len(s)

    matches = list(PLACEHOLDER_RE.finditer(full))
    if not matches:
        return

    parents = {c: par for par in p.iter() for c in par}

    for m in reversed(matches):
        key = m.group(2).strip()
        if key not in values:
            missing.add(key)
            continue
        raw_val = values[key]
        val = "" if raw_val is None else str(raw_val)
        s, e = m.start(), m.end()
        touched = sorted(set(owner[s:e]))
        first = touched[0]

        first_t = t_nodes[first]
        ns_first, ne_first = spans[first]
        raw = first_t.text or ""
        pre = raw[: max(0, s - ns_first)]
        post = raw[max(0, min(e, ne_first) - ns_first):]

        base_run = parents.get(first_t)
        base_sz = get_run_sz(base_run) if base_run is not None else 24
        container = parents.get(base_run, p) if base_run is not None else p

        # 其余被占位符跨越的 t 节点：只保留占位符之外的文本
        for i in touched:
            if i == first:
                continue
            t = t_nodes[i]
            ns, ne = spans[i]
            r = t.text or ""
            t.text = r[: max(0, s - ns)] + r[max(0, min(e, ne) - ns):]
            _set_preserve(t)

        if base_run is None:
            first_t.text = pre + val + post
            _set_preserve(first_t)
            runs = []
        else:
            runs = emit_value(container, parents, base_run, first_t, pre, post,
                              val, latin=latin, latin_sz=latin_sz)

        hits[key] = hits.get(key, 0) + 1

        if key in shrink_keys and runs:
            shrink_runs(runs, base_sz)


# --------------------------------------------------------------------------
# 表格与单元
# --------------------------------------------------------------------------
STEP_KEYS = ("教学环节", "教师活动", "学生活动", "预期效果", "计划时间")


def is_lesson_table(tbl):
    txt = "".join(t.text or "" for t in tbl.iter(W + "t"))
    return "授课信息" in txt or "课后反思" in txt


def is_step_paragraph(p):
    txt = para_text(p)
    for m in PLACEHOLDER_RE.finditer(txt):
        if m.group(2).strip() in STEP_KEYS:
            return True
    return False


def _find_step_row(tbl):
    rows = tbl.findall(W + "tr")
    for i, tr in enumerate(rows):
        txt = row_text(tr)
        if "教学环节" in txt and PLACEHOLDER_RE.search(txt):
            return i
    return None


def layout_step_rows(tbl, steps):
    """按 steps 数量调整“教学过程”数据行：删掉空白行，改为复制含占位符的模板行。"""
    rows = tbl.findall(W + "tr")
    idx = _find_step_row(tbl)
    if idx is None:
        return None
    tpl = rows[idx]

    pool = []
    for j in range(idx + 1, len(rows)):
        if row_text(rows[j]).strip() == "":
            pool.append(rows[j])
        else:
            break
    for tr in reversed(pool):
        tbl.remove(tr)

    base = list(tbl).index(tpl)
    need = max(0, len(steps) - 1)
    for k in range(need):
        tbl.insert(base + 1 + k, copy.deepcopy(tpl))

    return tbl.findall(W + "tr")[idx: idx + len(steps)]


def layout_unit(body, n_units, page_break=True):
    """把“课题标题段 + 教案表格”这一单元复制成 n_units 份（多课次合订）。"""
    if n_units <= 1:
        return
    children = list(body)
    ti = None
    for i, c in enumerate(children):
        if c.tag == W + "tbl" and is_lesson_table(c):
            ti = i
            break
    if ti is None:
        raise RuntimeError("模板中未找到教案表格")
    pi = ti - 1
    while pi >= 0 and children[pi].tag != W + "p":
        pi -= 1
    title, tbl = children[pi], children[ti]

    sect = body.find(W + "sectPr")
    cur = list(body)
    pos = cur.index(sect) if sect is not None else len(cur)
    for _ in range(n_units - 1):
        new_title = copy.deepcopy(title)
        if page_break:
            set_page_break_before(new_title)
        body.insert(pos, new_title)
        body.insert(pos + 1, copy.deepcopy(tbl))
        pos += 2


def collect_units(body):
    """返回 [(课题标题段落, 教案表格), ...]"""
    units, last_p = [], None
    for c in body:
        if c.tag == W + "p":
            last_p = c
        elif c.tag == W + "tbl" and is_lesson_table(c):
            units.append((last_p, c))
    return units


# --------------------------------------------------------------------------
# 主流程
# --------------------------------------------------------------------------
def build(template_path, data, out_path=None, strict=False, page_break=True):
    common = data.get("common", {}) or {}
    lessons = data.get("lessons") or []
    if not lessons:
        raise RuntimeError("data.json 缺少 lessons 数组")

    shrink_keys = set(data.get("shrink") or ["授课班级"])
    latin = data.get("latin", True)
    latin_sz = data.get("latin_size")
    latin_sz = None if latin_sz is None else int(latin_sz)

    zin = zipfile.ZipFile(template_path)
    xml = zin.read("word/document.xml")
    _register_namespaces(xml)
    root = ET.fromstring(xml)
    body = root.find(W + "body")

    missing, hits = set(), {}

    # 1) 公共信息：封面 + 所有单元（跳过教学过程数据行）
    for p in body.iter(W + "p"):
        if is_step_paragraph(p):
            continue
        replace_in_paragraph(p, common, shrink_keys, set(), hits, latin, latin_sz)

    # 2) 多课次：复制教案单元
    layout_unit(body, len(lessons), page_break)

    units = collect_units(body)
    if len(units) < len(lessons):
        raise RuntimeError("教案单元数量不足：%d < %d" % (len(units), len(lessons)))

    # 3) 逐课次填充
    for (title_p, tbl), lesson in zip(units, lessons):
        values = dict(common)
        for k, v in lesson.items():
            if k != "steps":
                values[k] = v

        steps = lesson.get("steps") or []
        step_rows = layout_step_rows(tbl, steps) if steps else None
        step_paras = set()
        if step_rows:
            for tr in step_rows:
                for p in tr.iter(W + "p"):
                    step_paras.add(id(p))

        paragraphs = []
        if title_p is not None:
            paragraphs.extend(title_p.iter(W + "p"))
        paragraphs.extend(tbl.iter(W + "p"))

        for p in paragraphs:
            if id(p) in step_paras:
                continue
            replace_in_paragraph(p, values, shrink_keys, missing, hits, latin, latin_sz)

        if step_rows:
            for tr, step in zip(step_rows, steps):
                sv = {k: ("" if v is None else str(v)) for k, v in step.items()}
                for p in tr.iter(W + "p"):
                    replace_in_paragraph(p, sv, shrink_keys, missing, hits, latin, latin_sz)

    # 4) 全文西文规范：字母、数字、半角符号 → Times New Roman（字号不变）
    if latin:
        for p in body.iter(W + "p"):
            latinize_paragraph(p, latin_sz)

    out_xml = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n'.encode("utf-8")
        + ET.tostring(root, encoding="unicode").encode("utf-8")
    )

    if out_path:
        d = os.path.dirname(os.path.abspath(out_path))
        if d:
            os.makedirs(d, exist_ok=True)
        with zipfile.ZipFile(out_path, "w", zipfile.ZIP_DEFLATED) as zout:
            for item in zin.infolist():
                if item.filename == "word/document.xml":
                    zout.writestr(item.filename, out_xml)
                else:
                    zout.writestr(item, zin.read(item.filename))
    zin.close()
    return missing, hits


def count_teacher_chars(lessons, min_chars=DEFAULT_MIN_TEACHER_CHARS):
    """统计每次课「教师活动」合计字数（不含空白），返回 [(授课顺序, 字数, 是否达标), ...]。"""
    report = []
    for i, lesson in enumerate(lessons or [], 1):
        steps = lesson.get("steps") or []
        n = sum(len(re.sub(r"\s+", "", str(s.get("教师活动") or ""))) for s in steps)
        report.append((lesson.get("授课顺序", i), n, n >= min_chars))
    return report


def _print_char_report(report, min_chars):
    """打印每次课「教师活动」字数与达标情况。min_chars<=0 时只统计不判定。"""
    if not report:
        return
    print("教师活动字数（每次课合计，不含空白）：")
    bad = []
    for seq, n, ok in report:
        flag = "达标" if (ok or min_chars <= 0) else "不足"
        line = "  第%s次课：%d 字" % (seq, n)
        if min_chars > 0:
            line += "（下限 %d，%s）" % (min_chars, flag)
        print(line)
        if min_chars > 0 and not ok:
            bad.append("第%s次课（%d 字，差 %d 字）" % (seq, n, min_chars - n))
    if bad:
        print("警告：以下课次「教师活动」字数不足 -> %s" % "；".join(bad), file=sys.stderr)


def list_placeholders(template_path):
    zin = zipfile.ZipFile(template_path)
    xml = zin.read("word/document.xml")
    _register_namespaces(xml)
    root = ET.fromstring(xml)
    body = root.find(W + "body")
    found, order = {}, []
    for p in body.iter(W + "p"):
        for m in PLACEHOLDER_RE.finditer(para_text(p)):
            k = m.group(2).strip()
            if k not in found:
                found[k] = 0
                order.append(k)
            found[k] += 1
    zin.close()
    return order, found


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    except Exception:
        pass

    ap = argparse.ArgumentParser(description="石河子工程职业技术学院教案模板填充工具")
    ap.add_argument("--data", help="教学内容 JSON 文件路径")
    ap.add_argument("--template", default=DEFAULT_TEMPLATE, help="模板 docx（默认 skill 内置模板）")
    ap.add_argument("--out", help="输出 docx 路径；缺省时只做校验")
    ap.add_argument("--split", action="store_true", help="每次课单独输出一个 docx")
    ap.add_argument("--no-page-break", action="store_true", help="多课次合订时不插入分页符")
    ap.add_argument("--check", action="store_true", help="只校验不产出")
    ap.add_argument("--strict", action="store_true",
                    help="存在未填充占位符或「教师活动」字数不足时以退出码 2 结束")
    ap.add_argument("--no-latin", action="store_true", help="不做西文 Times New Roman 规范")
    ap.add_argument("--latin-size", type=int, default=None,
                    help="西文强制字号（半磅，24=小四）；缺省跟随中文字号")
    ap.add_argument("--min-teacher-chars", type=int, default=None,
                    help="每次课「教师活动」合计字数下限（默认 1000，0 表示不检查）")
    ap.add_argument("--list", action="store_true", help="列出模板中的全部占位符")
    args = ap.parse_args()

    if not os.path.exists(args.template):
        print("模板不存在：%s" % args.template, file=sys.stderr)
        return 1

    if args.list:
        order, found = list_placeholders(args.template)
        print("模板占位符（共 %d 个）：" % len(order))
        for k in order:
            print("  - %s  (出现 %d 次)" % (k, found[k]))
        return 0

    if not args.data:
        print("需要 --data 指定教学内容 JSON（或用 --list 查看占位符）", file=sys.stderr)
        return 1

    with open(args.data, "r", encoding="utf-8") as f:
        data = json.load(f)
    if args.no_latin:
        data["latin"] = False
    if args.latin_size is not None:
        data["latin_size"] = args.latin_size

    min_chars = args.min_teacher_chars
    if min_chars is None:
        min_chars = int(data.get("min_teacher_chars", DEFAULT_MIN_TEACHER_CHARS))
    lessons = data.get("lessons") or []
    report = count_teacher_chars(lessons, min_chars)
    shorts = [r for r in report if not r[2]]

    if args.split:
        base = args.out or "教案.docx"
        stem, ext = os.path.splitext(base)
        outdir = os.path.dirname(os.path.abspath(base))
        os.makedirs(outdir, exist_ok=True)
        all_missing = set()
        for i, lesson in enumerate(lessons, 1):
            one = dict(data)
            one["lessons"] = [lesson]
            out = "%s-第%s次课%s" % (stem, lesson.get("授课顺序", i), ext)
            missing, _ = build(args.template, one, out, args.strict, page_break=False)
            all_missing |= missing
            print("已生成：%s" % out)
        _print_char_report(report, min_chars)
        if all_missing:
            print("警告：以下占位符未填充 -> %s" % "、".join(sorted(all_missing)), file=sys.stderr)
        if args.strict and (all_missing or shorts):
            return 2
        return 0

    out = None if (args.check or not args.out) else args.out
    missing, hits = build(args.template, data, out, args.strict,
                          page_break=not args.no_page_break)
    if out:
        print("已生成：%s" % out)
    print("已填充占位符：%d 类" % len(hits))
    _print_char_report(report, min_chars)
    if missing:
        print("警告：以下占位符未填充 -> %s" % "、".join(sorted(missing)), file=sys.stderr)
    if args.strict and (missing or shorts):
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
