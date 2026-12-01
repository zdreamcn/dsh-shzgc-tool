#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""「地方产业 → 岗位群 → 能力点 → 课程模块」闭环校验。

校验 JSON 映射的结构完整性、来源标注合规性与依据类型取值。
只做结构与标注检查：不判断产业方向是否正确、不生成课程、不联网、不读校内数据库。
输入格式见 templates/industry-capability-map.md；规则见 references/xinjiang-bingtuan.md 第三、五、六节。

用法：
  python check_capability_chain.py --file map.json
  python check_capability_chain.py --file - < map.json
  python check_capability_chain.py --file map.json --json

退出码：存在 error 返回 1；仅有 warning 或全部通过返回 0。
"""

import argparse
import json
import re
import sys

BASIS_TYPES = {"政策规定", "官方指引", "联盟标准", "行业建议", "本校自定", "地方规划", "产业数据"}
LOCAL_BASIS = {"地方规划", "产业数据", "本校自定"}
TASK_NATURES = {"AI 可替代", "AI 增强", "AI 催生", "不受影响"}
SOURCE_RE = re.compile(r"^(?:D[1-5]|L\d+|S\d+)$")
PLACEHOLDER = re.compile(r"【待确认】|【待核】")
LEVEL_ORDER = {"error": 0, "warning": 1, "info": 2}


def is_year(value):
    return isinstance(value, int) and not isinstance(value, bool) and 1900 <= value <= 2100


def is_filled(value):
    return isinstance(value, str) and bool(value.strip())


def audit(data):
    """执行全部校验，返回 (findings, summary)。"""
    findings = []

    def add(level, code, obj, message, advice=""):
        findings.append({"level": level, "code": code, "object": obj,
                         "message": message, "advice": advice})

    if not isinstance(data, dict):
        add("error", "E00", "根节点", "JSON 根节点必须是对象")
        return findings, summarize(findings, {})

    industries = data.get("industry_items")
    clusters = data.get("job_clusters")
    caps = data.get("capabilities")
    modules = data.get("modules", [])

    for key, value, label in (("industry_items", industries, "产业条目"),
                              ("job_clusters", clusters, "岗位群"),
                              ("capabilities", caps, "能力"),
                              ("modules", modules, "模块")):
        if not isinstance(value, list):
            add("error", "E01", key, "{} 必须是数组".format(label),
                "参考 templates/industry-capability-map.md 的 JSON 格式补齐。")
    if any(f["level"] == "error" for f in findings):
        return findings, summarize(findings, {})

    # ID 唯一性
    id_maps = {}
    for key, items, label in (("industry_items", industries, "产业条目"),
                              ("job_clusters", clusters, "岗位群"),
                              ("capabilities", caps, "能力"),
                              ("modules", modules, "模块")):
        seen = {}
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                add("error", "E02", "{}[{}]".format(key, idx), "元素必须是对象")
                continue
            iid = item.get("id")
            if not is_filled(iid):
                add("error", "E03", "{}[{}]".format(key, idx), "缺少 id")
                continue
            if iid in seen:
                add("error", "E04", iid, "id 重复", "同一列表内 id 必须唯一。")
            seen[iid] = item
        id_maps[key] = seen

    # 产业条目
    for iid, item in id_maps["industry_items"].items():
        source = item.get("source", "")
        if not is_filled(source) or not SOURCE_RE.match(source):
            add("error", "E10", iid, "产业条目来源编号不合法：{}".format(source or "空"),
                "只能是 D1—D5 或 school-profile.md B 区已核的 L 编号；不得自拟。")
        elif source.startswith("S"):
            add("error", "E11", iid, "产业条目不得以本校自定数据作来源",
                "产业方向须来自地方公开材料（D）或已核的地方文件（L）。")
        if not is_year(item.get("year")):
            add("error", "E12", iid, "数据年度缺失或格式错误",
                "填 4 位整数年度；2025 年实绩与 2026 年任务不得混用。")
        if not is_filled(item.get("region")):
            add("error", "E13", iid, "缺少面向区域")
        confirmed = item.get("confirmed_by_enterprise")
        if not isinstance(confirmed, bool):
            add("error", "E14", iid, "confirmed_by_enterprise 必须是布尔值")
        elif not confirmed:
            add("warning", "W10", iid, "产业条目未经企业调研确认",
                "对应岗位只能标【待确认】，不得进入②图谱正文（13 号文三（二）须先形成调研报告）。")
        if not is_filled(item.get("name")):
            add("warning", "W11", iid, "产业条目名称为占位符")

    # 岗位群
    used_industries = set()
    for jid, item in id_maps["job_clusters"].items():
        ref = item.get("industry_id")
        if ref not in id_maps["industry_items"]:
            add("error", "E20", jid, "industry_id 引用了不存在的产业条目：{}".format(ref))
        else:
            used_industries.add(ref)
        posts = item.get("posts")
        if not isinstance(posts, list) or not posts or not all(is_filled(p) for p in posts):
            add("error", "E21", jid, "典型岗位列表为空或含空值")
        src = item.get("post_source", "")
        if not is_filled(src):
            add("error", "E22", jid, "缺少岗位来源",
                "岗位只能来自企业调研、毕业生跟踪调研、在校生学情调研或用户提供的岗位清单。")
        elif re.search(r"政府工作报告|产业规划|规划纲要|若干政策", src):
            add("error", "E23", jid, "岗位来源不得填地方产业规划",
                "规划给的是产业方向，不是岗位；须改为企业调研记录。")

    for iid in id_maps["industry_items"]:
        if iid not in used_industries:
            add("error", "E24", iid, "产业条目未连接任何岗位群",
                "闭环第一环断裂，须补齐至少一个岗位群。")

    # 能力
    used_clusters = set()
    used_modules = set()
    course_set = set()
    reverse_course = {}
    for cid, item in id_maps["capabilities"].items():
        ref = item.get("job_cluster_id")
        if ref not in id_maps["job_clusters"]:
            add("error", "E30", cid, "job_cluster_id 引用了不存在的岗位群：{}".format(ref))
        else:
            used_clusters.add(ref)
            post = item.get("post")
            posts = id_maps["job_clusters"][ref].get("posts", [])
            if is_filled(post) and post not in posts:
                add("error", "E31", cid, "岗位不在所属岗位群的典型岗位列表内",
                    "应先在岗位群登记该岗位，再拆能力。")
        for field, label in (("task", "典型工作任务"), ("ability", "核心能力")):
            if not is_filled(item.get(field)):
                add("error", "E32", cid, "{}为空".format(label))
            elif PLACEHOLDER.search(item.get(field, "")):
                add("warning", "W30", cid, "{}仍为占位符".format(label))
        for field, label in (("skill_points", "技能点"), ("knowledge_points", "知识点")):
            vals = item.get(field)
            if not isinstance(vals, list) or not vals:
                add("warning", "W31", cid, "{}为空".format(label),
                    "教职成〔2026〕1号 二（二）要求拆解到点位，并对应教学模块与学时。")
        courses = item.get("courses")
        if not isinstance(courses, list) or not courses or not all(is_filled(c) for c in courses):
            add("error", "E33", cid, "支撑课程为空或含空值", "每条能力至少一门课支撑。")
        else:
            for course in courses:
                course_set.add(course)
                reverse_course.setdefault(course, []).append(cid)
        basis = item.get("basis_type")
        if basis not in BASIS_TYPES:
            add("error", "E34", cid, "依据类型不合法：{}".format(basis or "空"),
                "只能取：政策规定 / 官方指引 / 联盟标准 / 行业建议 / 本校自定 / 地方规划 / 产业数据。")
        elif basis in LOCAL_BASIS:
            src = item.get("source", "")
            if not is_filled(src) or not SOURCE_RE.match(src):
                add("error", "E35", cid, "{}类依据缺少来源编号".format(basis))
            if not is_year(item.get("year_checked")):
                add("error", "E36", cid, "{}类依据缺少核对年度".format(basis))
            add("warning", "W32", cid, "依据类型为「{}」，不得写成国家要求".format(basis),
                "在③课程结构设计说明中如实标注，引用时写「据……（日期 / 年度）」。")
        nature = item.get("task_nature")
        if nature is not None and nature not in TASK_NATURES:
            add("error", "E37", cid, "任务性质不合法：{}".format(nature),
                "只能取：AI 可替代 / AI 增强 / AI 催生 / 不受影响。")
        module = item.get("module")
        if is_filled(module):
            if module in id_maps["modules"]:
                used_modules.add(module)
            elif id_maps["modules"]:
                add("error", "E38", cid, "引用了未登记的模块：{}".format(module))

    for jid in id_maps["job_clusters"]:
        if jid not in used_clusters:
            add("error", "E39", jid, "岗位群未连接任何能力",
                "闭环第二环断裂，须补齐能力拆解。")

    # 模块
    for mid, item in id_maps["modules"].items():
        if mid not in used_modules:
            add("error", "E40", mid, "模块未被任何能力引用", "不得出现孤立的可替换模块。")
        if item.get("replaceable") is True:
            if not is_year(item.get("review_year")):
                add("error", "E41", mid, "可替换模块缺少复审年度")
            if not is_filled(item.get("trigger")):
                add("error", "E42", mid, "可替换模块缺少替换触发条件")

    stats = {
        "industry_items": len(industries),
        "job_clusters": len(clusters),
        "capabilities": len(caps),
        "courses_unique": len(course_set),
        "modules": len(modules),
    }
    add("info", "I00", "闭环统计",
        "产业条目 {} / 岗位群 {} / 能力 {} / 课程（去重）{} / 模块 {}".format(
            stats["industry_items"], stats["job_clusters"], stats["capabilities"],
            stats["courses_unique"], stats["modules"]))
    return findings, summarize(findings, stats)


def summarize(findings, stats):
    errors = sum(1 for f in findings if f["level"] == "error")
    warnings = sum(1 for f in findings if f["level"] == "warning")
    return {
        "error": errors,
        "warning": warnings,
        "info": sum(1 for f in findings if f["level"] == "info"),
        "passed": errors == 0,
        "stats": stats,
    }


def render(findings, summary, source):
    out = ["# 产业—能力闭环校验", "", "输入：`{}`".format(source), "",
           "| 级别 | 编号 | 对象 | 说明 | 处理建议 |", "|---|---|---|---|---|"]
    if not findings:
        out.append("| — | — | — | 无发现 | — |")
    for f in sorted(findings, key=lambda x: (LEVEL_ORDER.get(x["level"], 9), x["code"])):
        out.append("| {} | {} | {} | {} | {} |".format(
            f["level"], f["code"], f["object"],
            f["message"].replace("|", "\\|"), (f["advice"] or "—").replace("|", "\\|")))
    out += ["", "## 汇总", "",
            "- error {} 项，warning {} 项".format(summary["error"], summary["warning"]),
            "- 结论：**{}**".format("通过（闭环完整、标注合规）" if summary["passed"]
                                    else "不通过（存在 error，须修改后重跑）"),
            "", "> 本校验只检查结构与标注，不判断产业方向与课程名称是否恰当。", ""]
    return "\n".join(out)


def main():
    ap = argparse.ArgumentParser(description="产业→岗位→能力→课程闭环校验")
    ap.add_argument("--file", required=True, help="映射 JSON 路径；传 - 表示从标准输入读取")
    ap.add_argument("--json", action="store_true", help="输出 JSON 而非 Markdown")
    args = ap.parse_args()

    try:
        if args.file == "-":
            raw = sys.stdin.read()
            source = "stdin"
        else:
            with open(args.file, "r", encoding="utf-8") as fh:
                raw = fh.read()
            source = args.file
    except OSError as exc:
        print("读取失败：{}".format(exc), file=sys.stderr)
        return 2

    try:
        data = json.loads(raw)
    except ValueError as exc:
        print("JSON 解析失败：{}".format(exc), file=sys.stderr)
        return 2

    findings, summary = audit(data)
    if args.json:
        print(json.dumps({"source": source, "findings": findings, "summary": summary},
                         ensure_ascii=False, indent=2))
    else:
        print(render(findings, summary, source))
    return 0 if summary["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
