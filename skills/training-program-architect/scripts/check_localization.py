#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""地域适配合规扫描（新疆 / 兵团 / 八师石河子）。

扫描「方案输出文本」，检查地方依据措辞、来源标注、院校混淆、
少数民族生源硬约束、地理口径与旧版残留。
只做文本规则检查：不联网、不读政策库、不判断产业方向是否正确。
规则依据见 references/xinjiang-bingtuan.md 第五、六节与 templates/program-output.md。

用法：
  python check_localization.py --file draft.md
  python check_localization.py --file - < draft.md      # 从标准输入读
  python check_localization.py --file draft.md --json

退出码：存在 error 返回 1；仅有 warning 或全部通过返回 0。
"""

import argparse
import json
import re
import sys

# 每条规则只扫描单行；跨段的判断放在 scan() 的汇总部分。
RULES = [
    {
        "id": "R1",
        "level": "error",
        "name": "把地方规划写成政策依据",
        "pattern": r"(?:依据|按照)[^。；\n]{0,40}(?:政府工作报告|若干政策|规划纲要)[^。；\n]{0,20}(?:规定|要求)",
        "advice": "地方规划是事实性数据来源，改写成「据《……》（日期 / 年度）」，不得写「依据……规定」。",
    },
    {
        "id": "R2",
        "level": "error",
        "name": "少数民族生源降标准 / 单独编班比例",
        "pattern": r"降低毕业标准|降低标准|降分录取|减免学时|按民族比例|民族比例[^。；\n]{0,10}单独编班|单独编班比例|降低及格线|免修[^。；\n]{0,6}(?:思政|体育|军事|心理健康)|压缩[^。；\n]{0,6}(?:思政|体育|军事课|心理健康教育)",
        "advice": "违反 13 号文二（七）「标准不降」与本包「不挤占必修课」铁律，必须删除；改为学情调研 + 分层教学 + 过程性评价。",
        "negation": ("不得", "禁止", "严禁", "不降", "不允许", "杜绝", "避免", "不得设计"),
    },
    {
        "id": "R3",
        "level": "error",
        "name": "地方文号未标出处或核对状态",
        "pattern": r"(?:师市规发|师市发|兵教|新教|兵党办|兵发改)〔\d{4}〕\d+号",
        "advice": "同一行须标注「据……」「出处」「已核 / 待核」或 D / L 编号；未登记原文的地方文号不得进正文。",
        "requires": r"据|出处|来源|已核|待核|D[1-5]|L\d+|链接|解读",
    },
    {
        "id": "R4",
        "level": "error",
        "name": "把「北疆」当作依据层级",
        "pattern": r"(?:依据|按照|根据)[^。；\n]{0,20}北疆|北疆[^。；\n]{0,10}(?:规定|口径|要求)",
        "advice": "「北疆」只是地理描述字段，改用官方「乌—昌—石」「兵地融合」等用语，且须带出处与年度。",
    },
    {
        "id": "R5",
        "level": "warning",
        "name": "可能出现院校名称混淆",
        "pattern": r"石河子职业技术学院|石河子航空职业学院",
        "advice": "报告点名的是上述院校；本校全称为「石河子工程职业技术学院」（用户自报、未经官网核对），名称不同。确认是否误写成本校，或是否已有学校官方说明登记在 school-profile.md A 区。",
        "negation": ("不是", "不同于", "名称不同", "非本校", "与本校", "不得", "严禁", "点名的是", "不同"),
    },
    {
        "id": "R7",
        "level": "warning",
        "name": "地方产业数值未标数据年度",
        "pattern": r"\d+(?:\.\d+)?\s*(?:万亩|万吨|亿元|万人次|万台|万羽|万头|亿人次)",
        "advice": "2025 年实绩与 2026 年任务不得混用，同一行须标年度，不得当长期依据。",
        "requires": r"20\d{2}",
    },
    {
        "id": "R8",
        "level": "warning",
        "name": "地方材料引用缺编号 / 年度",
        "pattern": r"政府工作报告|若干政策|产业数据来源",
        "advice": "每条 D 类引用须带 D1—D5 或已核的 L 编号，并注明报告日期与数据年度。",
        "requires": r"D[1-5]|L\d+|20\d{2}",
    },
    {
        "id": "R11",
        "level": "warning",
        "name": "3.0.0 遗留的「省级（含兵团）」措辞",
        "pattern": r"省级（含兵团）|省级\(含兵团\)",
        "advice": "兵团教育局与自治区教育厅在国家文件中为平行受文主体，改为「双轨主管口径」并声明备案路径。",
    },
    {
        "id": "R12",
        "level": "warning",
        "name": "2.1.0 四川旧口径或无出处数值残留",
        "pattern": r"川教发|四川省|蜀道|\b4700\b|\b3200\b",
        "advice": "删除他省口径与来源不明的分层阈值；本轨阈值须由用户提供原文后录入。",
    },
]

LEVEL_ORDER = {"error": 0, "warning": 1, "info": 2}


def scan(text):
    """逐行扫描，返回发现列表与汇总。"""
    lines = text.splitlines()
    findings = []

    for lineno, line in enumerate(lines, 1):
        stripped = line.strip()
        if not stripped:
            continue
        for rule in RULES:
            if not re.search(rule["pattern"], stripped):
                continue
            # 否定语境（"不得降低标准"等）不算违规
            if "negation" in rule and any(n in stripped for n in rule["negation"]):
                continue
            # 同行必须出现的出处 / 年度标记
            if "requires" in rule and re.search(rule["requires"], stripped):
                continue
            findings.append({
                "id": rule["id"],
                "level": rule["level"],
                "name": rule["name"],
                "line": lineno,
                "text": stripped[:120],
                "advice": rule["advice"],
            })

    # 全文级检查
    whole = text
    if not re.search(r"备案主管部门|主管口径|supervising_track|双轨", whole):
        findings.append({
            "id": "R6", "level": "warning", "name": "未声明双轨主管口径", "line": 0,
            "text": "（全文）",
            "advice": "须写明方案报兵团教育局 / 自治区教育厅 / 两者备案；未确认时写【待确认】，不得默认任何一轨。",
        })

    has_minority = re.search(r"少数民族|民族构成|民族生源", whole)
    has_chain = re.search(r"标准不降|学情调研|课程思政", whole)
    if has_minority and not has_chain:
        findings.append({
            "id": "R14", "level": "warning", "name": "少数民族生源缺合规链条", "line": 0,
            "text": "（全文）",
            "advice": "须显式写出「学情调研 → 分类指导（标准不降）→ 课程思政 / 过程性评价」链条，依据为 13 号文三（二）、二（七）、四（二）（六）。",
        })

    pending = len(re.findall(r"【待核】|【待确认】|【本轨口径待核】", whole))
    if pending:
        findings.append({
            "id": "R9", "level": "info", "name": "待核项计数", "line": 0,
            "text": "全文共 {} 处【待核】/【待确认】".format(pending),
            "advice": "核对这些占位是否误入①方案正文；待核项只能出现在⑥论证要点的待补材料或免责说明中。",
        })

    findings.sort(key=lambda f: (LEVEL_ORDER.get(f["level"], 9), f["id"], f["line"]))
    errors = sum(1 for f in findings if f["level"] == "error")
    warnings = sum(1 for f in findings if f["level"] == "warning")
    summary = {
        "lines": len(lines),
        "error": errors,
        "warning": warnings,
        "info": sum(1 for f in findings if f["level"] == "info"),
        "passed": errors == 0,
    }
    return findings, summary


def render(findings, summary, source):
    """渲染为 Markdown 表格，可直接贴入论证要点。"""
    out = ["# 地域适配合规扫描", "", "扫描对象：`{}` ｜ 行数：{}".format(source, summary["lines"]), "",
           "| 编号 | 级别 | 行号 | 检查项 | 命中内容 | 处理建议 |",
           "|---|---|---|---|---|---|"]
    if not findings:
        out.append("| — | — | — | 无发现 | — | — |")
    for f in findings:
        hit = f["text"].replace("|", "\\|")
        out.append("| {} | {} | {} | {} | {} | {} |".format(
            f["id"], f["level"], f["line"] if f["line"] else "全文",
            f["name"], hit, f["advice"]))
    out += ["", "## 汇总", "",
            "- error {} 项，warning {} 项，info {} 项".format(
                summary["error"], summary["warning"], summary["info"]),
            "- 结论：**{}**{}".format(
                "通过（无 error）" if summary["passed"] else "不通过（存在 error，须修改后重跑）",
                "" if not summary["warning"] else "；{} 项 warning 需人工确认".format(summary["warning"])),
            "",
            "> 本扫描只做文本规则检查，不替代人工对政策原文的核对。",
            ""]
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description="地域适配合规扫描（新疆 / 兵团 / 八师石河子）")
    ap.add_argument("--file", required=True, help="方案文本路径；传 - 表示从标准输入读取")
    ap.add_argument("--json", action="store_true", help="输出 JSON 而非 Markdown")
    args = ap.parse_args()

    try:
        if args.file == "-":
            text = sys.stdin.read()
            source = "stdin"
        else:
            with open(args.file, "r", encoding="utf-8") as fh:
                text = fh.read()
            source = args.file
    except OSError as exc:
        print("读取失败：{}".format(exc), file=sys.stderr)
        return 2

    findings, summary = scan(text)
    if args.json:
        print(json.dumps({"source": source, "findings": findings, "summary": summary},
                         ensure_ascii=False, indent=2))
    else:
        print(render(findings, summary, source))
    return 0 if summary["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
