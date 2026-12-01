#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""学时学分校验脚本（依据教职成〔2019〕13号 二（二）2、二（三）、二（四））。

只做算术与阈值比对：不联网、不读取外部数据、不查政策库。
阈值表与 references/credit-hour-audit.md 表 A 保持一致；分层阈值不在此脚本内预设。
用法示例见 references/credit-hour-audit.md 第四节。
"""

import argparse
import json
import math
import sys

# 国家基准：三年制中职 / 三年制高职。原文弹性表述在要求值中如实写出。
BASE = {
    "higher": {
        "label": "三年制高职",
        "total_min": 2500,
        "general_ratio": 0.25,
        "general_text": "不少于 1/4（25%）",
        "general_elastic": False,
        "elective_ratio": 0.10,
        "elective_text": "不少于 10%",
        "practice_ratio": 0.50,
        "practice_text": "原则上 50% 以上",
        "weeks": 40,
        "core_min": 6,
        "core_max": 8,
        "internship_months": 6,
    },
    "secondary": {
        "label": "三年制中职",
        "total_min": 3000,
        "general_ratio": 1.0 / 3.0,
        "general_text": "一般占 1/3（约 33.33%）",
        "general_elastic": True,
        "elective_ratio": 0.10,
        "elective_text": "不少于 10%",
        "practice_ratio": 0.50,
        "practice_text": "原则上 50% 以上",
        "weeks": 40,
        "core_min": 6,
        "core_max": 8,
        "internship_months": 6,
    },
}

HEADERS = ["校验项", "要求值", "实际值", "计算式（分子/分母）", "是否达标", "调整建议"]


def pct(value):
    """小数转百分比字符串，保留一位小数。"""
    return "{:.1f}%".format(value * 100)


def gap(total, actual, ratio):
    """总学时不变时，达到比例还差多少学时（向上取整）。"""
    return max(0, math.ceil(total * ratio - actual))


def add(rows, item, required, actual, formula, status, advice):
    """追加一行校验结果。"""
    rows.append(dict(zip(HEADERS, [item, required, actual, formula, status, advice])))


def skip(rows, item, required):
    """可选项未提供时不做判定。"""
    add(rows, item, required, "未提供，未校验", "—", "—", "需提供该数据后再校验，不得预判达标")


def audit(args):
    """执行全部校验，返回结果字典。"""
    base = BASE[args.level]
    total = args.total
    rows = []

    # 总学时
    ok = total >= base["total_min"]
    add(
        rows, "总学时", "不低于 {}".format(base["total_min"]),
        "{} 学时".format(total), "—",
        "达标" if ok else "⚠ 不达标",
        "—" if ok else "需至少增加 {} 学时；分母变化后须重算全部比例".format(base["total_min"] - total),
    )

    def ratio_row(item, required_text, actual_value, ratio, elastic_note):
        """按同一模板生成一条比例校验行。"""
        actual_ratio = actual_value / total
        passed = actual_ratio >= ratio - 1e-9
        diff = gap(total, actual_value, ratio)
        advice = "—" if passed else (
            "增加该类课程 {} 学时（总学时不变），调整后 {} ÷ {} = {}".format(
                diff, actual_value + diff, total, pct((actual_value + diff) / total)
            )
        )
        if elastic_note:
            advice = (advice + "；" if advice != "—" else "") + elastic_note
        add(
            rows, item, required_text, "{} 学时 / {}".format(actual_value, pct(actual_ratio)),
            "{} ÷ {} = {}".format(actual_value, total, pct(actual_ratio)),
            "达标" if passed else "⚠ 不达标", advice,
        )

    ratio_row(
        "公共基础课程学时占比", base["general_text"], args.general, base["general_ratio"],
        "原文为'一般占'，属弹性表述" if base["general_elastic"] else None,
    )
    ratio_row("选修课学时占比", base["elective_text"], args.elective, base["elective_ratio"], None)
    ratio_row(
        "实践性教学学时占比", base["practice_text"], args.practice, base["practice_ratio"],
        "原文为'原则上'，属弹性表述",
    )

    # 每学年教学活动周数（可选）
    if args.weeks_per_year is None:
        skip(rows, "每学年教学活动", "40 周")
    else:
        ok = args.weeks_per_year == base["weeks"]
        add(rows, "每学年教学活动", "40 周", "{} 周".format(args.weeks_per_year), "—",
            "达标" if ok else "⚠ 不达标", "—" if ok else "调整为 40 周（含复习考试）后重排教学进程表")

    # 专业核心课程门数（可选）
    if args.core_courses is None:
        skip(rows, "专业核心课程", "一般 6—8 门")
    else:
        ok = base["core_min"] <= args.core_courses <= base["core_max"]
        add(rows, "专业核心课程", "一般 6—8 门", "{} 门".format(args.core_courses), "—",
            "达标" if ok else "⚠ 不达标",
            "—" if ok else "在 6—8 门区间内调整，并逐门对应岗位（群）能力")

    # 学分折算（可选）
    if args.credit_hours_per_credit is None:
        skip(rows, "学分折算", "16—18 学时计 1 学分")
    else:
        per = args.credit_hours_per_credit
        ok = 16 <= per <= 18
        ref_credits = total / per if per > 0 else 0
        add(rows, "学分折算", "16—18 学时计 1 学分", "{} 学时/学分".format(per),
            "{} ÷ {} = {:.1f} 学分（参考值，非阈值）".format(total, per, ref_credits),
            "达标" if ok else "⚠ 不达标",
            "口径须全表统一并写明采用 16/17/18 中的哪一个" if ok else "改用 16、17 或 18，并全表统一")

    # 顶岗实习（可选）
    if args.internship_months is None:
        skip(rows, "顶岗实习", "一般 6 个月")
    else:
        ok = args.internship_months == base["internship_months"]
        add(rows, "顶岗实习", "一般 6 个月", "{:g} 个月".format(args.internship_months), "—",
            "达标" if ok else "⚠ 不达标",
            "—" if ok else "按'一般 6 个月'调整，可集中或分阶段安排；医卫类等按专门规定")

    passed = sum(1 for r in rows if r["是否达标"] == "达标")
    failed = sum(1 for r in rows if r["是否达标"] == "⚠ 不达标")
    unchecked = sum(1 for r in rows if r["是否达标"] == "—" and r["实际值"] == "未提供，未校验")

    return {
        "层次": base["label"],
        "依据": "教职成〔2019〕13号 二（二）2、二（三）、二（四）",
        "汇总": {"达标": passed, "不达标": failed, "未校验": unchecked},
        "说明": [
            "分母统一为该专业总学时；选修课含公共选修与专业选修。",
            "原文中的'一般占 1/3'、'原则上 50% 以上'、'一般 6 个月'属弹性表述，不得改写成强制阈值。",
            "13 号文未规定职业本科、五年制高职的量化阈值；本轨（自治区 / 兵团）口径须提供原文并登记核对后另行判定。",
            "本脚本只做算术比对，未校验课程名称、师资、实训条件与思政课等必修课学时是否被挤占。",
        ],
        "校验表": rows,
    }


def to_markdown(result):
    """把结果渲染成可直接粘入输出契约⑤的 Markdown 表格。"""
    lines = [
        "**{} · 学时学分校验表**（依据：{}）".format(result["层次"], result["依据"]),
        "",
        "| " + " | ".join(HEADERS) + " |",
        "|" + "|".join(["---"] * len(HEADERS)) + "|",
    ]
    for row in result["校验表"]:
        lines.append("| " + " | ".join(str(row[h]) for h in HEADERS) + " |")
    s = result["汇总"]
    lines += [
        "",
        "汇总：达标 {} 项，不达标 {} 项，未提供未校验 {} 项。".format(s["达标"], s["不达标"], s["未校验"]),
        "",
    ]
    for note in result["说明"]:
        lines.append("- " + note)
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description="高职/中职专业人才培养方案学时学分校验")
    parser.add_argument("--level", choices=["higher", "secondary"], required=True,
                        help="higher=三年制高职，secondary=三年制中职")
    parser.add_argument("--total", type=int, required=True, help="总学时")
    parser.add_argument("--general", type=int, required=True, help="公共基础课程学时")
    parser.add_argument("--elective", type=int, required=True, help="选修课学时")
    parser.add_argument("--practice", type=int, required=True, help="实践性教学学时")
    parser.add_argument("--core-courses", type=int, help="专业核心课程门数")
    parser.add_argument("--weeks-per-year", type=int, help="每学年教学活动周数")
    parser.add_argument("--credit-hours-per-credit", type=int, help="每学分折算学时（16/17/18）")
    parser.add_argument("--internship-months", type=float, help="顶岗实习月数")
    parser.add_argument("--json", action="store_true", help="输出 JSON 而非 Markdown 表格")
    args = parser.parse_args()

    # 基本输入校验：分母必须为正，各类学时不得超过总学时。
    if args.total <= 0:
        print("错误：--total 必须为正整数", file=sys.stderr)
        return 2
    for name in ("general", "elective", "practice"):
        value = getattr(args, name)
        if value < 0:
            print("错误：--{} 不得为负数".format(name.replace("_", "-")), file=sys.stderr)
            return 2
        if value > args.total:
            print("错误：--{} 超过总学时".format(name.replace("_", "-")), file=sys.stderr)
            return 2

    result = audit(args)
    if args.json:
        print(json.dumps(result, ensure_ascii=False, indent=2))
    else:
        print(to_markdown(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
