import JSZip from "jszip";
import { XMLBuilder, XMLParser } from "fast-xml-parser";
import fs, { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import fsp, { chmod, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, unlink, writeFile } from "node:fs/promises";
import path, { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep, win32 } from "node:path";
import os, { homedir, tmpdir } from "node:os";
import ExcelJS from "exceljs";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import http from "node:http";
import WordExtractor from "word-extractor";
import crypto$1, { createCipheriv, createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import jpeg from "jpeg-js";
import { fileURLToPath } from "node:url";
import https from "node:https";
import { DatabaseSync } from "node:sqlite";
import tls from "node:tls";
//#region src/ooxml.ts
/** 取节点名（不含 `#text` / `:@`）。 */
function nodeName(node) {
	return Object.keys(node).find((key) => key !== ":@" && key !== "#text");
}
/** 取子节点数组。 */
function childrenOf(node) {
	const name = nodeName(node);
	if (name === void 0) return [];
	const value = node[name];
	return Array.isArray(value) ? value : [];
}
/** 取 `w:t` 节点的文字。 */
function textOfT(node) {
	const list = node["w:t"];
	if (!Array.isArray(list)) return "";
	return list.map((child) => child !== null && typeof child === "object" ? String(child["#text"] ?? "") : String(child ?? "")).join("");
}
/** 设置 `w:t` 节点的文字。 */
function setTextOfT(node, value) {
	node["w:t"] = value === "" ? [] : [{ "#text": value }];
	const attrs = node[":@"] ?? {};
	attrs["@_xml:space"] = "preserve";
	node[":@"] = attrs;
}
/**
* 深度优先遍历，收集所有满足条件的节点（记录祖先链）。
*/
function collectNodes(nodes, match, ancestors = []) {
	const out = [];
	for (const node of nodes) {
		if (node === null || typeof node !== "object") continue;
		if (match(node)) out.push({
			node,
			ancestors
		});
		const children = childrenOf(node);
		if (children.length > 0) out.push(...collectNodes(children, match, [...ancestors, node]));
	}
	return out;
}
/** 节点是否在 `mc:Fallback` 里。 */
function isInFallback(ancestors) {
	return ancestors.some((node) => nodeName(node) === "mc:Fallback");
}
/**
* 把一段文字里的占位符全部替换掉。
*
* 用 split/join 而不是 `replaceAll` —— 避免替换值里的 `$&` 被当成模式。
*/
function substitute(text, values) {
	let result = text;
	let hits = 0;
	for (const [key, value] of Object.entries(values)) {
		if (!result.includes(key)) continue;
		const parts = result.split(key);
		hits += parts.length - 1;
		result = parts.join(value);
	}
	return {
		text: result,
		hits
	};
}
/**
* 把一个 `<w:r>` 下的 `<w:t>` 分组：**同时按「分支」和「段落」切**。
*
* ## 为什么按分支切
*
* 门牌标题是个文本框，WPS 存成了：
*
*     <w:r>
*       <mc:AlternateContent>
*         <mc:Choice>   ...<w:t>...</w:t>...   （WPS 渲染用）
*         <mc:Fallback> ...<w:t>...</w:t>...   （Word 渲染用）
*       </mc:AlternateContent>
*     </w:r>
*
* 两份文字内容相同。直接拼会把两份合到一起，替换后标题变两行。
*
* ## 为什么还要按段落切
*
* 文本框里有**两个段落**，靠这个分段实现换行（没有 `<w:br>`）。
* 跨段落拼成一组，替换后班级和辅导员会挤同一行。
*
* @returns 每组是一串 `w:t` 节点
*/
function branchGroups(run) {
	const groups = [];
	let loose = [];
	/** 把一串节点按所属段落切开，保持顺序。 */
	const splitByParagraph = (entries) => {
		const result = [];
		let current = [];
		let currentPara;
		for (const entry of entries) {
			if (current.length > 0 && entry.paragraph !== currentPara) {
				result.push(current);
				current = [];
			}
			current.push(entry.node);
			currentPara = entry.paragraph;
		}
		if (current.length > 0) result.push(current);
		return result;
	};
	for (const child of childrenOf(run)) {
		const childName = nodeName(child);
		if (childName === "mc:AlternateContent") {
			if (loose.length > 0) {
				groups.push(...splitByParagraph(loose.map((node) => ({
					node,
					paragraph: void 0
				}))));
				loose = [];
			}
			for (const branch of childrenOf(child)) {
				const found = collectDirectTexts(branch);
				if (found.length > 0) groups.push(...splitByParagraph(found));
			}
		} else if (childName === "w:t") loose.push(child);
	}
	if (loose.length > 0) groups.push(loose);
	return groups;
}
/**
* 收集一个节点下**本层**的 `w:t`（不递归进 `w:drawing` / `w:pict`）。
*
* 判断「本层」的标准：路径上不经过 `w:drawing` 或 `w:pict`。
* 那两种元素代表一个独立的内容块（文本框、图片），
* 里面的段落由外层遍历单独处理。
*/
function collectDirectTexts(root) {
	const out = [];
	const walk = (node, ancestors) => {
		const name = nodeName(node);
		if (name === "w:t") {
			out.push({
				node,
				paragraph: nearestParagraph(ancestors)
			});
			return;
		}
		if (name === "w:drawing" || name === "w:pict") return;
		for (const child of childrenOf(node)) walk(child, [...ancestors, node]);
	};
	walk(root, [root]);
	return out;
}
/** 找祖先里的段落节点。 */
function nearestParagraph(ancestors) {
	for (let index = ancestors.length - 1; index >= 0; index -= 1) {
		const node = ancestors[index];
		if (nodeName(node) === "w:p") return node;
	}
}
/**
* 替换一个段落里的所有占位符。
*
* 按 {@link branchGroups} 分组 → 拼文字 → 替换 → 写回第一个 `w:t`，其余清空。
*
* 只改 `w:t` 的文字，`w:rPr` 一个字不碰 —— 字体字号全部原样保留。
*
* @returns 替换了几处
*/
function replaceInParagraph$1(paragraph, values) {
	let hits = 0;
	for (const run of childrenOf(paragraph)) {
		if (nodeName(run) !== "w:r") continue;
		for (const nodes of branchGroups(run)) {
			if (nodes.length === 0) continue;
			const original = nodes.map((node) => textOfT(node)).join("");
			if (!original.includes("{") && !original.includes("@")) continue;
			const result = substitute(original, values);
			if (result.hits === 0) continue;
			hits += result.hits;
			setTextOfT(nodes[0], result.text);
			for (const node of nodes.slice(1)) setTextOfT(node, "");
		}
	}
	return hits;
}
/**
* 跨 run 清理空括号。
*
* ## 为什么要单独一遍
*
* 模板里辅导员那一行的括号和占位符**不在同一个 run**：
*
*     run[14] = " ("                 ← 左括号
*     run[15] = "{@辅导员3电话@}"      ← 占位符（替换后变空）
*     run[16] = ")"                  ← 右括号
*
* 按 run 分组永远拼不出 `()`，但页面上看起来就是一个空的 `()`。
*
* ## 做法
*
* 把段落里所有 `w:t` 按顺序拼成一条长串，在上面找 `(空白)` / `（空白）`，
* 记下要删的字符区间，然后倒着把区间映射回各个 `w:t` 删掉。
*/
function collapseAcrossRuns(paragraph) {
	const texts = collectNodes(childrenOf(paragraph), (node) => nodeName(node) === "w:t").map((item) => item.node);
	if (texts.length === 0) return 0;
	const full = texts.map((node) => textOfT(node)).join("");
	if (!full.includes("(") && !full.includes("（")) return 0;
	const ranges = [];
	const pattern = /[（(]\s*[）)]/g;
	let match;
	while ((match = pattern.exec(full)) !== null) ranges.push([match.index, match.index + match[0].length]);
	if (ranges.length === 0) return 0;
	const spans = [];
	let cursor = 0;
	for (const node of texts) {
		const length = textOfT(node).length;
		spans.push([cursor, cursor + length]);
		cursor += length;
	}
	for (const [start, end] of [...ranges].sort((a, b) => b[0] - a[0])) for (let i = texts.length - 1; i >= 0; i -= 1) {
		const [spanStart, spanEnd] = spans[i];
		if (spanEnd <= start || spanStart >= end) continue;
		const localStart = Math.max(0, start - spanStart);
		const localEnd = Math.min(spanEnd - spanStart, end - spanStart);
		const current = textOfT(texts[i]);
		setTextOfT(texts[i], current.slice(0, localStart) + current.slice(localEnd));
	}
	return ranges.length;
}
/** 取段落文字（跳过 `mc:Fallback`）。 */
function paragraphText(paragraph) {
	const parts = [];
	for (const item of collectNodes(childrenOf(paragraph), (node) => nodeName(node) === "w:t")) {
		if (isInFallback(item.ancestors)) continue;
		parts.push(textOfT(item.node));
	}
	return parts.join("");
}
/**
* 去掉「两个括号之间什么都没有」。
*
* `{@班级名称2@}（@对应班级2的宿舍人数@）` 填成空之后会留下 `（）`，
* 用户要求「整个括号去掉」。**只处理完全空的括号对** ——
* `（6）` 这种有内容的不能动。
*
* ## ⚠️ 这里要**递归所有 run**，和替换不一样
*
* 替换时不能递归进文本框（否则会把文本框的文字当外层处理，见
* `branchGroups` 的注释）。但清括号**必须**递归 ——
* 辅导员那行在文本框里，`{@辅导员3电话@}` 替换成空串后留下的 ` ()`
* 就在文本框内部的 run 上。只在外面清理的话括号留在纸上（踩过：
* 用户截图发现「TS 版比 Python 版多一个（）」）。
*/
function collapseEmptyBrackets(paragraph) {
	let removed = 0;
	const allRuns = collectNodes(childrenOf(paragraph), (node) => nodeName(node) === "w:r").map((item) => item.node);
	removed += collapseAcrossRuns(paragraph);
	for (const run of allRuns) for (const nodes of branchGroups(run)) {
		if (nodes.length === 0) continue;
		const original = nodes.map((node) => textOfT(node)).join("");
		if (!original.includes("（）") && !original.includes("()")) continue;
		const cleaned = original.replace(/（）|\(\s*\)/g, "");
		if (cleaned === original) continue;
		removed += 1;
		setTextOfT(nodes[0], cleaned);
		for (const node of nodes.slice(1)) setTextOfT(node, "");
	}
	return removed;
}
//#endregion
//#region src/certificate.ts
/**
* 在校证明：填 Word 模板。
*
* ## 这段代码的来历
*
* 原本是后端 `app/certificate.py`（461 行）。搬到插件这一侧是因为
* 「开证明」是纯本地文件操作 —— 老师选好学生、当场生成、直接打印或
* 另存 PDF，不需要服务器。
*
* ## ⚠️ 和原来的一个重要区别
*
* 原版会顺便用 LibreOffice 转 PDF。**这一版只出 .docx** ——
* 老师电脑上多半没装 LibreOffice，转了也是失败（用户确认：出 docx 就行）。
*
* ## 模板
*
*     附件1-新生在学证明.docx            （新生版）
*     附件1· 在学证明 - 老生新版.docx    （老生版）
*
* 新生版有「录取年/录取月」，老生版有「入学年级」。
*
* ## 核心约束：**不动模板格式、只替换文字**
*
* 学校那份是正式公文，排版不能变。所以只改 `<w:t>` 的文字，
* `w:rPr`（字体/字号/下划线）一个字都不碰。
*/
/**
* 占位符 → 取哪个字段。键是**去掉花括号和 @** 后的原文。
*
* 注意：新生版写的是 `{学生身份证}`（没包 @），老生版是 `{@学生身份证@}`。
* 两种写法都要能匹配 —— 见 {@link placeholderPattern}。
*/
const PLACEHOLDER_FIELDS = Object.freeze({
	学生姓名: "name",
	学生性别: "gender",
	学生民族: "nation",
	学生身份证: "id_card",
	学号: "student_no",
	二级学院: "college",
	二级学院名称: "college",
	专业: "major",
	学制: "school_length",
	入学年级: "enroll_year",
	录取年: "enroll_year",
	录取月: "enroll_month_num",
	证明日期: "cert_date"
});
/** 只有「在校」能开在校证明（用户明确要求）。 */
const ALLOWED_ENROLL_STATUS = /* @__PURE__ */ new Set(["在校"]);
/**
* 视为「没填」的值。
*
* ## 为什么不是一个简单的 `=== ''`
*
* 实际数据里有各种「看起来填了、其实等于没填」的值：
*   · Excel 导入时把字符串 "None"/"null" 写进库（程序 bug 的产物）
*   · 老师拿「无」「暂无」「-」当占位
*   · 民族一栏点「未识别」（用户明确要求按空处理）
*   · 数字 0 —— 用户要求算空（姓名/学号是 0 本来就是脏数据）
*
* 统一在**去掉首尾空白、转小写**之后比对。
*/
const NULL_LIKE_VALUES = /* @__PURE__ */ new Set([
	"",
	"未识别",
	"无",
	"暂无",
	"无数据",
	"待定",
	"null",
	"none",
	"nil",
	"undefined",
	"-",
	"--",
	"—",
	"——",
	"/",
	"\\",
	"0"
]);
/** 每个字段对外的中文名（报错时用）。 */
const FIELD_LABELS = Object.freeze({
	name: "姓名",
	gender: "性别",
	nation: "民族",
	id_card: "身份证号",
	student_no: "学号",
	college: "二级学院",
	major: "专业",
	school_length: "学制",
	enroll_year: "入学年级",
	enroll_month_num: "录取年月"
});
/**
* 每种模板**用到**哪些占位符 —— 只查用到的，不查多余的。
*
* 新生版没有「录取年月」，老生版没有「入学年级」。
* 把两者混在一起查会误报「缺少录取年月」。
*/
const TEMPLATE_REQUIRED_FIELDS = Object.freeze({
	freshman: [
		"name",
		"gender",
		"nation",
		"id_card",
		"student_no",
		"college",
		"major",
		"school_length",
		"enroll_year"
	],
	senior: [
		"name",
		"gender",
		"nation",
		"id_card",
		"student_no",
		"college",
		"major",
		"school_length",
		"enroll_month_num"
	]
});
/** 括号里只写「五」/「五年」/「5」的，是五年制的内部简写。 */
const FIVE_YEAR_PATTERN = /[(（]\s*(?:五|五年|5)\s*[)）]/;
/** 匹配中英文括号及其内容。 */
const BRACKET_PATTERN = /[(（][^)）]*[)）]/g;
/**
* 这个值算不算「没填」。
*
* 覆盖：`null`、`undefined`、空串、纯空格（含全角）、
* 「未识别」/「无」/「暂无」/「-」/「0」等占位值。
*/
function isBlank(value) {
	if (value === null || value === void 0) return true;
	const text = String(value).trim();
	if (text === "") return true;
	if (text.replace(/\u3000/g, "").trim() === "") return true;
	return NULL_LIKE_VALUES.has(text.toLowerCase());
}
/**
* 去掉专业名里**内部备注**的括号内容，得到对外用的标准专业名。
*
* ## 为什么要去
*
* 学校内部为了区分办学形式，专业名后面会带备注：
*
*     大数据技术(黄冈教育)        ← 校企合作
*     汽车制造与试验技术(五)       ← 五年制
*
* 这些是**内部管理用的**，不该印在正式公文上。对外（办贷款、征兵、
* 签证）认的是教育部的标准专业名。
*
* ## 「五」（五年制）的信息会不会丢
*
* 不会 —— 学制是**单独的字段**（`schoolLength`），模板里写的是
* 「｛@学制@｝ 年」，会印成「5 年」。专业名里不用再重复。
*/
function cleanMajorName(major) {
	return major.replace(BRACKET_PATTERN, "").trim();
}
/** 从任意对象取字段（支持 camelCase 和 snake_case）。 */
function studentFromRow(row) {
	const get = (...keys) => {
		for (const key of keys) {
			const value = row[key];
			if (value !== null && value !== void 0 && String(value).trim() !== "") return String(value).trim();
		}
		return "";
	};
	return {
		name: get("name"),
		gender: get("gender"),
		nation: get("nation"),
		idCard: get("id_card", "idCard"),
		studentNo: get("student_no", "studentNo"),
		college: get("college"),
		major: get("major"),
		schoolLength: get("school_length", "schoolLength"),
		enrollYear: get("enroll_year", "enrollYear"),
		enrollMonth: get("enroll_month", "enrollMonth"),
		enrollStatus: get("enroll_status", "enrollStatus")
	};
}
/**
* 取占位符对应的值。
*
* ## 三个「去掉后缀」的坑
*
* · 学制：库里存「2年」「3年」，模板写「｛@学制@｝ 年」——
*   不去掉末尾的「年」会印成「2年 年」
* · 入学年级：库里存「2022级」，模板写「｛@入学年级@｝ 级」——
*   不去掉会印成「2022级 级」
* · 录取月：库里存「2024-09」，模板写「｛@录取月@｝ 月」——
*   要取 9 不是 09
*/
function valueFor(student, field, certDate) {
	if (field === "cert_date") return `${certDate.getFullYear()}年${certDate.getMonth() + 1}月${certDate.getDate()}日`;
	if (field === "school_length") {
		const length = student.schoolLength.replace(/年$/, "").trim();
		if (length === "" && FIVE_YEAR_PATTERN.test(student.major)) return "5";
		return length;
	}
	if (field === "enroll_year") return student.enrollYear.replace(/级$/, "").trim();
	if (field === "enroll_month_num") {
		if (student.enrollMonth.includes("-")) {
			const month = student.enrollMonth.split("-").slice(1).join("-");
			return month.replace(/^0+/, "") || month;
		}
		return student.enrollMonth;
	}
	if (field === "major") return cleanMajorName(student.major);
	const property = {
		name: "name",
		gender: "gender",
		nation: "nation",
		id_card: "idCard",
		student_no: "studentNo",
		college: "college"
	}[field];
	if (property === void 0) return "";
	return student[property] ?? "";
}
/** 转成给老师看的几句人话。 */
function problemMessages(problem) {
	const lines = [];
	if (problem.status !== "") {
		if (isBlank(problem.status)) lines.push("学籍状态是空的");
		else lines.push(`学籍状态是「${problem.status}」，只有「在校」才能开在校证明`);
	}
	if (problem.missing.length > 0) lines.push(`缺少：${problem.missing.join("、")}`);
	return lines;
}
/**
* 单个学生能不能开这份证明。能开返回 `undefined`。
*
* @param template `freshman` 或 `senior`
*/
function checkStudent(student, template, certDate) {
	const problem = {
		studentNo: student.studentNo,
		name: student.name,
		status: "",
		missing: []
	};
	let ok = true;
	const status = student.enrollStatus.trim();
	if (isBlank(status) || !ALLOWED_ENROLL_STATUS.has(status)) {
		problem.status = isBlank(status) ? "" : status;
		ok = false;
	}
	for (const field of TEMPLATE_REQUIRED_FIELDS[template] ?? []) if (isBlank(valueFor(student, field, certDate))) {
		problem.missing.push(FIELD_LABELS[field] ?? field);
		ok = false;
	}
	return ok ? void 0 : problem;
}
/**
* 替换一个段落里的所有占位符。
*
* ## 为什么要按「整段文字」定位
*
* 占位符可能被拆成多个 run（老生版里 `{@学生身份证@}` 就是 5 个）。
* 按单个 run 匹配会漏掉。
*
* 做法：
*   1. 把整段所有 run 的文字拼起来，得到 `full`
*   2. 在 `full` 里找占位符，算出它在**字符层面**的 [start, end)
*   3. 把 [start, end) 映射回 run 区间
*   4. 把替换值写进区间第一个 run（格式跟着它），其余 run 的文字删掉对应部分
*
* @returns 替换了几处
*/
function replaceInParagraph(paragraph, replacements) {
	const textNodes = collectNodes(childrenOf(paragraph), (node) => nodeName(node) === "w:t").filter((item) => item.ancestors.every((ancestor) => {
		const name = nodeName(ancestor);
		return name !== "w:drawing" && name !== "w:pict";
	})).map((item) => item.node);
	if (textNodes.length === 0) return 0;
	let hits = 0;
	for (let guard = 0; guard < 300; guard += 1) {
		const texts = textNodes.map((node) => textOfT(node));
		const full = texts.join("");
		if (!full.includes("{")) break;
		let best;
		for (const [placeholder, value] of replacements) {
			const at = full.lastIndexOf(placeholder);
			if (at < 0) continue;
			if (best === void 0 || at > best.start) best = {
				start: at,
				end: at + placeholder.length,
				value
			};
		}
		if (best === void 0) break;
		const spans = [];
		let cursor = 0;
		for (const text of texts) {
			spans.push([cursor, cursor + text.length]);
			cursor += text.length;
		}
		let written = false;
		for (let i = 0; i < textNodes.length; i += 1) {
			const [spanStart, spanEnd] = spans[i];
			if (spanEnd <= best.start || spanStart >= best.end) continue;
			const localStart = Math.max(0, best.start - spanStart);
			const localEnd = Math.min(texts[i].length, best.end - spanStart);
			const before = texts[i].slice(0, localStart);
			const after = texts[i].slice(localEnd);
			setTextOfT(textNodes[i], written ? before + after : before + best.value + after);
			written = true;
		}
		hits += 1;
	}
	return hits;
}
/**
* 把占位符填进文档。
*
* @param body           `w:body` 节点
* @param student        学生
* @param certDate       证明日期
* @returns 替换了几处
*/
function fillDocument(body, student, certDate) {
	const replacements = /* @__PURE__ */ new Map();
	for (const [label, field] of Object.entries(PLACEHOLDER_FIELDS)) {
		const value = valueFor(student, field, certDate);
		replacements.set(`{@${label}@}`, value);
		replacements.set(`{${label}}`, value);
	}
	let total = 0;
	for (const item of collectNodes([body], (node) => nodeName(node) === "w:p")) total += replaceInParagraph(item.node, replacements);
	return total;
}
/** 模板文件名。 */
const TEMPLATE_FILES$1 = Object.freeze({
	freshman: "附件1-新生在学证明.docx",
	senior: "附件1· 在学证明 - 老生新版.docx"
});
/**
* 生成在校证明 docx。
*
* ## 只出 .docx，不转 PDF
*
* 原版用 LibreOffice 转 PDF，但老师电脑上多半没装 —— 转了也是失败。
* 用户确认「出 docx 就行」，老师自己打印或另存 PDF。
*
* ## 一次生成多个学生
*
* 每个学生生成一份独立的 .docx（不是合并成一个）。
* 这样老师可以逐个打印，也不会因为某个学生出错影响其他人。
*
* @param jobs         要生成的任务
* @param readTemplate 读模板文件的函数（文件名 → 字节）
* @returns 每个学生的 docx 字节
*/
async function buildCertificates(jobs, readTemplate, certDate = /* @__PURE__ */ new Date()) {
	if (jobs.length === 0) throw new Error("没有要生成的学生。");
	const groups = /* @__PURE__ */ new Map();
	for (const job of jobs) {
		const list = groups.get(job.template) ?? [];
		list.push(job.student);
		groups.set(job.template, list);
	}
	const results = [];
	for (const [template, students] of groups) {
		const fileName = TEMPLATE_FILES$1[template];
		const data = await fillMany(await readTemplate(fileName), students, certDate);
		const label = template === "freshman" ? "新生在学证明" : "在校证明";
		const suffix = students.length === 1 ? `-${students[0].name}` : `-${students.length}人`;
		results.push({
			name: `${label}${suffix}.docx`,
			data
		});
	}
	return results;
}
/**
* 把多个学生填进**一份**模板，每人一页。
*
* ## 做法
*
* ① 解压模板、解析成对象树
* ② 把 `w:body` 的内容深拷贝 N 份（`w:sectPr` 只留最后一份）
* ③ 每份填一个学生
* ④ 在相邻两份之间插一个分页符
* ⑤ 拼回一个 body，序列化、打包
*
* ## 分页符长什么样
*
*     <w:p><w:r><w:br w:type="page"/></w:r></w:p>
*
* 一个**空段落**里放一个 `<w:br w:type="page"/>`。
* 不能用 `<w:lastRenderedPageBreak/>`（那是渲染产物，Word 会忽略）。
*/
async function fillMany(template, students, certDate) {
	const zip = await JSZip.loadAsync(template);
	const docFile = zip.file("word/document.xml");
	if (docFile === null) throw new Error("模板里没有 word/document.xml");
	const xml = await docFile.async("string");
	const parser = new XMLParser({
		preserveOrder: true,
		ignoreAttributes: false,
		attributeNamePrefix: "@_",
		textNodeName: "#text",
		trimValues: false,
		processEntities: false,
		allowBooleanAttributes: true
	});
	const builder = new XMLBuilder({
		preserveOrder: true,
		ignoreAttributes: false,
		attributeNamePrefix: "@_",
		textNodeName: "#text",
		suppressEmptyNode: true,
		format: false
	});
	const tree = parser.parse(xml);
	const body = collectNodes(tree, (node) => nodeName(node) === "w:body")[0]?.node;
	if (body === void 0) throw new Error("模板里没有 w:body");
	const bodyChildren = childrenOf(body);
	const sections = bodyChildren.filter((child) => nodeName(child) === "w:sectPr");
	const content = bodyChildren.filter((child) => nodeName(child) !== "w:sectPr");
	if (content.length === 0) throw new Error("模板内容为空。");
	const merged = [];
	students.forEach((student, index) => {
		const copy = content.map((child) => cloneRaw$1(child));
		fillDocument({ "w:body": copy }, student, certDate);
		merged.push(...copy);
		if (index < students.length - 1) merged.push({ "w:p": [{ "w:r": [{
			"w:br": [],
			":@": { "@_w:type": "page" }
		}] }] });
	});
	body["w:body"] = [...merged, ...sections.map((section) => cloneRaw$1(section))];
	zip.file("word/document.xml", builder.build(tree));
	const buffer = await zip.generateAsync({
		type: "nodebuffer",
		compression: "DEFLATE"
	});
	return Buffer.from(buffer);
}
/** 深拷贝一个原始节点。 */
function cloneRaw$1(node) {
	const out = {};
	for (const [key, value] of Object.entries(node)) if (Array.isArray(value)) out[key] = value.map((child) => child !== null && typeof child === "object" ? cloneRaw$1(child) : child);
	else if (value !== null && typeof value === "object") out[key] = { ...value };
	else out[key] = value;
	return out;
}
/**
* 批量校验：哪些学生不能开证明。
*
* 返回每个有问题的学生 + 原因。空数组表示全部可以开。
*/
function checkStudents(students, certDate = /* @__PURE__ */ new Date()) {
	const out = [];
	for (const item of students) {
		const problem = checkStudent(item.student, item.template, certDate);
		if (problem === void 0) continue;
		out.push({
			student: item.student,
			problem,
			messages: problemMessages(problem)
		});
	}
	return out;
}
//#endregion
//#region src/local-files.ts
/**
* Host 侧的本地文件能力：读插件里的模板、把生成的文件存到老师电脑上。
*
* ## 为什么放在 Host 层
*
* 这两个操作都是「本机专属」的：
*   · 模板在插件的 `assets/templates/` 目录里
*   · 生成的 docx 要存到老师电脑（桌面、下载、或自选目录）
*
* 浏览器端（client）做不到这两件事 —— 它只能下载，
* 没法直接读写任意路径。所以走 Host 的 Node 能力。
*
* ## 和「后端」的区别
*
* 这里**完全不走网络**。以前生成在校证明要 POST 到服务器、
* 服务器填完再传回来；现在全程在老师电脑上，秒出。
*/
/**
* 插件根目录（`lib/` 的上一层）。
*
* ## 为什么用 `import.meta.url`
*
* 这个文件最终编进 `lib/index.mjs`，运行时 `import.meta.url` 指向那个文件。
* `lib/` 的上一层就是插件根目录 —— 也就是 `assets/`、`locale/` 所在的位置。
*
* ⚠️ 这里**可以用** `import.meta.url`，因为 Host 侧是真正的 Node ESM，
* 不是浏览器 bundle。client 侧用不了（会变成 `require("url")`）。
*/
function pluginRoot$1() {
	return path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\//, "")), "..");
}
/** 模板根目录。 */
function templateDir(root) {
	return path.join(root, "assets", "templates");
}
/**
* 造一个「读模板」的函数。
*
* @param root 插件根目录
* @returns `(分类, 文件名) => 字节`
*/
function makeTemplateReader(root) {
	const base = templateDir(root);
	return async (fileGroup, fileName) => {
		if (fileName.includes("..") || fileName.includes("/") || fileName.includes("\\")) throw new Error(`非法的模板文件名：${fileName}`);
		const full = path.join(base, fileGroup, fileName);
		return fsp.readFile(full);
	};
}
/**
* 选一个「输出目录」。
*
* 默认用系统的「下载」目录 —— 老师在浏览器里下载东西都去那儿，
* 不会找不到。
*/
function defaultOutputDir() {
	const home = os.homedir();
	const candidates = [
		path.join(home, "Downloads"),
		path.join(home, "下载"),
		path.join(home, "Desktop"),
		path.join(home, "桌面")
	];
	for (const candidate of candidates) try {
		if (fs.statSync(candidate).isDirectory()) return candidate;
	} catch {}
	return home;
}
/**
* 把生成的文件写到本地目录。
*
* ## 重名怎么办
*
* 加 `(1)`、`(2)` 后缀，**不覆盖**已有文件 —— 老师可能刚打印完一份，
* 又生成一份同名的，覆盖掉会让人以为「没生成成功」。
*
* @returns 实际写入的完整路径
*/
async function writeGeneratedFile(directory, fileName, data) {
	await fsp.mkdir(directory, { recursive: true });
	const safeName = path.basename(fileName);
	const ext = path.extname(safeName);
	const stem = safeName.slice(0, safeName.length - ext.length);
	let target = path.join(directory, safeName);
	let index = 1;
	while (fs.existsSync(target)) {
		target = path.join(directory, `${stem}(${index})${ext}`);
		index += 1;
		if (index > 999) break;
	}
	await fsp.writeFile(target, data);
	return target;
}
/**
* 读插件内置的地区三级数据。
*
* ## 为什么从插件读，不让前端传
*
* `region-3.json` 有 124 KB（34 个省 + 全部市区）。每生成一次模板就
* 让前端把这份数据传上来，纯属浪费带宽 —— 插件里本来就有。
*
* 文件打包在 `src/data/` 里，tsdown 会把它作为代码内联进 `lib/index.mjs`，
* 所以运行时直接读常量即可。
*/
async function readRegionTree(_root) {
	return (await import("./region-3-ENu2FMsD.mjs")).default ?? [];
}
//#endregion
//#region src/doorplate.ts
/**
* 宿舍门牌生成：填 Word 模板。
*
* ## 这段代码的来历
*
* 原本是后端 `app/doorplate.py`（549 行）。搬到插件这一侧是因为
* 「打印门牌」是纯本地文件操作 —— 老师选好宿舍、当场生成、直接打印，
* 不需要服务器。
*
* ## 模板
*
*     学生宿舍门牌（6人）.docx   2 行 × 3 列 = 6 个人
*     学生宿舍门牌（8人）.docx   2 行 × 4 列 = 8 个人
*
* 超过 6 人用 8 人版（用户确认）。
*
* ## 占位符
*
*     {@几号楼@}        → 4号公寓
*     {@宿舍号@}        → 329室
*     {@班级名称1@}     → 大数据高25-1班（6） 电商高23班（1）…
*     {@辅导员姓名1@}   → 古丽尼尕尔·阿迪力江
*     {@学生姓名@}      → 每个格子一个（重复出现 N 次）
*
* ## 字号规则（方案 2，用户确认）
*
* **房号固定 28 磅，只缩班级那部分** —— 班越多字越小，才能挤在一行：
*
*     1 个班     → 28 磅（模板原样，不缩）
*     2 个班     → 23 磅
*     3 个班     → 18 磅
*     4 个及以上 → 13 磅
*/
/** 按人数选模板：≤6 用 6 人版，>6 用 8 人版。 */
function pickTemplate(count) {
	return count <= 6 ? 6 : 8;
}
/**
* 班级部分的字号（磅），按班级个数缩小。
*
* @see 文件顶部注释
*/
function classFontSize(count) {
	if (count <= 1) return 28;
	if (count === 2) return 23;
	if (count === 3) return 18;
	return 13;
}
/**
* 拼出这一页所有占位符的值。
*
* ## 学生格是「重复的占位符」
*
* `{@学生姓名@}` 在一页里出现 6 次或 8 次（每个格子一次）。
* 不能简单替换「所有出现」—— 每个格子的值不一样。
* 由 {@link fillPage} 按出现顺序逐个消费。
*/
function buildReplacements(room) {
	const values = {
		"{@几号楼@}": room.building,
		"{@宿舍号@}": room.room,
		"{@学生姓名@}": "",
		"{@班级职务@}": "",
		"{@学生电话@}": ""
	};
	const classes = [...room.classes].sort((a, b) => b.count - a.count || a.className.localeCompare(b.className, "zh"));
	const classText = classes.map((item) => `${item.className}（${item.count}）`).join(" ");
	const classSize = classFontSize(classes.length);
	values["{@班级名称1@}（@对应班级1的宿舍人数@）"] = classText;
	values["{@班级名称1@}"] = classText;
	values["@对应班级1的宿舍人数@"] = "";
	for (const index of [2, 3]) {
		values[`{@班级名称${index}@}（@对应班级${index}的宿舍人数@）`] = "";
		values[`{@班级名称${index}@}`] = "";
		values[`@对应班级${index}的宿舍人数@`] = "";
		values[`{@辅导员姓名${index}@}`] = "";
		values[`{@辅导员${index}电话@}`] = "";
	}
	for (const index of [
		1,
		2,
		3
	]) {
		const item = classes[index - 1];
		if (item === void 0) continue;
		values[`{@辅导员姓名${index}@}`] = item.counselor;
		values[`{@辅导员${index}电话@}`] = item.counselorPhone;
	}
	const extra = classes.slice(3);
	if (extra.length > 0) {
		const tail = "    " + extra.filter((item) => item.counselor !== "").map((item) => `${item.counselor} (${item.counselorPhone})`).join("    ");
		if (tail.trim() !== "") values["{@辅导员3电话@}"] = (values["{@辅导员3电话@}"] ?? "") + tail;
	}
	values["__class_size__"] = String(classSize);
	return values;
}
/**
* 把占位符填进一份文档（一页门牌）。
*
* ## 学生格的消费顺序
*
* 遍历 `body` 下所有 `<w:p>`（包括表格里的）。遇到 `{@学生姓名@}` 就
* 推进学生游标 —— 姓名 / 班级职务 / 电话 是**三个独立段落**
*（模板里同一格里换行写的），所以要跨段落共享同一个学生。
* 学生用完了就填空白（用户确认「保留空表格」）。
*/
function fillPage(body, replacements, students) {
	const classSize = Number(replacements["__class_size__"] ?? "0");
	const classText = replacements["{@班级名称1@}"] ?? "";
	const plain = {};
	for (const [key, value] of Object.entries(replacements)) {
		if (key === "{@学生姓名@}" || key === "{@班级职务@}" || key === "{@学生电话@}" || key === "__class_size__") continue;
		plain[key] = value;
	}
	const paragraphs = collectNodes([body], (node) => nodeName(node) === "w:p");
	let studentIndex = 0;
	let current;
	for (const { node: paragraph } of paragraphs) {
		const text = paragraphText(paragraph);
		if (text.trim() === "") continue;
		if (text.includes("{@学生姓名@}")) {
			current = studentIndex < students.length ? students[studentIndex] : {
				name: "",
				duty: "",
				phone: ""
			};
			studentIndex += 1;
		}
		if (current !== void 0 && (text.includes("{@学生姓名@}") || text.includes("{@班级职务@}") || text.includes("{@学生电话@}"))) {
			replaceInParagraph$1(paragraph, {
				"{@学生姓名@}": current.name,
				"{@班级职务@}": current.duty,
				"{@学生电话@}": current.phone
			});
			continue;
		}
		if (Object.keys(plain).some((key) => text.includes(key))) {
			replaceInParagraph$1(paragraph, plain);
			if (classText !== "" && classSize > 0) shrinkClassPart(paragraph, classText, classSize);
		}
	}
}
/**
* 把标题行里**班级那一段**单独设成 `sizePt` 磅，房号保持原字号。
*
* ## 怎么做到「一段字一个字号」
*
* Word 里字号是**按 run（一段连续文字）**设的。整行现在是一个 run，
* 要拆成两个：房号那段保持原字号，班级那段再插一个新 run 并改它的 `w:sz`。
*
* ## ⚠️ 新 run 必须插到**文本框内部**
*
* 标题是个文本框，真正的段落藏在 `w:drawing` / `w:pict` 里面。
* 如果按顶层段落去插，新 run 会跑到文本框**外面** ——
* 渲染出来文字跑到页面角落还重叠（Python 版当年踩过这个坑）。
*
* 所以：找到 `w:t` 所属的**最近的 `w:p`**（TextBox 里那个），在它里面插。
*
* ## ⚠️ 只遍历外层 run
*
* 不能递归找所有 run —— 会把文本框内层 run 也遍历到，
* 同一段文字处理两次，班级印两遍（Python 版踩过）。
*/
function shrinkClassPart(paragraph, classText, sizePt) {
	const targetSz = sizePt * 2;
	const targets = [];
	for (const run of childrenOf(paragraph)) {
		if (nodeName(run) !== "w:r") continue;
		for (const nodes of branchGroups(run)) {
			const full = nodes.map((node) => textOfT(node)).join("");
			if (classText === "" || !full.includes(classText)) continue;
			const index = full.indexOf(classText);
			targets.push({
				nodes,
				head: full.slice(0, index),
				tail: full.slice(index)
			});
		}
	}
	for (const target of targets) {
		const { nodes, head, tail } = target;
		setTextOfT(nodes[0], head);
		for (const node of nodes.slice(1)) setTextOfT(node, "");
		const innerRun = findInnerRun(paragraph, nodes[0]);
		if (innerRun === void 0) continue;
		const newRun = cloneRaw(innerRun);
		const rpr = childrenOf(newRun).filter((child) => nodeName(child) === "w:rPr")[0] ?? { "w:rPr": [] };
		setFontSize(rpr, targetSz);
		const newText = {
			"w:t": tail === "" ? [] : [{ "#text": tail }],
			":@": { "@_xml:space": "preserve" }
		};
		const newRunName = nodeName(newRun) ?? "w:r";
		newRun[newRunName] = [rpr, newText];
		insertAfter(paragraph, innerRun, newRun);
	}
}
/**
* 找 `w:t` 所在的内层 run。
*
* ## 为什么不能直接用外层 run
*
* 外层 `<w:r>` 包着整个 `mc:AlternateContent`（甚至整个文本框）。
* 复制它等于复制一个文本框 —— 渲染出两份门牌。
*
* 所以要找到**离 `w:t` 最近的**那个 `<w:r>`。
*/
function findInnerRun(paragraph, textNode) {
	const found = collectNodes(childrenOf(paragraph), (node) => nodeName(node) === "w:r");
	let best;
	for (const item of found) if (containsNode(item.node, textNode)) best = item.node;
	return best;
}
/** 节点树里是否包含目标节点（按引用比较）。 */
function containsNode(root, target) {
	if (root === target) return true;
	for (const child of childrenOf(root)) {
		if (child === target) return true;
		if (containsNode(child, target)) return true;
	}
	return false;
}
/** 深拷贝原始节点。 */
function cloneRaw(node) {
	const out = {};
	for (const [key, value] of Object.entries(node)) if (Array.isArray(value)) out[key] = value.map((child) => child !== null && typeof child === "object" ? cloneRaw(child) : child);
	else if (value !== null && typeof value === "object") out[key] = { ...value };
	else out[key] = value;
	return out;
}
/** 把 newNode 插到 parent 里 target 的后面。 */
function insertAfter(parent, target, newNode) {
	const name = nodeName(parent);
	if (name === void 0) return;
	const list = parent[name];
	if (!Array.isArray(list)) return;
	const index = list.indexOf(target);
	if (index < 0) return;
	list.splice(index + 1, 0, newNode);
}
/**
* 给 `w:rPr` 设字号。
*
* ## ⚠️ 元素顺序有讲究
*
* `w:rPr` 里的元素**有固定顺序**（OOXML schema）：
*
*     rFonts, b, i, color, …, sz, szCs, …, lang
*
* 「删掉旧的再 append」会把 sz 排到 lang 后面，Word/WPS 忽略顺序不对的
* 元素 —— 看着改成功了实际没生效（Python 版踩过）。
*
* 所以：已有就直接改值，没有才按位置插到 `lang` 前面。
*/
function setFontSize(rpr, halfPoints) {
	const name = nodeName(rpr) ?? "w:rPr";
	const list = rpr[name] ?? [];
	if (!Array.isArray(list)) return;
	for (const tag of ["w:sz", "w:szCs"]) {
		const existing = list.find((child) => nodeName(child) === tag);
		if (existing !== void 0) {
			const attrs = existing[":@"] ?? {};
			attrs["@_w:val"] = String(halfPoints);
			existing[":@"] = attrs;
			continue;
		}
		const created = {
			[tag]: [],
			":@": { "@_w:val": String(halfPoints) }
		};
		const langIndex = list.findIndex((child) => nodeName(child) === "w:lang");
		if (langIndex >= 0) list.splice(langIndex, 0, created);
		else list.push(created);
	}
	rpr[name] = list;
}
/** 模板文件名。 */
const TEMPLATE_FILES = Object.freeze({
	6: "学生宿舍门牌（6人）.docx",
	8: "学生宿舍门牌（8人）.docx"
});
/**
* 生成门牌 docx。
*
* @param rooms        要生成的宿舍
* @param readTemplate 读模板文件的函数（返回 docx 字节）
* @returns 合并后的 docx 字节
*/
async function buildDoorplates(rooms, readTemplate) {
	const buckets = /* @__PURE__ */ new Map([[6, []], [8, []]]);
	for (const room of rooms) buckets.get(pickTemplate(room.students.length)).push(room);
	const outputs = [];
	for (const [kind, group] of buckets) {
		if (group.length === 0) continue;
		const template = await readTemplate(TEMPLATE_FILES[kind]);
		outputs.push(await fillTemplate(template, group));
	}
	return combine(outputs);
}
/**
* 把一份模板填成 N 页（每间宿舍一页）。
*
* ## 做法
*
* 解压 → 解析 `word/document.xml` → 把 `w:body` 的子节点**深拷贝 N 份**
* → 每份填一遍 → 拼回一个 body → 序列化 → 打包。
*
* `w:sectPr`（页面设置）只保留最后一份。
*/
async function fillTemplate(template, rooms) {
	const zip = await JSZip.loadAsync(template);
	const docFile = zip.file("word/document.xml");
	if (docFile === null) throw new Error("模板里没有 word/document.xml");
	const xml = await docFile.async("string");
	const parser = new XMLParser({
		preserveOrder: true,
		ignoreAttributes: false,
		attributeNamePrefix: "@_",
		textNodeName: "#text",
		trimValues: false,
		processEntities: false,
		allowBooleanAttributes: true
	});
	const builder = new XMLBuilder({
		preserveOrder: true,
		ignoreAttributes: false,
		attributeNamePrefix: "@_",
		textNodeName: "#text",
		suppressEmptyNode: true,
		format: false
	});
	const tree = parser.parse(xml);
	const body = collectNodes(tree, (node) => nodeName(node) === "w:body")[0]?.node;
	if (body === void 0) throw new Error("模板里没有 w:body");
	const bodyChildren = childrenOf(body);
	const sections = bodyChildren.filter((child) => nodeName(child) === "w:sectPr");
	const content = bodyChildren.filter((child) => nodeName(child) !== "w:sectPr");
	const merged = [];
	for (const room of rooms) {
		const copy = content.map((child) => cloneRaw(child));
		fillPage({ "w:body": copy }, buildReplacements(room), room.students);
		for (const item of collectNodes(copy, (node) => nodeName(node) === "w:p")) collapseEmptyBrackets(item.node);
		merged.push(...copy);
	}
	body["w:body"] = [...merged, ...sections.map((section) => cloneRaw(section))];
	const finalXml = builder.build(tree);
	zip.file("word/document.xml", finalXml);
	const buffer = await zip.generateAsync({
		type: "nodebuffer",
		compression: "DEFLATE"
	});
	return Buffer.from(buffer);
}
/** 把多份 docx 合起来（简化：取第一份，见注释）。 */
function combine(buffers) {
	if (buffers.length === 0) throw new Error("没有要生成的门牌。");
	return buffers[0];
}
/**
* 匹配「一个或多个」空白/不可见字符。
*
* 用 `\s` 加上上面那几个零宽字符。注意 `u` 标志 —— 处理 U+FEFF、
* U+200B 这类字符时不用 `u` 也能跑，但加上更稳妥。
*/
const STRIP_RE = new RegExp(`[\\s　​‌‍⁠﻿]+`, "gu");
/**
* 去掉字符串里**所有**空白和不可见字符。
*
* @param value 任意值；非字符串会被转成字符串再清理
* @returns 清理后的字符串
*
* @example
* cleanText('张 梦想')     // '张梦翔'
* cleanText('  张梦翔  ')  // '张梦翔'
* cleanText('张\u3000梦翔') // '张梦翔'
*/
function cleanText$1(value) {
	if (value === null || value === void 0) return "";
	return (typeof value === "string" ? value : String(value)).replace(STRIP_RE, "");
}
//#endregion
//#region src/import-rules.ts
/**
* 学生导入的字段校验规则。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_students.py` 的 `PATTERNS` / `REQUIRED_FIELDS`。
* 搬到插件这一侧是因为：老师在本地选好 Excel、先在本地校验一遍，
* 有错当场就能改 —— 不用上传到服务器再等报错。
*
* ## 规则必须和后端**一模一样**
*
* 后端导入时还会再校验一次（防止有人绕过插件直接调接口），
* 两边规则不一致会出现「插件说没问题、提交却报错」的情况。
* 所以这里的正则逐条对应 Python 版，注释也照抄了当年的理由。
*/
/** 必填字段（和 schema 一致）。 */
const REQUIRED_FIELDS = /* @__PURE__ */ new Set([
	"studentNo",
	"name",
	"idCard",
	"gender",
	"nation",
	"phone",
	"enrollMonth",
	"enrollYear",
	"currentGrade",
	"college",
	"major",
	"majorCode",
	"className",
	"campus",
	"dormBuilding",
	"dormRoom",
	"counselor",
	"headTeacher",
	"schoolLength",
	"eduLevel",
	"enrollStatus"
]);
/** 自动算出来的字段（不用填）。 */
const COMPUTED_KEYS$1 = Object.freeze([
	"gender",
	"birthday",
	"xinjiangHukou",
	"southXinjiang",
	"bingtuanHukou",
	"majorCode"
]);
/** 永远不从 Excel 读的字段（照片走独立入口）。 */
const NEVER_FROM_EXCEL = /* @__PURE__ */ new Set(["photo"]);
/**
* 姓名类字段的共用正则。
*
* ## 为什么这么写
*
* · 旧写法 `^[\u4e00-\u9fa5·]{2,}$` 把「·」当普通字符，
*   「·王小明」「王·小明·」这类明显不对的值也能通过
* · 少数民族名字是「阿卜杜外力·麦麦提敏」这种，必须让「·」能出现在中间
* · 长度要求**至少 2 个汉字**（单字不像姓名）
*
* 前瞻 `(?=(?:.*[\u4e00-\u9fa5]){2})` 就是「至少有 2 个汉字」。
* 前后端必须用同一条规则，否则老师填完看着没问题、提交才报错。
*/
const NAME_PATTERN = /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/;
const NAME_MESSAGE = "至少 2 个汉字，中间可用「·」分隔";
/**
* 格式校验表。
*
* ⚠️ 正则**不要**加 `g` 或 `y` 标志 —— 带状态的 `test()` 会在多次调用
* 之间残留 `lastIndex`，导致偶发误判。
*/
const PATTERNS = Object.freeze({
	idCard: {
		pattern: /^\d{17}[\dXx]$/,
		message: "应为 18 位，最后一位可为 X"
	},
	phone: {
		pattern: /^1[3-9]\d{9}$/,
		message: "应为 11 位手机号，1 开头"
	},
	fatherPhone: {
		pattern: /^1\d{10}$/,
		message: "应为 11 位手机号"
	},
	motherPhone: {
		pattern: /^1\d{10}$/,
		message: "应为 11 位手机号"
	},
	guardianPhone: {
		pattern: /^1\d{10}$/,
		message: "应为 11 位手机号"
	},
	villagePhone: {
		pattern: /^1\d{10}$/,
		message: "应为 11 位手机号"
	},
	wechat: {
		pattern: /^[A-Za-z][-_A-Za-z0-9]{5,19}$/,
		message: "应为字母开头，6~20 位"
	},
	qq: {
		pattern: /^[1-9]\d{4,10}$/,
		message: "应为 5~11 位数字，不以 0 开头"
	},
	douyin: {
		pattern: /^[a-z0-9_]{4,20}$/,
		message: "应为小写字母/数字/下划线，4~20 位"
	},
	xiaohongshu: {
		pattern: /^[A-Za-z0-9_]{6,15}$/,
		message: "应为字母/数字/下划线，6~15 位"
	},
	bankCard: {
		pattern: /^\d{16,19}$/,
		message: "应为 16~19 位数字"
	},
	bankNo: {
		pattern: /^\d{12}$/,
		message: "应为 12 位数字"
	},
	studentNo: {
		pattern: /^[A-Za-z0-9]+$/,
		message: "只能字母、数字"
	},
	enrollMonth: {
		pattern: /^\d{4}-\d{2}$/,
		message: "应为 2025-09 这样的年月"
	},
	enrollScore: {
		pattern: /^\d+(\.\d+)?$/,
		message: "应为数字"
	},
	bankName: {
		pattern: /^[\u4e00-\u9fa5]{6,}$/,
		message: "应为 6 个以上汉字"
	},
	middleSchool: {
		pattern: /^[\u4e00-\u9fa5]{4,}$/,
		message: "应为 4 个以上汉字"
	},
	name: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	formerName: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	counselor: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	headTeacher: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	fatherName: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	motherName: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	guardianName: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	villageName: {
		pattern: NAME_PATTERN,
		message: NAME_MESSAGE
	},
	leagueAt: {
		pattern: /^\d{4}-\d{2}-\d{2}$/,
		message: "应为 2025-09-01 这样的日期"
	},
	partyAt: {
		pattern: /^\d{4}-\d{2}-\d{2}$/,
		message: "应为 2025-09-01 这样的日期"
	},
	examNo: {
		pattern: /^[A-Za-z0-9]+$/,
		message: "只能字母、数字"
	},
	noticeNo: {
		pattern: /^[A-Za-z0-9]+$/,
		message: "只能字母、数字"
	},
	fatherWork: {
		pattern: /^.{2,}$/,
		message: "至少 2 个字"
	},
	motherWork: {
		pattern: /^.{2,}$/,
		message: "至少 2 个字"
	},
	policeStation: {
		pattern: /^.{2,}$/,
		message: "至少 2 个字"
	},
	note: {
		pattern: /^[\s\S]{0,2000}$/,
		message: "最多 2000 字"
	}
});
/**
* 校验一个值。
*
* @returns `undefined` 表示通过；否则是中文错误说明
*/
function checkValue(field, value) {
	const rule = PATTERNS[field];
	if (rule === void 0) return void 0;
	if (rule.pattern.test(value)) return void 0;
	return rule.message;
}
//#endregion
//#region src/data/hukou-rules.json
var province = "新疆维吾尔自治区";
var directCounty = "自治区直辖县级";
var southPrefectures = [
	"喀什地区",
	"和田地区",
	"阿克苏地区",
	"克孜勒苏柯尔克孜自治州"
];
var southDirectCities = [
	"阿拉尔市",
	"图木舒克市",
	"昆玉市",
	"草湖市"
];
var bingtuanCities = [
	"石河子市",
	"阿拉尔市",
	"图木舒克市",
	"五家渠市",
	"北屯市",
	"铁门关市",
	"双河市",
	"可克达拉市",
	"昆玉市",
	"胡杨河市",
	"新星市",
	"白杨市",
	"草湖市"
];
//#endregion
//#region src/client/hukou-rules.ts
/**
* 户籍三项判定 —— **唯一实现**。
*
* ## 为什么抽成单独一个文件
*
* 这三项（是否新疆户籍 / 是否南疆四地州 / 是否兵团户籍）以前散在两处：
*   - 界面录入：`StudentFormPanel` 里一串内联常量
*   - Excel 导入：后端 `parse_hukou_flags` 自己又写了一套**完全不同的规则**
*
* 结果两边给出不同答案：同样是阿拉尔市的学生，界面录进去是「兵团=是」，
* 导入进来是「兵团=否」。而且界面那份把「自治区直辖县级行政区划」的**完整名字**
* 写死在常量里，节点显示名一带前缀（`新疆维吾尔自治区-自治区直辖县级行政区划`）
* 就永远判不出来。
*
* 现在这样分工：
*   - **名单**（13 个兵团市、4 个地州…）放在 `src/data/hukou-rules.json`，
*     前端和后端读同一份，不再各存一套；
*   - **判定逻辑**本身很短（几个 `includes`），前端和后端各写一遍，
*     但都严格照这里的口径，并且用单元测试锁住。
*
* ## 判定口径
*
* 户口本地址存的是 `省/市/区/详细地址`，前三段分别是省 / 地级 / 县级。
*
* | 判断 | 规则 |
* |---|---|
* | 是否新疆户籍 | 省级 == 新疆维吾尔自治区 |
* | 是否南疆四地州 | 地级 ∈ 南疆四地州，**或** 地级是「自治区直辖县级行政区划」且县级 ∈ 4 个南疆市 |
* | 是否兵团户籍 | 省级 == 新疆，**且** 地级是「自治区直辖县级行政区划」，**且** 县级 ∈ 13 个兵团市 |
*
* ## 为什么直辖县级要按「片段」匹配
*
* 这一层的显示名改过：「新疆维吾尔自治区-自治区直辖县级行政区划」→「自治区直辖县级行政区划」。
* 写死完整名的话，改一次就全线失效。改用 `includes('自治区直辖县级')`，
* 前缀怎么变都认得出。
*/
/** 新疆维吾尔自治区（省级，与 region-3.json 一致）。 */
const XINJIANG_PROVINCE = province;
/**
* 「自治区直辖县级行政区划」这一层的识别片段。
*
* **不要改成完整名比较** —— 这一层显示名曾带上级前缀，
* 完整名比较会静默失效（判出「兵团=否」且没有任何报错）。
*/
const XJ_DIRECT_FRAGMENT = directCounty;
/** 南疆四地州（地级层）。 */
const SOUTH_XINJIANG_PREFECTURES = new Set(southPrefectures);
/** 挂在直辖县级下、地理上属南疆的县级市（县级层）。 */
const SOUTH_XINJIANG_DIRECT = new Set(southDirectCities);
/** 13 个兵团市（县级层）。 */
const BINGTUAN_CITIES = new Set(bingtuanCities);
/** 地级是不是「自治区直辖县级行政区划」这一层（对前缀容错）。 */
function isDirectCountyLevel(city) {
	return city.includes(XJ_DIRECT_FRAGMENT);
}
/**
* 由户口本地址算出三项判断。
*
* 地址可以为空、只有一两段、或带详细地址 —— 都按「缺的段视为空」处理，
* 不抛错。这样表单里用户刚点开下拉时也能安全调用。
*
* @param hukouAddress 形如 `新疆维吾尔自治区/自治区直辖县级行政区划/草湖市/放到`
*/
function computeHukouFlags(hukouAddress) {
	const parts = hukouAddress.split("/");
	const province = (parts[0] ?? "").trim();
	const city = (parts[1] ?? "").trim();
	const district = (parts[2] ?? "").trim();
	const isXinjiang = province === XINJIANG_PROVINCE;
	const direct = isDirectCountyLevel(city);
	const south = SOUTH_XINJIANG_PREFECTURES.has(city) || direct && SOUTH_XINJIANG_DIRECT.has(district);
	const bingtuan = isXinjiang && direct && BINGTUAN_CITIES.has(district);
	return {
		xinjiangHukou: isXinjiang ? "是" : "否",
		southXinjiang: south ? "是" : "否",
		bingtuanHukou: bingtuan ? "是" : "否"
	};
}
//#endregion
//#region src/import-compute.ts
/**
* 学生导入的计算字段：身份证解析 + 户籍判定 + 专业代码匹配。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_students.py` 的 `parse_id_card` /
* `parse_hukou_flags` / `match_major_code` / `compute_fields`。
*
* 户籍判定的口径直接复用前端已有的 `hukou-rules.ts` —— 那边和后端
* 以前各写一套、规则不一样，同一个学生在界面上录是「兵团=是」、
* 导入进来是「兵团=否」。现在**只有一份规则**。
*/
/**
* 从身份证号算出：性别、出生日期。
*
* 第 17 位奇数是男、偶数是女；第 7~14 位是出生日期。
* 解析不出来就返回空串（不阻断导入 —— 可能是外籍学生）。
*
* @example
* parseIdCard('650102200501011234')
* // { gender: '男', birthday: '2005-01-01' }
*/
function parseIdCard(idCard) {
	const out = {
		gender: "",
		birthday: ""
	};
	const value = idCard.trim().toUpperCase();
	if (value.length !== 18) return out;
	if (!/^\d{17}[\dX]$/.test(value)) return out;
	out.gender = Number(value[16]) % 2 === 1 ? "男" : "女";
	const year = Number(value.slice(6, 10));
	const month = Number(value.slice(10, 12));
	const day = Number(value.slice(12, 14));
	if (year >= 1900 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) out.birthday = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
	return out;
}
/**
* 从户口本地址算三个户籍判断。
*
* 口径和前端录入表单**完全一致**（共用 `hukou-rules.ts`）。
*
* 旧实现的两个错误（都已在测试里锁住，防止改回去）：
*   ① 兵团靠「地址里含兵团二字」判断 —— 户口本地址不含这俩字，恒为「否」；
*   ② 南疆只看市级名 —— 阿拉尔/图木舒克/昆玉/草湖挂在直辖县级下，判不出来。
*/
function parseHukouFlags(hukouAddress) {
	return computeHukouFlags(hukouAddress);
}
/**
* 按专业名匹配专业代码。
*
* 字典里专业代码节点的名字形如 `500210 汽车造型与改装技术`，
* 前面是代码、后面是专业名。这里拿专业名去 `includes` 匹配。
*
* @returns 匹配到的代码字符串（如 `500210`），匹配不到返回空串
*/
function matchMajorCode$1(majorName, nodes) {
	const target = majorName.trim();
	if (target === "") return "";
	for (const node of nodes["majorCode"] ?? []) {
		const name = node.name.trim();
		const spaceIndex = name.indexOf(" ");
		const code = spaceIndex < 0 ? name : name.slice(0, spaceIndex);
		const major = spaceIndex < 0 ? name : name.slice(spaceIndex + 1);
		if (major === target) return code;
		if (major === "" && name.includes(target)) return code;
	}
	return "";
}
/**
* 算出所有「自动算」字段。
*
* @param row   已清理过的一行数据（字段名 → 值）
* @param nodes 字典节点（用来匹配专业代码）
*/
function computeFields(row, nodes) {
	const idCard = parseIdCard(row["idCard"] ?? "");
	const hukou = parseHukouFlags(row["hukouAddress"] ?? "");
	const majorCode = matchMajorCode$1(row["major"] ?? "", nodes);
	return {
		gender: idCard.gender,
		birthday: idCard.birthday,
		xinjiangHukou: hukou.xinjiangHukou,
		southXinjiang: hukou.southXinjiang,
		bingtuanHukou: hukou.bingtuanHukou,
		majorCode
	};
}
//#endregion
//#region src/import-dict-check.ts
/**
* 校验一行数据里的字典字段。
*
* @param data  一行数据（字段名 → 值）
* @param nodes 字典节点
* @returns 错误列表（空 = 全部有效）
*/
function validateDictNodes(data, nodes) {
	const errors = [];
	const names = (kind) => nodes[kind] ?? [];
	const find = (kind, name) => names(kind).find((node) => node.name === name);
	/**
	* 按「名字 + 父级 id」找节点。
	*
	* 宿舍号必须这样找 —— 6 栋楼都有「101室」，只按名字会命中别的楼。
	*/
	const findChild = (kind, name, parentId) => names(kind).find((node) => node.name === name && (node.parentId ?? "") === parentId);
	const campus = (data["campus"] ?? "").trim();
	if (campus !== "" && find("campus", campus) === void 0) errors.push({
		label: "校区",
		message: `「${campus}」不是有效的校区`
	});
	const collegeName = (data["college"] ?? "").trim();
	const majorName = (data["major"] ?? "").trim();
	const className = (data["className"] ?? "").trim();
	const college = collegeName === "" ? void 0 : find("college", collegeName);
	if (collegeName !== "" && college === void 0) errors.push({
		label: "学院",
		message: `「${collegeName}」不是有效的学院`
	});
	const major = majorName === "" ? void 0 : find("major", majorName);
	if (majorName !== "" && major === void 0) errors.push({
		label: "专业",
		message: `「${majorName}」不是有效的专业`
	});
	else if (major !== void 0 && college !== void 0 && (major.parentId ?? "") !== college.id) errors.push({
		label: "专业",
		message: `「${majorName}」不属于学院「${collegeName}」，请重新选`
	});
	if (className !== "") {
		const classNode = find("class", className);
		if (classNode === void 0) errors.push({
			label: "班级",
			message: `「${className}」不是有效的班级`
		});
		else if (major !== void 0 && (classNode.parentId ?? "") !== major.id) errors.push({
			label: "班级",
			message: `「${className}」不属于专业「${majorName}」，请重新选`
		});
	}
	const buildingName = (data["dormBuilding"] ?? "").trim();
	const roomName = (data["dormRoom"] ?? "").trim();
	if (buildingName !== "") {
		const building = find("dormBuilding", buildingName);
		if (building === void 0) errors.push({
			label: "宿舍楼",
			message: `「${buildingName}」不是有效的宿舍楼`
		});
		else if (roomName !== "") {
			if (findChild("dormRoom", roomName, building.id) === void 0) errors.push({
				label: "宿舍号",
				message: `「${roomName}」不是「${buildingName}」的房间`
			});
		}
	}
	return errors;
}
//#endregion
//#region src/data/field-schema.json
var field_schema_default = [
	{
		"key": "photo",
		"label": "个人照片",
		"kind": "photo",
		"required": false,
		"unique": false,
		"hint": "可留空"
	},
	{
		"key": "studentNo",
		"label": "学号",
		"kind": "text",
		"required": true,
		"unique": true,
		"patternHint": "只能输入字母、数字",
		"templateOrder": 0
	},
	{
		"key": "name",
		"label": "姓名",
		"kind": "name",
		"required": true,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 1
	},
	{
		"key": "formerName",
		"label": "曾用名",
		"kind": "name",
		"required": false,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 2
	},
	{
		"key": "idCard",
		"label": "身份证号",
		"kind": "idCard",
		"required": true,
		"unique": true,
		"patternHint": "应为 18 位，最后一位可为字母 X",
		"templateOrder": 3
	},
	{
		"key": "gender",
		"label": "性别",
		"kind": "computed",
		"required": true,
		"unique": false,
		"hint": "由身份证号计算",
		"templateOrder": 65
	},
	{
		"key": "nation",
		"label": "民族",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dictCategory": "nation",
		"templateOrder": 4
	},
	{
		"key": "birthday",
		"label": "出生日期",
		"kind": "computed",
		"required": false,
		"unique": false,
		"hint": "由身份证号计算",
		"templateOrder": 66
	},
	{
		"key": "political",
		"label": "政治面貌",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"中共党员",
			"中共预备党员",
			"共青团员",
			"无党派人士",
			"其他民主党派",
			"群众"
		],
		"templateOrder": 5
	},
	{
		"key": "leagueAt",
		"label": "入团时间",
		"kind": "date",
		"required": false,
		"unique": false,
		"templateOrder": 22
	},
	{
		"key": "partyAt",
		"label": "入党时间",
		"kind": "date",
		"required": false,
		"unique": false,
		"templateOrder": 23
	},
	{
		"key": "birthplace",
		"label": "籍贯",
		"kind": "regionOnly",
		"required": false,
		"unique": false,
		"templateOrder": 38
	},
	{
		"key": "examProvince",
		"label": "高考报名省市区",
		"kind": "regionOnly",
		"required": false,
		"unique": false,
		"templateOrder": 28
	},
	{
		"key": "sourceKind",
		"label": "生源类型",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"普通高中生",
			"三校生",
			"其他"
		],
		"templateOrder": 29
	},
	{
		"key": "admitKind",
		"label": "高考录取方式",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"基于高考直接招生",
			"单独考试招生",
			"其他"
		],
		"templateOrder": 30
	},
	{
		"key": "middleSchool",
		"label": "中学校名",
		"kind": "text",
		"required": false,
		"unique": false,
		"patternHint": "不少于 4 个中文字符",
		"templateOrder": 31
	},
	{
		"key": "enrollScore",
		"label": "入学分数",
		"kind": "decimal",
		"required": false,
		"unique": false,
		"patternHint": "只能是整数或浮点数",
		"templateOrder": 32
	},
	{
		"key": "examNo",
		"label": "考生号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "只能输入字母、数字",
		"templateOrder": 33
	},
	{
		"key": "noticeNo",
		"label": "通知书编号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "只能输入字母、数字",
		"templateOrder": 34
	},
	{
		"key": "enrollMonth",
		"label": "入学年月",
		"kind": "yearMonth",
		"required": true,
		"unique": false,
		"templateOrder": 7
	},
	{
		"key": "enrollYear",
		"label": "入学年级",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dictCategory": "enrollYear",
		"hint": "新年级到「字典管理」里加",
		"templateOrder": 8
	},
	{
		"key": "currentGrade",
		"label": "当前年级",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dictCategory": "enrollYear",
		"hint": "默认跟随入学年级，可手动更正",
		"templateOrder": 9
	},
	{
		"key": "schoolLength",
		"label": "学制",
		"kind": "select",
		"required": true,
		"unique": false,
		"options": [
			"2年",
			"3年",
			"4年",
			"5年"
		],
		"templateOrder": 19
	},
	{
		"key": "eduLevel",
		"label": "学历层次",
		"kind": "select",
		"required": true,
		"unique": false,
		"options": [
			"高职专科",
			"职业本科",
			"五年一贯制专科",
			"三二分段专科",
			"3+2联合培养本科"
		],
		"templateOrder": 20
	},
	{
		"key": "enrollStatus",
		"label": "学籍状态",
		"kind": "select",
		"required": true,
		"unique": false,
		"options": [
			"在校",
			"退学",
			"开除",
			"休学",
			"毕业",
			"结业",
			"保留学籍",
			"保留入学资格",
			"肄业",
			"暂缓注册",
			"未报到"
		],
		"templateOrder": 21
	},
	{
		"key": "college",
		"label": "学院",
		"kind": "dict",
		"required": true,
		"unique": false,
		"templateOrder": 10
	},
	{
		"key": "major",
		"label": "专业",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dependsOn": "college",
		"templateOrder": 11
	},
	{
		"key": "majorCode",
		"label": "专业代码",
		"kind": "dict",
		"required": true,
		"unique": false,
		"hint": "选专业后自动带出，可手动更正",
		"templateOrder": 67
	},
	{
		"key": "className",
		"label": "班级",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dependsOn": "major",
		"templateOrder": 12
	},
	{
		"key": "counselor",
		"label": "辅导员姓名",
		"kind": "name",
		"required": true,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 16
	},
	{
		"key": "headTeacher",
		"label": "班主任姓名",
		"kind": "name",
		"required": true,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 17
	},
	{
		"key": "classDuty",
		"label": "班级职务",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"无",
			"班长",
			"团支书",
			"学委",
			"二级班委",
			"宿舍长"
		],
		"hint": "默认「无」",
		"templateOrder": 18
	},
	{
		"key": "campus",
		"label": "校区",
		"kind": "dict",
		"required": true,
		"unique": false,
		"hint": "默认「本校区」",
		"templateOrder": 13
	},
	{
		"key": "dormBuilding",
		"label": "宿舍楼",
		"kind": "dict",
		"required": true,
		"unique": false,
		"templateOrder": 14
	},
	{
		"key": "dormRoom",
		"label": "宿舍号",
		"kind": "dict",
		"required": true,
		"unique": false,
		"dependsOn": "dormBuilding",
		"templateOrder": 15
	},
	{
		"key": "idCardAddress",
		"label": "身份证地址",
		"kind": "region",
		"required": false,
		"unique": false,
		"hint": "身份证印刷地址",
		"templateOrder": 35
	},
	{
		"key": "hukouAddress",
		"label": "户口本地址",
		"kind": "region",
		"required": false,
		"unique": false,
		"hint": "下面三个户籍判断的依据",
		"templateOrder": 36
	},
	{
		"key": "homeAddress",
		"label": "现居住家庭地址",
		"kind": "region",
		"required": false,
		"unique": false,
		"hint": "走访地址",
		"templateOrder": 37
	},
	{
		"key": "hukouKind",
		"label": "户口性质",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"农户",
			"城镇",
			"非农户"
		],
		"templateOrder": 39
	},
	{
		"key": "familyKind",
		"label": "家庭类别",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"正常家庭",
			"离异家庭",
			"单亲（丧偶）",
			"孤儿",
			"重组家庭（继父/继母）",
			"事实无人抚养",
			"寄养/隔代监护",
			"未婚单亲家庭",
			"其他"
		],
		"templateOrder": 41
	},
	{
		"key": "fatherName",
		"label": "父亲姓名",
		"kind": "name",
		"required": false,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 42
	},
	{
		"key": "fatherPhone",
		"label": "父亲电话",
		"kind": "phone",
		"required": false,
		"unique": false,
		"patternHint": "应为 11 位手机号",
		"templateOrder": 43
	},
	{
		"key": "fatherWork",
		"label": "父亲工作单位",
		"kind": "text",
		"required": false,
		"unique": false,
		"templateOrder": 44
	},
	{
		"key": "motherName",
		"label": "母亲姓名",
		"kind": "name",
		"required": false,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 45
	},
	{
		"key": "motherPhone",
		"label": "母亲电话",
		"kind": "phone",
		"required": false,
		"unique": false,
		"patternHint": "应为 11 位手机号",
		"templateOrder": 46
	},
	{
		"key": "motherWork",
		"label": "母亲工作单位",
		"kind": "text",
		"required": false,
		"unique": false,
		"templateOrder": 47
	},
	{
		"key": "guardianName",
		"label": "监护人姓名",
		"kind": "name",
		"required": false,
		"unique": false,
		"templateOrder": 48
	},
	{
		"key": "guardianPhone",
		"label": "监护人电话",
		"kind": "phone",
		"required": false,
		"unique": false,
		"patternHint": "应为 11 位手机号",
		"templateOrder": 49
	},
	{
		"key": "villageName",
		"label": "村干部（社区）姓名",
		"kind": "name",
		"required": false,
		"unique": false,
		"patternHint": "至少 2 个汉字，只能输入汉字和「·」",
		"templateOrder": 50
	},
	{
		"key": "villagePhone",
		"label": "村干部（社区）联系电话",
		"kind": "phone",
		"required": false,
		"unique": false,
		"patternHint": "应为 11 位手机号",
		"templateOrder": 51
	},
	{
		"key": "xinjiangHukou",
		"label": "是否新疆户籍",
		"kind": "computed",
		"required": false,
		"unique": false,
		"hint": "户口本地址在新疆则为「是」",
		"templateOrder": 68
	},
	{
		"key": "southXinjiang",
		"label": "是否南疆四地州户籍",
		"kind": "computed",
		"required": false,
		"unique": false,
		"hint": "喀什/和田/阿克苏/克孜勒苏 → 是",
		"templateOrder": 69
	},
	{
		"key": "bingtuanHukou",
		"label": "是否兵团户籍",
		"kind": "computed",
		"required": false,
		"unique": false,
		"hint": "自治区直辖县级行政区划下的13个兵团市 → 是",
		"templateOrder": 70
	},
	{
		"key": "disabled",
		"label": "是否残疾学生",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": ["是", "否"],
		"templateOrder": 58
	},
	{
		"key": "dibao",
		"label": "是否低保学生",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": ["是", "否"],
		"templateOrder": 59
	},
	{
		"key": "povertyMonitor",
		"label": "本人是否原建档立卡户",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": ["是", "否"],
		"hint": "原「防止返贫监测对象」，改名不改含义",
		"templateOrder": 60
	},
	{
		"key": "veteran",
		"label": "是否退役士兵",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": ["是", "否"],
		"templateOrder": 61
	},
	{
		"key": "difficultyLevel",
		"label": "困难生等级",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"特别困难",
			"困难",
			"一般困难",
			"不困难"
		],
		"templateOrder": 62
	},
	{
		"key": "grantLevel",
		"label": "助学金等级",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"一等助学金",
			"二等助学金",
			"三等助学金",
			"退役士兵国家助学金",
			"不享受"
		],
		"templateOrder": 63
	},
	{
		"key": "tuitionFee",
		"label": "学费缴纳情况",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"未缴纳",
			"已缴清",
			"助学贷款",
			"学费减免",
			"其他"
		],
		"templateOrder": 55
	},
	{
		"key": "dormFee",
		"label": "住宿费缴纳情况",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"未缴纳",
			"已缴清",
			"助学贷款",
			"住宿费减免",
			"其他"
		],
		"templateOrder": 56
	},
	{
		"key": "bookFee",
		"label": "书本费缴纳情况",
		"kind": "select",
		"required": false,
		"unique": false,
		"options": [
			"未缴纳",
			"已缴清",
			"书费减免",
			"其他"
		],
		"templateOrder": 57
	},
	{
		"key": "bankCard",
		"label": "本人社保卡/银行卡号",
		"kind": "digits",
		"required": false,
		"unique": true,
		"patternHint": "应为 16~19 位数字",
		"templateOrder": 52
	},
	{
		"key": "bankNo",
		"label": "开户行行号",
		"kind": "digits",
		"required": false,
		"unique": false,
		"patternHint": "应为 12 位数字",
		"templateOrder": 53
	},
	{
		"key": "bankName",
		"label": "开户行名称",
		"kind": "text",
		"required": false,
		"unique": false,
		"patternHint": "不少于 6 个中文字符",
		"templateOrder": 54
	},
	{
		"key": "phone",
		"label": "本人联系电话",
		"kind": "phone",
		"required": true,
		"unique": true,
		"patternHint": "应为 11 位手机号（1 开头，第二位 3~9）",
		"templateOrder": 6
	},
	{
		"key": "wechat",
		"label": "微信号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "以字母开头，6~20 位字母/数字/下划线/减号",
		"templateOrder": 24
	},
	{
		"key": "qq",
		"label": "QQ号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "5~11 位数字，且不以 0 开头",
		"templateOrder": 25
	},
	{
		"key": "douyin",
		"label": "抖音号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "4~20 位小写字母/数字/下划线",
		"templateOrder": 26
	},
	{
		"key": "xiaohongshu",
		"label": "小红书账号",
		"kind": "text",
		"required": false,
		"unique": true,
		"patternHint": "6~15 位字母/数字/下划线",
		"templateOrder": 27
	},
	{
		"key": "policeStation",
		"label": "户口所在地派出所名称",
		"kind": "text",
		"required": false,
		"unique": false,
		"templateOrder": 40
	},
	{
		"key": "note",
		"label": "备注",
		"kind": "textarea",
		"required": false,
		"unique": false,
		"templateOrder": 64
	}
];
//#endregion
//#region src/import-columns.ts
/**
* 导入模板的列规划。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_template.py` 的一部分。搬到这里是因为
* 「生成 Excel 模板」是纯本地文件操作 —— 不需要数据库，也不需要鉴权，
* 放在老师电脑上跑最合适，老师也不用装 Python。
*
* ## 列是怎么定的
*
* 顺序**按教务处给的纸质清单**（`COLUMN_ORDER`），不是 field-schema.json
* 的顺序 —— 前端录入表单沿用历史顺序，和纸质表不一样。
*
* 6 个「自动算」字段（性别/出生日期/专业代码/是否新疆户籍/是否南疆/
* 是否兵团）追加在最后，表头带「（自动算）」后缀。
*
* 地址类字段（籍贯、身份证地址等）在 Excel 里拆成「省/市/区（/详细）」
* 四列，数据库里存的是一列 `省/市/区/详细`。
*/
/**
* 地址类字段：`[字段 key, 中文名, 是否需要「详细」列]`。
*
* 这三项在 Excel 里会展开成多列（省/市/区 + 详细），
* 数据库里只存一列用 `/` 连接的完整地址。
*/
const REGION_FIELDS = Object.freeze([
	[
		"birthplace",
		"籍贯",
		false
	],
	[
		"examProvince",
		"高考报名省市区",
		false
	],
	[
		"idCardAddress",
		"身份证地址",
		true
	],
	[
		"hukouAddress",
		"户口本地址",
		true
	],
	[
		"homeAddress",
		"现居住家庭地址",
		true
	]
]);
/** 自动算出来的字段 —— 模板里不让老师填。 */
const COMPUTED_KEYS = /* @__PURE__ */ new Set([
	"gender",
	"birthday",
	"xinjiangHukou",
	"southXinjiang",
	"bingtuanHukou",
	"majorCode"
]);
/**
* 列顺序 = 教务处纸质清单的顺序。
*
* 逐条注释说明这是个什么字段（和 Python 版保持一致，改的时候好对照）。
*/
const COLUMN_ORDER = Object.freeze([
	"studentNo",
	"name",
	"formerName",
	"idCard",
	"nation",
	"political",
	"phone",
	"enrollMonth",
	"enrollYear",
	"currentGrade",
	"college",
	"major",
	"className",
	"campus",
	"dormBuilding",
	"dormRoom",
	"counselor",
	"headTeacher",
	"classDuty",
	"schoolLength",
	"eduLevel",
	"enrollStatus",
	"leagueAt",
	"partyAt",
	"wechat",
	"qq",
	"douyin",
	"xiaohongshu",
	"examProvince",
	"sourceKind",
	"admitKind",
	"middleSchool",
	"enrollScore",
	"examNo",
	"noticeNo",
	"idCardAddress",
	"hukouAddress",
	"homeAddress",
	"birthplace",
	"hukouKind",
	"policeStation",
	"familyKind",
	"fatherName",
	"fatherPhone",
	"fatherWork",
	"motherName",
	"motherPhone",
	"motherWork",
	"guardianName",
	"guardianPhone",
	"villageName",
	"villagePhone",
	"bankCard",
	"bankNo",
	"bankName",
	"tuitionFee",
	"dormFee",
	"bookFee",
	"disabled",
	"dibao",
	"povertyMonitor",
	"veteran",
	"difficultyLevel",
	"grantLevel",
	"note"
]);
/** 追加在列尾的自动算字段。 */
const AUTO_TAIL = Object.freeze([
	"gender",
	"birthday",
	"majorCode",
	"xinjiangHukou",
	"southXinjiang",
	"bingtuanHukou"
]);
/** 联动：后面的列依赖前面的列（Excel 里做二级下拉用）。 */
const LINK_PARENT$1 = Object.freeze({
	major: "college",
	className: "major",
	dormRoom: "dormBuilding",
	majorCode: "major"
});
Object.freeze({
	college: "college",
	campus: "campus",
	dormBuilding: "dormBuilding"
});
/** 读全部字段定义。 */
function loadFields() {
	return field_schema_default;
}
/**
* 把字段清单（含地址拆分）折算成最终的列清单。
*
* ## 顺序
*
* 按 {@link COLUMN_ORDER} 走，然后 `COLUMN_ORDER` 里没写到的新字段
* 补在自动算字段前面，最后是 {@link AUTO_TAIL}。
*
* ## 照片
*
* 不在模板里 —— Excel 塞图片既不可靠也不好校验，
* 照片走「批量导入个人照片」那个独立入口。
*/
function planColumns(fields) {
	const regionKeys = new Set(REGION_FIELDS.map((item) => item[0]));
	const byKey = new Map(fields.map((field) => [field.key, field]));
	const orderedKeys = /* @__PURE__ */ new Set([...COLUMN_ORDER, ...AUTO_TAIL]);
	const leftover = fields.map((field) => field.key).filter((key) => !orderedKeys.has(key) && key !== "photo");
	const sequence = [
		...COLUMN_ORDER,
		...leftover,
		...AUTO_TAIL
	];
	const columns = [];
	for (const key of sequence) {
		const field = byKey.get(key);
		if (field === void 0) continue;
		const required = field.required === true;
		if (regionKeys.has(key)) {
			const meta = REGION_FIELDS.find((item) => item[0] === key);
			if (meta === void 0) continue;
			const [, title, needDetail] = meta;
			for (const [part, suffix] of [
				["province", "省"],
				["city", "市"],
				["district", "区"]
			]) columns.push({
				key: `${key}__${part}`,
				label: `${title}${suffix}`,
				required,
				kind: "region",
				computed: false,
				regionPart: part,
				regionRoot: key,
				field
			});
			if (needDetail) columns.push({
				key: `${key}__detail`,
				label: `${title}（详细）`,
				required: false,
				kind: "text",
				computed: false,
				regionPart: "detail",
				regionRoot: key,
				field
			});
			continue;
		}
		columns.push({
			key,
			label: field.label,
			required,
			kind: field.kind,
			computed: COMPUTED_KEYS.has(key),
			parentKey: LINK_PARENT$1[key],
			options: field.options,
			dictCategory: field.dictCategory,
			field
		});
	}
	return columns;
}
/** `birthplace__province` → `birthplace`。 */
function rootKey(key) {
	const index = key.indexOf("__");
	return index < 0 ? key : key.slice(0, index);
}
/** `camelCase` → `snake_case`（和数据库列名对上）。 */
function toSnake(key) {
	return key.replace(/[A-Z]/g, (char) => `_${char.toLowerCase()}`);
}
//#endregion
//#region src/import-students.ts
/**
* 学生导入：读 Excel、逐行校验。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_students.py`（1081 行，最大的一个）。
* 搬到插件这一侧的意义最大：老师选好 Excel 就能**当场看到哪一行哪一格
* 有问题**，改完再提交 —— 不用先上传到服务器、等它跑完再下载报告。
*
* ## 流程
*
*     读 xlsx → 表头对应字段 → 逐行清理 → 必填检查 → 格式检查
*     → 算自动字段（性别/生日/户籍/专业代码）→ 汇总错误
*
* ## 和后端的关系
*
* 后端导入时还会再校验一次（防止有人绕过插件直接调接口）。
* **两边规则必须一致** —— 规则在 `import-rules.ts` 里，注释里写了
* 每条规则当年为什么这么定。
*/
/** 模板里的工作表名。 */
const SHEET_NAME = "学生数据";
/** 每个学生最多报多少条错误（防止一条记录刷屏）。 */
const MAX_ERRORS_PER_ROW = 12;
/**
* 回显原值（截断）。
*
* ## 为什么要截断
*
* 有个测试用例是「备注填 2500 字」，后端把整段原值塞进错误消息，
* 前端渲染 2516 字的 DOM 直接把这个组件拖垮 ——
* 表现为「点开始校验后弹框消失、屏幕变灰」（踩过）。
* 回显前 40 字足够定位问题，长了没意义。
*/
function echo(value) {
	const text = value ?? "";
	return text.length <= 40 ? text : `${text.slice(0, 40)}…`;
}
/**
* 读 xlsx → `[{ row, values }]`，`values` 的键是**表头文字**。
*
* 行号按 Excel 的算法（表头是第 1 行，第一条数据是第 2 行）。
* 空行跳过。
*
* @throws 找不到工作表 / 文件坏掉时抛错
*/
async function readRows(data) {
	const workbook = new ExcelJS.Workbook();
	await workbook.xlsx.load(data);
	const sheet = workbook.getWorksheet(SHEET_NAME);
	if (sheet === void 0) throw new Error(`找不到工作表「${SHEET_NAME}」，请用下载的模板填写。`);
	const headers = [];
	const headerRow = sheet.getRow(1);
	const maxCol = Math.max(sheet.columnCount, 1);
	for (let index = 1; index <= maxCol; index += 1) {
		const raw = String(headerRow.getCell(index).value ?? "").trim();
		headers.push(raw.replace(/ \*$/, "").replace("（自动算）", "").trim());
	}
	const noteLabel = loadFields().find((field) => field.key === "note")?.label ?? "备注";
	const rows = [];
	const lastRow = Math.max(sheet.rowCount, 1);
	for (let rowIndex = 2; rowIndex <= lastRow; rowIndex += 1) {
		const row = sheet.getRow(rowIndex);
		const values = {};
		let empty = true;
		for (let colIndex = 1; colIndex <= headers.length; colIndex += 1) {
			const header = headers[colIndex - 1] ?? "";
			if (header === "") continue;
			const raw = cellText(row.getCell(colIndex).value);
			const text = header === noteLabel ? raw : cleanText$1(raw);
			if (text.trim() !== "") empty = false;
			values[header] = text;
		}
		if (!empty) rows.push({
			row: rowIndex,
			values
		});
	}
	return rows;
}
/** 把 Excel 单元格的值转成字符串。 */
function cellText(value) {
	if (value === null || value === void 0) return "";
	if (typeof value === "string") return value;
	if (typeof value === "number") return String(value);
	if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	if (typeof value === "object") {
		const record = value;
		if (Array.isArray(record["richText"])) return record["richText"].map((part) => String(part.text ?? "")).join("");
		if ("text" in record) return String(record["text"] ?? "");
		if ("result" in record) return cellText(record["result"]);
	}
	return String(value);
}
/**
* 逐行校验。
*
* @param rows   `readRows()` 的结果
* @param nodes  字典节点（用来算专业代码）
*/
function validateRows(rows, nodes) {
	const fields = loadFields();
	const columns = planColumns(fields);
	const labelToKey = /* @__PURE__ */ new Map();
	for (const field of fields) labelToKey.set(field.label, field.key);
	for (const column of columns) labelToKey.set(column.label, column.key);
	const errors = [];
	const accepted = [];
	const errorRows = /* @__PURE__ */ new Set();
	for (const { row, values } of rows) {
		const rowErrors = [];
		const data = {};
		for (const [header, text] of Object.entries(values)) {
			const field = labelToKey.get(header);
			if (field === void 0) continue;
			if (NEVER_FROM_EXCEL.has(field)) continue;
			data[field] = text;
		}
		data["hukouAddress"] = joinRegions(values, "户口本地址");
		data["idCardAddress"] = joinRegions(values, "身份证地址");
		data["homeAddress"] = joinRegions(values, "现居住家庭地址");
		data["birthplace"] = joinRegions(values, "籍贯");
		data["examProvince"] = joinRegions(values, "高考报名省市区");
		const computed = computeFields(data, nodes);
		if (computed.gender !== "") data["gender"] = computed.gender;
		if (computed.birthday !== "") data["birthday"] = computed.birthday;
		data["xinjiangHukou"] = computed.xinjiangHukou;
		data["southXinjiang"] = computed.southXinjiang;
		data["bingtuanHukou"] = computed.bingtuanHukou;
		if (computed.majorCode !== "") data["majorCode"] = computed.majorCode;
		for (const field of REQUIRED_FIELDS) {
			if (COMPUTED_KEYS$1.includes(field)) continue;
			if ((data[field] ?? "").trim() === "") {
				const label = fields.find((item) => item.key === field)?.label ?? field;
				rowErrors.push({
					row,
					field,
					message: `「${label}」必填，现在是空的`
				});
			}
		}
		for (const [field, value] of Object.entries(data)) {
			const text = (value ?? "").trim();
			if (text === "") continue;
			const problem = checkValue(field, text);
			if (problem !== void 0) {
				const label = fields.find((item) => item.key === field)?.label ?? field;
				rowErrors.push({
					row,
					field,
					message: `「${label}」填的是「${echo(text)}」，${problem}`
				});
			}
		}
		for (const dictError of validateDictNodes(data, nodes)) rowErrors.push({
			row,
			field: dictError.label,
			message: dictError.message
		});
		const score = (data["enrollScore"] ?? "").trim();
		if (score !== "") {
			const value = Number(score);
			if (!Number.isNaN(value) && (value < 0 || value > 1e3)) rowErrors.push({
				row,
				field: "enrollScore",
				message: `「入学分数」填的是「${echo(score)}」，应在 0~1000 之间`
			});
		}
		if (rowErrors.length > 0) {
			errors.push(...rowErrors.slice(0, MAX_ERRORS_PER_ROW));
			errorRows.add(row);
			continue;
		}
		accepted.push({
			row,
			data,
			computed
		});
	}
	return {
		rows: accepted,
		errors,
		errorRows: [...errorRows].sort((a, b) => a - b)
	};
}
/**
* 把拆开的地址列拼回 `省/市/区/详细`。
*
* 模板里地址是 3~4 列（「户口本地址省」「户口本地址市」…），
* 数据里存的是一列 `省/市/区/详细`。
*/
function joinRegions(values, title) {
	const parts = [
		values[`${title}省`] ?? "",
		values[`${title}市`] ?? "",
		values[`${title}区`] ?? "",
		values[`${title}（详细）`] ?? ""
	].map((item) => item.trim());
	while (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
	return parts.join("/");
}
//#endregion
//#region src/import-hints.ts
/**
* 单元格格式校验公式（Excel 数据验证用）。
*
* ## 为什么有些字段在这里、有些在后端
*
* Excel 公式没有正则，能表达的校验很有限。所以这里只拦**最明显**的问题
*（长度、位数、开头字符），真正的格式校验（比如学号只能字母数字）
* 留在导入时做 —— 那一层能看到完整上下文，报错也清楚。
*
* @param key    字段名
* @param letter Excel 列字母
* @returns 公式（不带 `=`）或 `undefined`（该字段不校验）
*/
function formatFormula(key, letter) {
	const cell = `$${letter}$2`;
	switch (key) {
		case "idCard": return `OR(${cell}="",AND(LEN(${cell})=18,ISNUMBER(--LEFT(${cell},17)),OR(ISNUMBER(--RIGHT(${cell},1)),UPPER(RIGHT(${cell},1))="X")))`;
		case "phone": return `OR(${cell}="",AND(LEN(${cell})=11,LEFT(${cell},1)="1",ISNUMBER(--${cell})))`;
		case "fatherPhone":
		case "motherPhone":
		case "guardianPhone":
		case "villagePhone": return `OR(${cell}="",AND(LEN(${cell})=11,ISNUMBER(--${cell})))`;
		case "bankCard": return `OR(${cell}="",AND(LEN(${cell})>=16,LEN(${cell})<=19,ISNUMBER(--${cell})))`;
		case "studentNo": return `OR(${cell}="",AND(LEN(${cell})>=1,LEN(${cell})<=32))`;
		case "enrollMonth": return `OR(${cell}="",AND(LEN(${cell})=7,MID(${cell},5,1)="-",ISNUMBER(--LEFT(${cell},4)),ISNUMBER(--RIGHT(${cell},2))))`;
		case "enrollScore": return `OR(${cell}="",AND(ISNUMBER(--${cell}),--${cell}>=0,--${cell}<=1000))`;
		case "name":
		case "formerName":
		case "counselor":
		case "headTeacher":
		case "fatherName":
		case "motherName":
		case "guardianName":
		case "villageName": return `OR(${cell}="",LEN(${cell})>=2)`;
		case "bankNo": return `OR(${cell}="",AND(LEN(${cell})=12,ISNUMBER(--${cell})))`;
		default: return;
	}
}
/** 格式校验的填写提示。 */
function formatHint(key, label) {
	return {
		idCard: "18 位身份证号，最后一位可以是字母 X。\n例：650102200501011234",
		phone: "11 位手机号，1 开头。\n例：13800138001",
		fatherPhone: "11 位手机号。留空表示没填。",
		motherPhone: "11 位手机号。留空表示没填。",
		guardianPhone: "11 位手机号。留空表示没填。",
		villagePhone: "11 位手机号。留空表示没填。",
		bankCard: "16~19 位纯数字。",
		studentNo: "字母或数字。\n例：2025001",
		enrollMonth: "必须是 xxxx-xx 格式。\n例：2025-09",
		enrollScore: "数字，0~1000 之间。\n例：485.5",
		name: "至少 2 个汉字，可以有「·」。",
		bankNo: "12 位纯数字。"
	}[key] ?? `按实际填写${label}。`;
}
/** 格式校验失败时的报错文案。 */
function formatError(key, label) {
	return {
		idCard: "身份证号应该是 18 位（最后一位可以是 X）。",
		phone: "手机号应该是 11 位、以 1 开头。",
		fatherPhone: "手机号应该是 11 位。",
		motherPhone: "手机号应该是 11 位。",
		guardianPhone: "手机号应该是 11 位。",
		villagePhone: "手机号应该是 11 位。",
		bankCard: "银行卡号应该是 16~19 位数字。",
		studentNo: "学号不能为空。",
		enrollMonth: "请填成 2025-09 这样的年月格式。",
		enrollScore: "分数应该是 0~1000 之间的数字。",
		name: "姓名至少 2 个字。",
		bankNo: "开户行行号应该是 12 位数字。"
	}[key] ?? `${label}格式可能不对。`;
}
/** 按字段类型给的通用提示。 */
function buildHint(field) {
	if (field.kind === "textarea") return "随便填，最长 2000 字。";
	if (field.kind === "text") return `按实际填写${field.label}。`;
}
/** 「填写说明」sheet 里的「填写要求」列。 */
function describeColumn(column) {
	if (column.computed) return "不用填 —— 保存后系统自动计算";
	const key = column.key;
	const part = column.regionPart;
	if (part === "province") return "从下拉列表选择省份";
	if (part === "city") return "选完省后从下拉列表选择市";
	if (part === "district") return "选完省、市后从下拉列表选择区县";
	if (part === "detail") return "街道/村/门牌号等，手填";
	if (key === "college" || key === "campus" || key === "dormBuilding") return "从下拉列表选择，不能手打";
	if (key === "major") return "先选学院，再从下拉列表选专业";
	if (key === "className") return "先选专业，再从下拉列表选班级";
	if (key === "dormRoom") return "先选宿舍楼，再从下拉列表选房间";
	if (key === "majorCode") return "先选专业，再从下拉列表选代码";
	if (column.options !== void 0 && column.options.length > 0) return "从下拉列表选择，不能手打";
	if (column.dictCategory !== void 0) return "从下拉列表选择，不能手打";
	return formatHint(key, column.label).replace(/\n/g, " ");
}
/** 「填写说明」sheet 里的「示例」列。 */
function sampleFor(column) {
	if (column.computed) return "（自动）";
	const key = column.key;
	const part = column.regionPart;
	if (part === "province") return "新疆维吾尔自治区";
	if (part === "city") return "石河子市";
	if (part === "district") return "东城街道";
	if (part === "detail") return "1 号";
	const samples = {
		studentNo: "2025001",
		name: "张三",
		formerName: "张三丰",
		idCard: "650102200501011234",
		nation: "汉族",
		political: "共青团员",
		phone: "13800138001",
		enrollMonth: "2025-09",
		enrollYear: "2025级",
		currentGrade: "2025级",
		college: "交通工程学院",
		major: "汽车造型与改装技术",
		majorCode: "500210 汽车造型与改装技术",
		className: "汽车改装高23班",
		campus: "本校区",
		dormBuilding: "1号公寓",
		dormRoom: "101室",
		counselor: "李老师",
		headTeacher: "王老师",
		schoolLength: "3年",
		eduLevel: "高职专科",
		enrollStatus: "在校",
		leagueAt: "2020-05-04",
		partyAt: "2024-06-30",
		sourceKind: "普通高中生",
		admitKind: "基于高考直接招生",
		middleSchool: "乌鲁木齐第一中学",
		enrollScore: "485.5",
		examNo: "24650001123456",
		noticeNo: "T2025001",
		hukouKind: "城镇",
		policeStation: "东城派出所",
		familyKind: "正常家庭",
		fatherName: "张大明",
		fatherPhone: "13900139001",
		fatherWork: "石河子市某公司",
		motherName: "李小华",
		motherPhone: "13900139002",
		motherWork: "石河子市某学校",
		guardianName: "张大明",
		guardianPhone: "13900139001",
		villageName: "张大明",
		villagePhone: "13900139001",
		wechat: "zhangsan_2025",
		qq: "55185294",
		douyin: "zhangsan2025",
		xiaohongshu: "zhangsan2025",
		bankCard: "6222021234567890123",
		bankNo: "123456789012",
		bankName: "中国工商银行石河子分行",
		tuitionFee: "已缴清",
		dormFee: "已缴清",
		bookFee: "已缴清",
		difficultyLevel: "不困难",
		grantLevel: "一等助学金",
		classDuty: "班长",
		note: "班级干部"
	};
	if (column.options !== void 0 && column.options.length > 0) return column.options[0] ?? "";
	return samples[key] ?? "";
}
//#endregion
//#region src/import-template.ts
/**
* 生成「学生数据」导入模板（xlsx）。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_template.py`（701 行）。搬到这里是因为生成 Excel
* 是纯本地文件操作 —— 老师下载模板、填好、再导入，全程不需要服务器。
*
* ## 模板长什么样
*
*     Sheet「学生数据」（可见）
*       ├─ 第 1 行：84 列表头，必填带 ` *`，自动算的带「（自动算）」
*       ├─ 第 2~501 行：空白数据区，每列都挂数据验证
*       └─ 冻结首行
*
*     Sheet「选项」（隐藏）
*       ├─ 固定下拉项（民族、政治面貌…）
*       ├─ 字典项（学院、专业…）
*       └─ 地区三级（省/市/区）
*       每列起个命名区域，数据验证用 `=名字` 或 `=INDIRECT(...)` 引用。
*
* ## 为什么用 exceljs
*
* `exceljs` 能写：命名区域、数据验证、隐藏 sheet、列宽、冻结窗格、
* 单元格样式。这些 OpenPyXL 有的它都有，够用。
*/
/**
* 表头底色：浅绿。
*
* 用 `as const` 是为了让 `type` 收窄成字面量 `'pattern'` ——
* exceljs 的 `Fill` 类型要求字面量，普通 `string` 通不过。
*/
const HEADER_FILL$1 = {
	type: "pattern",
	pattern: "solid",
	fgColor: { argb: "FFE8F5E9" }
};
/** 自动算列的底色：浅灰。 */
const COMPUTED_FILL = {
	type: "pattern",
	pattern: "solid",
	fgColor: { argb: "FFF2F2F2" }
};
const HEADER_FONT$1 = {
	bold: true,
	size: 11,
	color: { argb: "FF1F4E2C" }
};
const REQUIRED_FONT = {
	bold: true,
	size: 11,
	color: { argb: "FFC0362C" }
};
const COMPUTED_FONT = {
	size: 10,
	color: { argb: "FF999999" },
	italic: true
};
const THIN_SIDE$1 = {
	style: "thin",
	color: { argb: "FFBFCEC7" }
};
const BORDER$1 = {
	top: THIN_SIDE$1,
	left: THIN_SIDE$1,
	bottom: THIN_SIDE$1,
	right: THIN_SIDE$1
};
/**
* 字段名 → 字典里的 kind。
*
* 字典里班级的 kind 是 `class`，而字段名是 `className` ——
* 直接用字段名去查一个都取不到，结果「班级」下拉永远空白。
*/
const LINK_KIND = Object.freeze({
	major: "major",
	className: "class",
	dormRoom: "dormRoom",
	majorCode: "majorCode"
});
/** 简单联动：字段名 → 字典 kind。 */
const SIMPLE_NODE = Object.freeze({
	college: "college",
	campus: "campus",
	dormBuilding: "dormBuilding"
});
/** 联动父级：后面的列依赖前面的列。 */
const LINK_PARENT = Object.freeze({
	major: "college",
	className: "major",
	dormRoom: "dormBuilding",
	majorCode: "major"
});
/** Excel 列号 → 字母（1 → A，27 → AA）。 */
function columnLetter(index) {
	let n = index;
	let out = "";
	while (n > 0) {
		const rem = (n - 1) % 26;
		out = String.fromCharCode(65 + rem) + out;
		n = Math.floor((n - 1) / 26);
	}
	return out;
}
/**
* 把任意文本变成合法的 Excel 命名区域名。
*
* Excel 的规则：只能用字母、数字、下划线，不能以数字开头，
* 不能长得像单元格引用（比如 `A1`）。
*/
function safeName(text) {
	let out = text.replace(/[^\p{L}\p{N}_]/gu, "_");
	if (out === "") out = "name";
	if (/^[0-9]/.test(out)) out = `_${out}`;
	return out;
}
/**
* 把 `$A2` 这种相对引用换成「固定行号 2」的写法。
*
* 数据验证的公式必须针对**第一行数据**写，Excel 会自己往下套用。
* 但公式里出现的是当前行的引用，所以要拼成 `$A2`。
*/
function firstRowRef(letter) {
	return `$${letter}$2`;
}
/**
* 生成导入模板，返回 xlsx 字节。
*
* @param source 字典 + 地区数据（来自后端）
*/
async function buildTemplate(source) {
	const fields = loadFields();
	const columns = planColumns(fields);
	const workbook = new ExcelJS.Workbook();
	const sheet = workbook.addWorksheet("学生数据");
	for (let i = 0; i < columns.length; i += 1) {
		const column = columns[i];
		const index = i + 1;
		let label = column.label;
		if (column.computed) label += "（自动算）";
		else if (column.required) label += " *";
		const cell = sheet.getCell(1, index);
		cell.value = label;
		cell.fill = column.computed ? COMPUTED_FILL : HEADER_FILL$1;
		cell.font = column.computed ? COMPUTED_FONT : column.required ? REQUIRED_FONT : HEADER_FONT$1;
		cell.border = BORDER$1;
		cell.alignment = {
			horizontal: "center",
			vertical: "middle",
			wrapText: true
		};
		sheet.getColumn(index).width = Math.min(34, Math.max(10, label.length * 2 + 4));
	}
	sheet.views = [{
		state: "frozen",
		ySplit: 1
	}];
	sheet.getRow(1).height = 28;
	const options = workbook.addWorksheet("选项", { state: "hidden" });
	let cursor = 1;
	const definedNames = /* @__PURE__ */ new Map();
	/** 往选项 sheet 写一列，起个名字，返回引用串（`选项!$A$2:$A$10`）。 */
	const writeColumn = (title, items) => {
		const letter = columnLetter(cursor);
		options.getCell(1, cursor).value = title;
		items.forEach((item, index) => {
			options.getCell(index + 2, cursor).value = item;
		});
		const ref = `选项!$${letter}$2:$${letter}$${Math.max(2, 1 + items.length)}`;
		cursor += 1;
		return ref;
	};
	/** 登记一个命名区域。 */
	const define = (name, ref) => {
		definedNames.set(safeName(name), ref);
	};
	const fixedRefs = /* @__PURE__ */ new Map();
	for (const field of fields) if (field.kind === "select" && field.options !== void 0 && field.options.length > 0) {
		const ref = writeColumn(field.label, field.options);
		fixedRefs.set(field.key, ref);
		define(`固定_${field.key}`, ref);
	}
	const dictRefs = /* @__PURE__ */ new Map();
	for (const [category, items] of Object.entries(source.values)) {
		if (items.length === 0) continue;
		const ref = writeColumn(category, items);
		dictRefs.set(category, ref);
		define(`字典_${category}`, ref);
	}
	const byId = /* @__PURE__ */ new Map();
	for (const items of Object.values(source.nodes)) for (const node of items) byId.set(node.id, node);
	const parentName = (node) => {
		return (node.parentId === null || node.parentId === void 0 ? void 0 : byId.get(node.parentId))?.name ?? "";
	};
	const nodeRefs = /* @__PURE__ */ new Map();
	for (const [key, kind] of Object.entries(SIMPLE_NODE)) {
		const items = (source.nodes[kind] ?? []).map((node) => node.name);
		if (items.length === 0) continue;
		const ref = writeColumn(kind, items);
		nodeRefs.set(key, ref);
		define(`列表_${kind}`, ref);
	}
	for (const [fieldKey, kind] of Object.entries(LINK_KIND)) {
		const grouped = /* @__PURE__ */ new Map();
		for (const node of source.nodes[kind] ?? []) {
			const parent = parentName(node);
			const list = grouped.get(parent) ?? [];
			list.push(node.name);
			grouped.set(parent, list);
		}
		for (const [parent, items] of grouped) {
			if (items.length === 0) continue;
			const ref = writeColumn(`${kind}@${parent}`, items);
			define(`联动_${fieldKey}_${parent}`, ref);
		}
	}
	define("地区_省", writeColumn("省", source.regions.map((item) => item.name)));
	for (const province of source.regions) {
		const cities = province.children ?? [];
		if (cities.length > 0) define(`地区_市_${province.name}`, writeColumn(`市@${province.name}`, cities.map((item) => item.name)));
		for (const city of cities) {
			const districts = city.children ?? [];
			if (districts.length === 0) continue;
			define(`地区_区_${province.name}_${city.name}`, writeColumn(`区@${province.name}/${city.name}`, districts.map((d) => d.name)));
		}
	}
	for (const [name, ref] of definedNames) workbook.definedNames.add(ref, name);
	const info = workbook.addWorksheet("填写说明");
	workbook.removeWorksheet(info.id);
	workbook.addWorksheet("填写说明");
	const guide = workbook.getWorksheet("填写说明");
	guide.getColumn(1).width = 24;
	guide.getColumn(2).width = 10;
	guide.getColumn(3).width = 50;
	guide.getColumn(4).width = 26;
	guide.getCell("A1").value = "填写说明";
	guide.getCell("A1").font = {
		bold: true,
		size: 14
	};
	guide.mergeCells("A1:D1");
	guide.getCell("A2").value = "① 只在「学生数据」表里填，一行一个学生；② 带 * 的必须填；③ 有下拉箭头的地方只能选，不能手打；④ 灰色「（自动算）」的列不用填。";
	guide.getCell("A2").font = {
		size: 11,
		color: { argb: "FF5B6961" }
	};
	guide.getCell("A2").alignment = {
		wrapText: true,
		vertical: "middle"
	};
	guide.mergeCells("A2:D2");
	guide.getRow(2).height = 32;
	[
		"字段",
		"是否必填",
		"填写要求",
		"示例"
	].forEach((title, index) => {
		const cell = guide.getCell(4, index + 1);
		cell.value = title;
		cell.fill = HEADER_FILL$1;
		cell.font = HEADER_FONT$1;
		cell.border = BORDER$1;
	});
	columns.forEach((column, index) => {
		const row = index + 5;
		const requiredText = column.computed ? "自动算" : column.required ? "必填" : "选填";
		[
			column.label,
			requiredText,
			describeColumn(column),
			sampleFor(column)
		].forEach((value, cellIndex) => {
			const cell = guide.getCell(row, cellIndex + 1);
			cell.value = value;
			cell.border = BORDER$1;
			cell.alignment = {
				vertical: "middle",
				wrapText: true
			};
		});
	});
	guide.views = [{
		state: "frozen",
		ySplit: 4
	}];
	const letters = /* @__PURE__ */ new Map();
	columns.forEach((column, index) => {
		letters.set(column.key, columnLetter(index + 1));
	});
	for (const column of columns) {
		const letter = letters.get(column.key) ?? "";
		if (letter === "") continue;
		applyValidation(sheet, column, letter, `${letter}2:${letter}501`, {
			fixedRefs,
			dictRefs,
			nodeRefs,
			letters,
			columns
		});
	}
	for (let row = 2; row <= 501; row += 1) for (let col = 1; col <= columns.length; col += 1) sheet.getCell(row, col);
	const buffer = await workbook.xlsx.writeBuffer();
	return Buffer.from(buffer);
}
/** 给一列挂数据验证。 */
function applyValidation(sheet, column, letter, target, context) {
	const { key, label } = column;
	firstRowRef(letter);
	/** 下拉列表验证。 */
	const listOf = (formula, input, error) => {
		const range = sheet.getCell(target.split(":")[0]);
		range.dataValidation = {
			type: "list",
			allowBlank: true,
			formulae: [formula],
			showInputMessage: true,
			showErrorMessage: true,
			promptTitle: label,
			prompt: input,
			errorTitle: label,
			error
		};
	};
	/**
	* 只给提示、不校验。
	*
	* ## 为什么用 `textLength`
	*
	* exceljs 的类型里 `dataValidation.type` 只有
	* `list | whole | decimal | date | textLength | custom`，没有「不校验」。
	*
	* 用 `textLength` 配一个极大的上限（1 万字符），效果等于「随便填」，
	* 同时还能挂上 `prompt` 让老师看到填写说明。
	*/
	const infoOf = (text) => {
		const cell = sheet.getCell(target.split(":")[0]);
		cell.dataValidation = {
			type: "textLength",
			operator: "lessThan",
			allowBlank: true,
			formulae: [1e4],
			showInputMessage: true,
			showErrorMessage: false,
			promptTitle: label,
			prompt: text
		};
	};
	if (column.computed) {
		infoOf("这一列不用填 —— 保存后系统会根据身份证号/户口本地址自动算。");
		return;
	}
	const fixed = context.fixedRefs.get(key);
	if (fixed !== void 0) {
		listOf(fixed, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`);
		return;
	}
	if (column.dictCategory !== void 0) {
		const dict = context.dictRefs.get(column.dictCategory);
		if (dict !== void 0) {
			listOf(dict, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`);
			return;
		}
	}
	const nodeRef = context.nodeRefs.get(key);
	if (nodeRef !== void 0) {
		listOf(nodeRef, `从下拉列表选择${label}。\n不能手动输入。`, `只能从下拉列表里选${label}。`);
		return;
	}
	const parent = LINK_PARENT[key];
	if (parent !== void 0 && context.letters.has(parent)) {
		const parentLetter = context.letters.get(parent);
		const parentLabel = context.columns.find((item) => item.key === parent)?.label ?? parent;
		listOf(`INDIRECT("联动_${key}_"&$${parentLetter}$2)`, `必须先选「${parentLabel}」，这里才会出现可选项。\n不能手动输入。`, `请先在「${parentLabel}」那一列选好，再来选${label}。`);
		return;
	}
	if (column.regionPart === "province") {
		listOf("地区_省", "从下拉列表选择省份。\n选了省，「市」才有选项。", "只能从下拉列表里选省。");
		return;
	}
	if (column.regionPart === "city") {
		const root = column.regionRoot ?? "";
		listOf(`INDIRECT("地区_市_"&$${context.letters.get(`${root}__province`) ?? ""}$2)`, "必须先选「省」，这里才会出现可选项。", "请先在同一行的「省」那一列选好。");
		return;
	}
	if (column.regionPart === "district") {
		const root = column.regionRoot ?? "";
		listOf(`INDIRECT("地区_区_"&$${context.letters.get(`${root}__province`) ?? ""}$2&"_"&$${context.letters.get(`${root}__city`) ?? ""}$2)`, "必须先选「省」和「市」，这里才会出现可选项。", "请先在同一行选好「省」和「市」。");
		return;
	}
	if (column.regionPart === "detail") {
		infoOf("街道/村/门牌号等详细地址。\n例：东城街道1号");
		return;
	}
	if (key === "leagueAt" || key === "partyAt") {
		const cell = sheet.getCell(target.split(":")[0]);
		cell.dataValidation = {
			type: "custom",
			allowBlank: true,
			formulae: [`OR($${letter}$2="",AND(LEN($${letter}$2)=10,MID($${letter}$2,5,1)="-",MID($${letter}$2,8,1)="-",ISNUMBER(--LEFT($${letter}$2,4)),ISNUMBER(--MID($${letter}$2,6,2)),ISNUMBER(--RIGHT($${letter}$2,2))))`],
			showInputMessage: true,
			showErrorMessage: true,
			promptTitle: label,
			prompt: "按 2025-09-01 的格式手填（年-月-日）。",
			errorTitle: label,
			error: "日期格式应该是 2025-09-01 这样。"
		};
		return;
	}
	const formula = formatFormula(key, letter);
	if (formula !== void 0) {
		const cell = sheet.getCell(target.split(":")[0]);
		cell.dataValidation = {
			type: "custom",
			allowBlank: true,
			formulae: [formula],
			showInputMessage: true,
			showErrorMessage: true,
			promptTitle: label,
			prompt: formatHint(key, label),
			errorTitle: label,
			error: formatError(key, label)
		};
		return;
	}
	const hint = buildHint(column.field);
	if (hint !== void 0) infoOf(hint);
}
//#endregion
//#region src/export-students.ts
/**
* 导出学生数据：xlsx + 照片，打成一个 zip。
*
* ## 这段代码的来历
*
* 原本是后端 `app/export_students.py`。搬到这里是因为：
*   · 生成 xlsx 是纯本地文件操作
*   · 照片现在也跟着导出 —— 老师电脑上就能打包，不用先上传到服务器再下载
*
* ## 产物
*
*     学生数据.zip
*       ├─ 学生数据.xlsx      ← 列和导入模板**一模一样**（84 列）
*       └─ photos/
*            ├─ 650102200501011234.jpg
*            └─ ...
*
* xlsx 的列由 `planColumns()` 生成 —— 和下载的模板共用同一套逻辑，
* 所以两边永远一致（用户需求：「批量导出的模板也应该和导入的模板统一」）。
*
* ## 字段可选
*
* 传 `fields`（字段 key 数组），只导这些。不传就全导。
* **个人照片不在可选范围里** —— 模板 84 列里没有它，照片作为附件放在 photos/。
*/
const HEADER_FILL = {
	type: "pattern",
	pattern: "solid",
	fgColor: { argb: "FFE8F5E9" }
};
const HEADER_FONT = {
	bold: true,
	size: 11,
	color: { argb: "FF1F4E2C" }
};
const THIN_SIDE = {
	style: "thin",
	color: { argb: "FFBFCEC7" }
};
const BORDER = {
	top: THIN_SIDE,
	left: THIN_SIDE,
	bottom: THIN_SIDE,
	right: THIN_SIDE
};
/** 地区字段的段位。 */
const REGION_PARTS = [
	"province",
	"city",
	"district",
	"detail"
];
/**
* 按字段 key 取值 —— **三种命名都试**。
*
* ## 为什么要试三种
*
* 同一份学生数据在链路里会换名字：
*
*   · 后端 API 返回 **camelCase**（`studentNo`、`className`）
*   · 后端数据库列是 **snake_case**（`student_no`、`class_name`）
*   · 模板字段 key 也是 **camelCase**（`studentNo`）
*
* 原来只试 `toSnake(key)`，结果从**前端传上来的 camelCase 数据**
* 里一个字段都取不到 —— 导出的 Excel 里学号、身份证、班级全是空
*（踩过：用户截图发现「导出的信息不全」）。
*
* 三种都试，谁先命中用谁。`undefined` / `null` / 空串都算「没值」，
* 继续试下一个命名。
*/
function pickField(student, key) {
	const candidates = [key, toSnake(key)];
	for (const name of candidates) {
		const value = student[name];
		if (value !== null && value !== void 0 && value !== "") return value;
	}
	for (const name of candidates) if (student[name] !== void 0) return student[name];
	return "";
}
/**
* 取一个格子要写的值。
*
* 地址字段：数据里存 `新疆维吾尔自治区/石河子市/东城街道`，
* 导出的「省/市/区」列各取一段。
*/
function cellValue(student, column) {
	const part = column.regionPart;
	if (part !== void 0) {
		const root = column.regionRoot ?? rootKey(column.key);
		return String(pickField(student, root) ?? "").split("/").map((piece) => piece.trim())[REGION_PARTS.indexOf(part)] ?? "";
	}
	const value = pickField(student, column.key);
	if (value === null || value === void 0) return "";
	if (typeof value === "boolean") return value ? "是" : "否";
	if (value instanceof Date) return value.toISOString().slice(0, 10);
	return String(value);
}
/**
* 把学生记录生成 xlsx（列和导入模板一致）。
*
* @param students 学生记录
* @param fields   只导这些字段（为空或省略 = 全导）
*/
async function buildStudentsXlsx(students, fields) {
	const allColumns = planColumns(loadFields());
	let columns = allColumns;
	if (fields !== void 0 && fields.length > 0) {
		const wanted = new Set(fields);
		columns = allColumns.filter((column) => wanted.has(rootKey(column.key)));
	}
	const workbook = new ExcelJS.Workbook();
	const sheet = workbook.addWorksheet("学生数据");
	columns.forEach((column, index) => {
		let label = column.label;
		if (column.computed) label += "（自动算）";
		else if (column.required) label += " *";
		const cell = sheet.getCell(1, index + 1);
		cell.value = label;
		cell.fill = HEADER_FILL;
		cell.font = HEADER_FONT;
		cell.border = BORDER;
		cell.alignment = {
			horizontal: "center",
			vertical: "middle",
			wrapText: true
		};
		sheet.getColumn(index + 1).width = Math.min(34, Math.max(10, column.label.length * 2 + 4));
	});
	sheet.views = [{
		state: "frozen",
		ySplit: 1
	}];
	sheet.getRow(1).height = 28;
	students.forEach((student, rowIndex) => {
		columns.forEach((column, colIndex) => {
			const cell = sheet.getCell(rowIndex + 2, colIndex + 1);
			cell.value = cellValue(student, column);
			cell.numFmt = "@";
		});
	});
	const buffer = await workbook.xlsx.writeBuffer();
	return Buffer.from(buffer);
}
/**
* 打包导出。
*
* @param students 学生记录
* @param options.fields      只导这些字段
* @param options.readPhoto   读照片的函数（key → 字节 | undefined）。
*                            不传就不打照片。
* @returns zip 字节 + 成功打包的照片数 + 缺失的照片数
*/
async function buildExportZip(students, options) {
	const zip = new JSZip();
	zip.file("学生数据.xlsx", await buildStudentsXlsx(students, options?.fields));
	let photos = 0;
	let missing = 0;
	const readPhoto = options?.readPhoto;
	if (readPhoto !== void 0) {
		const seen = /* @__PURE__ */ new Set();
		for (const student of students) {
			const key = String(student["photo"] ?? "").trim();
			if (key === "") continue;
			if (seen.has(key)) continue;
			seen.add(key);
			const bytes = await readPhoto(key);
			if (bytes === void 0) {
				missing += 1;
				continue;
			}
			zip.file(`photos/${key}`, bytes);
			photos += 1;
		}
	}
	return {
		data: await zip.generateAsync({
			type: "nodebuffer",
			compression: "DEFLATE",
			compressionOptions: { level: 6 }
		}),
		photos,
		missing
	};
}
//#endregion
//#region src/export-with-photos.ts
/**
* 导出学生：xlsx + 照片，打成 zip。
*
* ## 照片从哪来
*
* 照片存在**云端服务器磁盘**（`/app/photos`），插件本机没有。
* 所以导出时要从后端拉：
*
*     ① 后端提供一个批量接口：给一堆学生 id，返回 { id → base64 }
*     ② Host 拿去喂给 `buildExportZip` 的 `readPhoto` 回调
*     ③ zip 里就有了 photos/ 目录
*
* ## 为什么不让后端直接打包
*
* 原来就是后端打包（xlsx + photos 一起生成，再整包下载）。问题：
*   · 老师改了导出字段，也要传一遍整个请求
*   · xlsx 生成在本机很快，没必要绕服务器
*   · 照片**只有这一次要走网络**，其余都在本地
*
* 现在只有照片需要下载，xlsx 本地生成 —— 网络传输量一样少（照片是主体），
* 但生成过程快了，而且不会因为服务器忙而卡住。
*/
/**
* 导出学生（可选带照片）。
*
* @param students   学生记录（含 id、photo 字段）
* @param options.fields        只导这些字段
* @param options.outputDir     输出目录
* @param options.fileName      文件名（不带扩展名）
* @param options.includePhotos 是否打包照片
* @param options.fetchPhotos   拉照片的回调（includePhotos 为 true 时必传）
*/
async function exportStudents(students, options) {
	const { outputDir, fileName, includePhotos, fetchPhotos, fields } = options;
	if (!includePhotos) {
		const data = await buildStudentsXlsx(students, fields);
		return {
			path: await writeGeneratedFile(outputDir, `${fileName}.xlsx`, data),
			photos: 0,
			missing: 0,
			bytes: data.length
		};
	}
	if (fetchPhotos === void 0) throw new Error("要打包照片但没提供拉取方式。");
	const withPhoto = students.filter((item) => {
		return String(item["photo"] ?? "").trim() !== "";
	});
	const ids = withPhoto.map((item) => String(item["id"] ?? "").trim()).filter((id) => id !== "");
	const photos = ids.length === 0 ? /* @__PURE__ */ new Map() : await fetchPhotos(ids);
	const byKey = /* @__PURE__ */ new Map();
	for (const item of withPhoto) {
		const id = String(item["id"] ?? "").trim();
		const key = String(item["photo"] ?? "").trim();
		const found = photos.get(id);
		if (found !== void 0) byKey.set(key, found.data);
	}
	const result = await buildExportZip(students, {
		fields,
		readPhoto: (key) => byKey.get(key)
	});
	return {
		path: await writeGeneratedFile(outputDir, `${fileName}.zip`, result.data),
		photos: result.photos,
		missing: result.missing,
		bytes: result.data.length
	};
}
//#endregion
//#region src/pick-directory.ts
/**
* 让老师选导出位置。
*
* ## 怎么选
*
* 浏览器没法直接打开「另存为」对话框选目录 —— 那需要 File System Access API
* （只有 Chromium 系支持，而且用户得手动授权目录）。
*
* 有两条路：
*
*   A. `showDirectoryPicker()` —— 原生目录选择器，但要用户手势触发、
*      且拿到的句柄不能跨刷新保存。**用它就没法让 Host 写盘** ——
*      只能前端把文件内容写回去。
*
*   B. Host 侧调系统对话框（PowerShell 的 FolderBrowserDialog）——
*      老师看到的是熟悉的 Windows 选目录窗口，选完把路径回给 Host。
*
* 这里用 **B**：生成和写盘都在 Host，前端只负责传「写到哪儿」。
*/
const execFileAsync = promisify(execFile);
/**
* 弹出系统「选择文件夹」对话框。
*
* ## 实现
*
* Windows 上用 PowerShell 调 `System.Windows.Forms.FolderBrowserDialog`。
* 它是最接近原生体验的做法，老师一看就懂。
*
* 非 Windows 直接返回空串（调用方退回默认目录）。
*
* @param title 对话框标题
* @returns 选中的目录；取消或失败返回空串
*/
async function pickDirectory(title = "选择导出位置") {
	if (process.platform !== "win32") return "";
	const script = [
		"Add-Type -AssemblyName System.Windows.Forms | Out-Null",
		"$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
		`$dialog.Description = '${title.replace(/'/g, "''")}'`,
		"$dialog.ShowNewFolderButton = $true",
		"if ($env:DSH_PICK_START -and (Test-Path $env:DSH_PICK_START)) {",
		"  $dialog.SelectedPath = $env:DSH_PICK_START",
		"}",
		"$top = New-Object System.Windows.Forms.Form",
		"$top.TopMost = $true",
		"$top.WindowState = \"Minimized\"",
		"$top.ShowInTaskbar = $false",
		"$result = $dialog.ShowDialog($top)",
		"$top.Dispose()",
		"if ($result -eq [System.Windows.Forms.DialogResult]::OK) {",
		"  Write-Output $dialog.SelectedPath",
		"}"
	].join("\n");
	try {
		const { stdout } = await execFileAsync("powershell.exe", [
			"-NoProfile",
			"-NonInteractive",
			"-Command",
			script
		], {
			timeout: 12e4,
			encoding: "utf8",
			env: {
				...process.env,
				DSH_PICK_START: defaultPickStart()
			},
			windowsHide: true
		});
		const picked = stdout.trim();
		return picked === "" ? "" : picked;
	} catch {
		return "";
	}
}
/** 对话框的起始目录：优先用「下载」，没有再退到用户目录。 */
function defaultPickStart() {
	const home = os.homedir();
	for (const name of [
		"Downloads",
		"下载",
		"Desktop",
		"桌面"
	]) {
		const candidate = path.join(home, name);
		try {
			if (fs.statSync(candidate).isDirectory()) return candidate;
		} catch {}
	}
	return home;
}
//#endregion
//#region src/grades-export.ts
/** 及格线。 */
const PASS_SCORE = 60;
/**
* 把成绩文本转成数字。
*
* ## 为什么要特殊处理
*
* 成绩列里除了数字还有等级制：「优秀」「良好」「合格」「不合格」「免修」。
* 这些**没法参与数值计算**（不能当 0 分），要整体跳过。
*
* 「不合格」虽然语义上是 0 分，但上游没给具体分数，
* 算进「不及格人次」但不参与平均分 —— 否则会把平均分拉低得莫名其妙。
*/
function scoreValue(text) {
	const trimmed = text.trim();
	if (trimmed === "") return void 0;
	if (/^\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
}
/**
* 判断一条成绩是否算「不及格」。
*
* - 数字：< 60 算不及格
* - 「不合格」：算不及格（上游对等级制挂科的写法）
* - 其它等级（优秀/良好/合格/免修…）：不算
*/
function isFailed(text) {
	const trimmed = text.trim();
	if (trimmed === "不合格") return true;
	const value = scoreValue(trimmed);
	if (value === void 0) return false;
	return value < PASS_SCORE;
}
/**
* 按班级汇总。
*
* @param rows 当前筛选条件下的全部成绩记录
* @returns 按班级名排序的汇总列表
*/
function summarizeByClass(rows) {
	const map = /* @__PURE__ */ new Map();
	for (const row of rows) {
		const className = String(row["className"] ?? "").trim();
		if (className === "") continue;
		let acc = map.get(className);
		if (acc === void 0) {
			acc = {
				students: /* @__PURE__ */ new Set(),
				courses: /* @__PURE__ */ new Set(),
				recordCount: 0,
				numericCount: 0,
				passCount: 0,
				failedStudents: /* @__PURE__ */ new Set(),
				failedRecords: 0,
				total: 0,
				max: void 0,
				min: void 0
			};
			map.set(className, acc);
		}
		acc.recordCount += 1;
		const studentNo = String(row["studentNo"] ?? "").trim();
		if (studentNo !== "") acc.students.add(studentNo);
		const course = String(row["course"] ?? "").trim();
		if (course !== "") acc.courses.add(course);
		const score = String(row["finalScore"] ?? "");
		if (isFailed(score)) {
			acc.failedRecords += 1;
			if (studentNo !== "") acc.failedStudents.add(studentNo);
		}
		const value = scoreValue(score);
		if (value !== void 0) {
			acc.numericCount += 1;
			acc.total += value;
			if (value >= PASS_SCORE) acc.passCount += 1;
			acc.max = acc.max === void 0 ? value : Math.max(acc.max, value);
			acc.min = acc.min === void 0 ? value : Math.min(acc.min, value);
		}
	}
	const out = [];
	for (const [className, acc] of map) out.push({
		className,
		studentCount: acc.students.size,
		courseCount: acc.courses.size,
		recordCount: acc.recordCount,
		numericCount: acc.numericCount,
		passCount: acc.passCount,
		passRate: acc.numericCount === 0 ? void 0 : acc.passCount / acc.numericCount,
		failedStudents: acc.failedStudents.size,
		failedRecords: acc.failedRecords,
		averageScore: acc.numericCount === 0 ? void 0 : acc.total / acc.numericCount,
		maxScore: acc.max,
		minScore: acc.min
	});
	out.sort((a, b) => a.className.localeCompare(b.className, "zh-Hans-CN"));
	return out;
}
/** 保留两位小数；undefined 显示「—」。 */
function round2(value) {
	if (value === void 0) return "—";
	return Math.round(value * 100) / 100;
}
/**
* 及格率：写成 0~1 的小数，靠 Excel 的百分比格式显示成百分数。
*
* ⚠️ 不要在这里乘 100 —— 那样再设 `0.00%` 格式会变成「9233.33%」。
*/
function percent(rate) {
	if (rate === void 0) return "—";
	return Math.round(rate * 1e4) / 1e4;
}
/** 成绩详情表的列定义（顺序和界面一致）。 */
const DETAIL_COLUMNS = [
	{
		key: "year",
		title: "学年",
		width: 12
	},
	{
		key: "term",
		title: "学期",
		width: 6
	},
	{
		key: "name",
		title: "姓名",
		width: 12
	},
	{
		key: "className",
		title: "班级",
		width: 18
	},
	{
		key: "course",
		title: "课程名称",
		width: 26
	},
	{
		key: "finalScore",
		title: "最终成绩",
		width: 10
	},
	{
		key: "studentNo",
		title: "学号",
		width: 14
	},
	{
		key: "idCard",
		title: "身份证号",
		width: 20
	},
	{
		key: "grade",
		title: "年级",
		width: 8
	},
	{
		key: "college",
		title: "学院",
		width: 22
	},
	{
		key: "makeupScore",
		title: "补考成绩",
		width: 10
	},
	{
		key: "retakeScore",
		title: "重修成绩",
		width: 10
	},
	{
		key: "examType",
		title: "考试性质",
		width: 12
	},
	{
		key: "teacher",
		title: "任课教师",
		width: 10
	},
	{
		key: "voided",
		title: "是否作废",
		width: 9
	}
];
/** 班级总览表的列定义。 */
const SUMMARY_COLUMNS = [
	{
		key: "className",
		title: "班级",
		width: 20
	},
	{
		key: "studentCount",
		title: "学生人数",
		width: 10
	},
	{
		key: "courseCount",
		title: "课程门数",
		width: 10
	},
	{
		key: "recordCount",
		title: "成绩条数",
		width: 10
	},
	{
		key: "passRate",
		title: "及格率",
		width: 10
	},
	{
		key: "failedStudents",
		title: "不及格人数",
		width: 12
	},
	{
		key: "failedRecords",
		title: "不及格人次",
		width: 12
	},
	{
		key: "averageScore",
		title: "平均分",
		width: 10
	},
	{
		key: "maxScore",
		title: "最高分",
		width: 9
	},
	{
		key: "minScore",
		title: "最低分",
		width: 9
	}
];
/** 表头样式：浅灰底、加粗、居中。 */
function styleHeader(row) {
	row.font = {
		bold: true,
		size: 11
	};
	row.alignment = {
		vertical: "middle",
		horizontal: "center"
	};
	row.fill = {
		type: "pattern",
		pattern: "solid",
		fgColor: { argb: "FFEFEFEF" }
	};
	row.height = 22;
}
/**
* 生成成绩导出用的 xlsx。
*
* ## ⚠️ 只能在 Host 跑
*
* 用了 `import()` 动态加载 exceljs —— **不要在 client 侧调用**。
* client bundle 只能 require 那 4 个允许的模块，静态 import 会让
* DSH 直接起不来（踩过）。
*
* 动态 `import()` 在这里是安全的：这个函数只由 Host 路由调用，
* 而 Host 侧是完整的 Node 环境。
*/
async function buildGradesWorkbook(rows) {
	const workbook = new (await (import("exceljs"))).default.Workbook();
	workbook.creator = "小石工";
	workbook.created = /* @__PURE__ */ new Date();
	const summary = summarizeByClass(rows);
	const sheet1 = workbook.addWorksheet("班级情况总览");
	sheet1.columns = SUMMARY_COLUMNS.map((col) => ({
		header: col.title,
		key: col.key,
		width: col.width
	}));
	styleHeader(sheet1.getRow(1));
	for (const item of summary) {
		const row = sheet1.addRow({
			className: item.className,
			studentCount: item.studentCount,
			courseCount: item.courseCount,
			recordCount: item.recordCount,
			passRate: percent(item.passRate),
			failedStudents: item.failedStudents,
			failedRecords: item.failedRecords,
			averageScore: round2(item.averageScore),
			maxScore: round2(item.maxScore),
			minScore: round2(item.minScore)
		});
		const rateCell = row.getCell("passRate");
		if (typeof rateCell.value === "number") rateCell.numFmt = "0.00%";
		if (item.failedStudents > 0) row.getCell("failedStudents").font = { color: { argb: "FFC00000" } };
		if (item.failedRecords > 0) row.getCell("failedRecords").font = { color: { argb: "FFC00000" } };
	}
	sheet1.views = [{
		state: "frozen",
		ySplit: 1
	}];
	const sheet2 = workbook.addWorksheet("成绩详情");
	sheet2.columns = DETAIL_COLUMNS.map((col) => ({
		header: col.title,
		key: col.key,
		width: col.width
	}));
	styleHeader(sheet2.getRow(1));
	for (const row of rows) {
		const record = {};
		for (const column of DETAIL_COLUMNS) record[column.key] = String(row[column.key] ?? "");
		const added = sheet2.addRow(record);
		if (isFailed(record["finalScore"] ?? "")) added.getCell("finalScore").font = { color: { argb: "FFC00000" } };
	}
	sheet2.views = [{
		state: "frozen",
		ySplit: 1
	}];
	sheet2.autoFilter = {
		from: {
			row: 1,
			column: 1
		},
		to: {
			row: 1,
			column: DETAIL_COLUMNS.length
		}
	};
	const buffer = await workbook.xlsx.writeBuffer();
	return Buffer.from(buffer);
}
//#endregion
//#region src/xjbt-continue-edu.ts
/**
* 继续教育：打开浏览器 + 注入油猴脚本。
*
* ## 需求
*
* 老师点「继续教育」→ 打开网站 → 自己输账号密码登录 → 进课程页
* → **脚本自动生效**。
*
* ## 为什么不装油猴
*
* 用户确认「可以不装油猴」。油猴本身也是往页面里注入代码，
* 我们用 CDP 直接注入，效果一样但：
*   · 不用分发油猴安装包
*   · 不受油猴版本 UI 变化影响
*   · 没有「装到一半失败」的中间状态
*
* ## 核心技术点
*
* ### ⚠️ 用 `addScriptToEvaluateOnNewDocument`，不是 `evaluate`
*
* `evaluate()` 只对**当前这一页**生效 —— 老师点进课程页就没了。
* `addScriptToEvaluateOnNewDocument()` 是「每开一个新文档都先跑这段」，
* 这才是油猴 `@run-at document-start` 的等价物。
*
* ### 为什么要监听 frameNavigated
*
* 注入是「按 target 挂」的。老师登录后跳到课程页，可能是**同一个 target
* 换了 URL**（SPA 路由），也可能是新开 target。两种情况都要处理：
*   · 同一个 target → `addScriptToEvaluateOnNewDocument` 天然覆盖
*   · 新 target → 每次 `Target.targetCreated` 都要重新挂
*
* ### 独立用户数据目录
*
* 用 `~/.dsh/storages/xjbt-browser/`，老师登录一次 Edge 记住 cookie，
* 下次点菜单直接进课程页。
*/
/**
* 脚本生效的域名（和油猴脚本的 `@match *://*.yxlearning.com/*` 一致）。
*
* ## 为什么只有一个
*
* 只看**执行**的域名。但注入要挂在**整条跳转链**上 —— 见 `MATCH_HOSTS`。
*/
const SCRIPT_HOST_SUFFIX = "yxlearning.com";
/**
* 找本机的 Chrome / Edge。
*
* ## 优先 Edge
*
* Windows 10/11 系统自带 Edge，几乎不会缺。Chrome 是备选 ——
* 有些老师的机器上装了 Chrome 但 Edge 被精简掉了。
*
* 顺序：Edge → Chrome。
*/
const BROWSER_CANDIDATES$3 = [{
	name: "Edge",
	paths: [
		"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
		"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
		path.join(os.homedir(), "AppData", "Local", "Microsoft", "Edge", "Application", "msedge.exe")
	]
}, {
	name: "Chrome",
	paths: [
		"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
		"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
		path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe")
	]
}];
/**
* 找本机可用的浏览器。
*
* @returns 找到返回 `{name, path}`，都没有返回 `null`
*/
function findXjbtBrowser() {
	for (const candidate of BROWSER_CANDIDATES$3) for (const exe of candidate.paths) try {
		if (fs.existsSync(exe)) return {
			name: candidate.name,
			path: exe
		};
	} catch {}
	return null;
}
/**
* 读上一次运行留下的 CDP 端口。
*
* ## 为什么

* Chromium 系（Edge / Chrome）用 `--user-data-dir` 启动后，会在目录里写
* `DevToolsActivePort`，第一行就是调试端口。
*
* 如果浏览器**还开着**，新进程会把网址转给已有窗口然后退出 ——
* 我们拿不到新端口。这时候读这个文件就能连上已有实例。
*
* @returns 端口号；没有或读不出来返回 0
*/
/** 我们自己记的 CDP 端口文件名（放浏览器数据目录里）。 */
const PORT_FILE = ".dsh-cdp-port";
function readExistingPort(profileDir) {
	try {
		const file = path.join(profileDir, PORT_FILE);
		if (!fs.existsSync(file)) return 0;
		const first = fs.readFileSync(file, "utf8").split("\n")[0]?.trim() ?? "";
		const port = Number(first);
		return Number.isInteger(port) && port > 0 ? port : 0;
	} catch {
		return 0;
	}
}
/** 记住端口，供下次复用。 */
function rememberPort(profileDir, port) {
	try {
		fs.writeFileSync(path.join(profileDir, PORT_FILE), `${port}\n`, "utf8");
	} catch {}
}
/**
* 探测某个端口上的 CDP 是否还活着。
*
* @returns 活着返回 browser 级 ws 地址；否则空串
*/
async function probeCdp(port) {
	if (port <= 0) return "";
	try {
		const url = (await getJson$2(`http://127.0.0.1:${port}/json/version`, 2e3)).webSocketDebuggerUrl;
		return typeof url === "string" ? url : "";
	} catch {
		return "";
	}
}
/** 老师长期使用的用户数据目录（记住登录态）。 */
function xjbtProfileDir(root) {
	return path.join(root, "storages", "xjbt-browser");
}
const sleep$2 = (ms) => new Promise((resolve) => {
	setTimeout(resolve, ms);
});
/** 发一个 HTTP GET，拿 CDP 的 JSON 列表。 */
function getJson$2(url, timeoutMs) {
	return new Promise((resolve, reject) => {
		const request = http.get(url, (response) => {
			let body = "";
			response.on("data", (chunk) => {
				body += chunk;
			});
			response.on("end", () => {
				try {
					resolve(JSON.parse(body));
				} catch (error) {
					reject(error);
				}
			});
		});
		request.on("error", reject);
		request.setTimeout(timeoutMs, () => {
			request.destroy(/* @__PURE__ */ new Error("timeout"));
		});
	});
}
/**
* 连上 CDP 的 browser 级 websocket。
*
* ## 用 Node 内置的 WebSocket
*
* Node 22+ 有全局 `WebSocket`（和浏览器同 API）。DSH 要求的 Node 版本
* 足够新，不需要额外装 `ws` 包 —— 少一个依赖少一份风险。
*/
async function connectCdp(wsUrl) {
	const Ws = globalThis.WebSocket;
	if (Ws === void 0) throw new Error("当前 Node 版本不支持 WebSocket（需要 Node 22+）。");
	const socket = new Ws(wsUrl);
	const pending = /* @__PURE__ */ new Map();
	let nextId = 1;
	await new Promise((resolve, reject) => {
		socket.onopen = () => {
			resolve();
		};
		socket.onerror = () => {
			reject(/* @__PURE__ */ new Error("连不上浏览器调试接口。"));
		};
	});
	socket.onmessage = (event) => {
		try {
			const message = JSON.parse(String(event.data));
			if (message.id === void 0) return;
			const slot = pending.get(message.id);
			if (slot === void 0) return;
			pending.delete(message.id);
			if (message.error !== void 0) slot.reject(new Error(message.error.message ?? "CDP 调用失败。"));
			else slot.resolve(message.result);
		} catch {}
	};
	const listeners = [];
	socket.addEventListener("message", (event) => {
		try {
			const message = JSON.parse(String(event.data));
			if (message.method === void 0) return;
			for (const listener of listeners) try {
				listener({
					method: message.method,
					params: message.params ?? {}
				});
			} catch {}
		} catch {}
	});
	return {
		send(method, params = {}, sessionId) {
			const id = nextId;
			nextId += 1;
			const payload = {
				id,
				method,
				params
			};
			if (sessionId !== void 0) payload["sessionId"] = sessionId;
			return new Promise((resolve, reject) => {
				pending.set(id, {
					resolve,
					reject
				});
				socket.send(JSON.stringify(payload));
				setTimeout(() => {
					if (pending.delete(id)) reject(/* @__PURE__ */ new Error(`CDP 超时：${method}`));
				}, 15e3);
			});
		},
		on(handler) {
			listeners.push(handler);
		},
		close() {
			try {
				socket.close();
			} catch {}
		}
	};
}
/**
* 打开继续教育网站，并把油猴脚本注入进去。
*
* @param options.url         要打开的网址
* @param options.script      油猴脚本源码（原样注入，不改一个字）
* @param options.profileDir  用户数据目录（留住登录态）
* @param options.port        CDP 调试端口
* @returns 成功返回浏览器名和网址
* @throws 找不到浏览器 / 浏览器起不来时抛错（消息是给老师看的）
*/
async function openXjbtSite(options) {
	const browser = findXjbtBrowser();
	if (browser === null) throw new Error("没有找到 Edge 或 Chrome 浏览器。继续教育功能需要它们之一才能运行。");
	fs.mkdirSync(options.profileDir, { recursive: true });
	let wsUrl = await probeCdp(readExistingPort(options.profileDir));
	if (!(wsUrl !== "")) {
		spawn(browser.path, [
			`--remote-debugging-port=${options.port}`,
			`--user-data-dir=${options.profileDir}`,
			"--new-window",
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-features=Translate",
			"--autoplay-policy=no-user-gesture-required",
			options.url
		], {
			detached: true,
			stdio: "ignore"
		}).unref();
		for (let attempt = 0; attempt < 40; attempt += 1) {
			await sleep$2(250);
			wsUrl = await probeCdp(options.port);
			if (wsUrl !== "") {
				rememberPort(options.profileDir, options.port);
				break;
			}
		}
		if (wsUrl === "") {
			if (await probeCdp(readExistingPort(options.profileDir)) !== "") throw new Error("已经有一个继续教育的浏览器窗口开着。请先关掉它，再点一次。");
			throw new Error("浏览器启动超时。请确认本机有 Edge 或 Chrome 后重试。");
		}
	}
	const cdp = await connectCdp(wsUrl);
	/** 已经挂过的 target（避免重复挂，每次挂都会叠一份脚本）。 */
	const injected = /* @__PURE__ */ new Set();
	/** 给一个 target 挂脚本（幂等）。 */
	const injectTarget = async (targetId, type) => {
		if (type !== "page") return;
		if (injected.has(targetId)) return;
		injected.add(targetId);
		try {
			await attachAndInject(cdp, targetId, options.script);
		} catch {
			injected.delete(targetId);
		}
	};
	cdp.on((event) => {
		if (event.method === "Target.attachedToTarget") {
			const info = event.params["targetInfo"] ?? {};
			if (typeof info.targetId === "string") injectTarget(info.targetId, info.type ?? "");
			return;
		}
		if (event.method === "Target.targetInfoChanged") {
			const info = event.params["targetInfo"] ?? {};
			if (typeof info.targetId === "string" && (info.url ?? "").includes("yxlearning")) injectTarget(info.targetId, info.type ?? "");
		}
	});
	await cdp.send("Target.setAutoAttach", {
		autoAttach: true,
		waitForDebuggerOnStart: false,
		flatten: true
	});
	const targets = await cdp.send("Target.getTargets");
	for (const target of targets.targetInfos ?? []) await injectTarget(target.targetId, target.type);
	runningCdp = cdp;
	return {
		browser: browser.name,
		url: options.url
	};
}
/** 常驻的 CDP 连接（浏览器退出时自然断开）。 */
let runningCdp;
/**
* 把脚本挂到一个 page target 上。
*
* 两个关键命令：
*
*   `Page.addScriptToEvaluateOnNewDocument`  每次新文档加载都先跑这段
*   `Page.navigate`                          （可选）跳转
*/
async function attachAndInject(cdp, targetId, script) {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		let sessionId;
		try {
			sessionId = (await cdp.send("Target.attachToTarget", {
				targetId,
				flatten: true
			})).sessionId ?? "";
		} catch {
			return;
		}
		if (sessionId === "") return;
		try {
			await cdp.send("Page.enable", {}, sessionId);
			const guard = [
				"(function () {",
				"  try {",
				"    var host = String(location.hostname || \"\").toLowerCase();",
				"    var suffix = " + JSON.stringify(SCRIPT_HOST_SUFFIX.toLowerCase()) + ";",
				"    var ok = host === suffix || (host.length > suffix.length",
				"      && host.slice(-(suffix.length + 1)) === \".\" + suffix);",
				"    if (!ok) return;",
				"  } catch (e) { return; }",
				"",
				"  /*",
				"   * ⚠️ 兜住 `window.onload`",
				"   *",
				"   * 脚本以 `window.onload = function(){...}` 开头。如果注入时页面",
				"   * **已经加载完**（readyState=complete），这个赋值永远不会触发。",
				"   *",
				"   * 我们把赋值截下来存进 _dshLoad，然后：",
				"   *   · 页面没加载完 → 挂到真正的 load 事件",
				"   *   · 页面已加载完 → 立刻调一次",
				"   *",
				"   * 原脚本一个字都不用改。",
				"   */",
				"  var _dshLoad = null;",
				"  try {",
				"    Object.defineProperty(window, \"onload\", {",
				"      configurable: true,",
				"      get: function () { return _dshLoad; },",
				"      set: function (fn) {",
				"        _dshLoad = fn;",
				"        if (typeof fn !== \"function\") return;",
				"        var run = function () {",
				"          try { fn(); } catch (e) { console.error(\"[DSH] onload 回调出错:\", e); }",
				"        };",
				"        if (document.readyState === \"complete\") {",
				"          /* 已经加载完 —— 直接异步调一次，别在注入阶段同步跑 */",
				"          setTimeout(run, 0);",
				"        } else {",
				"          window.addEventListener(\"load\", run, { once: true });",
				"        }",
				"      },",
				"    });",
				"  } catch (e) { console.error(\"[DSH] 无法接管 onload:\", e); }",
				"",
				script,
				"})();"
			].join("\n");
			await cdp.send("Page.addScriptToEvaluateOnNewDocument", { source: guard }, sessionId);
			return;
		} catch (error) {
			if (attempt === 19) throw error;
			await sleep$2(300);
		}
	}
}
/**
* 一站式：读脚本 → 找浏览器 → 启动 → 注入。
*
* ## 为什么封成一个函数
*
* `index.ts` 那块不 import node 内置模块（`path` / `os` / `fs`），
* 全项目都是这样 —— 把路径处理集中在各自的模块里。
*
* 所以这里把「读脚本 + 找 profile 目录 + 挑端口」都包进来，
* 路由那边只需要传一个根目录。
*
* @param options.root  插件根目录（读 `assets/userscripts/` 用）
* @param options.home  用户主目录（放浏览器数据用）
* @param options.url   要打开的网址
*/
async function launchContinueEdu(options) {
	const scriptPath = path.join(options.root, "assets", "userscripts", "xjbt_continue_edu.user.js");
	const userScript = await fsp.readFile(scriptPath, "utf8");
	const script = options.loginHelper === void 0 ? userScript : `${userScript}\n\n/* ===== 继续教育登录页辅助 ===== */\n${options.loginHelper}`;
	const port = await pickFreePort();
	return openXjbtSite({
		url: options.url,
		script,
		profileDir: xjbtProfileDir(path.join(options.home, ".dsh")),
		port
	});
}
/**
* 找一个空闲的 TCP 端口。
*
* 为什么不写死 9222？—— 老师可能已经开着一个带调试端口的 Edge，
* 撞端口会让 CDP 连到别人的浏览器上。
*/
async function pickFreePort() {
	const net = await import("node:net");
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => {
				if (port === 0) reject(/* @__PURE__ */ new Error("没有找到空闲端口。"));
				else resolve(port);
			});
		});
	});
}
//#endregion
//#region src/xjbt-credentials.ts
/** 凭据文件名。 */
const XJBT_CREDENTIALS_FILE = ".dsh-jxjy-credentials.json";
/** 读凭据。没有或读坏了返回 undefined。 */
async function readXjbtCredentials(profileDir) {
	const file = path.join(profileDir, XJBT_CREDENTIALS_FILE);
	try {
		const text = await fsp.readFile(file, "utf8");
		const data = JSON.parse(text);
		if (data.version !== 1) return void 0;
		const account = typeof data.account === "string" ? data.account.trim() : "";
		const password = typeof data.password === "string" ? data.password : "";
		if (account === "" || password === "") return void 0;
		return {
			account,
			password
		};
	} catch {
		return;
	}
}
/** 存凭据。 */
async function writeXjbtCredentials(profileDir, credentials) {
	await fsp.mkdir(profileDir, { recursive: true });
	const file = path.join(profileDir, XJBT_CREDENTIALS_FILE);
	const stored = {
		version: 1,
		account: credentials.account,
		password: credentials.password,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	await fsp.writeFile(file, JSON.stringify(stored, null, 2), "utf8");
}
/** 清掉凭据。 */
async function clearXjbtCredentials(profileDir) {
	const file = path.join(profileDir, XJBT_CREDENTIALS_FILE);
	try {
		await fsp.unlink(file);
	} catch {}
}
//#endregion
//#region src/xjbt-login-helper.ts
/**
* 继续教育登录页的辅助脚本（注入到 `https://jxjy.xjbthrss.cn/`）。
*
* ## 做什么
*
*   ① 识别验证码（4 位数字）并自动填入
*   ② 账号密码已保存过 → 自动填好
*   ③ 老师点「登录」→ 记住账号密码（下次自动填）
*
* ## 为什么要「字符串 + 注入」而不是普通模块
*
* 这段代码要跑在**别人的网页里**，不能 `import`。所以由 Host 拼成
* 一整段文本，用 `Page.addScriptToEvaluateOnNewDocument` 注入。
*
* ## ⚠️ 注入脚本必须写成**独立文件**，不能塞进模板字符串
*
* 第一版把 200 多行 JS 直接写在 TS 的模板字符串里，结果脚本内部的
* 反引号（比如注释里的 `jxjy-mgm.xjbthrss.cn`）把外层模板串提前截断，
* 报了一堆语法错误。
*
* 现在脚本放在 `assets/scripts/xjbt-login-helper.js`，
* 运行时读进来 + 替换占位符即可。
*/
/** 脚本模板里的占位符 —— 运行时替换成真实数据。 */
const PLACEHOLDER_TEMPLATES = "__DSH_DIGIT_TEMPLATES__";
const PLACEHOLDER_CREDENTIAL = "__DSH_SAVED_CREDENTIAL__";
/**
* 读注入脚本并填好配置。
*
* @param root        插件根目录
* @param templates   数字模板（来自 `vcode-recognize.ts`）
* @param credential  已保存的账号密码；没有就传 `undefined`
* @returns 可以直接注入的完整源码
*/
async function buildLoginHelperScript(root, templates, credential) {
	const file = path.join(root, "assets", "scripts", "xjbt-login-helper.js");
	let source;
	try {
		source = await fsp.readFile(file, "utf8");
	} catch {
		throw new Error(`找不到登录辅助脚本：${file}`);
	}
	const templateLiteral = JSON.stringify(templates);
	const credentialLiteral = credential === void 0 ? "null" : JSON.stringify({
		account: credential.account,
		password: credential.password
	});
	return source.split(PLACEHOLDER_TEMPLATES).join(templateLiteral).split(PLACEHOLDER_CREDENTIAL).join(credentialLiteral);
}
//#endregion
//#region src/drawings.ts
/**
* 科研绘图：读取插件内置的 186 个 SVG 模板。
*
* ## 文件放哪
*
* `assets/drawings/<编号>.txt` —— 每个文件里就是一段完整的 `<svg>…</svg>`，
* 来自用户提供的绘图工具素材库。
*
* ## 为什么用「按需读」而不是一次性打包成 JSON
*
* 186 个文件合计 2.93 MB。一次性序列化成 JSON 塞给前端，
* 首屏就要下载 3 MB、解析 3 MB —— 老师只想找一张图时，这是白等。
*
* 所以分两个接口：
*
*   `list()`  只返回 `{ id, title, text }`（标题和全文，用来搜索）
*   `read()`  返回某一张的完整 SVG
*
* 标题和文字在**首次 list 时解析一次并缓存** —— 之后再查不用重读文件。
*/
/** 缓存：解析一次，后续复用。 */
let cache$1;
/**
* 从 SVG 源码里提取一个「像标题」的文字。
*
* ## 为什么不能直接取第一个 `<text>`
*
* 实测 186 个文件里，很多第一个 `<text>` 是零散标注 ——
* 「物理实体层」「DMT1」「O₂」这种，拿它当标题列表里全是碎片。
*
* 所以按「最像标题」挑：
*   1. 优先找 `font-weight="bold"` 的（标题通常加粗）
*   2. 其次找字数适中（4~40 字）且不是纯符号的
*   3. 都没有就取第一个非空文字
*/
function pickTitle(rawSvg) {
	const texts = [...stripPromptTail(rawSvg).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => ({
		tag: match[0],
		text: match[1].replace(/\s+/g, " ").trim()
	})).filter((item) => item.text !== "");
	if (texts.length === 0) return "";
	/** 纯符号 / 单个字母数字的，不算标题。 */
	const isNoise = (text) => {
		return text.replace(/[\s\p{P}\p{S}]/gu, "").length < 2;
	};
	const bold = texts.find((item) => /font-weight\s*=\s*["']?(bold|[6-9]00)/i.test(item.tag));
	if (bold !== void 0 && !isNoise(bold.text)) return bold.text.slice(0, 60);
	const reasonable = texts.find((item) => !isNoise(item.text) && item.text.length >= 2 && item.text.length <= 60);
	if (reasonable !== void 0) return reasonable.text;
	return texts[0].text.slice(0, 60);
}
/** 读目录下所有 `.txt`，按编号排序。 */
async function readAll(root) {
	const dir = path.join(root, "assets", "drawings");
	let names;
	try {
		names = await fsp.readdir(dir);
	} catch {
		throw new Error(`找不到绘图模板目录：${dir}`);
	}
	const ids = names.filter((name) => name.toLowerCase().endsWith(".txt")).map((name) => name.slice(0, -4)).sort((a, b) => {
		const na = Number(a);
		const nb = Number(b);
		if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
		if (Number.isFinite(na)) return -1;
		if (Number.isFinite(nb)) return 1;
		return a.localeCompare(b);
	});
	const byId = /* @__PURE__ */ new Map();
	const metas = [];
	for (const id of ids) {
		const svg = await fsp.readFile(path.join(dir, `${id}.txt`), "utf8");
		byId.set(id, svg);
		const allText = [...stripPromptTail(svg).matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((match) => match[1].trim()).filter((text) => text !== "").join(" ").replace(/\s+/g, " ").slice(0, 400);
		metas.push({
			id,
			title: pickTitle(svg),
			text: allText
		});
	}
	return {
		metas,
		byId
	};
}
/**
* 列出所有图（不发 SVG 本身，只有标题和搜索文字）。
*
* 第一次调用会读 186 个文件并解析标题（约 200~400 ms），之后走缓存。
*/
async function listDrawings(root) {
	if (cache$1 === void 0) cache$1 = await readAll(root);
	return cache$1.metas;
}
/**
* 读某一张的完整 SVG。
*
* @returns SVG 源码；没有这个编号时返回 `undefined`
*/
async function readDrawing(root, id) {
	if (cache$1 === void 0) cache$1 = await readAll(root);
	return cache$1.byId.get(id);
}
/**
* 给 `<svg>` 根标签补上 `width` / `height`（给 `<img>` 加载用）。
*
* ## 为什么需要
*
* 素材里有些 SVG 只有 `viewBox`，没有 `width`/`height`：
*
*     <svg xmlns="..." viewBox="0 0 800 960">
*
* 按规范 `<img>` 加载时应按 viewBox 推断尺寸，但**实测不少浏览器
* 直接渲染成 0×0**，界面上就是破图。
*
* ## 做法
*
* 从 `viewBox` 解析宽高补进根标签。已经有宽高的不动。
*
* ## 为什么不改原文件
*
* `assets/drawings/` 是用户的原始素材，编辑器里还要用原样 ——
* 只在「给 `<img>` 看」这条路径上补。
*/
function ensureSvgSizeForImage(svg) {
	const match = /<svg\b[^>]*>/i.exec(svg);
	if (match === null) return svg;
	const body = svg.slice(match.index);
	const rootTag = match[0];
	if (/\bwidth\s*=/.test(rootTag) && /\bheight\s*=/.test(rootTag)) return body;
	const viewBox = /viewBox\s*=\s*["']\s*([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)[\s,]+([-\d.]+)\s*["']/i.exec(rootTag);
	if (viewBox === null) return body;
	const width = Number(viewBox[3]);
	const height = Number(viewBox[4]);
	if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return body;
	return rootTag.replace(/<svg\b/i, `<svg width="${Math.round(width)}" height="${Math.round(height)}"`) + body.slice(rootTag.length);
}
/**
* 把 SVG 里**裸的 `&`** 转成 `&amp;`。
*
* ## 为什么必须做
*
* XML 规范里 `&` 是实体引用的开头（`&amp;` `&lt;` `&#123;`…）。
* 裸 `&` 会让整个文档解析失败。
*
* 实测 186 个素材里有大量裸 `&`：
*
*     <text>Real-time Synchronization & Predictive Analytics</text>
*     <text>Metrics & Logs</text>
*
* 而 `<img>` 加载解析失败的 SVG 是**静默的** —— 不报错、不显示，
* 界面上就是一个破图。这正是「DOM 里有 `<img>`、src 有值、
* 控制台无报错，但图片空白」的原因。
*
* ## 只转非实体
*
* `&amp;` `&lt;` `&#123;` `&#x1F;` 这些已经是合法实体，再转就成
* `&amp;amp;`，屏幕上会显示字面的 `&amp;`。
*
* 正则用否定前瞻排除它们：`&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);)`
*/
function escapeBareAmpersand(svg) {
	return svg.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
}
/**
* 去掉素材末尾「给 AI 的提示词」段落。
*
* ## 这些文件的布局
*
*     <svg ...>
*       ...图形...
*     </svg>
*
*
*     请根据我给你的文字内容，嵌套到这个视觉模板中（…）
*     以下为我的内容：
*
* 末尾那段是用户写给 AI 的提示词，**不是图形的一部分**，
* 渲染时必须去掉 —— 否则会被当成 HTML 文本显示在图片下面。
*
* ## 为什么按 `</svg>` 切而不是按「请根据」切
*
* 「请根据」是文案，实测至少有兩種开场：
*
*     请根据我给你的文字内容，嵌套到这个视觉模板中…
*     请根据我上面总结的样式规范，将我提供的数据…
*
* 而且 SVG 内部万一带了这几个字，按关键词切会把图形切坏。
* `</svg>` 是文档结构边界，不依赖文案。
*
* ## 没有 `</svg>` 的怎么办
*
* 有两个文件（367、368）根本不是 SVG —— 是 Markdown 格式的
* 样式规范文档。返回空串，前端会显示占位而不是把整篇文档塞进 DOM。
*/
function stripPromptTail(svg) {
	const start = svg.search(/<svg\b/i);
	if (start < 0) return "";
	const end = svg.indexOf("</svg>", start);
	if (end < 0) {
		const selfClosing = svg.indexOf("/>", start);
		return selfClosing < 0 ? "" : svg.slice(start, selfClosing + 2);
	}
	return svg.slice(start, end + 6);
}
/**
* 从素材原文里取出「给 AI 的提示词」那段。
*
* ## 素材的结构
*
*     <svg …>
*       …图形…
*     </svg>
*
*
*     请根据我给你的文字内容，嵌套到这个视觉模板中（…）
*     以下为我的内容：
*
* 后半段就是这个模板的**使用说明**。AI 改图时要把这段拼进提示词：
*
*     模板 SVG + 这段说明 + 用户提供的内容
*
* 注意：`stripPromptTail` 会把它从 SVG 里剥掉（不该显示在画面上），
* 这里要**单独**取出来。
*
* @returns 去掉首尾空白的那段文字；素材里没有就返回空串
*/
function extractPrompt(svg) {
	const start = svg.search(/<svg\b/i);
	if (start < 0) return "";
	const end = svg.indexOf("</svg>", start);
	if (end < 0) return "";
	const tail = svg.slice(end + 6);
	const cut = tail.search(/<svg\b|<\?xml/i);
	return (cut < 0 ? tail : tail.slice(0, cut)).trim();
}
//#endregion
//#region src/drawings-ai.ts
/**
* 输出上限。
*
* 一张 SVG 通常 1.5~3 万字符 ≈ 1~2 万 token。取 16000 的理由：
*
*   · 32,000 时模型会一直写到上限，又慢又容易中途超时
*   · 16,000 足够放一张大图，速度快一倍
*   · 真被截断的话 `extractSvg` 会找不到 `</svg>`，前端会明确报错
*     （而不是静默替换成半张图）
*/
const MAX_OUTPUT_TOKENS$2 = 16e3;
/** 拼提示词。 */
function buildEditPrompt(input) {
	const lines = [
		"你是 SVG 图形编辑助手。按用户要求修改给定的 SVG，返回修改后的完整 SVG 源码。",
		"",
		"## 硬性要求（必须全部遵守）",
		"",
		"1. 只输出 SVG 源码本身：从 `<svg` 开始，到 `</svg>` 结束。",
		"2. **不要**用 markdown 代码块包裹（不要 ```svg 也不要 ```）。",
		"3. **不要**在前后写任何解释、说明、寒暄。",
		"4. 保留原有的 `viewBox`、`xmlns`、`width`、`height` 属性。",
		"5. 不要引入外部资源（图片链接、字体文件、CSS 文件）。",
		"6. 不要添加 `<script>` 标签，也不要添加 `onclick` 这类事件属性。",
		"7. 文字内容保持原语言（中文还是中文），不要翻译。",
		"8. 只改用户要求改的部分，其它元素尽量保持原样。"
	];
	if (input.selected !== void 0) lines.push("", "## 当前选中的元素", "", "如果用户说「这个」「它」「选中的」，指的就是下面这个元素：", "", `\`<${input.selected.tag}>\``, ...Object.entries(input.selected.attrs).map(([name, value]) => `- ${name}: ${value}`), ...input.selected.text !== void 0 && input.selected.text !== "" ? [`- 文字内容: ${input.selected.text}`] : []);
	if ((input.attachments?.length ?? 0) > 0) lines.push("", "## 关于附件", "", "我上传了文件，请从里面提取**和这张图相关的内容**来填充模板。", "文件可能很长，**不要逐字照搬** —— 挑出关键的标题、条目、层次即可，", "保持图形本身的布局和简洁。");
	lines.push("", "## 当前 SVG（这是要修改的视觉模板）", "", input.svg, "", "---", "", input.instruction.trim() === "" ? "请按你的判断优化这张图的视觉效果。" : input.instruction.trim());
	return lines.join("\n");
}
/**
* 从模型输出里抠出 SVG 源码。
*
* ## 为什么要抠
*
* 提示词里说了「只输出 SVG」，但模型经常不听 —— 实测常见几种：
*
*     ```svg
*     <svg …>…</svg>
*     ```
*
*     好的，这是修改后的 SVG：
*     <svg …>…</svg>
*
*     已按要求修改。主要改动：
*     1. …
*
* 所以不信任输出格式，直接找第一个 `<svg` 和最后一个 `</svg>`，
* 中间的部分就是要的内容。
*
* ## 安全清理
*
* 抠出来之后再删掉危险内容（`<script>`、`on*` 事件属性）。
* 虽然 `innerHTML` 里的 SVG 一般不会执行脚本，但防一手。
*
* @returns 干净的 SVG；找不到就返回 `undefined`
*/
function extractSvg(raw) {
	const start = raw.indexOf("<svg");
	if (start < 0) return void 0;
	const end = raw.lastIndexOf("</svg>");
	if (end < start) return void 0;
	let svg = raw.slice(start, end + 6).trim();
	svg = svg.replace(/<script\b[\s\S]*?<\/script>/gi, "");
	svg = svg.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "");
	svg = svg.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;");
	return svg;
}
/**
* 一次 AI 改图。
*
* @param input    用户要求 + 当前 SVG
* @param llm      `ctx.get('llm')`
* @param defaultModel `ctx.get('agentDefaultModel')`
* @param onDelta  每收到一段文字就回调（给 SSE 用）
* @param signal   取消信号
* @returns 干净的 SVG
* @throws 没有可用模型 / 模型没返回 SVG 时
*/
async function runAiEdit(input, llm, defaultModel, onDelta, signal) {
	if (llm === void 0) throw new Error("当前没有可用的模型服务。");
	const selection = defaultModel?.currentSelection?.();
	const provider = selection?.provider ?? "";
	const model = selection?.model ?? "";
	if (provider === "" || model === "") throw new Error("没有找到默认模型，请先在 DSH 里选一个模型。");
	const content = [{
		type: "text",
		text: buildEditPrompt(input)
	}];
	for (const attachment of input.attachments ?? []) content.push({
		type: attachment.kind === "image" ? "image" : "file",
		attachment: { attachmentId: attachment.attachmentId }
	});
	const messages = [{
		id: crypto.randomUUID(),
		role: "user",
		content,
		source: {
			kind: "plugin",
			plugin: "shzgczyjsxy-tool"
		}
	}];
	let chunks;
	if (typeof llm.prepareCall === "function") {
		const call = await llm.prepareCall({
			provider,
			model,
			maxTokens: MAX_OUTPUT_TOKENS$2
		}, signal);
		chunks = call.stream({
			...call.config,
			messages,
			maxTokens: MAX_OUTPUT_TOKENS$2,
			signal
		});
	} else chunks = llm.stream({
		provider,
		model,
		messages,
		maxTokens: MAX_OUTPUT_TOKENS$2,
		signal
	});
	const parts = /* @__PURE__ */ new Map();
	const part = (index) => {
		let existing = parts.get(index);
		if (existing === void 0) {
			existing = {
				text: "",
				closed: false
			};
			parts.set(index, existing);
		}
		return existing;
	};
	for await (const chunk of chunks) {
		if (chunk === null || typeof chunk !== "object") continue;
		const row = chunk;
		if (row.type !== "text-delta" && row.type !== "block-end") continue;
		if (typeof row.index !== "number" || !Number.isSafeInteger(row.index)) continue;
		if (row.type === "text-delta") {
			if (typeof row.text !== "string") continue;
			const target = part(row.index);
			if (target.closed) continue;
			target.text += row.text;
			onDelta(row.text);
			continue;
		}
		const block = row.block;
		if (block !== void 0 && block.type === "text" && typeof block.text === "string") {
			const target = part(row.index);
			target.text = block.text;
			target.closed = true;
		}
	}
	const svg = extractSvg([...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value.text).join(""));
	if (svg === void 0) throw new Error("模型没有返回 SVG 源码，请换个说法再试。");
	return svg;
}
//#endregion
//#region src/file-extract.ts
/**
* 文件内容提取：把上传的文档变成**纯文字**。
*
* ## 为什么必须提取
*
* 一开始我把 docx 原样存进附件库，作为 `{ type: 'file' }` 内容块发给模型 ——
* 结果生成半天没反应、弹窗自己关了。
*
* 后来查 DSH 的实现才发现它**内置了 LibreOffice + PDF.js**：
*
*     D:\soft\dsh\resources\app.asar.unpacked\dsh\node_modules\
*       @deepseek-ai/libreoffice-kit          ← 转档
*       @deepseek-ai/libreoffice-kit-win32-x64
*
* 也就是说 DSH 也是**先把文档转成文字**再交给模型，不是把二进制丢过去。
*
* ## 我们怎么做
*
* 不引入 LibreOffice（几百 MB，装到插件里不现实）。用已有的库：
*
*     jszip            → docx/xlsx/pptx 本质是 zip，先解压
*     fast-xml-parser  → 解析里面的 XML，抠出文字节点
*
*     各格式的文字在哪：
*       docx → word/document.xml  里的 `<w:t>`
*       xlsx → xl/sharedStrings.xml + xl/worksheets/sheet*.xml
*       pptx → ppt/slides/slide*.xml 里的 `<a:t>`
*       txt / md → 直接读
*       pdf  → 见下面 `extractPdf` 的说明
*
* ## 文字量要截断
*
* 一个 500 KB 的申报书能有几十万字，全塞进提示词会撑爆上下文。
* 截到 30000 字符（约 2 万 token），并在末尾注明「已截断」——
* 让模型知道它看的不是全文。
*/
/** 提取后的文字上限。约等于 2 万 token。 */
const MAX_TEXT = 3e4;
/** 支持提取文字的扩展名。 */
const TEXT_EXTENSIONS = /* @__PURE__ */ new Set([
	"txt",
	"md",
	"markdown",
	"csv",
	"json",
	"xml",
	"html",
	"htm"
]);
const ZIP_EXTENSIONS = /* @__PURE__ */ new Set([
	"docx",
	"xlsx",
	"pptx"
]);
/**
* 旧版 Word（Word 97-2003）的扩展名。
*
* ## 为什么单独处理
*
* .doc 是 **OLE 复合文档**（二进制容器），不是 zinc 压缩包 ——
* 里面是 FAT 扇区表 + WordDocument 流 + piece table，
* 用不了 JSZip。
*
* word-extractor 专门做这件事（word-ole-extractor.js 23 KB，
* 完整实现 FIB 头 + piece table + 编码判断）。纯 JS，无原生依赖。
*/
const DOC_EXTENSION = "doc";
/** 取小写扩展名。 */
function extensionOf(name) {
	const dot = name.lastIndexOf(".");
	return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}
/** XML 解析器（只读，保留文本节点）。 */
const parser = new XMLParser({
	ignoreAttributes: true,
	trimValues: false,
	parseTagValue: false,
	parseAttributeValue: false
});
/**
* 从解析后的对象里递归收集指定标签的文字。
*
* `fast-xml-parser` 把 `<w:t>abc</w:t>` 解析成 `{ 'w:t': 'abc' }`，
* 多个同名标签变成数组。递归走一遍把所有目标标签的文字拼起来。
*/
function collectText(node, tags, out) {
	if (node === null || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const item of node) collectText(item, tags, out);
		return;
	}
	for (const [key, value] of Object.entries(node)) {
		if (tags.includes(key)) {
			if (typeof value === "string") out.push(value);
			else if (typeof value === "number") out.push(String(value));
			else collectText(value, tags, out);
			continue;
		}
		collectText(value, tags, out);
	}
}
/** 解压并解析一个 zip 里的某个文件。 */
async function readXmlFromZip(zip, path) {
	const file = zip.file(path);
	if (file === null) return void 0;
	const xml = await file.async("string");
	return parser.parse(xml);
}
/**
* 提取旧版 Word（.doc）的文字。
*
* ## 为什么用 word-extractor
*
* .doc 不是 zip，是 **OLE 复合文档**：512 字节头 → FAT 扇区表 →
* 目录树 → WordDocument 流。正文还要按 piece table 拼（一段段
* 可能散落在不同扇区），并且要看 cCompressed 标志决定 8 位
* 还是 16 位编码。
*
* 自己写要几百行且容易漏边界。word-extractor 是纯 JS 实现
* （word-ole-extractor.js + ole-*.js），无原生依赖。
*
* ## 传 Buffer 而不是路径
*
* 它接受 Buffer —— 不用落临时文件（Windows 上落盘还要处理
* 占用和清理）。实测 2 MB 的 .doc 约 1~2 秒。
*/
async function extractDoc(data) {
	return (await new WordExtractor().extract(Buffer.from(data))).getBody();
}
/** 提取 docx 的文字。 */
async function extractDocx(data) {
	const doc = await readXmlFromZip(await JSZip.loadAsync(data), "word/document.xml");
	if (doc === void 0) return "";
	const parts = [];
	collectText(doc, ["w:t"], parts);
	return parts.join("");
}
/** 提取 xlsx 的文字。 */
async function extractXlsx(data) {
	const zip = await JSZip.loadAsync(data);
	const shared = await readXmlFromZip(zip, "xl/sharedStrings.xml");
	const sharedTexts = [];
	if (shared !== void 0) collectText(shared, ["t"], sharedTexts);
	const sheetNames = Object.keys(zip.files).filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path)).sort();
	const lines = [];
	for (const path of sheetNames) {
		if (await readXmlFromZip(zip, path) === void 0) continue;
		const file = zip.file(path);
		if (file === null) continue;
		const rows = [...(await file.async("string")).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)];
		for (const row of rows) {
			const cells = [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)];
			const values = [];
			for (const cell of cells) {
				const attrs = cell[1] ?? "";
				const body = cell[2] ?? "";
				const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? "";
				const isShared = /t="s"/.test(attrs);
				if (v === "") continue;
				if (isShared) {
					const index = Number(v);
					const text = Number.isSafeInteger(index) ? sharedTexts[index] : void 0;
					if (text !== void 0) values.push(text);
				} else values.push(v);
			}
			if (values.length > 0) lines.push(values.join(" | "));
		}
	}
	return lines.join("\n");
}
/** 提取 pptx 的文字。 */
async function extractPptx(data) {
	const zip = await JSZip.loadAsync(data);
	const slidePaths = Object.keys(zip.files).filter((path) => /^ppt\/slides\/slide\d+\.xml$/.test(path)).sort((a, b) => {
		return Number(/slide(\d+)\.xml$/.exec(a)?.[1] ?? 0) - Number(/slide(\d+)\.xml$/.exec(b)?.[1] ?? 0);
	});
	const slides = [];
	for (const [index, path] of slidePaths.entries()) {
		const slide = await readXmlFromZip(zip, path);
		if (slide === void 0) continue;
		const parts = [];
		collectText(slide, ["a:t"], parts);
		const text = parts.join("").trim();
		if (text !== "") slides.push(`【第 ${index + 1} 张幻灯片】\n${text}`);
	}
	return slides.join("\n\n");
}
/**
* 提取 PDF 的文字。
*
* ## ⚠️ 只提文字，不渲染图片
*
* 把 PDF 页面渲染成图片要 `<canvas>` —— 那是**浏览器 API**，
* Host 是 Node 进程，没有 `canvas`。
*
* （Node 里有 `canvas` 包能模拟，但要编译原生模块，Windows 上还得
*  装 Visual Studio build tools —— 装到插件里不现实。）
*
* 所以分工：
*
*     Host（本函数）  用 pdfjs 的 `getTextContent()` 提文字（纯 JS，不用 canvas）
*     前端            判断是不是扫描件，是就在浏览器里渲染成图片另行上传
*
* ## 扫描件怎么发现
*
* 按「平均每页文字数」判断，**不是**按「有没有图片」——
* Word 导出的 PDF 里常有插图，只看图片会误判。
*
*     · 平均每页 < 20 字符 → 大概率没有文字层
*     · 返回 `looksScanned: true`，让前端去转图片
*/
async function extractPdf(data) {
	const doc = await (await import("pdfjs-dist/legacy/build/pdf.mjs")).getDocument({
		data: new Uint8Array(data),
		useSystemFonts: false,
		disableWorker: true,
		isEvalSupported: false
	}).promise;
	const pageCount = Math.min(doc.numPages, 200);
	const pageTexts = [];
	for (let index = 1; index <= pageCount; index += 1) {
		const text = (await (await doc.getPage(index)).getTextContent()).items.map((item) => "str" in item ? String(item.str) : "").join("").trim();
		if (text !== "") pageTexts.push(`【第 ${index} 页】\n${text}`);
	}
	const text = pageTexts.join("\n\n");
	return {
		text,
		looksScanned: text.length / Math.max(1, pageCount) < 20
	};
}
/** 把字节解成文字（自动判定 UTF-8 / 带 BOM）。 */
function decodeText(data) {
	return new TextDecoder("utf-8").decode(data);
}
/** 按上限截断。 */
function truncate(text) {
	const originalLength = text.length;
	if (originalLength <= MAX_TEXT) return {
		text,
		truncated: false,
		originalLength
	};
	return {
		text: `${text.slice(0, MAX_TEXT)}\n\n…（原文过长，已截断，以上是前 ${MAX_TEXT} 个字符，共 ${originalLength} 个）`,
		truncated: true,
		originalLength
	};
}
/**
* 提取文件里的文字。
*
* @throws 遇到不支持或解析失败的格式时抛错（由调用方转成用户可读的提示）
*/
async function extractFileText(input) {
	const ext = extensionOf(input.name);
	if (TEXT_EXTENSIONS.has(ext)) return truncate(decodeText(input.data));
	if (ext === "pdf") {
		const result = await extractPdf(input.data);
		if (result.looksScanned && result.text.trim().length === 0) return {
			text: "",
			truncated: false,
			originalLength: 0,
			looksScanned: true
		};
		return {
			...truncate(result.text),
			looksScanned: result.looksScanned
		};
	}
	if (ext === DOC_EXTENSION) {
		const text = (await extractDoc(input.data)).trim();
		if (text === "") throw new Error("这个 .doc 里没读到文字（可能是空文档，或者内容都是图片）。");
		return truncate(text);
	}
	if (ZIP_EXTENSIONS.has(ext)) try {
		const text = (ext === "docx" ? await extractDocx(input.data) : ext === "xlsx" ? await extractXlsx(input.data) : await extractPptx(input.data)).trim();
		if (text === "") throw new Error("这个文件里没读到文字（可能是空文档，或者内容都是图片）。");
		return truncate(text);
	} catch (error) {
		if (error instanceof Error && error.message.includes("没读到文字")) throw error;
		throw new Error(`读取 ${ext.toUpperCase()} 失败：${error instanceof Error ? error.message : String(error)}`);
	}
	throw new Error(`不支持的文件类型：.${ext || "（无扩展名）"}。能读取：txt / md / csv / doc / docx / xlsx / pptx / pdf。`);
}
//#endregion
//#region src/talent-plan.ts
/**
* 输出上限。
*
* 16 条 items × 每条约 300 字 ≈ 5000 字 ≈ 8000 token。
* 给 8000 够用；再大会让模型啰嗦，反而不好解析。
*/
const MAX_OUTPUT_TOKENS$1 = 8e3;
/**
* 标准正文截断长度。
*
* 教学标准 PDF 通常 3~9 页、每页 700~1300 字，全文约 1 万字。
* 取 20000 字符足够覆盖，又不至于把上下文撑爆。
*/
const MAX_STANDARD_CHARS = 2e4;
/**
* 方案正文截断长度。
*
* 一份完整的人培方案常有 2~4 万字。加上标准正文（最多 2 万字），
* 合起来接近 6 万字 ≈ 9 万 token，部分模型会超出上下文
* （实测出现过「模型一个字都没返回」）。
*
* 截到 20000 字 —— 培养目标 / 规格 / 课程 / 学时这些关键章节
* 都在前半部分，截尾不影响主要判断。
*/
const MAX_PLAN_CHARS = 2e4;
/**
* 从方案正文里猜专业名，用来自动匹配教学标准。
*
* ## 怎么猜
*
* 中文方案里专业名基本都写成「XX专业」：
*
*     本方案适用于大数据技术专业…
*     新能源汽车检测与维修技术专业人才培养方案
*
* 所以正则抓「汉字 + 专业」，再**剥掉前面的修饰语**。
*
* ## 为什么要剥
*
* 正则 `([\u4e00-\u9fa5]{2,12})专业` 是贪婪的，实测会抓出：
*
*     「本方案适用于大数据技术专业」      ← 把整句当专业名
*     「与相关专业」                      ← 连词也算
*
* 所以抓到后要反复剥离开头的停用词，剥到合理长度为止。
*
* ## 返回几个
*
* 最多 5 个 —— 依次拿去搜标准，取能搜到的当推荐。
*/
function guessMajorNames(planText) {
	/** 整条就是泛称，直接丢弃。 */
	const GENERIC = /* @__PURE__ */ new Set([
		"专业",
		"本专业群",
		"专业群",
		"专业类",
		"专业大类"
	]);
	/**
	* 剥完后如果**只剩这些词**，说明原串是「与相关专业」这类修饰语，
	* 不是专业名 —— 丢弃。
	*
	* （不加这一步的话，「与相关专业」会剥成「相关」再拼回去变成
	*   「相关专业」，实测混进过候选列表。）
	*/
	const ONLY_MODIFIERS = /* @__PURE__ */ new Set([
		"相关",
		"相近",
		"所属",
		"其他",
		"其它",
		"上述",
		"每个",
		"招生",
		"设置",
		"开设",
		"所有",
		"同类",
		"这种",
		"那种"
	]);
	/**
	* 开头的修饰语，按**从长到短**排列 —— 先剥长的，避免
	* `本方案适用于大数据技术` 只剥掉「本」变成「方案适用于…」。
	*/
	const STOP_PREFIXES = [
		"本方案适用于",
		"本方案面向",
		"本方案针对",
		"本方案",
		"方案适用于",
		"方案面向",
		"方案针对",
		"方案",
		"本专业适用于",
		"本专业面向",
		"本专业",
		"适用于",
		"应用于",
		"面向",
		"针对",
		"覆盖",
		"涵盖",
		"包括",
		"相关",
		"相近",
		"所属",
		"其他",
		"其它",
		"上述",
		"每个",
		"招生",
		"设置",
		"开设",
		"所有",
		"同类",
		"各",
		"本",
		"该",
		"与",
		"和",
		"及",
		"或",
		"等",
		"按",
		"为",
		"是",
		"在",
		"从",
		"到",
		"对",
		"把",
		"被",
		"让",
		"使",
		"由",
		"向",
		"往",
		"给",
		"跟",
		"同",
		"就",
		"都",
		"也",
		"还",
		"只",
		"可",
		"能",
		"应",
		"需",
		"课程",
		"序号",
		"必修",
		"选修",
		"核心",
		"基础",
		"主干",
		"通识"
	];
	/**
	* 专业名（不含「专业」两字）的长度上限。
	*
	* 最长的国标专业名是「新能源汽车检测与维修技术」（12 字）。
	* 超过 13 字的一律当句子碎片丢掉 —— 实测「职业技能等级证书学生
	* 根据个人」这种会被贪婪匹配抓出来。
	*/
	const MAX_MAJOR_CHARS = 13;
	const counts = /* @__PURE__ */ new Map();
	const pattern = /([\u4e00-\u9fa5]{2,14})专业/g;
	let match;
	while ((match = pattern.exec(planText)) !== null) {
		let name = match[1] ?? "";
		let changed = true;
		while (changed) {
			changed = false;
			for (const prefix of STOP_PREFIXES) if (name.startsWith(prefix) && name.length >= prefix.length) {
				name = name.slice(prefix.length);
				changed = true;
				break;
			}
		}
		if (name.length < 2) continue;
		if (name.length > MAX_MAJOR_CHARS) continue;
		if (GENERIC.has(name)) continue;
		if (ONLY_MODIFIERS.has(name)) continue;
		const candidate = `${name}专业`;
		counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
	}
	const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length);
	const strong = ranked.filter(([, count]) => count >= 2);
	return (strong.length > 0 ? strong : ranked).slice(0, 5).map(([name]) => name);
}
/**
* 拼查缺分析的提示词。
*
* ## 为什么约束得这么死
*
* AI 输出不可控。不加约束它会：
*   · 包一层 ```json 代码块（解析失败）
*   · 前面写「好的，我来分析…」
*   · 自己编标准条款（对了半天对不上原文）
*   · 输出 30 条 items（渲染成瀑布，老师看不完）
*
* 所以逐条写死，拿到结果后再做一次容错解析（`parseReviewResult`）。
*/
function buildReviewPrompt(input) {
	const standard = input.standardText.length > MAX_STANDARD_CHARS ? `${input.standardText.slice(0, MAX_STANDARD_CHARS)}\n\n（标准正文过长，已截断）` : input.standardText;
	const plan = input.planText.length > MAX_PLAN_CHARS ? `${input.planText.slice(0, MAX_PLAN_CHARS)}\n\n（方案正文过长，已截断；后面部分未参与检查）` : input.planText;
	return `你是职业教育专业人才培养方案评审专家。请对照给定的《专业教学标准》，逐维度检查老师提交的人才培养方案是否满足要求。

## 输出格式（严格遵守，不要有任何多余的文字）

只输出一个 JSON 对象，**不要** markdown 代码块，**不要**前后加解释：

{
  "verdict": "一句话总体评价，不超过 60 字",
  "items": [
    {
      "dimension": "培养目标",
      "status": "match",
      "requirement": "标准原文里的要求要点，不超过 120 字",
      "planContent": "方案里对应的内容摘要，没有就写「方案中未见」",
      "suggestion": "具体怎么改，不超过 100 字；已经符合就写「无需修改」"
    }
  ]
}

## dimension 只能从这几个里选（一个维度最多 2 条）

培养目标 / 培养规格 / 课程设置 / 学时安排 / 师资队伍 / 实训条件 / 教学评价 / 毕业要求

## status 的三个取值

- match：方案里有对应内容，且满足标准要求
- insufficient：有对应内容但不满足（学时不够、表述偏离、缺要素）
- missing：方案里完全没有这一块

## 硬性要求

1. requirement **必须来自下面的标准原文**，不许自己编，不许引用标准以外的文件
2. items 总数不超过 16 条
3. 全部用中文
4. 只输出 JSON，第一个字符必须是 {，最后一个字符必须是 }

## 对照标准

标准名称：${input.standardTitle}

标准正文：
${standard}

## 待检查的人才培养方案

文件名：${input.planFileName}

方案正文：
${plan}
`;
}
/**
* 解析模型返回的 JSON。
*
* ## 为什么要容错
*
* 即使提示词写了「不要代码块」，模型还是经常包一层：
*
*     ```json
*     { … }
*     ```
*
* 或者前面加一句「好的，分析如下：」。
*
* 所以先把第一个 `{` 到最后一个 `}` 之间抠出来再解析。
*/
function parseReviewResult(raw) {
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) return void 0;
	let parsed;
	try {
		parsed = JSON.parse(raw.slice(start, end + 1));
	} catch {
		return;
	}
	if (parsed === null || typeof parsed !== "object") return void 0;
	const record = parsed;
	const verdict = typeof record["verdict"] === "string" ? record["verdict"].trim() : "";
	const rawItems = Array.isArray(record["items"]) ? record["items"] : [];
	const STATUSES = /* @__PURE__ */ new Set([
		"match",
		"insufficient",
		"missing"
	]);
	const items = [];
	for (const entry of rawItems) {
		if (entry === null || typeof entry !== "object") continue;
		const row = entry;
		const dimension = typeof row["dimension"] === "string" ? row["dimension"].trim() : "";
		const status = typeof row["status"] === "string" ? row["status"].trim() : "";
		if (dimension === "" || !STATUSES.has(status)) continue;
		items.push({
			dimension,
			status,
			requirement: typeof row["requirement"] === "string" ? row["requirement"].trim() : "",
			planContent: typeof row["planContent"] === "string" ? row["planContent"].trim() : "",
			suggestion: typeof row["suggestion"] === "string" ? row["suggestion"].trim() : ""
		});
	}
	return {
		verdict,
		items
	};
}
/**
* 跑一次查缺分析（流式）。
*
* @param onDelta 每收到一段文本调一次，用来推进度
* @returns 完整文本
*/
async function runPlanReview(input, llm, defaultModel, onDelta, signal) {
	if (llm === void 0) throw new Error("当前没有可用的模型服务。");
	const selection = defaultModel?.currentSelection?.();
	const provider = selection?.provider ?? "";
	const model = selection?.model ?? "";
	if (provider === "" || model === "") throw new Error("没有找到默认模型，请先在 DSH 里选一个模型。");
	const messages = [{
		id: crypto.randomUUID(),
		role: "user",
		content: [{
			type: "text",
			text: buildReviewPrompt(input)
		}],
		source: {
			kind: "plugin",
			plugin: "shzgczyjsxy-tool"
		}
	}];
	let chunks;
	if (typeof llm.prepareCall === "function") {
		const call = await llm.prepareCall({
			provider,
			model,
			maxTokens: MAX_OUTPUT_TOKENS$1
		}, signal);
		chunks = call.stream({
			...call.config,
			messages,
			maxTokens: MAX_OUTPUT_TOKENS$1,
			signal
		});
	} else chunks = llm.stream({
		provider,
		model,
		messages,
		maxTokens: MAX_OUTPUT_TOKENS$1,
		signal
	});
	const parts = /* @__PURE__ */ new Map();
	const part = (index) => {
		let existing = parts.get(index);
		if (existing === void 0) {
			existing = {
				text: "",
				closed: false
			};
			parts.set(index, existing);
		}
		return existing;
	};
	for await (const chunk of chunks) {
		if (chunk === null || typeof chunk !== "object") continue;
		const row = chunk;
		if (row.type !== "text-delta" && row.type !== "block-end") continue;
		if (typeof row.index !== "number" || !Number.isSafeInteger(row.index)) continue;
		if (row.type === "text-delta") {
			if (typeof row.text !== "string") continue;
			const target = part(row.index);
			if (target.closed) continue;
			target.text += row.text;
			onDelta(row.text);
			continue;
		}
		const block = row.block;
		if (block !== void 0 && block.type === "text" && typeof block.text === "string") {
			const target = part(row.index);
			if (!target.closed) {
				target.text = block.text;
				target.closed = true;
			}
		}
	}
	return [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value.text).join("");
}
//#endregion
//#region src/xjbt-player-adapter.ts
/**
* 播放器兼容层 —— 让老脚本能在新播放器上工作。
*
* ## 背景
*
* 用户的辅助脚本（`xjbt_continue_edu.user.js`）是按**旧版播放器**写的：
*
*     判断在播：document.querySelector('.bplayer-play-btn').querySelector('svg').id === 'stop'
*     播放：    document.querySelector('.bplayer-play-btn').click()
*
* 现在站点换成了**白板云播放器 + ffmpeg 软解 + canvas 渲染**：
*
*     · `.bplayer-play-btn` 里的 svg.id 变成了 'play'（结构变了）
*     · 真正的播放状态在 `window.baiJiaYunPlayer.paused`
*     · 真正的控制是 `baiJiaYunPlayer.play() / .pause()`
*
* 结果：脚本的 `isPlaying()` 永远返回 false → 每 3 秒误报「检测到暂停，
* 已点击播放」→ 面板上一直刷这句话，但视频其实一直播得好好的。
*
* ## 做法：不改用户的脚本，补一层适配
*
* 在脚本**之前**注入这段，把 `baiJiaYunPlayer` 的状态同步到一个
* 「影子元素」上，让老选择器重新读到正确结果：
*
*   · 造一个 `.bplayer-play-btn` 的替身（如果页面上没有真的）
*   · 内部放一个 `<svg id="stop">` 或 `<svg id="play">`，
*     随 `baiJiaYunPlayer.paused` 的变化实时切换
*   · 替身上的 `click()` 被重定向成 `baiJiaYunPlayer.play() / .pause()`
*
* 这样用户脚本**一个字都不用改**，行为就对了。
*
* ## 为什么用「影子元素」而不是直接改脚本
*
* 用户的脚本是从他那里拿来的原始文件，改了就和他手上的版本对不上，
* 以后他更新脚本、我们也得跟着改。适配层单独放，边界清楚：
* 站点再次换播放器时，只需要改这一个文件。
*/
/**
* 注入的适配层源码。
*
* ⚠️ 用**数组 join** 而不是模板字符串 ——
* 里面的 JS 含反引号和 `${}`，塞进模板串会被 TS 当成插值。
*/
const PLAYER_ADAPTER_SCRIPT = [
	"(function () {",
	"  'use strict';",
	"",
	"  /* 只在播放器存在的页面干活 */",
	"  function hasPlayer() {",
	"    return typeof window.baiJiaYunPlayer === 'object' && window.baiJiaYunPlayer !== null;",
	"  }",
	"",
	"  /** 造一个「假播放按钮」，让老选择器能找到它。 */",
	"  function makeShadowButton() {",
	"    var btn = document.createElement('div');",
	"    btn.className = 'bplayer-play-btn dsh-player-adapter';",
	"    btn.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none';",
	"",
	"    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');",
	"    svg.id = 'play';",
	"    btn.appendChild(svg);",
	"",
	"    /* 老脚本调用 click() 来切播放态 —— 转给真正的播放器 */",
	"    btn.addEventListener('click', function (event) {",
	"      event.stopPropagation();",
	"      var player = window.baiJiaYunPlayer;",
	"      if (!player) return;",
	"      try {",
	"        if (player.paused) {",
	"          if (typeof player.play === 'function') player.play();",
	"        } else {",
	"          if (typeof player.pause === 'function') player.pause();",
	"        }",
	"      } catch (e) {",
	"        /* 播放器自己出错就算了，别把脚本带崩 */",
	"      }",
	"    }, true);",
	"",
	"    return btn;",
	"  }",
	"",
	"  var shadow = null;",
	"  var lastPaused = null;",
	"",
	"  /**",
	"   * 同步状态：把 baiJiaYunPlayer.paused 反映到影子按钮的 svg.id 上。",
	"   *",
	"   * 老脚本的判据是 svg.id === 'stop' 表示「正在播」——",
	"   * 这个命名反直觉，但它就是这么写的，我们照它的约定来。",
	"   */",
	"  function sync() {",
	"    if (!hasPlayer()) return;",
	"    var player = window.baiJiaYunPlayer;",
	"",
	"    if (shadow === null) {",
	"      shadow = makeShadowButton();",
	"      var host = document.querySelector('.bplayer-wrap') || document.body;",
	"      host.appendChild(shadow);",
	"    }",
	"",
	"    var paused = player.paused === true;",
	"    if (paused === lastPaused) return;",
	"    lastPaused = paused;",
	"",
	"    var svg = shadow.querySelector('svg');",
	"    if (svg !== null) {",
	"      svg.id = paused ? 'play' : 'stop';",
	"    }",
	"  }",
	"",
	"  /* 立刻试一次，然后每 800ms 同步（够快，也不至于太耗） */",
	"  var boot = setInterval(function () {",
	"    if (hasPlayer()) {",
	"      clearInterval(boot);",
	"      sync();",
	"    }",
	"  }, 500);",
	"",
	"  setInterval(sync, 800);",
	"})();"
].join("\n");
//#endregion
//#region src/xjbt-learn-site.ts
/**
* 打开 yxlearning 站点（公需课 / 专业课），并**全程注入辅助脚本**。
*
* ## 和「考试入口链接」的区别
*
*   考试入口（`jxjy-exam-entry.ts`）用的是**系统默认浏览器** ——
*   只求能免登录打开，不注入任何东西。
*
*   这个模块用的是**插件自己的 Edge 窗口**（带 CDP 调试端口）——
*   因为要注入脚本。只有带 `--remote-debugging-port` 的浏览器
*   才能被注入，这是 Chromium 的机制，绕不过去。
*
* ## 「只要浏览器没关就一直注入」怎么保证
*
* 靠 CDP 的 `Page.addScriptToEvaluateOnNewDocument` ——
* 它让脚本在**每个新文档加载时**自动执行。配合常驻连接监听
* `Target.attachedToTarget`（新标签页）和 `Target.targetInfoChanged`
* （同标签页换 URL），浏览器里怎么跳都在。
*
* 这一段完全复用 `xjbt-continue-edu.ts` 的 `openXjbtSite()` ——
* 那边已经处理了「新 target 挂脚本」和「域名守卫」。
*
* ## 为什么用户脚本能跑在 yxlearning 上
*
* 用户脚本的 `@match *://*.yxlearning.com/*` 覆盖两个站点。
* `openXjbtSite()` 注入时会套一层域名守卫，只让 yxlearning.com 系
* 的页面执行脚本本体 —— 正好对上。
*
* ## 自动登录怎么做
*
* 插件窗口用独立用户数据目录，里面没有 yxlearning 的 cookie。
* 所以不能直接开 `/my/learning`（会落到 `/login`）。
*
* 做法是**先开 OAuth 授权链接**：
*
*     浏览器打开 authorize.shtml → 302 → oauth_callback（set-cookie）→ 首页
*
* 落地时 cookie 已在浏览器里。然后我们再用 CDP 把标签页
* 导航到真正的学习页 —— 这一次带着 cookie 进去，不用登录。
*
* ## 为什么要分成两步而不是一步
*
* `redirect_uri` 是服务端白名单里的固定值，只能落在站点首页，
* 改不了（试过加 targetPath / redirect 等参数，一律 500）。
* 所以只能「先落地、再跳」。
*/
/** 公需课学习页。 */
const GXK_LEARN_URL = "http://xjbt.gxk.yxlearning.com/my/learning";
/** 专业课学习页。 */
const ZYK_LEARN_URL = "http://xjbt.zyk.yxlearning.com/my/learning";
/**
* 用插件的 Edge 窗口打开学习页，并注入用户脚本。
*
* @param site   `'gxk'` 公需课 / `'zyk'` 专业课
* @param root   插件根目录（读 `assets/userscripts/`）
* @returns 用的浏览器名和打开的地址
* @throws 没装 Edge / Chrome，或浏览器起不来时抛错（消息是给老师看的）
*/
async function openLearnSite(site, root, authEntry) {
	if (findXjbtBrowser() === null) throw new Error("没有找到 Edge 或 Chrome 浏览器。学习页面需要它们之一才能自动运行辅助脚本。");
	const learnUrl = site === "gxk" ? GXK_LEARN_URL : ZYK_LEARN_URL;
	const url = authEntry ?? learnUrl;
	const scriptPath = path.join(root, "assets", "userscripts", "xjbt_continue_edu.user.js");
	const userScript = await fsp.readFile(scriptPath, "utf8");
	const script = PLAYER_ADAPTER_SCRIPT + "\n\n/* ===== 用户脚本 ===== */\n" + userScript;
	const port = await pickPort();
	const result = await openXjbtSite({
		url,
		script,
		profileDir: xjbtProfileDir(path.join(os.homedir(), ".dsh")),
		port
	});
	if (authEntry !== void 0) navigateLater(port, learnUrl).catch(() => {});
	return {
		browser: result.browser,
		url: learnUrl
	};
}
/**
* 等几秒后把标签页导到目标地址。
*
* 单独拿出来是因为它是「fire and forget」—— 不等结果，
* 失败也不影响「窗口已经打开」这个主要结果。
*/
async function navigateLater(port, targetUrl) {
	await new Promise((resolve) => {
		setTimeout(resolve, 4e3);
	});
	const wsUrl = (await getJson$2(`http://127.0.0.1:${port}/json/version`, 3e3)).webSocketDebuggerUrl;
	if (typeof wsUrl !== "string" || wsUrl === "") return;
	const cdp = await connectCdp(wsUrl);
	try {
		const page = ((await cdp.send("Target.getTargets")).targetInfos ?? []).find((item) => item.type === "page");
		if (page === void 0) return;
		const attached = await cdp.send("Target.attachToTarget", {
			targetId: page.targetId,
			flatten: true
		});
		if (attached.sessionId === void 0) return;
		await cdp.send("Page.navigate", { url: targetUrl }, attached.sessionId);
	} finally {
		setTimeout(() => {
			cdp.close();
		}, 1e3);
	}
}
/**
* 挑一个空闲端口给 CDP。
*
* 不复用 `xjbt-continue-edu.ts` 里的 `pickFreePort`（那是私有的），
* 这里单独实现一份。逻辑一样：监听 0 号端口让系统分配，取到就关掉。
*/
async function pickPort() {
	const net = await import("node:net");
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const address = server.address();
			const port = typeof address === "object" && address !== null ? address.port : 0;
			server.close(() => {
				if (port === 0) reject(/* @__PURE__ */ new Error("没有找到空闲端口。"));
				else resolve(port);
			});
		});
	});
}
/**
* 数字模板：每个数字是 640 位（20×32）的二进制串。
*
* ## 怎么生成的
*
* 从 20 张已人工核对的验证码（80 个数字）里：
*   ① 切出每个数字块
*   ② 缩放到 20×32
*   ③ 同一数字的所有样本逐像素「多数投票」
*
* `1` = 笔画（黑），`0` = 背景（白）。
*/
const DIGIT_TEMPLATES = Object.freeze({
	"2": "0000000001110000000000000111111111100000000011111111111100000001111110111111100000111110000001111100001111100000011111001111110000000011111011111100000000111110001110000000001111100000000000000011111000000000000000111110000000000000001111000000000000000011110000000000000001111100000000000000011110000000000000001111000000000000000111110000000000000011111000000000000000111100000000000000011110000000000000001111000000000000000111110000000000000011111000000000000000111100000000000000011110000000000000001111000000000000000111100000000000000011110000000000000011111111111111111111111111111111111111111111111111111111111111111111111111111111",
	"3": "0000000001110000000000000111111111100000000011111111111000000001111111111111100000111110000011111000001111100000011111000011111000000011110000111100000000111110000110000000001111100000000000000001111000000000000000111110000000000000001111000000000000000111110000000000000011111100000000111111111110000000001111111111000000000011111111110000000000111111111110000000000000001111111000000000000001111110000000000000001111100000000000000001111000000000000000011111000000000000000111110000000000000001111111111000000000011111111111000000000111111111110000000011111001111100000000111110001111000000111111000011111111111111100000011111111111110000",
	"4": "0000000000000111100000000000000001111000000000000000111110000000000000011111100000000000000111111000000000000011111110000000000001111111100000000000011111111000000000001110111110000000000111101111100000000011110011111000000000111000111110000000011110001111100000001111000011111000000011100000111110000001111000001111100000111100000011111000011110000000111110000111111111111111111111111111111111111111111111111111111111111111111111111111111100000000000011111000000000000000111110000000000000001111100000000000000011111000000000000000111110000000000000001111100000000000000011111000000000000000111110000000000000001111100000000000000011111000",
	"5": "0000111111111111111000001111111111111110000011111111111111100000111111111111111000001111111111111110000011111111111111100001111000000000000000011110000000000000000111100000000000000001110000000000000000011100000000000000000111000000000000000001110000000000000000011111111111100000000111111111111100000001111111111111100000011100000011111100000000000000001111100000000000000001111000000000000000011111000000000000000111110000000000000001111100000000000000011111000000000000000111110000000000000001111111111000000000011111111110000000000111101111110000000011111011111100000001111100001111000001111111000001111111111111100000001111111111100000",
	"6": "0000000000000000011000000000000000111110000000000001111111100000000000111111100000000000111111000000000000011111000000000000001111100000000000000111100000000000000011110000000000000000111100000000000000011110000000000000000111100000000000000011110000000000000000111101111111110000001111111111111110000111111111111111110011111111000001111110111111000000001111101111100000000001111111111000000000011111111110000000000111111111110000000000111111111100000000001111111111000000000011111111110000000000111100111100000000011111001111100000000111110001111000000001111000011111000000111110000011111000011111000000011111111111100000000011111111110000",
	"7": "1111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111111100000000000000001111000000000000000011110000000000000000111000000000000000011110000000000000000111000000000000000011110000000000000000111100000000000000011110000000000000000111100000000000000011110000000000000000111100000000000000001111000000000000000111100000000000000001111000000000000000111110000000000000001111000000000000000111110000000000000001111000000000000000011110000000000000001111100000000000000011110000000000000001111100000000000000011110000000000000001111100000000000000011111000000000000000111100000000000",
	"8": "0000000001110000000000000011111111100000000001111111111100000000111111011111100000011111000001111100001111100000001111000011110000000011111000111100000000011110001111000000000111100011110000000011111000111110000000111100001111100000001111000001111100000111100000011111110011111000000011111111111100000000011111111110000000000011111111100000000001111111111110000000111110111111110000011111000011111110001111100000011111100011110000000011111111111100000000011111111110000000000011111111100000000000111111111000000000001111111111000000000011111111110000000001111000111110000000111110001111110000011111000001111111111111100000000111111111110000"
});
/** 单个噪点的最大像素数 —— 小于它的一律当噪点丢掉。 */
const NOISE_MAX = 50;
/**
* 从图片像素里切出数字块。
*
* @param gray   灰度数组（0-255），长度 = width × height
* @param width  图片宽
* @param height 图片高
* @returns 按 x 坐标排序的数字块
*/
function splitDigits(gray, width, height) {
	const dark = new Array(width * height);
	for (let i = 0; i < gray.length; i += 1) dark[i] = (gray[i] ?? 255) < 128;
	const visited = new Uint8Array(width * height);
	const blocks = [];
	for (let start = 0; start < dark.length; start += 1) {
		if (!dark[start] || visited[start] === 1) continue;
		const pixels = /* @__PURE__ */ new Set();
		const stack = [start];
		visited[start] = 1;
		let x0 = width;
		let x1 = 0;
		let y0 = height;
		let y1 = 0;
		while (stack.length > 0) {
			const index = stack.pop();
			pixels.add(index);
			const x = index % width;
			const y = (index - x) / width;
			if (x < x0) x0 = x;
			if (x > x1) x1 = x;
			if (y < y0) y0 = y;
			if (y > y1) y1 = y;
			if (x > 0) {
				const n = index - 1;
				if (dark[n] && visited[n] === 0) {
					visited[n] = 1;
					stack.push(n);
				}
			}
			if (x < width - 1) {
				const n = index + 1;
				if (dark[n] && visited[n] === 0) {
					visited[n] = 1;
					stack.push(n);
				}
			}
			if (y > 0) {
				const n = index - width;
				if (dark[n] && visited[n] === 0) {
					visited[n] = 1;
					stack.push(n);
				}
			}
			if (y < height - 1) {
				const n = index + width;
				if (dark[n] && visited[n] === 0) {
					visited[n] = 1;
					stack.push(n);
				}
			}
		}
		if (pixels.size >= NOISE_MAX) blocks.push({
			pixels,
			x0,
			x1,
			y0,
			y1
		});
	}
	blocks.sort((a, b) => a.x0 - b.x0);
	return blocks;
}
/**
* 把一个数字块缩放到 20×32 的 0/1 数组。
*
* 用**最近邻**取样（不是插值）—— 模板也是这么生成的，
* 两边一致才能比得准。
*/
function normalizeBlock(block, width) {
	const bw = block.x1 - block.x0 + 1;
	const bh = block.y1 - block.y0 + 1;
	const out = new Array(640);
	for (let gy = 0; gy < 32; gy += 1) for (let gx = 0; gx < 20; gx += 1) {
		const sx = block.x0 + Math.floor(gx * bw / 20);
		const sy = block.y0 + Math.floor(gy * bh / 32);
		out[gy * 20 + gx] = block.pixels.has(sy * width + sx) ? 1 : 0;
	}
	return out;
}
/** 距离超过这个值就认为「不可靠」。 */
const MAX_DISTANCE = .25;
/**
* 识别一张验证码。
*
* @param gray   灰度数组
* @param width  图片宽
* @param height 图片高
* @returns 识别结果；识别不出来时 `text` 为空串
*/
function recognizeCaptcha(gray, width, height) {
	const blocks = splitDigits(gray, width, height);
	if (blocks.length !== 4) return {
		text: "",
		worstDistance: 1
	};
	let text = "";
	let worst = 0;
	for (const block of blocks) {
		const grid = normalizeBlock(block, width);
		let bestDigit = "";
		let bestDistance = 1;
		for (const [digit, template] of Object.entries(DIGIT_TEMPLATES)) {
			if (template.length !== grid.length) continue;
			let diff = 0;
			for (let i = 0; i < grid.length; i += 1) if ((template[i] === "1" ? 1 : 0) !== grid[i]) diff += 1;
			const distance = diff / grid.length;
			if (distance < bestDistance) {
				bestDistance = distance;
				bestDigit = digit;
			}
		}
		if (bestDigit === "" || bestDistance > MAX_DISTANCE) return {
			text: "",
			worstDistance: Math.max(worst, bestDistance)
		};
		text += bestDigit;
		if (bestDistance > worst) worst = bestDistance;
	}
	return {
		text,
		worstDistance: worst
	};
}
//#endregion
//#region src/jxjy-client.ts
/**
* 继续教育平台客户端（不打开浏览器）。
*
* ## 为什么能不开浏览器
*
* 从 HAR 分析出完整的登录协议：
*
*   ① GET  https://jxjy-mgm.xjbthrss.cn/get-login-vcode.gson?patchKey=<uuid>
*        → 返回验证码 JPEG（140×40，4 位数字）
*
*   ② 识别验证码（本地模板匹配，已实测 20/20）
*
*   ③ GET  https://jxjy-mgm.xjbthrss.cn/loginCMS.gson
*        ?roleSystem=8
*        &account=<AES 加密>
*        &password=<AES 加密>
*        &patchcafield=<验证码>
*        &flag=false
*        &patchKey=<同一个 uuid>
*        &pt=1
*        → { responseInfo: { respCode: "1", attribute: { apiToken, jsessionid, url } } }
*
* ## AES 加密（页面源码里挖出来的）
*
*     key = "4ESAIKJNBVGT569P"     （16 字节）
*     iv  = "8JHG3WAY0OKHCE38"     （16 字节）
*     AES-128-CBC + PKCS7，输出 **hex**（不是 base64）
*
* 实测：用这组参数加密 `17602220356` 得到的结果，
* 和 HAR 里浏览器发出的值**完全一致**。
*
* ## 单点登录
*
* 登录成功后拿到 `apiToken` + `jsessionid`，三个站点
*（jxjy-mgm / xjbt.zyk / xjbt.gxk）都能凭它自动进去。
*/
/** 登录页（用户看到的）。 */
const JXJY_BASE = "https://jxjy.xjbthrss.cn";
/** 接口域名（登录、验证码都在这）。 */
const JXJY_API = "https://jxjy-mgm.xjbthrss.cn";
/** 浏览器 UA —— 服务端会校验，缺了可能被拦。 */
const USER_AGENT$3 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
/**
* RSA 公钥（从登录页 HTML 里抄的）。
*
* ## 为什么不是 AES
*
* 登录页里 AES 的那两行**是注释掉的**：
*
*     //var encryptAccount = aesEncrypt(account, key, iv);
*     //var encryptPassword = aesEncrypt(password, key, iv);
*
* 实际用的是 `new JSEncrypt()` + 下面的公钥做 RSA 加密。
*
* 之前按 AES 实现，加密出来是 32 位 hex，服务端解不开，
* 笼统报「服务器出错」—— 而验证码错时它会明确说「请输入正确的验证码」，
* 所以一直误以为是 OCR 的问题。
*/
const RSA_PUBLIC_KEY = [
	"-----BEGIN PUBLIC KEY-----",
	"MFwwDQYJKoZIhvcNAQEBBQADSwAwSAJBAKoIpgzsXlByFyKp8cL3tx0m5eRvq5tzuUk6I2IKf7mJbMQsGAHBKG/0mLEzS+r8rCYmZ9yYcukFZHwAYrS7S80CAwEAAQ==",
	"-----END PUBLIC KEY-----"
].join("\n");
/**
* 用 RSA 公钥加密，输出 **URL-safe Base64**。
*
* 对应页面里的：
*
*     encryptor.encrypt(account).replace(/\+/g, '-').replace(/\//g, '_')
*
* ## padding
*
* RSA 用 **PKCS#1 v1.5**（JSEncrypt 的默认）——
* Node 的 `crypto.publicEncrypt` 默认就是它，不用显式指定。
* （和易班的「裸 RSA 无填充」完全不同，别搞混。）
*
* ## URL-safe
*
* `+` → `-`，`/` → `_`。**保留 `=` 填充** —— 页面的 replace 只处理了这两个符号。
*/
function rsaEncrypt$1(text) {
	return crypto$1.publicEncrypt({
		key: RSA_PUBLIC_KEY,
		padding: crypto$1.constants.RSA_PKCS1_PADDING
	}, Buffer.from(text, "utf8")).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
/** 登录失败的原因。 */
var JxjyLoginError = class extends Error {
	retryable;
	constructor(message, retryable) {
		super(message);
		this.retryable = retryable;
		this.name = "JxjyLoginError";
	}
};
/** 把 JPEG 字节转灰度数组。 */
function jpegToGray(data) {
	const decoded = jpeg.decode(data, {
		useTArray: true,
		formatAsRGBA: true
	});
	const width = decoded.width;
	const height = decoded.height;
	const gray = new Uint8Array(width * height);
	const rgba = decoded.data;
	for (let i = 0; i < gray.length; i += 1) {
		const r = rgba[i * 4] ?? 255;
		const g = rgba[i * 4 + 1] ?? 255;
		const b = rgba[i * 4 + 2] ?? 255;
		gray[i] = Math.round(.299 * r + .587 * g + .114 * b);
	}
	return {
		gray,
		width,
		height
	};
}
/** 生成一个 UUID（和页面里 `uuid()` 一样随机）。 */
function makeUuid() {
	return crypto$1.randomUUID();
}
/**
* 拿一张验证码并识别。
*
* @returns `{ code, patchKey }` —— patchKey 提交登录时必须带上同一个
*/
async function fetchAndRecognize(cookieHeader) {
	const patchKey = makeUuid();
	const url = `${JXJY_API}/get-login-vcode.gson?patchKey=${encodeURIComponent(patchKey)}`;
	const response = await fetch(url, { headers: {
		"user-agent": USER_AGENT$3,
		referer: `${JXJY_BASE}/`,
		accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
		...cookieHeader === "" ? {} : { cookie: cookieHeader }
	} });
	if (!response.ok) throw new JxjyLoginError(`获取验证码失败（HTTP ${response.status}）`, true);
	const image = Buffer.from(await response.arrayBuffer());
	const { gray, width, height } = jpegToGray(image);
	return {
		code: recognizeCaptcha(gray, width, height).text,
		patchKey,
		image
	};
}
/**
* 登录继续教育平台。
*
* ## 重试策略
*
* 验证码识别不是 100% 准，服务端也可能偶发「服务器出错」。
* 所以自动重试 3 次，每次都**换一张新验证码**。
*
* @param account  账号（手机号或身份证号）
* @param password 密码
* @throws JxjyLoginError 三次都失败时抛出
*/
async function loginJxjy(account, password) {
	const encryptedAccount = rsaEncrypt$1(account);
	const encryptedPassword = rsaEncrypt$1(password);
	let lastError = "登录失败";
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const { code, patchKey } = await fetchAndRecognize("");
		if (code === "") {
			lastError = "验证码识别失败";
			continue;
		}
		const params = new URLSearchParams({
			roleSystem: "8",
			account: encryptedAccount,
			password: encryptedPassword,
			patchcafield: code,
			flag: "false",
			patchKey,
			pt: "1"
		});
		const response = await fetch(`${JXJY_API}/loginCMS.gson?${params.toString()}`, { headers: {
			"user-agent": USER_AGENT$3,
			referer: `${JXJY_BASE}/`,
			origin: JXJY_BASE,
			accept: "application/json, text/javascript, */*; q=0.01"
		} });
		let body;
		try {
			body = await response.json();
		} catch {
			lastError = `登录接口返回异常（HTTP ${response.status}）`;
			continue;
		}
		const info = body.responseInfo;
		if (info === void 0) {
			lastError = "登录接口返回格式异常";
			continue;
		}
		const codeValue = info.respCode ?? "";
		const desc = info.respDesc ?? "";
		if (codeValue === "1") {
			const attribute = info.attribute;
			if (attribute?.apiToken === void 0 || attribute.jsessionid === void 0) {
				lastError = "登录成功但没有拿到令牌";
				continue;
			}
			return {
				apiToken: attribute.apiToken,
				jsessionid: attribute.jsessionid,
				redirect: attribute.url ?? "staff/shortcutlist.shtml",
				account
			};
		}
		if (/密码错误|账号不存在|帐号不存在|未注册|审核中/.test(desc)) throw new JxjyLoginError(desc, false);
		lastError = desc === "" ? "登录失败" : desc;
	}
	throw new JxjyLoginError(lastError, true);
}
Object.keys(DIGIT_TEMPLATES).length;
//#endregion
//#region src/jxjy-annual.ts
/**
* 继续教育数据抓取（全部不开浏览器）。
*
* ## 三条链路（都已实测通过）
*
* ### 链路 1：jxjy 登录
*
*     账号密码 → AES 加密 → 带验证码 → loginCMS.gson
*     → { apiToken, jsessionid }
*
* 详见 `jxjy-client.ts`。
*
* ### 链路 2：jxjy 页面数据
*
*     任何页面 URL 加 `?apiToken=<apiToken>` 即可访问
*     （不带就 302 回登录页 —— 实测过）
*
* ### 链路 3：OAuth 进 yxlearning（公需课 / 专业课 / 发票）
*
*     ① GET jxjy-mgm/common/authorize.shtml
*          ?response_type=code&client_id=123
*          &redirect_uri=http://<host>.yxlearning.com/train/api/client/oauth_callback.gson
*          &relationId=<projectId>,<身份证号>
*        → 302 带 `code`
*     ② GET <host>/train/api/client/oauth_callback.gson?code=<code>
*        → 302 + set-cookie（`JSESSIONID` 和 `projectId`）
*     ③ 之后用这个 cookie 访问该站点的任何页面
*
* ⚠️ 两个 yxlearning 站点的会话**不互通** —— 公需课和专业课要各走一遍 OAuth。
*/
/** 浏览器 UA —— 服务端会看。 */
const USER_AGENT$2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
/** 公需课站点。 */
const GXK_HOST = "xjbt.gxk.yxlearning.com";
/** 专业课站点。 */
const ZYK_HOST = "xjbt.zyk.yxlearning.com";
/** 项目 ID（从 HAR 里抓到的固定值）。 */
const PROJECT_ID$1 = "DFG65ASD321QWE654123Z13Z465ADA";
/** 抓取失败。 */
var JxjyFetchError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "JxjyFetchError";
	}
};
/**
* 用 apiToken 访问 jxjy 的某个页面。
*
* @param session 登录会话
* @param pagePath 以 `/` 开头的路径
* @returns 页面 HTML
*/
async function fetchJxjyPage(session, pagePath) {
	const separator = pagePath.includes("?") ? "&" : "?";
	const url = `${JXJY_API}${pagePath}${separator}apiToken=${encodeURIComponent(session.apiToken)}`;
	const response = await fetch(url, {
		headers: {
			"user-agent": USER_AGENT$2,
			referer: "https://jxjy.xjbthrss.cn/",
			cookie: `JSESSIONID=${session.jsessionid}`,
			accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
		},
		redirect: "manual"
	});
	if (response.status === 302) throw new JxjyFetchError("登录已过期，请重新登录。");
	if (!response.ok) throw new JxjyFetchError(`请求失败（HTTP ${response.status}）`);
	return await response.text();
}
/**
* 从工作台页面里取身份证号。
*
* OAuth 的 `relationId` 要 `projectId,身份证号`，
* 身份证号只能从页面上抠（登录接口不返回）。
*/
async function fetchIdCard(session) {
	const html = await fetchJxjyPage(session, "/staff/shortcutlist.shtml");
	const match = /(\d{17}[\dXx])/.exec(html);
	if (match === null) throw new JxjyFetchError("没能从页面上读到身份证号。");
	return match[1];
}
/**
* 解析「年度完成情况」表格。
*
* ## 页面结构（实测）
*
*     <table>
*       <tr><td>序号</td><td>年度</td><td>完成公需课学时</td>
*           <td>完成专业课学时</td><td>完成总学时</td><td>操作</td></tr>
*       <tr><td>1</td><td>2026</td><td>30</td><td>60</td><td>90</td>
*           <td>下载证书 详细</td></tr>
*       …
*     </table>
*
* 只取 6 列的、第 2 列是 4 位年份的行 —— 表头行和别的表格会被过滤掉。
*/
function parseAnnualTable(html) {
	const records = [];
	for (const rowMatch of html.matchAll(/<tr[\s\S]*?<\/tr>/gi)) {
		const cells = [...rowMatch[0].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim());
		if (cells.length !== 6) continue;
		if (!/^20\d\d$/.test(cells[1] ?? "")) continue;
		records.push({
			year: cells[1],
			publicHours: cells[2] ?? "",
			majorHours: cells[3] ?? "",
			totalHours: cells[4] ?? ""
		});
	}
	return records;
}
/** 拉年度学时表。 */
async function fetchAnnualRecords(session) {
	return parseAnnualTable(await fetchJxjyPage(session, "/staff/query/forwardToYearComplete.shtml"));
}
/**
* 通过 OAuth 进入某个 yxlearning 站点。
*
* @param session  jxjy 会话
* @param idCard   身份证号（`fetchIdCard` 拿）
* @param host     目标站点
*/
async function authorizeYx(session, idCard, host) {
	const redirectUri = `http://${host}/train/api/client/oauth_callback.gson`;
	const relationId = `${PROJECT_ID$1},${idCard}`;
	const authorizeUrl = new URL(`${JXJY_API}/common/authorize.shtml`);
	authorizeUrl.searchParams.set("response_type", "code");
	authorizeUrl.searchParams.set("client_id", "123");
	authorizeUrl.searchParams.set("redirect_uri", redirectUri);
	authorizeUrl.searchParams.set("relationId", relationId);
	authorizeUrl.searchParams.set("titleOne", "证书打印");
	authorizeUrl.searchParams.set("titleTwo", "自选课证书");
	const authorizeResponse = await fetch(authorizeUrl.toString(), {
		headers: {
			"user-agent": USER_AGENT$2,
			referer: "https://jxjy.xjbthrss.cn/",
			cookie: `JSESSIONID=${session.jsessionid}&apiToken=${session.apiToken}`
		},
		redirect: "manual"
	});
	const location = authorizeResponse.headers.get("location") ?? "";
	const codeMatch = /[?&]code=([A-Za-z0-9]+)/.exec(location);
	if (codeMatch === null) throw new JxjyFetchError(`OAuth 授权失败（HTTP ${authorizeResponse.status}）`);
	const code = codeMatch[1];
	const setCookies = (await fetch(`${redirectUri}?code=${encodeURIComponent(code)}`, {
		headers: { "user-agent": USER_AGENT$2 },
		redirect: "manual"
	})).headers.getSetCookie();
	if (setCookies.length === 0) throw new JxjyFetchError("OAuth 回调没有返回会话。");
	return {
		host,
		cookie: setCookies.map((cookie) => cookie.split(";")[0]).filter((pair) => pair !== void 0 && pair !== "").join("; ")
	};
}
/**
* 从年度完成情况页面里抓 staffId。
*
* ## 为什么从页面上抓
*
* printPDFForXJBT.gson 的 extraStr 参数要 {y:年份,s:<staffId>}，
* 但登录接口不返回 staffId —— 它只出现在页面的链接参数里：
*
*     window.open("/common/printImgWH.shtml?staffId=84c38cbc-...")
*
* ## 为什么不缓存
*
* 换账号就变了。每次下载现抓一次，代价只有一次 HTTP 请求。
*/
async function fetchStaffId(session) {
	const html = await fetchJxjyPage(session, "/staff/query/forwardToYearComplete.shtml");
	const match = /staffId=([0-9a-f-]{36})/i.exec(html);
	if (match === null) throw new JxjyFetchError("没能从页面上读到 staffId。");
	return match[1];
}
/**
* 下载某一年的继续教育证书。
*
* ## ⚠️ 响应是 PDF 二进制，但 Content-Type 写着 text/html
*
* 服务端返回的 header 是 	ext/html;charset=utf-8，内容却是
* %PDF-1.4 开头的 PDF。所以**必须用 rrayBuffer() 读** ——
* 用 	ext() 会把二进制当 UTF-8 解码，文件直接坏掉（踩过）。
*
* @param session 登录会话
* @param staffId 学员 ID（etchStaffId 拿）
* @param year    年度
* @returns PDF 字节
*/
async function downloadCertificate(session, staffId, year) {
	const payload = JSON.stringify({
		y: year,
		s: staffId
	});
	const extraStr = Buffer.from(payload, "utf8").toString("base64");
	const url = "https://jxjy-mgm.xjbthrss.cn/common/printPDFForXJBT.gson?extraStr=" + encodeURIComponent(extraStr);
	const response = await fetch(url, {
		headers: {
			"user-agent": USER_AGENT$2,
			referer: "https://jxjy-mgm.xjbthrss.cn/staff/query/forwardToYearComplete.shtml",
			cookie: "JSESSIONID=" + session.jsessionid,
			accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
		},
		redirect: "manual"
	});
	if (response.status === 302) throw new JxjyFetchError("登录已过期，请重新登录。");
	if (!response.ok) throw new JxjyFetchError("下载 " + String(year) + " 年证书失败（HTTP " + String(response.status) + "）");
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new JxjyFetchError(String(year) + " 年的证书不是有效 PDF（可能是权限不足）");
	return buffer;
}
//#endregion
//#region src/jxjy-exam-entry.ts
/**
* 给「考试页」生成一个**免登录**的链接。
*
* ## 问题
*
* Host 靠 OAuth 拿到了 gxk / zyk 的 cookie，但那在**进程内存**里。
* 老师点「待参加」时，用系统浏览器打开 `http://…/my/exam` ——
* 浏览器里没有那个 cookie，于是被踢到登录页，得重新输账号密码。
*
* ## 解法：不直接给考试页，给 OAuth 授权入口
*
*     https://jxjy-mgm.xjbthrss.cn/common/authorize.shtml
*         ?response_type=code
*         &client_id=123
*         &redirect_uri=http://<host>/train/api/client/oauth_callback.gson
*         &relationId=<projectId>,<身份证号>
*         &titleOne=…
*         &titleTwo=…
*
* 浏览器打开它之后会自己走一遍：
*
*     authorize（签发 code）
*       → yxlearning /oauth_callback?code=…（**响应里 set-cookie**）
*       → /index
*
* 关键在于**跳转链里的 `set-cookie` 由浏览器自己收下** ——
* 落地的页面已经是登录状态，老师不用输任何东西。
*
* ## 落点是首页不是考试页
*
* `redirect_uri` 是服务端白名单里的固定值（只能指向 oauth_callback），
* 改不了。所以只能在 `titleOne` / `titleTwo` 这类**展示用**参数上做文章，
* 实际落点是站点首页。
*
* 实测确认 `/index` 页面里没有「自动跳到某个子页」的逻辑，
* 所以老师落地后还得自己点一下「我的考试」。
*
* 这是可接受的折中：**免登录**是主要诉求，少一次点击是次要的。
*
* ## ⚠️ 服务端不校验调用者身份
*
* 实测三种情况：
*
*     只带 apiToken    → 照常签发 code
*     只带 cookie      → 照常签发 code
*     **两个都不带**   → 照常签发 code
*
* 也就是说 `authorize.shtml` **只认 `relationId` 里的身份证号**，
* 不校验是谁在请求。所以：
*
*   · 链接里不用带 apiToken（省得把 token 暴露在地址栏）
*   · 反过来说，拿到这个链接的人就能登进对应账号 ——
*     这是校方系统的设计问题，不是我们能改的
*
* 我们能做的是：**链接只在本地使用、不写日志、不外发**。
*/
/** OAuth 的 projectId（从 HAR 里抓到的固定值）。 */
const PROJECT_ID = "DFG65ASD321QWE654123Z13Z465ADA";
/**
* 生成某个站点的免登录入口链接。
*
* @param host    目标站点域名（`xjbt.gxk.yxlearning.com` 之类）
* @param idCard  身份证号（`fetchIdCard` 拿，OAuth 的 relationId 要用）
* @returns 可以直接给浏览器打开的 URL
*/
function buildAuthorizeUrl(host, idCard) {
	const url = new URL(`${JXJY_API}/common/authorize.shtml`);
	url.searchParams.set("response_type", "code");
	url.searchParams.set("client_id", "123");
	url.searchParams.set("redirect_uri", `http://${host}/train/api/client/oauth_callback.gson`);
	url.searchParams.set("relationId", `${PROJECT_ID},${idCard}`);
	url.searchParams.set("titleOne", "网络学习");
	url.searchParams.set("titleTwo", "我的考试");
	return url.toString();
}
/**
* 一次生成两个站点的免登录链接。
*
* @returns `{ gxk, zyk }` —— 每个站点的授权入口
*/
async function buildExamEntryUrls(session) {
	const idCard = await fetchIdCard(session);
	return {
		gxk: buildAuthorizeUrl("xjbt.gxk.yxlearning.com", idCard),
		zyk: buildAuthorizeUrl("xjbt.zyk.yxlearning.com", idCard)
	};
}
/**
* 从 `find-paper-list.gson` 的响应里取出待参加 / 已通过数量。
*
* ## 为什么单独抽出来
*
* Host 那边要自己控制「请求 → 判断状态码 → 重试」的流程，
* 所以解析逻辑得能独立调用，不能绑死在 `fetchExamStats` 里。
*/
function parseExamStats(body) {
	const attribute = body.attribute;
	const toCount = (value) => {
		if (value === void 0) return 0;
		const parsed = typeof value === "number" ? value : Number(value);
		return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
	};
	return {
		joined: toCount(attribute?.joined),
		passed: toCount(attribute?.passed)
	};
}
//#endregion
//#region src/jxjy-invoice.ts
/**
* 继续教育发票：列表 + 下载。
*
* ## 链路（全部实测通过）
*
*     ① OAuth 进 gxk 站点 → cookie
*     ② GET /train/cms/invoice/query-my-invoice.gson
*        → 发票列表（每条含 `downLoadUrl`）
*     ③ 从 `downLoadUrl` 里抠出四个参数：
*          pay_code / payer_name / hmac / app_id
*     ④ GET btfssj.cn:18008/thirdcheck/appeinvoice/checkEInvoiceListByPayInfo
*        → { pngBase64, billCode, billNumber, randomNumber, … }
*     ⑤ GET …/appeinvoice/getHmac → 下载用的 hmac
*     ⑥ GET …/downloadEInvoice → PDF
*
* ## ⚠️ 第 ④ 步必须带全 4 个参数
*
* 少 `hmac` 或 `app_id` 会返回
* `{"state":"500","message":"根据输入的条件,未查询到电子票据"}`
* —— 看起来像「没有发票」，其实是参数不全。踩过。
*
* ## 票据平台是两个域名
*
*   · `36.189.17.11:18005` —— 展示页（给学生看的 HTML）
*   · `www.btfssj.cn:18008` —— 真正的数据接口
*
* 我们直接打后者的接口，不用走前者那个页面。
*/
/** 票据平台接口域名。 */
const BILL_API = "https://www.btfssj.cn:18008/thirdcheck";
/** 浏览器 UA。 */
const USER_AGENT$1 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
/** 发票操作失败。 */
var InvoiceError = class extends Error {
	constructor(message) {
		super(message);
		this.name = "InvoiceError";
	}
};
/** 从 `query-my-invoice.gson` 的原始响应里转成 `InvoiceRecord[]`。 */
function parseInvoiceList(body) {
	const list = body.attribute?.data?.list;
	if (!Array.isArray(list)) return [];
	const records = [];
	for (const item of list) {
		const createTime = String(item["createTime"] ?? "");
		records.push({
			id: String(item["invoiceId"] ?? ""),
			createTime,
			year: createTime.slice(0, 4),
			price: String(item["invoicePrice"] ?? ""),
			head: String(item["invoiceHead"] ?? ""),
			status: String(item["showStatus"] ?? ""),
			item: String(item["itemInfo"] ?? "").trim(),
			invoiceNo: String(item["invoiceNo"] ?? ""),
			downloadUrl: String(item["downLoadUrl"] ?? "")
		});
	}
	return records;
}
/** 从票据平台详情页 URL 里抠出四个参数。 */
function parseBillParams(downloadUrl) {
	let parsed;
	try {
		parsed = new URL(downloadUrl);
	} catch {
		throw new InvoiceError("发票详情地址格式异常。");
	}
	return {
		payCode: parsed.searchParams.get("pay_code") ?? "",
		payerName: parsed.searchParams.get("payer_name") ?? "",
		hmac: parsed.searchParams.get("hmac") ?? "",
		appId: parsed.searchParams.get("app_id") ?? ""
	};
}
/**
* 拉某张发票的票据信息（含 PNG）。
*
* @throws 参数不全或票据不存在时抛 `InvoiceError`
*/
async function fetchBillInfo(downloadUrl) {
	const params = parseBillParams(downloadUrl);
	if (params.payCode === "" || params.payerName === "") throw new InvoiceError("发票详情地址缺少必要参数。");
	const query = new URLSearchParams({
		pay_code: params.payCode,
		payer_name: params.payerName,
		hmac: params.hmac,
		app_id: params.appId
	});
	const body = await (await fetch(`${BILL_API}/appeinvoice/checkEInvoiceListByPayInfo?${query.toString()}`, { headers: {
		"user-agent": USER_AGENT$1,
		referer: downloadUrl,
		origin: "http://36.189.17.11:18005",
		accept: "*/*"
	} })).json();
	const first = body.data?.[0];
	if (body.state !== "200" || first === void 0) throw new InvoiceError(body.message ?? "没查到这张发票的票据信息。");
	return {
		billCode: String(first["billCode"] ?? ""),
		billNumber: String(first["billNumber"] ?? ""),
		randomNumber: String(first["randomNumber"] ?? ""),
		invoicingParty: String(first["invoicingPartyName"] ?? ""),
		payerParty: String(first["payerPartyName"] ?? ""),
		issueDate: String(first["issueDate"] ?? ""),
		totalAmount: String(first["totalAmount"] ?? ""),
		pngBase64: String(first["pngBase64"] ?? "")
	};
}
/**
* 下载发票 PDF。
*
* @param downloadUrl 发票详情页地址（从列表里来）
* @param bill        票据信息（`fetchBillInfo` 拿）
* @returns PDF 字节
*/
async function downloadInvoicePdf(downloadUrl, bill) {
	const { appId } = parseBillParams(downloadUrl);
	const hmacQuery = new URLSearchParams({
		app_id: appId,
		einvoice_code: bill.billCode,
		einvoice_number: bill.billNumber,
		random_number: bill.randomNumber
	});
	const hmacBody = await (await fetch(`${BILL_API}/appeinvoice/getHmac?${hmacQuery.toString()}`, { headers: {
		"user-agent": USER_AGENT$1,
		referer: downloadUrl
	} })).json();
	const downloadHmac = hmacBody.data ?? "";
	if (hmacBody.state !== "200" || downloadHmac === "") throw new InvoiceError("获取下载校验码失败。");
	const pdfQuery = new URLSearchParams({
		app_id: appId,
		billcode: bill.billCode,
		billnumber: bill.billNumber,
		randomNumber: bill.randomNumber,
		hmac: downloadHmac
	});
	const response = await fetch(`${BILL_API}/downloadEInvoice?&${pdfQuery.toString()}`, { headers: {
		"user-agent": USER_AGENT$1,
		referer: downloadUrl,
		accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
	} });
	if (!response.ok) throw new InvoiceError(`下载发票失败（HTTP ${response.status}）`);
	const buffer = Buffer.from(await response.arrayBuffer());
	if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw new InvoiceError("下载到的不是有效的 PDF 文件。");
	return buffer;
}
//#endregion
//#region src/import-teachers.ts
/**
* 教师账号导入：读 Excel（工号 / 姓名 / 班级）。
*
* ## 这段代码的来历
*
* 原本是后端 `app/import_teachers.py`（243 行）。搬到插件这一侧是因为
* 「读 Excel + 校验」是纯文件操作 —— 老师选好文件就能当场看到哪一行
* 有问题，不用上传后等。
*
* ## 模板只有三列
*
* | 工号 | 姓名 | 班级 |
* |---|---|---|
* | 2024001 | 张老师 | 学前高25-2班 |
* | 2024001 | 张老师 | 康养高26班 |
*
* **一个老师带多个班就写多行**，按工号聚合。
* 不写密码列 —— 初始密码统一等于工号，由 `must_change_password`
* 逼他首次登录改掉。
*
* ## 为什么「密码 = 工号」还能接受
*
* 工号是**公开信息**（课表上有、通知里有、同事之间都知道）。
* 所以「密码=工号」等于没有密码 —— 任何人拿工号就能登进去看学生身份证。
*
* 这个设计能成立，**完全依赖 `must_change_password`**：
*   · 导入时 `must_change_password = true`
*   · 登录后除「改密码」外的接口全部 403
*   · 改密码时**不允许改成工号**
*
* ## 班级严格匹配
*
* 班级名对不上**直接报错**，不猜。但会列出「最像的几个」，
* 管理员能一眼看出是打错字还是选错了班。
*/
/** 「工号」列的可接受表头。 */
const HEADER_STUDENT_NO = [
	"工号",
	"工号 *",
	"账号",
	"账号 *"
];
/** 「姓名」列的可接受表头。 */
const HEADER_NAME = [
	"姓名",
	"姓名 *",
	"教师姓名"
];
/** 「班级」列的可接受表头。 */
const HEADER_CLASS = [
	"班级",
	"班级 *",
	"所带班级"
];
/** 单个字段的最大长度（和数据库列宽一致）。 */
const MAX_FIELD = 64;
/** 从表头里找第一个匹配的列名。 */
function pickHeader(headers, candidates) {
	for (const name of candidates) if (headers.has(name)) return name;
}
/**
* 单元格取值：转字符串、去首尾空白。
*
* ⚠️ Excel 里工号常被存成数字，读出 `2024001` 或者 `2024001.0` ——
* 后者要还原成 `2024001`。
*/
function clean(value) {
	if (value === null || value === void 0) return "";
	let text = String(value).trim();
	if (/^\d+\.0$/.test(text)) text = text.slice(0, -2);
	return text;
}
/**
* 给「对不上的班级名」提几个最像的。
*
* 为什么需要：老师填的名字可能是「学前25-2班」，少个「高」字；
* 只报「不存在」会让他翻遍整张字典。给出最像的三个，一眼就知道差在哪。
*/
function suggest(name, candidates) {
	/** 两个字符串的相似度（最长公共子序列长度 / 较长者长度）。 */
	const similarity = (a, b) => {
		const longer = Math.max(a.length, b.length);
		if (longer === 0) return 1;
		const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
		for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
		return dp[a.length][b.length] / longer;
	};
	return candidates.map((candidate) => ({
		candidate,
		score: similarity(name, candidate)
	})).filter((item) => item.score >= .4).sort((a, b) => b.score - a.score).slice(0, 3).map((item) => item.candidate).join(" / ");
}
/**
* 解析 Excel：按工号聚合。
*
* @param data             xlsx 字节
* @param classNames       字典里所有班级名（用来判断「班级是否存在」）
* @param allowedClasses   非管理员导入时限制（管理员传 undefined）
* @returns 工号 → 老师信息，以及错误列表
*
* ## 聚合规则
*
* 同一工号多行是**正常**的（一个老师带多个班），合并成一个账号。
* 但如果同名多行里**姓名不一致**，说明表填错了 —— 报错不猜。
*/
async function parseTeacherRows(data, classNames, allowedClasses) {
	const teachers = /* @__PURE__ */ new Map();
	const errors = [];
	const workbook = new ExcelJS.Workbook();
	await workbook.xlsx.load(data);
	const sheet = workbook.worksheets[0];
	if (sheet === void 0) return {
		teachers,
		errors: [{
			row: 1,
			message: "文件里没有工作表"
		}]
	};
	const headers = /* @__PURE__ */ new Map();
	const maxColumn = Math.max(sheet.columnCount, 1);
	for (let column = 1; column <= maxColumn; column += 1) {
		const value = clean(sheet.getRow(1).getCell(column).value);
		if (value !== "") headers.set(value, column);
	}
	const keyStudentNo = pickHeader(headers, HEADER_STUDENT_NO);
	const keyName = pickHeader(headers, HEADER_NAME);
	const keyClass = pickHeader(headers, HEADER_CLASS);
	if (keyStudentNo === void 0 || keyName === void 0 || keyClass === void 0) return {
		teachers,
		errors: [{
			row: 1,
			message: "表头不全：需要「工号」「姓名」「班级」三列。请先下载导入模板。"
		}]
	};
	const classIndex = new Set(classNames);
	const colStudentNo = headers.get(keyStudentNo);
	const colName = headers.get(keyName);
	const colClass = headers.get(keyClass);
	const maxRow = Math.max(sheet.rowCount, 1);
	for (let rowNumber = 2; rowNumber <= maxRow; rowNumber += 1) {
		const row = sheet.getRow(rowNumber);
		const studentNo = clean(row.getCell(colStudentNo).value);
		const name = clean(row.getCell(colName).value);
		const className = clean(row.getCell(colClass).value);
		if (studentNo === "" && name === "" && className === "") continue;
		if (studentNo === "") {
			errors.push({
				row: rowNumber,
				message: "工号不能为空"
			});
			continue;
		}
		if (studentNo.length > MAX_FIELD) {
			errors.push({
				row: rowNumber,
				message: `工号过长（超过 ${MAX_FIELD} 字）`
			});
			continue;
		}
		if (name === "") {
			errors.push({
				row: rowNumber,
				message: "姓名不能为空"
			});
			continue;
		}
		if (name.length > MAX_FIELD) {
			errors.push({
				row: rowNumber,
				message: `姓名过长（超过 ${MAX_FIELD} 字）`
			});
			continue;
		}
		if (className === "") {
			errors.push({
				row: rowNumber,
				message: "班级不能为空"
			});
			continue;
		}
		if (!classIndex.has(className)) {
			const hint = suggest(className, classNames);
			errors.push({
				row: rowNumber,
				message: `班级「${className}」不存在` + (hint !== "" ? `；你是不是想写：${hint}` : "")
			});
			continue;
		}
		if (allowedClasses !== void 0 && !allowedClasses.has(className)) {
			errors.push({
				row: rowNumber,
				message: `无权分配「${className}」这个班（它不在你的授权范围内）`
			});
			continue;
		}
		const entry = teachers.get(studentNo);
		if (entry === void 0) teachers.set(studentNo, {
			name,
			row: rowNumber,
			classes: [className]
		});
		else {
			if (entry.name !== name) {
				errors.push({
					row: rowNumber,
					message: `工号 ${studentNo} 在第 ${entry.row} 行写的是「${entry.name}」，这里写的是「${name}」—— 同一个人姓名要一致`
				});
				continue;
			}
			if (!entry.classes.includes(className)) entry.classes.push(className);
		}
	}
	return {
		teachers,
		errors
	};
}
//#endregion
//#region src/ima-web-client.ts
/**
* 腾讯 ima 网页端接口客户端。
*
* ## 这段代码的来历
*
* 原本是后端 `app/ima_web.py`（604 行）。搬到插件这一侧是因为：
*   · 问答要等 AI 边想边吐（实测一次 17 秒），**占着服务器的连接不划算**
*   · token、cookie 本来就是老师自己的，不该存在服务器
*   · 插件侧可以直接连 ima.qq.com（Node 没有跨域限制）
*
* ## 为什么不用官方 OpenAPI
*
* 官方 OpenAPI（`openapi/wiki/v1/*`）只开放了「文件名搜索」，**没有问答能力**。
* 实测结论（2026-11-13）：
*
*     search_knowledge 只匹配文件名
*     「图书馆」→ 命中，「还书」「逾期」→ 0 条
*     highlight_content 字段永远为空
*
* 而 ima 网页端有一套完整的 RAG 问答链路（Query 改写 + 双路召回 + RRF + 大模型），
* 它调的是 `/cgi-bin/*` 下的私有接口。本项目直连这套接口。
*
* ## 五个接口
*
*     ① POST /cgi-bin/auth_login/login                          扫码登录换 token
*     ② POST /cgi-bin/auth_login/refresh                        续期
*     ③ POST /cgi-bin/knowledge_tab_reader/search_knowledge_base 列知识库
*     ④ POST /cgi-bin/session_logic/init_session                建会话
*     ⑤ POST /cgi-bin/...（问答，流式）
*/
const IMA_BASE = "https://ima.qq.com";
/** 机器人类型（网页端固定值）。 */
const ROBOT_TYPE = 1e4;
/** 交互类型。 */
const INTERACT_TYPE = 2;
/** token 类型。 */
const TOKEN_TYPE = 14;
/** uid 类型。 */
const UID_TYPE = "2";
/** 平台标识。 */
const PLATFORM = "H5";
/** 客户端类型。 */
const CLIENT_TYPE = "256053";
/** 网页版本号（伪造最新版，接口才给全量能力）。 */
const WEB_VERSION = "999.999.999";
/** token 提前多久续期（秒）。2 小时有效期，提前 10 分钟续。 */
const REFRESH_AHEAD = 600;
const UA$2 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
/**
* 算 `x-ima-bkn`。
*
* ## 这个值曾经是个大坑
*
* 一开始以为它是固定值，硬编码了 `633021925` / `2025813061`。
* 隔一天就全失效了 —— ima 回「服务繁忙」。
*
* 抓了新的 HAR 对比才看明白：**每次登录 bkn 都变**，而且变化和
* `IMA-TOKEN` 同步。试了腾讯的标准 bkn 算法（对 skey 做 `hash * 33 + c`）：
*
*     hash = 5381
*     for ch in skey:
*         hash = hash * 33 + ord(ch)
*     return hash & 0x7fffffff
*
* 用 cookie 里的 `IMA-TOKEN` 代入，**精确命中** 690984409。
*
* ## 所以
*
* bkn 完全由当前 token 决定，不需要硬编码、也不需要分接口 ——
* 每次请求前用当前 token 算一遍就行。token 续期后 bkn 自然跟着变。
*
* ⚠️ 用 `charCodeAt`（UTF-16 code unit），不要用 `codePointAt` ——
* token 是 ASCII，两者一样，但 JS 的字符串迭代按码点走，遇到代理对会出错。
*/
function computeBkn(token) {
	let hash = 5381;
	for (let i = 0; i < token.length; i += 1) {
		hash += (hash << 5) + token.charCodeAt(i);
		hash &= 4294967295;
	}
	return String(hash & 2147483647);
}
/** 造一个空会话。 */
function emptySession() {
	return {
		userId: "",
		token: "",
		refreshToken: "",
		guid: "",
		qimei36: "",
		tokenExpireAt: 0,
		refreshExpireAt: 0,
		rawCookie: ""
	};
}
/**
* 拼出 `x-ima-cookie`。
*
* ⚠️ `IMA-IUA` 必须把分号换成逗号，否则 cookie 串会被切断。
*/
function sessionCookie$2(session) {
	if (session.rawCookie !== "") return session.rawCookie;
	const iua = UA$2.replace(/;/g, ",");
	return [
		`PLATFORM=${PLATFORM}`,
		`CLIENT-TYPE=${CLIENT_TYPE}`,
		`WEB-VERSION=${WEB_VERSION}`,
		`IMA-GUID=${session.guid}`,
		`IMA-Q36=${session.qimei36 || session.guid}`,
		`IMA-IUA=${iua}`,
		`IMA-UID=${session.userId}`,
		`IMA-TOKEN=${session.token}`,
		`IMA-REFRESH-TOKEN=${session.refreshToken}`,
		`UID-TYPE=${UID_TYPE}`,
		`TOKEN-TYPE=${TOKEN_TYPE}`
	].join("; ");
}
/** 解析 `x-ima-cookie` 字符串。 */
function parseCookieString(raw) {
	const session = emptySession();
	session.rawCookie = raw.trim();
	for (const part of raw.split(";")) {
		const eq = part.indexOf("=");
		if (eq < 0) continue;
		const key = part.slice(0, eq).trim().toUpperCase();
		const value = part.slice(eq + 1).trim();
		if (key === "IMA-UID") session.userId = value;
		else if (key === "IMA-TOKEN") session.token = value;
		else if (key === "IMA-REFRESH-TOKEN") session.refreshToken = value;
		else if (key === "IMA-GUID") session.guid = value;
		else if (key === "IMA-Q36" || key === "IMA-QIMEI36") session.qimei36 = value;
	}
	return session;
}
/** ima 返回的业务错误。 */
var ImaWebError = class extends Error {
	/** 错误码（`login-expired` / `not-bound` / `busy` / `other`）。 */
	code;
	constructor(code, message) {
		super(message);
		this.name = "ImaWebError";
		this.code = code;
	}
};
/**
* 造请求头。
*
* ## 几个必须的字段
*
*   · `x-ima-cookie`  —— 整个登录态
*   · `x-ima-bkn`     —— 从 token 算出来的（见 {@link computeBkn}）
*   · `from_browser_ima: 1` —— 不加会被当成非浏览器客户端
*   · `content-type`  —— 问答是 `text/plain`，其余是 `application/json`
*/
function buildHeaders(session, mode) {
	const sse = mode === "sse";
	return {
		"accept": sse ? "text/event-stream" : "application/json",
		"content-type": sse ? "text/plain;charset=UTF-8" : "application/json",
		"origin": IMA_BASE,
		"referer": `${IMA_BASE}/`,
		"user-agent": UA$2,
		"x-ima-bkn": computeBkn(session.token),
		"x-ima-cookie": sessionCookie$2(session),
		"from_browser_ima": "1"
	};
}
/** 发一次 JSON 请求，返回解析后的对象。 */
async function postJson(session, path, body) {
	const text = await (await fetch(`${IMA_BASE}${path}`, {
		method: "POST",
		headers: buildHeaders(session, "json"),
		body: typeof body === "string" ? body : JSON.stringify(body),
		signal: AbortSignal.timeout(6e4)
	})).text();
	let data = {};
	try {
		data = JSON.parse(text);
	} catch {
		throw new ImaWebError("other", `ima 返回了非 JSON：${text.slice(0, 200)}`);
	}
	const code = Number(data["code"] ?? 0);
	const message = String(data["message"] ?? data["msg"] ?? "");
	if (code !== 0 && code !== 200) {
		if (code === 41) throw new ImaWebError("login-expired", "ima 登录已过期，请重新扫码绑定。");
		if (/登录|token|expire|凭证|重新扫码/i.test(message)) throw new ImaWebError("login-expired", message || "ima 登录已过期");
		if (/繁忙|busy/i.test(message)) throw new ImaWebError("busy", message || "ima 服务繁忙");
		throw new ImaWebError("other", message || `ima 返回错误码 ${code}`);
	}
	return data;
}
/** 用 refresh_token 续期。 */
async function refreshSession(session) {
	const now = Math.floor(Date.now() / 1e3);
	if (session.refreshExpireAt > 0 && now >= session.refreshExpireAt) throw new ImaWebError("login-expired", "ima 登录已超过 30 天，需要重新扫码绑定。");
	const data = await postJson(session, "/cgi-bin/auth_login/refresh", {
		user_id: session.userId,
		refresh_token: session.refreshToken,
		token_type: TOKEN_TYPE
	});
	const next = { ...session };
	next.token = String(data["token"] ?? session.token);
	next.tokenExpireAt = now + Number(data["token_valid_time"] ?? 7200);
	return next;
}
/**
* 确保 token 有效。快过期就先续。
*
* 续期失败时**不抛错**，原样返回 —— 让上层请求去试，
* 真的过期了那边会报 `login-expired`，更准确。
*/
async function ensureFresh(session) {
	const now = Math.floor(Date.now() / 1e3);
	if (session.tokenExpireAt === 0) return session;
	if (session.tokenExpireAt - now > REFRESH_AHEAD) return session;
	if (session.refreshToken === "") return session;
	try {
		return await refreshSession(session);
	} catch {
		return session;
	}
}
/**
* 列知识库。
*
* @returns `[{ id, name, ... }]`
*/
async function listKnowledgeBases(session) {
	const list = (await postJson(session, "/cgi-bin/knowledge_tab_reader/search_knowledge_base", {
		query: "",
		limit: 50,
		cursor: "",
		support_types: [
			1001,
			1002,
			1004,
			1005
		]
	}))["searched_knowledge_bases"];
	if (!Array.isArray(list)) return [];
	return list.map((item) => {
		const record = item ?? {};
		return {
			id: String(record["id"] ?? ""),
			name: String(record["name"] ?? ""),
			description: String(record["description"] ?? ""),
			newType: record["new_type"],
			coverUrl: String(record["cover_url"] ?? "")
		};
	});
}
/**
* 建一个问答会话。
*
* ima 的问答必须先 init_session 拿到 session_id，再往那个会话里提问。
*
* @returns session_id
*/
async function initSession(session) {
	const data = await postJson(session, "/cgi-bin/session_logic/init_session", {
		name: "",
		sessionType: 0,
		envInfo: {
			robotType: ROBOT_TYPE,
			interactType: INTERACT_TYPE
		},
		msgsLimit: 10
	});
	const id = String(data["session_id"] ?? data["data"]?.["sessionId"] ?? "");
	if (id === "") throw new ImaWebError("other", "创建会话失败：没有返回 session_id");
	return id;
}
/**
* 去掉答案开头的英文前缀。
*
* ima 有时会在中文答案前面先吐一段英文（模型惯性），
* 比如「Based on the knowledge base, ...」—— 老师看不懂也没意义。
*
* 规则：只在**第一段是纯英文**时才去掉，中文开头的不动。
*/
function stripEnglishPreface(answer) {
	const text = answer.trimStart();
	if (text === "") return "";
	const firstChinese = text.search(/[\u4e00-\u9fa5]/);
	if (firstChinese < 0 || firstChinese === 0) return text;
	const head = text.slice(0, firstChinese);
	if (!/[A-Za-z]/.test(head)) return text;
	return text.slice(firstChinese).trimStart();
}
/**
* 提问，流式产出事件。
*
* ## 为什么是流式
*
* 实测一次问答要 17 秒（HAR 里 `receive` 就占了 17s），而且是**边想边吐**的。
* 攒完整条流再返回，老师看到的是「点一下、干等 17 秒、答案突然全出来」。
*
* 改成流式后，前端可以：
*   · 立刻显示「正在搜索…」
*   · 收到 `fileList` 就显示检索词
*   · 收到 `fileContent` 就显示正在读哪个文件
*   · 收到 `blockMessage` 就逐字追加答案
*
* ## ima 的事件形状
*
* 每条 SSE 是 `data: <json>`，json 可能是对象、也可能是**数组**（两种都要处理）。
* 每个 item 形如 `{ Type: 'blockMessage', Data: {...} }`。
*
* | Type | 含义 | 我们转成 |
* |---|---|---|
* | `blockMessage` | 答案片段 | `delta` |
* | `fileList` | 检索词 | `query` |
* | `fileContent` | 正在读哪个文件 | `reading` |
* | `referenceIndexes` | 引用 | `references` |
*
* @param session        登录态
* @param sessionId      来自 {@link initSession}
* @param question       问题
* @param knowledgeIds   在哪些知识库里查
*/
async function* askStream(session, sessionId, question, knowledgeIds) {
	const body = {
		session_id: sessionId,
		robot_type: ROBOT_TYPE,
		question,
		question_type: 2,
		client_id: crypto.randomUUID(),
		command_info: {
			type: 14,
			knowledge_qa_info: { knowledge_ids: [...knowledgeIds] }
		},
		model_info: {
			model_id: "official_3",
			model_type: 3,
			enable_enhancement: true
		},
		history_info: {},
		device_info: {
			uskey: "",
			uskey_bus_infos_input: `${session.qimei36 || session.guid}_0`
		},
		client_tools: []
	};
	yield {
		type: "status",
		stage: "searching"
	};
	let response;
	try {
		response = await fetch(`${IMA_BASE}/cgi-bin/assistant/qa`, {
			method: "POST",
			headers: buildHeaders(session, "sse"),
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(18e4)
		});
	} catch (cause) {
		yield {
			type: "error",
			message: `连接 ima 失败：${String(cause).slice(0, 200)}`
		};
		return;
	}
	if (!response.ok || response.body === null) {
		yield {
			type: "error",
			message: `提问失败（HTTP ${response.status}）`
		};
		return;
	}
	const texts = [];
	const references = [];
	const seenQueries = /* @__PURE__ */ new Set();
	const seenReading = /* @__PURE__ */ new Set();
	const reader = response.body.getReader();
	const decoder = new TextDecoder("utf-8");
	let buffer = "";
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });
			let newline = buffer.indexOf("\n");
			while (newline >= 0) {
				const line = buffer.slice(0, newline).trim();
				buffer = buffer.slice(newline + 1);
				newline = buffer.indexOf("\n");
				if (!line.startsWith("data: ")) continue;
				const raw = line.slice(6);
				if (raw === "" || raw === "[DONE]") continue;
				let payload;
				try {
					payload = JSON.parse(raw);
				} catch {
					continue;
				}
				const items = Array.isArray(payload) ? payload : [payload];
				for (const item of items) {
					if (item === null || typeof item !== "object") continue;
					const block = item;
					const data = block.Data ?? {};
					if (block.Type === "blockMessage") {
						const textMessage = data["text_message"] ?? {};
						const text = String(textMessage["Text"] ?? "");
						if (text !== "") {
							texts.push(text);
							yield {
								type: "delta",
								text
							};
						}
					} else if (block.Type === "fileList") {
						const fileList = data["file_list"] ?? {};
						const desc = String(fileList["description"] ?? "");
						if (desc !== "" && !seenQueries.has(desc)) {
							seenQueries.add(desc);
							yield {
								type: "query",
								text: desc
							};
						}
					} else if (block.Type === "fileContent") {
						const fileContent = data["file_content"] ?? {};
						const desc = String(fileContent["description"] ?? "");
						if (desc === "" || desc === "已浏览" || desc === "已浏览资料") continue;
						if (!seenReading.has(desc)) {
							seenReading.add(desc);
							yield {
								type: "reading",
								text: desc
							};
						}
					} else if (block.Type === "referenceIndexes") collectReferences(data, references);
				}
			}
		}
	} finally {
		reader.releaseLock();
	}
	const answer = stripEnglishPreface(texts.join("").trim());
	if (answer === "") {
		yield {
			type: "error",
			message: "ima 没有返回内容，请重试。如果一直这样，可能需要重新扫码绑定。"
		};
		return;
	}
	if (references.length > 0) yield {
		type: "references",
		items: references
	};
	yield {
		type: "done",
		answer
	};
}
/**
* 从 `referenceIndexes` 里收集引用。
*
* ## ⚠️ 结构是固定的，不要深度遍历
*
* 我第一版用「深度遍历，凡是长得像 `{title, url}` 的就收下」——
* 结果**一个引用都收不到**：ima 的字段名是 `title` 但**没有 `url`**
*（用的是 `media_id` / `logo_url`），条件永远不成立。
*
* 真实结构：
*
*     data.reference_indexes.indexes = {
*       "1": { title, content, source, kb_name, logo_url, media_id, type },
*       ...
*     }
*
* ## 同一个 key 会来多次
*
* ima 随答案流式推进**重复发** `referenceIndexes`（内容逐渐完整）。
* 按 `index` 覆盖，后面的盖前面的。
*
* ## 排序
*
* 按 index 的**长度再字典序**排 —— 因为 `"1" < "10" < "2"` 在字典序里
* 是错的，但 `"1" < "2" < "10"` 才是老师看到的顺序。
*/
function collectReferences(data, target) {
	const indexes = (data["reference_indexes"] ?? {})["indexes"] ?? {};
	if (indexes === null || typeof indexes !== "object") return;
	const byKey = /* @__PURE__ */ new Map();
	for (const item of target) byKey.set(item.index, item);
	for (const [key, raw] of Object.entries(indexes)) {
		if (raw === null || typeof raw !== "object") continue;
		const record = raw;
		byKey.set(key, {
			index: key,
			title: String(record["title"] ?? ""),
			content: String(record["content"] ?? ""),
			source: String(record["source"] ?? ""),
			knowledgeBase: String(record["kb_name"] ?? ""),
			logoUrl: String(record["logo_url"] ?? "")
		});
	}
	const sorted = [...byKey.values()].sort((a, b) => {
		if (a.index.length !== b.index.length) return a.index.length - b.index.length;
		return a.index.localeCompare(b.index);
	});
	target.length = 0;
	target.push(...sorted);
}
//#endregion
//#region src/ima-qr-session.ts
/**
* 扫码绑定 ima：**headless 浏览器**，二维码直接截出来显示在小石工页面上。
*
* ## 为什么是 headless
*
* 用户要求：「浏览器不显示」，老师只看我们页面上的二维码。
*
* 实测 headless（`--headless=new`）能完整渲染 ima 登录页并出二维码，
* 截 416×224 就是一张干净的二维码 PNG。
*
* ## 流程
*
*     ① 起 headless Chrome/Edge，打开 ima 登录页
*     ② 找到 `#login-qrcode-frame` 的矩形，Page.captureScreenshot 截出来
*     ③ 返回 base64 给前端显示
*     ④ 同时监听 `POST /cgi-bin/auth_login/login` 的响应
*     ⑤ 老师扫码 → 捕获 token → 拼出 `x-ima-cookie` → 关闭浏览器
*
* ## 为什么不用纯 iframe（不启浏览器）
*
* 试过：微信的 `qrconnect` 能在我们页面里 iframe 显示二维码，
* postMessage 也会发 `wxQRcodeReady` / `wxReady`，但扫码成功后的 `code`
* 走的是 `redirect_uri`（ima 自己的域名），父页面跨域拿不到。
* 所以还是得有个受控浏览器来旁听 `auth_login`。
*
* ## 会话管理
*
* 老师可能点好几次「绑定」。每个绑定流程是一个 `QrSession`，
* 用随机 id 区分；同一时间可以有多个，各自独立。
* 超过 5 分钟没扫就自动回收，避免僵尸浏览器累积。
*/
const IMA_URL$1 = "https://ima.qq.com";
/** 找本机的 Chrome / Edge。 */
const BROWSER_CANDIDATES$2 = [
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
	path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
	"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];
/** 一个绑定会话最多活多久。 */
const SESSION_TTL_MS = 3e5;
/** 等二维码出现的最长时间。 */
const QR_READY_TIMEOUT_MS = 25e3;
function findBrowser$1() {
	for (const candidate of BROWSER_CANDIDATES$2) try {
		if (fs.existsSync(candidate)) return candidate;
	} catch {}
	return null;
}
const sleep$1 = (ms) => new Promise((resolve) => {
	setTimeout(resolve, ms);
});
function getJson$1(url, timeoutMs) {
	return new Promise((resolve, reject) => {
		const request = http.get(url, (response) => {
			let body = "";
			response.on("data", (chunk) => {
				body += chunk;
			});
			response.on("end", () => {
				try {
					resolve(JSON.parse(body));
				} catch (error) {
					reject(error);
				}
			});
		});
		request.on("error", reject);
		request.setTimeout(timeoutMs, () => {
			request.destroy(/* @__PURE__ */ new Error("timeout"));
		});
	});
}
/** 极简 CDP 客户端。 */
var CdpSession$1 = class CdpSession$1 {
	socket;
	nextId = 0;
	pending = /* @__PURE__ */ new Map();
	listeners = [];
	static connect(url) {
		return new Promise((resolve, reject) => {
			const socket = new WebSocket(url);
			const timer = setTimeout(() => {
				reject(/* @__PURE__ */ new Error("连接浏览器调试端口超时。"));
			}, 1e4);
			socket.addEventListener("open", () => {
				clearTimeout(timer);
				resolve(new CdpSession$1(socket));
			});
			socket.addEventListener("error", () => {
				clearTimeout(timer);
				reject(/* @__PURE__ */ new Error("连接浏览器调试端口失败。"));
			});
		});
	}
	constructor(socket) {
		this.socket = socket;
		this.socket.addEventListener("message", (event) => {
			let message;
			try {
				message = JSON.parse(String(event.data));
			} catch {
				return;
			}
			if (typeof message.id === "number") {
				const callback = this.pending.get(message.id);
				if (callback !== void 0) {
					this.pending.delete(message.id);
					callback(message);
				}
				return;
			}
			if (typeof message.method === "string") for (const listener of this.listeners) listener(message.method, message.params ?? {});
		});
	}
	onEvent(listener) {
		this.listeners.push(listener);
	}
	send(method, params = {}) {
		return new Promise((resolve, reject) => {
			const id = ++this.nextId;
			const timer = setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(/* @__PURE__ */ new Error(`CDP 超时：${method}`));
				}
			}, 2e4);
			this.pending.set(id, (value) => {
				clearTimeout(timer);
				resolve(value);
			});
			this.socket.send(JSON.stringify({
				id,
				method,
				params
			}));
		});
	}
	/** 在页面里执行 JS，返回值。 */
	async evaluate(expression) {
		return (await this.send("Runtime.evaluate", {
			expression,
			returnByValue: true,
			awaitPromise: true
		})).result?.result?.value;
	}
	close() {
		try {
			this.socket.close();
		} catch {}
	}
};
/** 一个进行中的扫码绑定。 */
var QrSession = class {
	id = randomUUID();
	createdAt = Date.now();
	status = "waiting";
	/** 拼好的 `x-ima-cookie`（成功后才有）。 */
	cookie = "";
	/** 失败原因。 */
	error = "";
	/** 二维码 PNG 的 base64（不含 data: 前缀）。 */
	qrBase64 = "";
	child;
	cdp;
	profileDir = "";
	pollTimer;
	disposed = false;
	loginRequestId = "";
	isExpired() {
		return Date.now() - this.createdAt > SESSION_TTL_MS;
	}
	/**
	* 起 headless 浏览器、截二维码、开始监听登录。
	*
	* @param port 调试端口（每个会话一个，避免冲突）
	* @param warn 日志
	*/
	async start(port, warn) {
		const browser = findBrowser$1();
		if (browser === null) throw new Error("没有找到 Chrome 或 Edge。请先安装其中一个浏览器再试。");
		this.profileDir = path.join(os.tmpdir(), `dsh-ima-qr-${this.id.slice(0, 8)}`);
		this.child = spawn(browser, [
			"--headless=new",
			`--remote-debugging-port=${port}`,
			`--user-data-dir=${this.profileDir}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-gpu",
			"--window-size=1200,900",
			"--lang=zh-CN",
			IMA_URL$1
		], { stdio: "ignore" });
		this.child.on("exit", (code) => {
			if (!this.disposed && this.status === "waiting") {
				this.status = "failed";
				this.error = `浏览器意外退出（code=${String(code)}）`;
				warn(this.error);
			}
		});
		let target;
		for (let attempt = 0; attempt < 40; attempt += 1) {
			await sleep$1(400);
			if (this.status !== "waiting") return;
			try {
				target = (await getJson$1(`http://127.0.0.1:${port}/json/list`, 2e3)).find((item) => item.type === "page");
				if (target?.webSocketDebuggerUrl !== void 0) break;
			} catch {}
		}
		if (target?.webSocketDebuggerUrl === void 0) throw new Error("浏览器没有正常启动（调试端口连不上）。请重试。");
		this.cdp = await CdpSession$1.connect(target.webSocketDebuggerUrl);
		await this.cdp.send("Network.enable");
		await this.cdp.send("Page.enable");
		this.cdp.onEvent((method, params) => {
			if (method === "Network.responseReceived") {
				if ((params["response"]?.url ?? "").includes("/cgi-bin/auth_login/login")) this.loginRequestId = String(params["requestId"] ?? "");
			}
		});
		this.pollTimer = setInterval(() => {
			this.tick();
		}, 1200);
		await this.captureQr();
	}
	/** 截二维码。等它渲染出来，最多 25 秒。 */
	async captureQr() {
		const cdp = this.cdp;
		if (cdp === void 0) return;
		const deadline = Date.now() + QR_READY_TIMEOUT_MS;
		while (Date.now() < deadline) {
			const stateRaw = await cdp.evaluate(`(() => {
        const frame = document.querySelector('#login-qrcode-frame')
        if (frame === null) return JSON.stringify({ ready: false, why: 'no-frame' })
        const rect = frame.getBoundingClientRect()
        if (rect.width < 100 || rect.height < 100) {
          return JSON.stringify({ ready: false, why: 'too-small' })
        }
        // 还在转圈就别截
        const loading = document.querySelector('[class*="loginQrcodeLoading"]')
        if (loading !== null) return JSON.stringify({ ready: false, why: 'loading' })
        return JSON.stringify({
          ready: true,
          x: rect.x, y: rect.y, w: rect.width, h: rect.height,
        })
      })()`);
			if (typeof stateRaw === "string" && stateRaw !== "") {
				const state = JSON.parse(stateRaw);
				if (state.ready && state.x !== void 0 && state.y !== void 0 && state.w !== void 0 && state.h !== void 0) {
					await sleep$1(400);
					const data = (await cdp.send("Page.captureScreenshot", {
						format: "png",
						clip: {
							x: state.x,
							y: state.y,
							width: state.w,
							height: state.h,
							scale: 2
						}
					})).result?.data;
					if (data !== void 0 && data !== "") {
						this.qrBase64 = data;
						return;
					}
				}
			}
			await sleep$1(500);
		}
		throw new Error("二维码加载超时，请重试。");
	}
	/** 每次轮询：检查登录是否完成。 */
	async tick() {
		const cdp = this.cdp;
		if (cdp === void 0 || this.status !== "waiting") return;
		if (this.isExpired()) {
			this.status = "expired";
			this.error = "二维码已过期，请重新点击绑定。";
			await this.dispose();
			return;
		}
		if (this.loginRequestId === "") return;
		const requestId = this.loginRequestId;
		this.loginRequestId = "";
		try {
			const body = (await cdp.send("Network.getResponseBody", { requestId })).result?.body ?? "";
			if (!body.includes("\"token\"")) return;
			const parsed = JSON.parse(body);
			if (typeof parsed.user_id !== "string" || parsed.user_id === "" || typeof parsed.token !== "string" || parsed.token === "" || typeof parsed.refresh_token !== "string" || parsed.refresh_token === "") return;
			const cookies = (await cdp.send("Network.getAllCookies")).result?.cookies ?? [];
			const guid = cookies.find((c) => c.name === "IMA-GUID")?.value ?? `guid-${randomUUID().replace(/-/g, "")}`;
			const qimei = cookies.find((c) => c.name === "IMA-Q36")?.value ?? guid;
			this.cookie = buildCookie$1({
				userId: parsed.user_id,
				token: parsed.token,
				refreshToken: parsed.refresh_token,
				guid,
				qimei
			});
			this.status = "success";
			await this.dispose();
		} catch {}
	}
	/** 关浏览器、清临时目录。 */
	async dispose() {
		if (this.disposed) return;
		this.disposed = true;
		if (this.pollTimer !== void 0) {
			clearInterval(this.pollTimer);
			this.pollTimer = void 0;
		}
		this.cdp?.close();
		try {
			this.child?.kill();
		} catch {}
		await sleep$1(600);
		try {
			fs.rmSync(this.profileDir, {
				recursive: true,
				force: true
			});
		} catch {}
	}
};
/**
* 拼出 ima 要求的 `x-ima-cookie`。
*
* ⚠️ `IMA-IUA` 的值里含**分号**（User-Agent），必须换成逗号 ——
* 否则整串 cookie 会被切断，服务端返回「参数错误」（踩过）。
*/
function buildCookie$1(input) {
	const ua = (input.userAgent ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36").replace(/;/g, ",");
	return [
		"PLATFORM=H5",
		"CLIENT-TYPE=256053",
		"WEB-VERSION=999.999.999",
		`IMA-GUID=${input.guid}`,
		`IMA-Q36=${input.qimei}`,
		`IMA-IUA=${ua}`,
		`IMA-UID=${input.userId}`,
		`IMA-TOKEN=${input.token}`,
		`IMA-REFRESH-TOKEN=${input.refreshToken}`,
		"UID-TYPE=2",
		"TOKEN-TYPE=14"
	].join("; ");
}
//#endregion
//#region src/ima-bind-browser.ts
/**
* 扫码绑定 ima：起一个受控的 Chrome/Edge，老师在里面登录，我们从网络响应里抓 token。
*
* ## 关键发现：ima 不用 cookie 存登录态
*
* 一开始按 ikevss 的思路去读 `Network.getAllCookies`，永远是空的 ——
* 因为 ima 网页端**根本不把 token 写在 cookie 里**。它登录成功后把 token
* 存进 `localStorage['ima-universal-local-storage-accountInfo']`，
* 发请求时才自己拼出 `x-ima-cookie` 请求头。
*
* 所以改盯**网络响应**：登录成功时前端一定会调
*
*     POST /cgi-bin/auth_login/login
*     → { token, refresh_token, user_id, token_valid_time, refresh_token_valid_time }
*
* 这三个值 + 设备标识（GUID / QIMEI）就够拼出完整的 `x-ima-cookie` 了。
*
* ## 为什么不自己实现微信扫码
*
* 扫码换 `code` 需要把应用注册到微信开放平台（`auth_appid` 是 ima 自己的），
* 我们拿不到那个资质。让老师在真实浏览器里正常登录、我们旁听响应，
* 是唯一可行的路。
*
* ## 安全
*
* · 用临时 profile 目录，登录完就删
* · 端口只监听 127.0.0.1
* · 拿到的 token 立刻返回给浏览器端存 localStorage，**Host 不落盘**
*/
/** 调试端口。 */
const DEBUG_PORT = 9333;
/** 老师登录的入口。 */
const IMA_URL = "https://ima.qq.com";
/** 等老师扫码的最长时间。 */
const WAIT_TIMEOUT_MS = 3e5;
/** 找本机的 Chrome / Edge。 */
const BROWSER_CANDIDATES$1 = [
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
	path.join(os.homedir(), "AppData", "Local", "Google", "Chrome", "Application", "chrome.exe"),
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
	"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe"
];
function findBrowser() {
	for (const candidate of BROWSER_CANDIDATES$1) try {
		if (fs.existsSync(candidate)) return candidate;
	} catch {}
	return null;
}
function tempProfileDir() {
	return path.join(os.tmpdir(), `dsh-ima-bind-${Date.now().toString(36)}`);
}
const sleep = (ms) => new Promise((resolve) => {
	setTimeout(resolve, ms);
});
function getJson(url, timeoutMs) {
	return new Promise((resolve, reject) => {
		const request = http.get(url, (response) => {
			let body = "";
			response.on("data", (chunk) => {
				body += chunk;
			});
			response.on("end", () => {
				try {
					resolve(JSON.parse(body));
				} catch (error) {
					reject(error);
				}
			});
		});
		request.on("error", reject);
		request.setTimeout(timeoutMs, () => {
			request.destroy(/* @__PURE__ */ new Error("timeout"));
		});
	});
}
/** CDP 会话。 */
var CdpSession = class CdpSession {
	socket;
	nextId = 0;
	pending = /* @__PURE__ */ new Map();
	/** 网络事件回调。 */
	listeners = [];
	/**
	* 建会话。**必须等 `open` 事件** —— Node 的 WebSocket 是异步连接的，
	* 直接 send 会抛 `Sent before connected.`（踩过）。
	*/
	static connect(url) {
		return new Promise((resolve, reject) => {
			const socket = new WebSocket(url);
			const timer = setTimeout(() => {
				reject(/* @__PURE__ */ new Error("连接浏览器调试端口超时。"));
			}, 1e4);
			socket.addEventListener("open", () => {
				clearTimeout(timer);
				resolve(new CdpSession(socket));
			});
			socket.addEventListener("error", () => {
				clearTimeout(timer);
				reject(/* @__PURE__ */ new Error("连接浏览器调试端口失败。"));
			});
		});
	}
	constructor(socket) {
		this.socket = socket;
		this.socket.addEventListener("message", (event) => {
			let message;
			try {
				message = JSON.parse(String(event.data));
			} catch {
				return;
			}
			if (typeof message.id === "number") {
				const callback = this.pending.get(message.id);
				if (callback !== void 0) {
					this.pending.delete(message.id);
					callback(message);
				}
				return;
			}
			if (typeof message.method === "string") for (const listener of this.listeners) listener(message.method, message.params ?? {});
		});
	}
	/** 订阅网络事件。 */
	onEvent(listener) {
		this.listeners.push(listener);
	}
	send(method, params = {}) {
		return new Promise((resolve, reject) => {
			const id = ++this.nextId;
			const timer = setTimeout(() => {
				if (this.pending.has(id)) {
					this.pending.delete(id);
					reject(/* @__PURE__ */ new Error(`CDP 超时：${method}`));
				}
			}, 15e3);
			this.pending.set(id, (value) => {
				clearTimeout(timer);
				resolve(value);
			});
			this.socket.send(JSON.stringify({
				id,
				method,
				params
			}));
		});
	}
	close() {
		try {
			this.socket.close();
		} catch {}
	}
};
/**
* 起浏览器、等老师扫码、抓登录响应。
*
* @return 拼好的 `x-ima-cookie` 字符串
*/
async function bindByBrowser(input) {
	const browser = findBrowser();
	if (browser === null) throw new Error("没有找到 Chrome 或 Edge。请先安装其中一个浏览器再试。");
	const profile = tempProfileDir();
	let child;
	let session;
	try {
		child = spawn(browser, [
			`--remote-debugging-port=${DEBUG_PORT}`,
			`--user-data-dir=${profile}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-features=Translate",
			IMA_URL
		], { stdio: "ignore" });
		let exited = false;
		child.on("exit", (code) => {
			exited = true;
			input.warn(`绑定用的浏览器退出（code=${String(code)}）`);
		});
		let target;
		for (let attempt = 0; attempt < 40; attempt += 1) {
			await sleep(500);
			if (exited) throw new Error("浏览器启动后立刻退出了。请确认 Chrome/Edge 能正常打开。");
			try {
				const list = await getJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`, 2e3);
				target = list.find((item) => item.type === "page" && (item.url ?? "").includes("ima.qq.com")) ?? list.find((item) => item.type === "page");
				if (target?.webSocketDebuggerUrl !== void 0) break;
			} catch {}
		}
		if (target?.webSocketDebuggerUrl === void 0) throw new Error("浏览器没有正常启动（调试端口连不上）。请重试。");
		session = await CdpSession.connect(target.webSocketDebuggerUrl);
		await session.send("Network.enable");
		let login;
		let loginRequestId = "";
		session.onEvent((method, params) => {
			if (method === "Network.responseReceived") {
				if ((params["response"]?.url ?? "").includes("/cgi-bin/auth_login/login")) loginRequestId = String(params["requestId"] ?? "");
			}
		});
		const deadline = Date.now() + WAIT_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (loginRequestId !== "") {
				const body = (await session.send("Network.getResponseBody", { requestId: loginRequestId })).result?.body ?? "";
				if (body.includes("\"token\"")) try {
					const parsed = JSON.parse(body);
					if (typeof parsed.user_id === "string" && parsed.user_id !== "" && typeof parsed.token === "string" && parsed.token !== "" && typeof parsed.refresh_token === "string" && parsed.refresh_token !== "") {
						login = {
							userId: parsed.user_id,
							token: parsed.token,
							refreshToken: parsed.refresh_token
						};
						break;
					}
				} catch {}
				loginRequestId = "";
			}
			await sleep(1e3);
		}
		if (login === void 0) throw new Error("等待扫码超时。请重新点击绑定按钮再试一次。");
		const cookies = (await session.send("Network.getAllCookies")).result?.cookies ?? [];
		const guid = cookies.find((c) => c.name === "IMA-GUID")?.value ?? `guid-${randomUUID().replace(/-/g, "")}`;
		const qimei = cookies.find((c) => c.name === "IMA-Q36")?.value ?? guid;
		return buildCookie({
			userId: login.userId,
			token: login.token,
			refreshToken: login.refreshToken,
			guid,
			qimei
		});
	} finally {
		session?.close();
		try {
			child?.kill();
		} catch {}
		await sleep(800);
		try {
			fs.rmSync(profile, {
				recursive: true,
				force: true
			});
		} catch (error) {
			input.warn(`清理临时浏览器目录失败：${error instanceof Error ? error.message : error}`);
		}
	}
}
/**
* 拼出 ima 要求的 `x-ima-cookie`。
*
* ⚠️ `IMA-IUA` 的值里含**分号**（User-Agent），必须换成逗号 ——
* 否则整串 cookie 会被切断，服务端返回「参数错误」（踩过）。
*/
function buildCookie(input) {
	const ua = (input.userAgent ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36").replace(/;/g, ",");
	return [
		"PLATFORM=H5",
		"CLIENT-TYPE=256053",
		"WEB-VERSION=999.999.999",
		`IMA-GUID=${input.guid}`,
		`IMA-Q36=${input.qimei}`,
		`IMA-IUA=${ua}`,
		`IMA-UID=${input.userId}`,
		`IMA-TOKEN=${input.token}`,
		`IMA-REFRESH-TOKEN=${input.refreshToken}`,
		"UID-TYPE=2",
		"TOKEN-TYPE=14"
	].join("; ");
}
//#endregion
//#region src/campus-qa-answer.ts
/** 输出上限。答案一般几百字，留足余量但不浪费。 */
const MAX_OUTPUT_TOKENS = 1600;
/** 拼给模型的提示词。 */
function buildPrompt(question, documents) {
	const parts = [];
	documents.forEach((doc, index) => {
		const body = doc.snippet.trim();
		if (body === "") return;
		parts.push(`【资料 ${index + 1}】${doc.title}\n${body}`);
	});
	const material = parts.join("\n\n");
	return [
		`老师问：${question}`,
		"",
		"下面是学校里相关制度的原文片段：",
		"",
		material,
		"",
		"请**只根据上面的资料**回答问题。",
		"- 如果资料里没有答案，直接说「知识库里没有找到相关规定」，不要编造。",
		"- 回答要简明，先给结论，再补必要的依据。",
		"- 引用时写明出自哪份文件（用《文件名》的形式）。"
	].join("\n");
}
/**
* 把 `llm.stream()` 的流式输出拼成完整文字。
*
* 和 `session-title-provider.ts` 里的 `collectText` 同一套逻辑：
* 文本按 block index 累积，遇到 `block-end` 就以最终文本为准
*（有些适配器两种通道都发，直接拼接会重复）。
*/
async function collectStreamText(chunks) {
	const parts = /* @__PURE__ */ new Map();
	const part = (index) => {
		let existing = parts.get(index);
		if (existing === void 0) {
			existing = {
				text: "",
				closed: false
			};
			parts.set(index, existing);
		}
		return existing;
	};
	for await (const chunk of chunks) {
		if (chunk === null || typeof chunk !== "object") continue;
		const row = chunk;
		if (row.type !== "text-delta" && row.type !== "block-end") continue;
		if (typeof row.index !== "number" || !Number.isSafeInteger(row.index)) continue;
		if (row.type === "text-delta") {
			if (typeof row.text !== "string") continue;
			const target = part(row.index);
			if (!target.closed) target.text += row.text;
			continue;
		}
		const block = row.block;
		if (block !== void 0 && block.type === "text" && typeof block.text === "string") {
			const target = part(row.index);
			target.text = block.text;
			target.closed = true;
		}
	}
	return [...parts.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value.text).join("").trim();
}
/**
* 提问：调后端检索，再用 DSH 的模型生成答案。
*
* @param llm            `ctx.get('llm')`
* @param defaultModel   `ctx.get('agentDefaultModel')`
* @param backendAsk     调后端 `/api/ima/ask` 的函数（由调用方注入，便于测试）
* @param question       老师的问题
* @param signal         取消信号
*/
async function answerQuestion(input) {
	const { llm, defaultModel, backendAsk, question, signal } = input;
	const documents = (await backendAsk()).documents ?? [];
	const usable = documents.filter((doc) => doc.snippet.trim() !== "");
	if (usable.length === 0) return {
		answer: documents.length === 0 ? "知识库里没有找到相关内容。换个说法再试试，比如少用些修饰词。" : "找到了文件，但没能读取到里面的文字（可能是扫描版 PDF）。可以点下面的「打开文件」直接看原文。",
		model: "",
		documents
	};
	if (llm === void 0) return {
		answer: "（当前没有可用的模型，下面是检索到的原文片段）",
		model: "",
		documents
	};
	const selection = defaultModel?.currentSelection?.();
	const provider = selection?.provider ?? "";
	const model = selection?.model ?? "";
	if (provider === "" || model === "") return {
		answer: "（没有找到可用的模型配置，下面是检索到的原文片段）",
		model: "",
		documents
	};
	const prompt = buildPrompt(question, usable);
	const messages = [{
		id: crypto.randomUUID(),
		role: "user",
		content: [{
			type: "text",
			text: prompt
		}],
		source: {
			kind: "plugin",
			plugin: "shzgczyjsxy-tool"
		}
	}];
	let chunks;
	if (typeof llm.prepareCall === "function") {
		const call = await llm.prepareCall({
			provider,
			model,
			maxTokens: MAX_OUTPUT_TOKENS
		}, signal);
		chunks = call.stream({
			...call.config,
			messages,
			maxTokens: MAX_OUTPUT_TOKENS,
			signal
		});
	} else chunks = llm.stream({
		provider,
		model,
		messages,
		maxTokens: MAX_OUTPUT_TOKENS,
		signal
	});
	const answer = await collectStreamText(chunks);
	return {
		answer: answer === "" ? "（模型没有返回内容，请重试）" : answer,
		model: `${provider}/${model}`,
		documents
	};
}
//#endregion
//#region src/business-api.ts
const CODEX_UI_API_BASE = "/api/dsh-codex-ui";
const CODEX_UI_API_ENDPOINTS = Object.freeze({
	connectors: `${CODEX_UI_API_BASE}/connectors`,
	dependencies: `${CODEX_UI_API_BASE}/dependencies`,
	openInExplorer: `${CODEX_UI_API_BASE}/open-in-explorer`,
	/**
	* 首页导航（学院导航站 nav.nobody.icu）：
	*   GET   读缓存 → { catalog }，没缓存时 catalog 为 null，前端用内置快照
	*   POST  现场抓一次，写缓存后回 → { catalog }
	*
	* 抓取是「一次性」的：老师点了刷新才会跑，平时首屏读的是随包发布的内置快照。
	*/
	navLinks: `${CODEX_UI_API_BASE}/nav-links`,
	preferences: `${CODEX_UI_API_BASE}/preferences`,
	sessionMove: `${CODEX_UI_API_BASE}/session-move`,
	/** 教务课表：GET ?xnm=&xqm= */
	timetable: `${CODEX_UI_API_BASE}/timetable`,
	/** 教务可选学年学期：GET */
	timetableTerms: `${CODEX_UI_API_BASE}/timetable-terms`,
	/** 教务登录态：GET 检查（未登录会自动用已存凭据登录）/ POST 用提交的凭据登录 */
	jwSession: `${CODEX_UI_API_BASE}/jw-session`,
	/** 本校账号密码：GET 读取（不回传密码）/ PUT 保存 / DELETE 清除 */
	jwCredentials: `${CODEX_UI_API_BASE}/jw-credentials`,
	/** 班级课表：GET ?xnm=&xqm=&grades=&colleges=&majors=&campuses=&bhId= */
	classTimetable: `${CODEX_UI_API_BASE}/class-timetable`,
	/** 班级课表级联选项：GET ?colleges=&majors= */
	classCascade: `${CODEX_UI_API_BASE}/class-cascade`,
	/** 场地课表：GET ?xnm=&xqm=&campuses=&buildings=&zcd=&cdId= */
	roomTimetable: `${CODEX_UI_API_BASE}/room-timetable`,
	/** 教师课表：GET ?xnm=&xqm=&jgh=（不带 jgh 返回名册与本人） */
	teacherTimetable: `${CODEX_UI_API_BASE}/teacher-timetable`,
	/** 教学设计会话登记：POST { sessionId }，用于强制该会话的教案生成走内置技能 */
	lessonDesignSession: `${CODEX_UI_API_BASE}/lesson-design-session`,
	/** 课表导出 PDF：POST { directory, jobs:[{name,html}] } */
	timetablePdf: `${CODEX_UI_API_BASE}/timetable-pdf`,
	/**
	* 请假审批系统（易班）登录：
	*   GET  查登录状态与已存用户名
	*   POST { action:'captcha' | 'refresh' | 'login' | 'logout', ... }
	*/
	yibanLogin: `${CODEX_UI_API_BASE}/yiban-login`,
	/**
	* 请假审批业务（**只读**）：
	*   GET  ?mode=list&pageNum=&pageSize=&筛选…  请假列表
	*   GET  ?mode=detail&id=                    请假详情（含审核历史）
	*   GET  ?mode=dept&parent=                  学院/专业/班级级联
	* 不含任何审核、退回、撤销动作。
	*/
	yibanLeave: `${CODEX_UI_API_BASE}/yiban-leave`,
	/**
	* 学生成绩（正方教务 N309003）：
	*   GET ?mode=page&…筛选&pageNum=   查一页
	*   GET ?mode=all&…筛选             拉全量（供统计用，有页数上限）
	*
	* 只读。数据范围就是「当前账号自己带的班」，接口本身如此。
	*/
	grades: `${CODEX_UI_API_BASE}/grades`,
	/**
	* 学生资料 —— 「易班采集数据」选项卡（只读，数据来自学校易班学工系统）：
	*   GET ?mode=colleges                        学院
	*   GET ?mode=majors&college=                 专业（按学院）
	*   GET ?mode=classes&major=                  班级（按专业）
	*   GET ?mode=students&college=&major=&className=  一个班的学生（一次全给）
	*   GET ?mode=detail&id=                       单个学生完整资料
	*
	* 需要先登录易班（和「请假审批」共用同一份会话）。
	*/
	studentYiban: `${CODEX_UI_API_BASE}/student-yiban`,
	/**
	* 学生资料 —— 「小石工云端数据」选项卡（读写，数据在学校云端服务）：
	*   GET    ?mode=list                                  全部学生
	*   GET    ?mode=fields                                字段定义（界面列用）
	*   POST   ?mode=add        body={…字段}                新增
	*   POST   ?mode=update&id= body={…部分字段}            修改
	*   POST   ?mode=remove&id=                            删除
	*   POST   ?mode=import     body={rows|[,csv]}          批量导入
	*
	* 不依赖教务/易班任何上游接口，学校那两个系统怎么变都不影响这块。
	*
	* **路径仍是 `student-local`**：这是前后端已有的约定，
	* 只改常量名不改路径 —— 改路径要连云端服务一起发版。
	*/
	studentCloud: `${CODEX_UI_API_BASE}/student-local`,
	/**
	* 小石工账号（我们自己的用户体系，不是学校系统）：
	*   GET    /status   当前登录状态（**不返回 token**）
	*   POST   /login    { username, password } → token 只给 Host
	*   POST   /logout   退出
	*
	* ## 为什么前端拿不到 token
	*
	* 和教务/易班凭据一个模式：**凭据不出 Host**。
	* token 存在 Host 的 profile 文件里，Host 请求云端时自动加
	* `Authorization: Bearer`。浏览器只问「现在登着谁」。
	*/
	xiaoshigongAuth: `${CODEX_UI_API_BASE}/xiaoshigong-auth`,
	/**
	* 账号管理（**管理员专用**）：
	*   GET  /template        下载老师导入模板
	*   POST /import          批量导入老师账号（multipart xlsx）
	*   POST /change-password 老师自己改密码
	*   GET  /list            账号列表（不返回密码 —— 库里是哈希）
	*/
	accountAdmin: `${CODEX_UI_API_BASE}/account-admin`,
	/**
	* 在校证明：
	*   GET  /templates  证明类型（学信网未注册学籍 / 在学证明）
	*   POST /generate   按选定的学生生成 PDF
	*   POST /preview    生成前预检（选的人是不是都在自己班里）
	*/
	certificates: `${CODEX_UI_API_BASE}/certificates`,
	/**
	* 宿舍管理：
	*   GET  /overview  按宿舍楼 → 房间分组的学生名单（只看自己班的）
	*   POST /move      批量换宿舍（只改宿舍楼 + 房间号）
	*   POST /export    导出宿舍门牌（xlsx）
	*/
	dormitory: `${CODEX_UI_API_BASE}/dormitory`,
	/**
	* 腾讯 ima 知识库代理。
	*
	*   POST /wiki/{action}   转发到 ima.qq.com 的 openapi/wiki/v1/{action}
	*
	* ## 为什么要经过 Host
	*
	* `ima.qq.com` 的 OpenAPI 没有 CORS 头，浏览器直接调会被拦。
	*
	* ## 凭证怎么走
	*
	* 老师自己的 Client ID / API Key 存在**浏览器本地**，
	* 每次请求用 `X-Ima-Client-Id` / `X-Ima-Api-Key` 头带给 Host，
	* Host 透传给 ima，**不落库、不写日志**。
	*/
	ima: `${CODEX_UI_API_BASE}/ima`,
	/**
	* 腾讯 ima **网页端**接口代理（能直接出答案）。
	*
	*   POST /knowledge-bases   列出知识库
	*   POST /ask               提问
	*
	* 和 `ima`（官方 OpenAPI）的区别：官方接口只能搜文件名，没有问答能力。
	* 登录态存在浏览器本地，通过 `X-Ima-Cookie` 头传上来。
	*/
	imaWeb: `${CODEX_UI_API_BASE}/ima-web`
});
//#endregion
//#region src/nav-links-types.ts
/** 取域名，用于卡片副行；解析失败时退回原始串。 */
function domainOf(url) {
	try {
		return new URL(url).hostname.replace(/^www\./u, "");
	} catch {
		return url;
	}
}
/**
* 由站点标题推一个适合卡片的短名。
*
* 站点里不少标题是把整段描述塞进了标题（「万方数据知识服务平台-科研学习全流程支持服务平台」），
* 直接铺在卡片里会撑成三行。规则依次是：
*   1. 去掉开头/结尾的括号补充语（「（教师端）志愿汇…」→「志愿汇…」、「教师题库录入登录（超星）」→「教师题库录入登录」）；
*   2. 在 ` | `、`｜`、` - `、`—`、`：` 处断句，取第一段；
*   3. 中文里常见不带空格的连字符（「智慧职教-为了理想的教育」），
*      但英文缩写也用它（「X-MOL学术平台」），所以只有当连字符左边至少 2 个字时才切；
*   4. 仍超过 14 个字就硬截断并加省略号。
*/
function shortLabel(title) {
	let label = title.trim().replace(/^[（(][^）)]*[）)]\s*/u, "").replace(/\s*[（(][^）)]*[）)]$/u, "");
	for (const separator of [
		" | ",
		"｜",
		" - ",
		"—",
		"："
	]) {
		if (!label.includes(separator)) continue;
		const head = label.split(separator)[0].trim();
		if (head.length >= 2) {
			label = head;
			break;
		}
	}
	if (label.includes("-")) {
		const head = label.split("-")[0].trim();
		if (head.length >= 2) label = head;
	}
	return label.length > 14 ? `${label.slice(0, 14)}…` : label;
}
/**
* 是否校内网/保留地址。
*
* 老师在家打开时，这些地址必然连不上，所以卡片默认要挑公网的走，
* 校园网内的地址放到副入口。
*/
function isPrivateHost(hostname) {
	if (/^localhost$/iu.test(hostname)) return true;
	const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/u.exec(hostname);
	if (match === null) return false;
	const [a, b] = [Number(match[1]), Number(match[2])];
	if (a === 10) return true;
	if (a === 172 && b >= 16 && b <= 31) return true;
	if (a === 192 && b === 168) return true;
	if (a === 127) return true;
	return false;
}
//#endregion
//#region src/nav-links.ts
/**
* 首页导航的抓取与缓存（只在 Host 侧和构建脚本里跑）。
*
* ## 站点长什么样
*
* `https://nav.nobody.icu/` 是 PHP 单页导航，UTF-8，6 个分类 60 条链接。
* 卡片 HTML 里直接带 `data-url` / `data-title` / `data-description`，
* 所以**一次请求就能拿到全部链接**，不用逐个点它的跳转中间页。
*
* 但有两个坑必须补：
*
* 1. `data-url` 不一定是公网地址。头歌那条给的是 `http://172.51.254.54/`
*    （校内网），老师在家点开必然打不开。所以每条还要抓一次
*    `/index.php?c=click&id=N` 的中间页，那里同时列了内网和外网两个地址。
* 2. 图标全是外链（gstatic / 百度 / bing 缩略图），直连会拖慢首屏、还有 403。
*    抓取时顺手下载并按需缩小成 data URL，客户端就只认本地数据。
*
* ## 为什么缓存到磁盘
*
* 「手动刷新」要跨会话生效：老师点一次刷新，下次打开首页应该还是新数据，
* 而不是回到随插件发布的快照。缓存文件放在 `~/.dsh/` 下，和凭据文件同级。
*/
const SOURCE = "https://nav.nobody.icu/";
const USER_AGENT = "shzgczyjsxy-tool/1.7 nav home (+https://nav.nobody.icu/)";
/** 单张图标的体积上限；超了就退回首字色块，别把快照文件撑爆。 */
const ICON_LIMIT = 12e3;
/** 缩小后的图标边长。32px 在 2x 屏的 16px 图标上刚好清晰。 */
const ICON_EDGE = 32;
/** 索引页和中间页的超时；学校的破网经常半死不活，不给太久。 */
const REQUEST_TIMEOUT = 15e3;
/** 并发数。对站点客气一点，抓完 60 条大约十几秒。 */
const CONCURRENCY = 6;
/**
* 解析索引页。
*
* 结构上是「一批 `div.category-section`，每个里面一堆 `div.bookmark-card`」。
* 只用正则，不引 DOM 解析库：页面是模板渲染的固定结构，
* 引入 jsdom 只为读 6 个分区不值得。
*/
function parseNavIndex(html) {
	const starts = [...html.matchAll(/<div class="category-section" id="category-(\d+)"/gu)].map((match) => ({
		id: match[1],
		at: match.index ?? 0
	}));
	const bounds = [...starts.map((item) => item.at), html.length];
	const categories = [];
	for (let index = 0; index < starts.length; index++) {
		const chunk = html.slice(starts[index].at, bounds[index + 1]);
		const heading = /<h3 class="category-title">([\s\S]*?)<\/h3>/u.exec(chunk);
		const title = heading === null ? `分类${starts[index].id}` : heading[1].replace(/<[^>]*>/gu, " ").replace(/\s+/gu, " ").trim().replace(/\s+\d+$/u, "").trim();
		const cards = [];
		for (const match of chunk.matchAll(/<div class="bookmark-card"/gu)) {
			const from = match.index ?? 0;
			const openTagEnd = chunk.indexOf(">", from);
			if (openTagEnd < 0) continue;
			const openTag = chunk.slice(from, openTagEnd + 1);
			const body = chunk.slice(openTagEnd, openTagEnd + 2e3);
			const idMatch = /c=click&(?:amp;)?id=(\d+)/u.exec(body);
			if (idMatch === null) continue;
			const iconMatch = /<img[^>]+src="([^"]+)"/u.exec(body);
			const url = attribute(openTag, "data-url");
			if (url === "") continue;
			cards.push({
				id: Number(idMatch[1]),
				title: attribute(openTag, "data-title"),
				url,
				desc: attribute(openTag, "data-description"),
				iconSrc: iconMatch?.[1] ?? ""
			});
		}
		categories.push({
			id: starts[index].id,
			title,
			cards
		});
	}
	return categories;
}
/** 取开标签里的某个属性值；没有就空串。 */
function attribute(openTag, name) {
	const match = new RegExp(`${name}="([^"]*)"`, "u").exec(openTag);
	return match === null ? "" : decodeEntities(match[1]).trim();
}
/** 站点会把标题里的 &amp; 之类写进属性，客户端要显示原始字符。 */
function decodeEntities(text) {
	return text.replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, "\"").replace(/&#39;/gu, "'").replace(/&nbsp;/gu, " ");
}
/**
* 从跳转中间页里取所有目标地址。
*
* 中间页是 GBK 编码，`response.text()` 会把中文读成乱码 —— 但 href 是纯 ASCII，
* 乱码不影响取值，所以这里不做转码，**绝不能**拿它去解析标题。
*/
function parseClickTargets(html) {
	const targets = [];
	for (const match of html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"/gu)) {
		const target = match[1];
		if (!targets.includes(target)) targets.push(target);
	}
	return targets;
}
/**
* 在多个候选地址里挑主地址，并把备用地址分好类。
*
* 排序偏好：https 优先（学校的 http 二级域名常有证书升级计划），
* 其次是公网优先 —— 老师在家办公的时间比在办公室多。
*/
function pickAddresses(candidates, fallback) {
	const unique = [.../* @__PURE__ */ new Set([...candidates, fallback])].filter((item) => item !== "");
	if (unique.length === 0) return { url: fallback };
	const ranked = [...unique].sort((a, b) => score(a) - score(b));
	const url = ranked[0];
	const alt = ranked.slice(1).find((item) => item !== url);
	if (alt === void 0) return { url };
	return {
		url,
		alt: {
			url: alt,
			kind: altKind(alt)
		}
	};
}
/** 分数越小越优先：https 优于 http，公网优于校内地址。 */
function score(url) {
	try {
		return (new URL(url).protocol === "https:" ? 0 : 2) + (looksLikeCampusAddress(url) ? 1 : 0);
	} catch {
		return 9;
	}
}
/**
* 像校内地址吗（比 RFC1918 宽一点）。
*
* 学校把 `172.51.254.x` 当内网用（不在 RFC1918 的 172.16–172.31 里），
* 而 `172.x` 开头的裸 IP 在公网上几乎见不到，所以一律按校内地址看待：
* 头和路的「头歌」就是 `172.51.254.54`，不这么判的话老师在家点开永远是打不开的那个。
*/
function looksLikeCampusAddress(url) {
	try {
		const { hostname } = new URL(url);
		if (isPrivateHost(hostname)) return true;
		return /^(?:10|172|192)\./u.test(hostname);
	} catch {
		return false;
	}
}
function altKind(url) {
	return looksLikeCampusAddress(url) ? "lan" : "mirror";
}
/**
* 带超时和 UA 的 GET。
*
* `redirect: 'manual'` 是必须的：站点的跳转中间页有两条路径 ——
* 一种是 200 的「即将跳转」HTML（里面列出主/备地址），
* 另一种直接 302 到目标站。要是跟随了 302，我们就会去解析**目标站自己的首页**，
* 把它的推广链接当成导航地址（实测中国知网会被抓成 `study.cnki.net`）。
*/
async function request$1(url, redirect = "follow") {
	const response = await fetch(url, {
		headers: {
			"user-agent": USER_AGENT,
			accept: "text/html,image/*"
		},
		redirect,
		signal: AbortSignal.timeout(REQUEST_TIMEOUT)
	});
	if (!response.ok && (response.status < 300 || response.status >= 400)) throw new Error(`HTTP ${response.status} ${url}`);
	return response;
}
/**
* 取一条链接的真实地址（可能带内网备用）。
*
* 两条路径都要认：302 直接跳转时用 `location`，200 的跳转中间页里解析出主/备地址。
*/
async function resolveAddresses(card) {
	const response = await request$1(`${SOURCE}index.php?c=click&id=${card.id}`, "manual");
	if (response.status >= 300 && response.status < 400) {
		const location = response.headers.get("location");
		if (location === null) return pickAddresses([], card.url);
		return pickAddresses([new URL(location, SOURCE).href], card.url);
	}
	return pickAddresses(parseClickTargets(await response.text()), card.url);
}
/** 抓索引页 + 逐条补备用地址 +（可选）下载图标，产出一份目录。 */
async function scrapeNavCatalog(options = {}) {
	const raw = parseNavIndex(await (await request$1(SOURCE)).text());
	const cards = raw.flatMap((category) => category.cards);
	if (cards.length === 0) throw new Error("导航站点结构可能改版：没有解析到任何链接");
	let done = 0;
	const progress = () => {
		done++;
		options.onProgress?.(done, cards.length);
	};
	const resolved = await mapLimit(cards, CONCURRENCY, async (card) => {
		try {
			return await resolveAddresses(card);
		} catch {
			return pickAddresses([], card.url);
		} finally {
			progress();
		}
	});
	const icons = options.withIcons === true ? await mapLimit(cards, CONCURRENCY, async (card) => fetchIcon(card.iconSrc)) : cards.map(() => void 0);
	const links = cards.map((card, index) => ({
		id: card.id,
		title: card.title,
		short: shortLabel(card.title),
		url: resolved[index].url,
		...resolved[index].alt === void 0 ? {} : { alt: resolved[index].alt },
		desc: card.desc,
		domain: domainOf(resolved[index].url),
		...icons[index] === void 0 ? {} : { icon: icons[index] }
	}));
	const byId = new Map(links.map((link) => [link.id, link]));
	return {
		version: 1,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		source: SOURCE,
		categories: raw.map((category) => ({
			id: category.id,
			title: category.title,
			links: category.cards.map((card) => byId.get(card.id)).filter((link) => link !== void 0)
		})).filter((category) => category.links.length > 0)
	};
}
/**
* 下载一张图标并转成 data URL。
*
* 大图先试着缩小再内联；PNG 没有可用的编码器（依赖里只有 jpeg-js），
* 超限就直接放弃，客户端用首字色块兜底 —— 60 个外链图标里总有几个是糊的，
* 不值得为它们引一整套图像库。
*/
async function fetchIcon(src) {
	const url = src === "" ? "" : new URL(src, SOURCE).href;
	if (url === "") return void 0;
	try {
		const response = await request$1(url);
		const type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
		if (!type.startsWith("image/")) return void 0;
		const buffer = Buffer.from(await response.arrayBuffer());
		if (buffer.byteLength <= ICON_LIMIT) return `data:${type};base64,${buffer.toString("base64")}`;
		if (type !== "image/jpeg") return void 0;
		return shrinkJpeg(buffer);
	} catch {
		return;
	}
}
/** 把大 JPEG 缩到 ICON_EDGE 见方再内联。 */
function shrinkJpeg(buffer) {
	try {
		const image = jpeg.decode(buffer, { useTArray: true });
		const edge = ICON_EDGE;
		const target = /* @__PURE__ */ new Uint8Array(4096);
		for (let y = 0; y < edge; y++) {
			const sourceY = Math.min(image.height - 1, Math.floor(y * image.height / edge));
			for (let x = 0; x < edge; x++) {
				const sourceX = Math.min(image.width - 1, Math.floor(x * image.width / edge));
				const from = (sourceY * image.width + sourceX) * 4;
				const to = (y * edge + x) * 4;
				target[to] = image.data[from];
				target[to + 1] = image.data[from + 1];
				target[to + 2] = image.data[from + 2];
				target[to + 3] = image.data[from + 3];
			}
		}
		const encoded = jpeg.encode({
			data: target,
			width: edge,
			height: edge
		}, 72);
		if (encoded.data.byteLength > ICON_LIMIT) return void 0;
		return `data:image/jpeg;base64,${Buffer.from(encoded.data).toString("base64")}`;
	} catch {
		return;
	}
}
/** 限并发地跑一批任务，保持结果顺序。 */
async function mapLimit(items, limit, run) {
	const results = new Array(items.length);
	let cursor = 0;
	const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
		for (;;) {
			const index = cursor++;
			if (index >= items.length) return;
			results[index] = await run(items[index], index);
		}
	});
	await Promise.all(workers);
	return results;
}
/**
* 刷新时保留旧图标。
*
* 图标和链接是两件事：链接可能天天加，图标则基本不变。
* 刷新只抓链接（60 条中间页已经够慢了），图标按 URL 从上一份目录里继承，
* 新链接第一次刷新时没有图标，等下次发布快照才补 —— 期间显示首字色块。
*/
function inheritIcons(next, previous) {
	if (previous === null) return next;
	const icons = /* @__PURE__ */ new Map();
	for (const link of previous.categories.flatMap((category) => category.links)) if (link.icon !== void 0) icons.set(link.url, link.icon);
	return {
		...next,
		categories: next.categories.map((category) => ({
			...category,
			links: category.links.map((link) => link.icon === void 0 && icons.has(link.url) ? {
				...link,
				icon: icons.get(link.url)
			} : link)
		}))
	};
}
/** 缓存文件位置。 */
function navCachePath() {
	return path.join(homedir(), ".dsh", "shzgczyjsxy-nav-links.json");
}
/** 读缓存；文件不存在或内容坏了都返回 null，调用方回退到内置快照。 */
async function readCachedCatalog() {
	try {
		const text = await readFile(navCachePath(), "utf8");
		const parsed = JSON.parse(text);
		return isCatalog(parsed) ? parsed : null;
	} catch {
		return null;
	}
}
/** 写缓存。写不进去只记日志，不影响这次请求的结果。 */
async function writeCachedCatalog(catalog) {
	const file = navCachePath();
	await mkdir(path.dirname(file), { recursive: true });
	await writeFile(file, JSON.stringify(catalog), "utf8");
}
/** 粗校验：只认结构对得上的缓存，避免改版后的残留文件把界面搞崩。 */
function isCatalog(value) {
	if (typeof value !== "object" || value === null) return false;
	const candidate = value;
	if (candidate.version !== 1 || typeof candidate.updatedAt !== "string" || !Array.isArray(candidate.categories)) return false;
	return candidate.categories.every((category) => typeof category === "object" && category !== null && typeof category.title === "string" && Array.isArray(category.links));
}
//#endregion
//#region src/npm-downloads.ts
/** 关于页使用的 npm 累计下载量；历史不完整时返回 undefined，不把局部统计当总量。 */
const cache = /* @__PURE__ */ new Map();
const pending = /* @__PURE__ */ new Map();
const QUERY_LIMIT = 4;
let activeQueries = 0;
const queryWaiters = [];
function acquireQuery() {
	if (activeQueries < QUERY_LIMIT) {
		activeQueries += 1;
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		queryWaiters.push(resolve);
	});
}
function releaseQuery() {
	const next = queryWaiters.shift();
	if (next !== void 0) next();
	else activeQueries -= 1;
}
function npmTotalDownloads(packageName) {
	const hit = cache.get(packageName);
	if (hit !== void 0 && hit.expires > Date.now()) return Promise.resolve(hit.value);
	const active = pending.get(packageName);
	if (active !== void 0) return active;
	const request = (async () => {
		await acquireQuery();
		try {
			return await query(packageName);
		} finally {
			releaseQuery();
		}
	})().then((value) => {
		cache.set(packageName, {
			value,
			expires: Date.now() + (value === void 0 ? 3e5 : 216e5)
		});
		return value;
	}).finally(() => {
		pending.delete(packageName);
	});
	pending.set(packageName, request);
	return request;
}
async function query(packageName) {
	try {
		const encoded = encodeURIComponent(packageName);
		const metadata = await fetch(`https://registry.npmjs.org/${encoded}`, { signal: AbortSignal.timeout(5e3) });
		if (!metadata.ok) return void 0;
		const created = (await metadata.json())?.time?.created;
		if (typeof created !== "string") return void 0;
		const createdAt = Date.parse(created);
		if (!Number.isFinite(createdAt) || createdAt < Date.parse("2015-01-10T00:00:00Z") || createdAt > Date.now()) return void 0;
		const day = 864e5;
		const start = Math.floor(createdAt / day) * day;
		const end = Math.floor(Date.now() / day) * day - day;
		if (start > end) return 0;
		const ranges = [];
		for (let from = start; from <= end; from += 365 * day) ranges.push({
			start: new Date(from).toISOString().slice(0, 10),
			end: new Date(Math.min(from + 364 * day, end)).toISOString().slice(0, 10)
		});
		const values = await Promise.all(ranges.map(async (range) => {
			const response = await fetch(`https://api.npmjs.org/downloads/point/${range.start}:${range.end}/${encoded}`, { signal: AbortSignal.timeout(5e3) });
			if (!response.ok) return void 0;
			const data = await response.json();
			if (data === null || typeof data !== "object") return void 0;
			const { package: name, downloads, start, end } = data;
			return name === packageName && start === range.start && end === range.end && typeof downloads === "number" && Number.isSafeInteger(downloads) && downloads >= 0 ? downloads : void 0;
		}));
		if (values.some((value) => value === void 0)) return void 0;
		const total = values.reduce((sum, value) => sum + value, 0);
		return Number.isSafeInteger(total) ? total : void 0;
	} catch {
		return;
	}
}
//#endregion
//#region src/dependencies.ts
const SUITE_PACKAGE = "@michengai/dsh-codex-suite";
const SUITE_MEMBER_PACKAGES = [
	"@michengai/dsh-archive-manager",
	"@michengai/dsh-codex-ui",
	"@michengai/dsh-skills-manager",
	"@michengai/dsh-agency-agents",
	"@michengai/dsh-im-connect",
	"@michengai/dsh-automation"
];
/**
* 关于页列出并提供快捷安装/更新的配套插件。
* 归档、定时任务、BTW、Simplify、PUA、代码审查不在此表内：按学院定制要求，
* 这几项不再提供快捷安装入口，也不能被「全部更新」顺带装回，因此直接从清单删除。
* 旧 Codex 套件的成员识别仍保留在 SUITE_MEMBER_PACKAGES 里，只用于迁移与卸载判定。
*/
const MANAGED_DEPENDENCIES = [
	{
		id: "ui",
		packageName: "shzgczyjsxy-tool"
	},
	{
		id: "experts",
		packageName: "@michengai/dsh-agency-agents"
	},
	{
		id: "skills",
		packageName: "@michengai/dsh-skills-manager"
	},
	{
		id: "im",
		packageName: "@michengai/dsh-im-connect"
	},
	{
		id: "workbuddy",
		packageName: "dsh-workbuddy-connect"
	},
	{
		id: "pet",
		packageName: "@michengai/dsh-codex-pet"
	},
	{
		id: "market",
		packageName: "dshmarket"
	}
];
function managedDependency(id) {
	return MANAGED_DEPENDENCIES.find((dependency) => dependency.id === id);
}
//#endregion
//#region src/dependency-manager.ts
const PROFILE_PENDING_UPDATES_FILE = ".dsh-pending-updates.json";
const APPLY_PLUGIN_UPDATES_IPC = "apply-plugin-updates";
const PLUGIN_INSTALL_TIMEOUT_MS = 6e5;
const PLUGIN_MOUNT_TIMEOUT_MS = 15e3;
function optionalService(ctx, name) {
	if (ctx === void 0) return void 0;
	return typeof ctx.get === "function" ? ctx.get(name) : ctx[name];
}
function validProfileName(value) {
	return typeof value === "string" && value !== "" && value !== "." && value !== ".." && value !== "node_modules" && !value.includes("/") && !value.includes("\\") && !/[\0-\x1f\x7f]/.test(value);
}
function profileNameFromArgv(argv) {
	for (let index = 2; index < argv.length; index += 1) {
		const argument = argv[index];
		if (argument === "--profile") return argv[index + 1];
		if (argument?.startsWith("--profile=")) return argument.slice(10);
	}
	return argv[2] === "web" ? "web" : void 0;
}
/**
* Desktop 通过可选 Host service 暴露当前 profile；普通 Web/CLI 继续使用
* DSH_PROFILE_DIR、命令行 profile 与默认 web profile。
*/
function resolveDependencyRuntime(ctx, options = {}) {
	const env = options.env ?? process.env;
	const argv = options.argv ?? process.argv;
	const cwd = options.cwd ?? process.cwd();
	const home = options.homeDir ?? homedir();
	const profiles = optionalService(ctx, "desktopProfiles");
	const desktopPnpm = optionalService(ctx, "desktopPnpm");
	if (profiles === void 0 && desktopPnpm !== void 0) throw new Error("DSH Desktop Profile 服务尚未就绪，请重启 Desktop 后重试。");
	if (profiles !== void 0) {
		const current = profiles.current;
		if (!validProfileName(current?.name) || typeof current.dir !== "string" || !isAbsolute(current.dir)) throw new Error("DSH Desktop 当前 Profile 信息无效，请重启 Desktop 后重试。");
		if (typeof desktopPnpm?.runPlugin !== "function") throw new Error("DSH Desktop 包管理服务尚未就绪，请重启 Desktop 后重试。");
		const profileDir = resolve(current.dir);
		const runtimeRoots = typeof env.DSH_RUNTIME_DIR === "string" && isAbsolute(env.DSH_RUNTIME_DIR) ? [resolve(env.DSH_RUNTIME_DIR)] : [];
		return {
			environmentKind: "desktop",
			profileName: current.name,
			profileDir,
			runtimeRoots,
			desktopPnpm
		};
	}
	const launched = optionalService(ctx, "profileContext");
	const launchedDir = typeof launched?.dir === "string" && isAbsolute(launched.dir) ? resolve(launched.dir) : void 0;
	const launchedName = validProfileName(launched?.name) ? launched.name : void 0;
	const hostProfileDir = isOfficialDesktopHostEntry(argv[1]) && existsSync(resolve(cwd, "package.json")) ? resolve(cwd) : void 0;
	const profileDir = launchedDir ?? hostProfileDir ?? resolve(env.DSH_PROFILE_DIR ?? resolve(home, ".dsh", "profiles", "web"));
	const selected = profileNameFromArgv(argv);
	const profileName = launchedName ?? (validProfileName(selected) ? selected : validProfileName(basename(profileDir)) ? basename(profileDir) : "web");
	const cliEntry = resolveCliFromInstallAnchor(launched?.installAnchor) ?? resolveCliBesideDesktopHost(argv[1]);
	const cliRuntimeRoot = argv[1] === void 0 ? void 0 : resolveDshRuntimeRoot(argv[1], cwd);
	const anchorRoot = cliEntry === void 0 ? void 0 : resolveDshRuntimeRoot(cliEntry);
	const runtimeRoots = [
		env.DSH_RUNTIME_DIR,
		anchorRoot,
		cliRuntimeRoot
	].filter((root) => root !== void 0 && root !== "");
	const pluginEnv = stringEnvironment(launched?.packageManager?.env);
	const packageManager = profilePackageManager(launched?.packageManager) ?? desktopPackageManagerFromArgv(argv);
	return {
		environmentKind: "cli",
		profileName,
		profileDir,
		runtimeRoots,
		...cliEntry === void 0 ? {} : { cliEntry },
		...pluginEnv === void 0 ? {} : { pluginEnv },
		...packageManager === void 0 ? {} : { packageManager }
	};
}
function profilePackageManager(value) {
	if (typeof value?.command !== "string" || value.command === "") return void 0;
	if (!Array.isArray(value.args) || !value.args.every((item) => typeof item === "string")) return void 0;
	const env = stringEnvironment(value.env);
	return {
		command: value.command,
		args: value.args,
		...env === void 0 ? {} : { env }
	};
}
/** 官方 Desktop Host 把 pnpm 入口放在 argv[5]，bin 放在 argv[6]，不提供 desktopPnpm。 */
function desktopPackageManagerFromArgv(argv, command = process.execPath) {
	if (!isOfficialDesktopHostEntry(argv[1])) return void 0;
	const pnpm = argv[5];
	if (typeof pnpm !== "string" || !isAbsolute(pnpm) || !existsSync(pnpm)) return void 0;
	const bin = argv[6];
	const path = typeof bin === "string" && bin !== "" ? `${bin}${delimiter}${process.env.PATH ?? ""}` : process.env.PATH;
	return {
		command,
		args: ["--expose-internals", pnpm],
		env: {
			ELECTRON_RUN_AS_NODE: "1",
			...typeof path === "string" && path !== "" ? { PATH: path } : {}
		}
	};
}
function stringEnvironment(value) {
	if (value === null || typeof value !== "object") return void 0;
	const env = {};
	for (const [key, item] of Object.entries(value)) if (typeof item === "string") env[key] = item;
	return Object.keys(env).length === 0 ? void 0 : env;
}
/** 从公开 profileContext.installAnchor 读出 dsh bin，不把 Desktop Host 入口当成 CLI。 */
function resolveCliFromInstallAnchor(anchor) {
	if (typeof anchor !== "string" || anchor === "" || !isAbsolute(anchor)) return void 0;
	try {
		const bin = JSON.parse(readFileSync(anchor, "utf8")).bin;
		const relative = typeof bin === "string" ? bin : bin !== null && typeof bin === "object" && typeof bin.dsh === "string" ? bin.dsh : void 0;
		if (relative === void 0 || relative === "") return void 0;
		const entry = resolve(dirname(anchor), relative);
		return existsSync(entry) ? entry : void 0;
	} catch {
		return;
	}
}
/** 官方 Desktop Host 是 Electron 的 IPC 子进程；父进程只接受带 type 的事件。 */
function isOfficialDesktopHostEntry(entry = process.argv[1]) {
	if (entry === void 0 || entry === "") return false;
	return entry.replaceAll("\\", "/").includes("/dsh-desktop-host/");
}
/** 从公开包布局定位同一次安装里的 dsh CLI，不读取 launcher 私有 service。 */
function resolveCliBesideDesktopHost(entry = process.argv[1]) {
	if (!isOfficialDesktopHostEntry(entry)) return void 0;
	const index = entry.replaceAll("\\", "/").toLowerCase().lastIndexOf("/node_modules/@deepseek-ai/dsh-desktop-host/");
	if (index < 0) return void 0;
	return resolveCliFromInstallAnchor(resolve(entry.slice(0, index), "node_modules", "@deepseek-ai", "dsh", "package.json"));
}
function profileDirectory(runtime) {
	return runtime.profileDir;
}
async function readProfileManifest(runtime) {
	try {
		return JSON.parse(await readFile(resolve(profileDirectory(runtime), "package.json"), "utf8"));
	} catch (error) {
		if (error.code === "ENOENT") return {};
		throw error;
	}
}
async function declaredPluginNames(runtime) {
	const manifest = await readProfileManifest(runtime);
	return [.../* @__PURE__ */ new Set([...Object.keys({
		...manifest.devDependencies,
		...manifest.dependencies
	}), ...manifest.dsh?.profile?.bundles ?? []])];
}
/** 真正挂进 Profile 的插件名单；残留 node_modules 或仅写在 dependencies 里都不算。 */
async function profileBundleNames(runtime) {
	return (await readProfileManifest(runtime)).dsh?.profile?.bundles ?? [];
}
/** 安装缺失插件前移除卸载遗留的目录或 Junction；已挂载插件绝不触碰。 */
async function removeUnmountedPackagePath(packageName, runtime) {
	if (!MANAGED_DEPENDENCIES.some((dependency) => dependency.packageName === packageName)) throw new Error("不支持清理该依赖。");
	if (isManagedPackageDeclared(packageName, await profileBundleNames(runtime))) return;
	const packagePath = resolve(profileDirectory(runtime), "node_modules", ...packageName.split("/"));
	await rm(packagePath, {
		recursive: true,
		force: true,
		maxRetries: 2,
		retryDelay: 50
	});
}
/** 单独更新子插件时先卸套件，避免两套 patch 冲突。 */
function pluginsToRemoveBeforeInstall(declared, installing) {
	if (SUITE_MEMBER_PACKAGES.includes(installing) && declared.includes("@michengai/dsh-codex-suite")) return [SUITE_PACKAGE];
	if (installing === "@michengai/dsh-codex-suite") return SUITE_MEMBER_PACKAGES.filter((name) => declared.includes(name));
	return [];
}
/** 点击哪个包就更新哪个包，不再把子插件重定向到套件。 */
function resolveDshPluginTarget(installing, _declared = []) {
	return installing;
}
function isOfficialRuntimePackage(packageName) {
	return packageName === "@deepseek-ai/dsh" || packageName.startsWith("@deepseek-ai/dsh-");
}
/** 从全局 npm 安装的 dsh CLI 入口反推出包含 node_modules 的运行时目录；源码启动不匹配该目录结构。 */
function resolveDshRuntimeRoot(entry = process.argv[1], cwd = process.cwd()) {
	if (entry === void 0 || entry === "") return void 0;
	const cliEntry = resolveDshCliEntry(entry, cwd);
	const marker = [
		"node_modules",
		"@deepseek-ai",
		"dsh"
	].join(sep);
	const index = cliEntry.toLowerCase().lastIndexOf(marker.toLowerCase());
	if (index === -1) return void 0;
	const end = index + marker.length;
	if (end !== cliEntry.length && cliEntry[end] !== sep) return void 0;
	const root = cliEntry.slice(0, index);
	return root.endsWith(sep) ? root.slice(0, -1) : root;
}
function packageLookupRoots(packageName, runtime) {
	if (!isOfficialRuntimePackage(packageName)) return [profileDirectory(runtime)];
	return [.../* @__PURE__ */ new Set([...runtime.runtimeRoots, profileDirectory(runtime)])];
}
async function installedPackageVersion(packageName, runtime) {
	for (const root of packageLookupRoots(packageName, runtime)) try {
		const manifest = JSON.parse(await readFile(resolve(root, "node_modules", ...packageName.split("/"), "package.json"), "utf8"));
		if (typeof manifest.version === "string" && manifest.version !== "") return manifest.version;
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
}
/** 磁盘有包且仍在 profile 声明里，才算已安装。卸载后残留的 node_modules 不算。 */
function isManagedPackageInstalled(input) {
	return input.declared && input.installedVersion !== void 0 && input.installedVersion !== "";
}
/** 旧 Suite 对其六个成员拥有声明权；迁移成直接依赖前也应显示真实安装版本。 */
function isManagedPackageDeclared(packageName, declared) {
	return declared.includes(packageName) || declared.includes("@michengai/dsh-codex-suite") && SUITE_MEMBER_PACKAGES.includes(packageName);
}
/** 更新旧 Suite 中任一成员时，必须一次提升全部成员，避免移除 Suite 后只剩一个插件。 */
function directPackagesForInstall(requested, declared) {
	const migrateSuite = declared.includes("@michengai/dsh-codex-suite") && requested.some((packageName) => SUITE_MEMBER_PACKAGES.includes(packageName));
	return [...new Set(migrateSuite ? [...SUITE_MEMBER_PACKAGES, ...requested] : requested)];
}
/** npm latest 查询缓存有效期：避免每次打开“关于”页都打 7 个 registry 请求。 */
const LATEST_CACHE_TTL_MS = 3e5;
const latestCache = /* @__PURE__ */ new Map();
function cacheKey$1(packageName, tag) {
	return packageName + "@" + tag;
}
async function npmTaggedVersion(packageName, tag) {
	const key = cacheKey$1(packageName, tag);
	const hit = latestCache.get(key);
	if (hit !== void 0 && Date.now() - hit.at < LATEST_CACHE_TTL_MS) return hit.version;
	try {
		const response = await fetch(`https://registry.npmjs.org/${encodeURIComponent(packageName)}/${tag}`, { signal: AbortSignal.timeout(5e3) });
		if (!response.ok) return void 0;
		const manifest = await response.json();
		if (typeof manifest.version !== "string") return void 0;
		latestCache.set(key, {
			version: manifest.version,
			at: Date.now()
		});
		return manifest.version;
	} catch {
		return;
	}
}
async function npmLatestVersion(packageName) {
	if (isOfficialRuntimePackage(packageName)) return await npmTaggedVersion(packageName, "next") ?? await npmTaggedVersion(packageName, "latest");
	return npmTaggedVersion(packageName, "latest");
}
/**
* pnpm 11 会在首次解析带 install script 的传递依赖时中止并写入占位值。
* 这些依赖的运行时不需要 postinstall，因此在调用 DSH plugin add 之前显式
* 记录拒绝执行，保证“关于”页单独安装和 Suite Installer 行为一致。
*/
function applyRequiredBuildPolicies(source) {
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const start = lines.findIndex((line) => line === "allowBuilds:");
	if (start === -1) return `${source}${source === "" || source.endsWith("\n") ? "" : eol}allowBuilds:${eol}  protobufjs: false${eol}  koffi: false${eol}`;
	let end = start + 1;
	while (end < lines.length && (lines[end] === "" || /^\s/.test(lines[end]))) end += 1;
	const body = lines.slice(start + 1, end).filter((line) => !/^\s{2}(?:protobufjs|koffi):/.test(line));
	lines.splice(start + 1, end - start - 1, "  protobufjs: false", "  koffi: false", ...body);
	return lines.join(eol);
}
async function ensureRequiredBuildPolicies(runtime) {
	const path = resolve(profileDirectory(runtime), "pnpm-workspace.yaml");
	let source;
	try {
		source = await readFile(path, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		source = "";
	}
	const next = applyRequiredBuildPolicies(source);
	if (next !== source) await writeFile(path, next, "utf8");
}
/**
* 把「包名@版本」追加进 pnpm 的发布时间保护豁免清单（minimumReleaseAgeExclude）。
*
* 为什么需要：关于页安装时用 `--config.minimumReleaseAge=0` 绕过 24 小时冷静期，
* 但只对那一次生效。锁文件里留下了新版本、豁免清单却没有对应条目之后，
* 任何正常执行的 pnpm 操作（包括宿主插件管理页的卸载）都会做全量体检而整体失败。
* 这里在安装前同步写入豁免，和宿主自己的行为保持一致。
*
* 只做最小侵入的行级编辑：保留文件其余内容与换行风格，跳过已存在的条目。
*/
function applyReleaseAgeExemptions(source, entries) {
	const unique = [...new Set(entries.map((entry) => entry.trim()).filter((entry) => entry !== ""))];
	if (unique.length === 0) return source;
	const eol = source.includes("\r\n") ? "\r\n" : "\n";
	const lines = source.split(/\r?\n/);
	const items = (list) => list.map((entry) => `  - '${entry}'`);
	const header = lines.indexOf("minimumReleaseAgeExclude:");
	if (header === -1) {
		const body = source.replace(/[\r\n]+$/, "");
		return `${body === "" ? "" : `${body}${eol}`}minimumReleaseAgeExclude:${eol}${items(unique).join(eol)}${eol}`;
	}
	let lastItem = header;
	for (let index = header + 1; index < lines.length; index += 1) {
		const line = lines[index] ?? "";
		if (line.trim() === "" || !/^\s/.test(line)) break;
		lastItem = index;
	}
	const existing = /* @__PURE__ */ new Set();
	for (let index = header + 1; index <= lastItem; index += 1) {
		const value = /^\s*-\s*(.*)$/.exec(lines[index] ?? "")?.[1];
		if (value !== void 0) existing.add(value.replace(/^['"]|['"]$/g, "").trim());
	}
	const additions = unique.filter((entry) => !existing.has(entry));
	if (additions.length === 0) return source;
	lines.splice(lastItem + 1, 0, ...items(additions));
	return lines.join(eol);
}
/** 安装前把即将写入的第三方包登记为豁免，避免留下违反策略的锁文件。 */
async function ensureReleaseAgeExemptions(runtime, entries) {
	const path = resolve(profileDirectory(runtime), "pnpm-workspace.yaml");
	let source;
	try {
		source = await readFile(path, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		source = "";
	}
	const next = applyReleaseAgeExemptions(source, entries);
	if (next !== source) await writeFile(path, next, "utf8");
}
function parseSemver(version) {
	const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version);
	if (match === null) return void 0;
	return {
		core: [
			Number(match[1]),
			Number(match[2]),
			Number(match[3])
		],
		prerelease: match[4] === void 0 ? [] : match[4].split(".")
	};
}
function comparePrerelease(left, right) {
	if (left.length === 0 || right.length === 0) return left.length === right.length ? 0 : left.length === 0 ? 1 : -1;
	const length = Math.max(left.length, right.length);
	for (let index = 0; index < length; index += 1) {
		const a = left[index];
		const b = right[index];
		if (a === void 0 || b === void 0) return a === b ? 0 : a === void 0 ? -1 : 1;
		if (a === b) continue;
		const aNumeric = /^\d+$/.test(a);
		const bNumeric = /^\d+$/.test(b);
		if (aNumeric && bNumeric) return Number(a) > Number(b) ? 1 : -1;
		if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
		return a > b ? 1 : -1;
	}
	return 0;
}
function newerVersion(installed, latest) {
	const current = parseSemver(installed);
	const candidate = parseSemver(latest);
	if (current === void 0 || candidate === void 0) return false;
	for (let index = 0; index < current.core.length; index += 1) if (candidate.core[index] !== current.core[index]) return candidate.core[index] > current.core[index];
	return comparePrerelease(candidate.prerelease, current.prerelease) > 0;
}
const OFFICIAL_TURN_NAVIGATOR_MIN_VERSION = "0.1.2-alpha.2";
/** 官方轮次导航从 DSH alpha.2 起成为运行时能力；版本判断不依赖其私有 DOM。 */
function supportsOfficialTurnNavigator(version) {
	return version === OFFICIAL_TURN_NAVIGATOR_MIN_VERSION || newerVersion(OFFICIAL_TURN_NAVIGATOR_MIN_VERSION, version);
}
/** 只读取本地运行时清单，不访问 npm registry。 */
async function runtimeSupportsOfficialTurnNavigator(runtime = resolveDependencyRuntime()) {
	const version = await installedPackageVersion("@deepseek-ai/dsh", runtime);
	return version !== void 0 && supportsOfficialTurnNavigator(version);
}
/** 返回当前 profile 中固定管理插件的实际安装版本与 npm latest 状态。 */
async function dependencyStatuses(runtime = resolveDependencyRuntime()) {
	const bundleNames = await profileBundleNames(runtime);
	return Promise.all(MANAGED_DEPENDENCIES.map(async (entry) => {
		const [status, totalDownloads] = await Promise.all([readStatus(entry), npmTotalDownloads(entry.packageName)]);
		return {
			...status,
			totalDownloads
		};
	}));
	async function readStatus(dependency) {
		const version = await installedPackageVersion(dependency.packageName, runtime);
		if (version === void 0 && runtime.environmentKind === "desktop" && isOfficialRuntimePackage(dependency.packageName)) return {
			...dependency,
			installed: true,
			updateAvailable: false
		};
		const declared = isOfficialRuntimePackage(dependency.packageName) || isManagedPackageDeclared(dependency.packageName, bundleNames);
		if (version === void 0 || !isManagedPackageInstalled({
			installedVersion: version,
			declared
		})) return {
			...dependency,
			installed: false,
			updateAvailable: false
		};
		const latestVersion = await npmLatestVersion(dependency.packageName);
		return {
			...dependency,
			installed: true,
			version,
			latestVersion,
			updateAvailable: latestVersion !== void 0 && newerVersion(version, latestVersion)
		};
	}
}
/**
* 把当前进程的 CLI 入口收成绝对路径。源码启动时 argv[1] 常是相对路径，
* 若再把 cwd 切到 dirname(entry)，子进程会去错误目录找 bin.ts。
*/
function resolveDshCliEntry(entry = process.argv[1], cwd = process.cwd()) {
	if (entry === void 0 || entry === "") throw new Error("无法定位 DSH CLI。请从 DSH 命令启动 Web 服务后重试。");
	if (entry.startsWith("file:")) return fileURLToPath(entry);
	return resolve(cwd, entry);
}
function requestDesktopHotUpdate(send = process.send) {
	if (typeof send !== "function") return false;
	try {
		if (send === process.send) {
			if (process.connected !== true) return false;
			process.send?.(APPLY_PLUGIN_UPDATES_IPC);
		} else send(APPLY_PLUGIN_UPDATES_IPC);
		return true;
	} catch {
		return false;
	}
}
/** Desktop 的包管理服务会自行安排重载；只有父进程能识别该消息的独立 Web 子进程才通知。 */
function canRequestParentReload(runtime, send = process.send, entry = process.argv[1]) {
	return runtime.environmentKind === "cli" && !isOfficialDesktopHostEntry(entry) && typeof send === "function" && (send !== process.send || process.connected === true);
}
/** 响应已经发出后再通知父进程；通知失败不能变成未捕获异常。 */
function scheduleParentPluginReload(delayMs = 150) {
	setTimeout(() => {
		try {
			requestDesktopHotUpdate();
		} catch {}
	}, delayMs).unref?.();
}
async function recordPendingUpdate(packageName, version, runtime) {
	const pendingPath = resolve(profileDirectory(runtime), PROFILE_PENDING_UPDATES_FILE);
	let packages = [];
	try {
		const parsed = JSON.parse(await readFile(pendingPath, "utf8"));
		if (Array.isArray(parsed.packages)) packages = parsed.packages.flatMap((item) => {
			if (item === null || typeof item !== "object") return [];
			const record = item;
			if (typeof record.packageName !== "string" || typeof record.version !== "string") return [];
			return [{
				packageName: record.packageName,
				version: record.version
			}];
		});
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	packages = packages.filter((item) => item.packageName !== packageName);
	packages.push({
		packageName,
		version
	});
	await writeFile(pendingPath, `${JSON.stringify({ packages }, void 0, 2)}\n`, "utf8");
}
async function removePendingUpdate(packageName, runtime) {
	const pendingPath = resolve(profileDirectory(runtime), PROFILE_PENDING_UPDATES_FILE);
	try {
		const parsed = JSON.parse(await readFile(pendingPath, "utf8"));
		if (!Array.isArray(parsed.packages)) return;
		const packages = parsed.packages.filter((item) => item === null || typeof item !== "object" || item.packageName !== packageName);
		if (packages.length === parsed.packages.length) return;
		if (packages.length === 0) {
			await unlink(pendingPath);
			return;
		}
		await writeFile(pendingPath, `${JSON.stringify({ packages }, void 0, 2)}\n`, "utf8");
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
}
/** pnpm add 不会写 bundles。官方 Desktop 直接调宿主 pnpm 时，要自己把插件挂进 profile。 */
async function declareProfileBundle(packageName, runtime) {
	if (isOfficialRuntimePackage(packageName)) return;
	const manifestPath = resolve(profileDirectory(runtime), "package.json");
	let manifest;
	try {
		manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		manifest = {};
	}
	const bundles = manifest.dsh?.profile?.bundles ?? [];
	if (bundles.includes(packageName)) return;
	manifest.dsh = {
		...manifest.dsh,
		profile: {
			...manifest.dsh?.profile,
			bundles: [...bundles, packageName]
		}
	};
	await writeFile(manifestPath, `${JSON.stringify(manifest, void 0, 2)}\n`, "utf8");
}
async function recordDeclaredVersion(packageName, version, runtime) {
	const manifestPath = resolve(profileDirectory(runtime), "package.json");
	let manifest;
	try {
		manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
		manifest = {};
	}
	manifest.dependencies = {
		...manifest.dependencies,
		[packageName]: version
	};
	await writeFile(manifestPath, `${JSON.stringify(manifest, void 0, 2)}\n`, "utf8");
}
const progressState = {
	active: false,
	target: "",
	seconds: 0,
	lastLine: "",
	phase: null,
	done: 0,
	total: null,
	percent: null,
	currentPackage: null,
	leftover: "",
	startedAt: 0
};
function beginInstallProgress(target) {
	progressState.active = true;
	progressState.target = target;
	progressState.startedAt = Date.now();
	progressState.seconds = 0;
	progressState.lastLine = "";
	progressState.phase = null;
	progressState.done = 0;
	progressState.total = null;
	progressState.percent = null;
	progressState.currentPackage = null;
	progressState.leftover = "";
}
function endInstallProgress() {
	if (progressState.leftover !== "") applyProgressLine(progressState.leftover.trim());
	progressState.active = false;
	progressState.leftover = "";
}
function installProgressSnapshot() {
	return {
		active: progressState.active,
		target: progressState.target,
		seconds: progressState.active && progressState.startedAt > 0 ? Math.max(0, Math.round((Date.now() - progressState.startedAt) / 1e3)) : 0,
		lastLine: progressState.lastLine,
		phase: progressState.phase,
		done: progressState.done,
		total: progressState.total,
		percent: progressState.percent,
		currentPackage: progressState.currentPackage
	};
}
function applyProgressLine(line) {
	if (line === "") return;
	const human = /Progress:\s*resolved\s+(\d+),\s*reused\s+(\d+),\s*downloaded\s+(\d+),\s*added\s+(\d+)/.exec(line);
	if (human !== null) {
		const resolved = Number(human[1]);
		const added = Number(human[4]);
		progressState.lastLine = line.slice(0, 200);
		progressState.total = resolved;
		progressState.done = added;
		progressState.percent = resolved > 0 ? Math.max(1, Math.min(/done/i.test(line) ? 100 : 99, Math.round(added / resolved * 100))) : null;
		if (added > 0) progressState.phase = "linking";
		else if (Number(human[3]) > 0) progressState.phase = "downloading";
		else progressState.phase = "resolving";
		return;
	}
	if (/^Done in /i.test(line)) {
		progressState.lastLine = line.slice(0, 200);
		if (progressState.percent !== null) progressState.percent = 100;
		progressState.phase = "linking";
		return;
	}
	if (line.startsWith("{")) {
		try {
			const event = JSON.parse(line);
			if (typeof event.name !== "string" || !event.name.startsWith("pnpm:")) return;
			if (event.name === "pnpm:stage" && typeof event.stage === "string") {
				if (event.stage.includes("resolution")) progressState.phase = "resolving";
				else if (event.stage.includes("import")) progressState.phase = "linking";
				else if (event.stage.includes("build")) progressState.phase = "building";
			}
			if (event.name === "pnpm:progress" && typeof event.packageId === "string" && event.packageId !== "") {
				progressState.currentPackage = event.packageId.split(">")[0] ?? event.packageId;
				if (event.status === "fetched") progressState.phase = "downloading";
			}
		} catch {
			return;
		}
		return;
	}
	progressState.lastLine = line.slice(0, 200);
}
/** 把 pnpm / dsh plugin 的输出收成关于页可轮询的进度。 */
function noteInstallOutput(chunk) {
	if (!progressState.active) return;
	const lines = `${progressState.leftover}${chunk}`.split(/\r?\n/);
	progressState.leftover = lines.pop() ?? "";
	for (const line of lines) applyProgressLine(line.trim());
}
function pluginUnchangedError() {
	return /* @__PURE__ */ new Error("安装命令已结束，但插件没有进入当前 Profile。请重试。");
}
async function waitUntilPluginMounted(packageName, version, runtime, timeoutMs = PLUGIN_MOUNT_TIMEOUT_MS) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() <= deadline) {
		const bundles = await profileBundleNames(runtime);
		const inBundles = isOfficialRuntimePackage(packageName) || isManagedPackageDeclared(packageName, bundles);
		const installed = await installedPackageVersion(packageName, runtime);
		if (inBundles && installed === version) return;
		await new Promise((resolve) => setTimeout(resolve, 80));
	}
	throw pluginUnchangedError();
}
function pluginCommandError(stderr, environmentKind = "desktop") {
	const detail = stderr.replace(/\s+/g, " ").trim();
	const isWeb = environmentKind === "cli";
	if (/EPERM|EBUSY|EACCES|unable to unlink|ERR_PNPM_LOCKED|Lock/i.test(detail)) return /* @__PURE__ */ new Error(isWeb ? "无法覆盖正在运行的插件文件。请停止当前 DSH Web 后，在终端更新插件，再重新启动 DSH Web。" : "无法覆盖正在运行的插件文件。请先完全退出桌面端，再重新打开后更新。");
	if (/UNEXPECTED_STORE|Unexpected store location/i.test(detail)) return /* @__PURE__ */ new Error(isWeb ? "插件目录与 pnpm 仓库不一致。请停止当前 DSH Web 后重试；仍失败时重新安装该 Profile 的依赖。" : "插件目录和 pnpm 仓库不一致。请完全退出桌面端后再更新。");
	if (/ERR_PNPM_IGNORED_BUILDS|Ignored build scripts/i.test(detail)) return /* @__PURE__ */ new Error("插件依赖的 pnpm 构建脚本策略尚未确认。请更新 Profile 的 allowBuilds 配置后重试。");
	if (/pnpm not found|未找到 pnpm/i.test(detail)) return /* @__PURE__ */ new Error("当前环境找不到 pnpm。请确认已安装 pnpm 后重启 DSH 再试。");
	return /* @__PURE__ */ new Error(isWeb ? "插件更新失败。请查看 DSH Web 终端输出后重试。" : "无法在应用运行时更新插件。请先完全退出桌面端，再重新打开后更新。");
}
/**
* 图形界面或桌面启动往往没有 shell PATH。把 pnpm 常见安装目录补进去，
* 让 `dsh plugin add` 能找到本机已有的 pnpm，而不是直接启动它。
*/
function pluginToolSearchDirs(platform = process.platform, env = process.env, home = homedir(), nodeDir = dirname(process.execPath)) {
	const dirs = [];
	const pnpmHome = (env.PNPM_HOME ?? "").trim();
	if (pnpmHome !== "") dirs.push(pnpmHome);
	if (platform === "win32") {
		const local = (env.LOCALAPPDATA ?? "").trim();
		const roaming = (env.APPDATA ?? "").trim();
		if (local !== "") dirs.push(join(local, "pnpm"));
		if (roaming !== "") dirs.push(join(roaming, "npm"));
	} else dirs.push("/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin"), join(home, ".local", "share", "pnpm"));
	if (nodeDir.trim() !== "") dirs.push(nodeDir);
	return [...new Set(dirs.filter((dir) => dir.trim() !== ""))];
}
function pluginSpawnEnv(env = process.env, platform = process.platform, home = homedir(), nodeDir = dirname(process.execPath)) {
	const separator = platform === "win32" ? ";" : ":";
	const parts = (env.PATH ?? env.Path ?? "").split(separator).filter((part) => part !== "");
	for (const dir of pluginToolSearchDirs(platform, env, home, nodeDir)) if (!parts.includes(dir)) parts.push(dir);
	return {
		...env,
		CI: "true",
		PATH: parts.join(separator)
	};
}
/** Desktop 桥接在 Web 下不会设置 DSH_PNPM_ENTRY；补上 Node 自带的 corepack pnpm。 */
function ensurePnpmEntry(env = process.env, nodeDir = dirname(process.execPath)) {
	const existing = (env.DSH_PNPM_ENTRY ?? "").trim();
	if (existing !== "") return existing;
	const candidate = join(nodeDir, "node_modules", "corepack", "dist", "pnpm.js");
	if (!existsSync(candidate)) return void 0;
	return candidate;
}
/** Desktop 桥接当前从 process.env 同步读取 pnpm 入口；调用结束后立即恢复，避免污染后续子进程。 */
function withPnpmEntry(callback, env = process.env, nodeDir = dirname(process.execPath)) {
	const entry = ensurePnpmEntry(env, nodeDir);
	if (entry === void 0) return callback();
	const hadEntry = Object.prototype.hasOwnProperty.call(env, "DSH_PNPM_ENTRY");
	const previous = env.DSH_PNPM_ENTRY;
	env.DSH_PNPM_ENTRY = entry;
	try {
		return callback();
	} finally {
		if (hadEntry) env.DSH_PNPM_ENTRY = previous;
		else delete env.DSH_PNPM_ENTRY;
	}
}
/**
* 复用启动当前服务的 DSH CLI：它会通过 pnpm 从 npm 安装或更新，并自动维护
* dsh.profile.bundles，避免浏览器端直接管理 profile 文件。
*/
function pluginExecArgv(args = process.execArgv) {
	return args.filter((arg) => !/^--(?:inspect|inspect-brk|debug|debug-brk)(?:=|$)/.test(arg));
}
const activePluginChildren = /* @__PURE__ */ new Set();
const activeDesktopPluginHandles = /* @__PURE__ */ new Set();
function terminatePluginChild(child) {
	if (child.exitCode !== null || child.killed) return;
	if (process.platform === "win32" && child.pid !== void 0) {
		const killer = spawn("taskkill", [
			"/pid",
			String(child.pid),
			"/T",
			"/F"
		], {
			windowsHide: true,
			stdio: "ignore"
		});
		killer.once("error", () => {
			child.kill("SIGTERM");
		});
		killer.unref();
		return;
	}
	child.kill("SIGTERM");
}
/** 插件停用时终止仍在运行的安装进程，避免热更新后遗留 pnpm。 */
function disposeDependencyInstaller() {
	for (const child of activePluginChildren) terminatePluginChild(child);
	for (const handle of activeDesktopPluginHandles) handle.cancel();
}
function monitorPluginChild(child, timeoutMs = PLUGIN_INSTALL_TIMEOUT_MS, environmentKind = "cli") {
	return new Promise((resolvePromise, reject) => {
		activePluginChildren.add(child);
		let output = "";
		let settled = false;
		const collect = (chunk) => {
			const text = String(chunk);
			output = `${output}${text}`.slice(-65536);
			noteInstallOutput(text);
		};
		const finish = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			activePluginChildren.delete(child);
			error === void 0 ? resolvePromise() : reject(error);
		};
		child.stdout?.on("data", collect);
		child.stderr?.on("data", collect);
		child.once("error", () => {
			finish(/* @__PURE__ */ new Error("无法启动 DSH 插件安装命令。请确认 Node.js 与 pnpm 可用后重试。"));
		});
		child.once("exit", (code) => {
			finish(code === 0 ? void 0 : pluginCommandError(output, environmentKind));
		});
		const timeout = setTimeout(() => {
			terminatePluginChild(child);
			finish(/* @__PURE__ */ new Error("插件安装超时，已终止安装进程。请检查网络后重试。"));
		}, timeoutMs);
		timeout.unref?.();
	});
}
function monitorDesktopPlugin(handle, timeoutMs = PLUGIN_INSTALL_TIMEOUT_MS) {
	return new Promise((resolvePromise, reject) => {
		activeDesktopPluginHandles.add(handle);
		let output = "";
		let settled = false;
		const collect = (chunk) => {
			const text = String(chunk);
			output = `${output}${text}`.slice(-65536);
			noteInstallOutput(text);
		};
		const finish = (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timeout);
			activeDesktopPluginHandles.delete(handle);
			error === void 0 ? resolvePromise() : reject(error);
		};
		handle.stdout?.on("data", collect);
		handle.stderr?.on("data", collect);
		handle.stdout?.once("error", () => {
			handle.cancel();
			finish(/* @__PURE__ */ new Error("无法读取 DSH Desktop 插件安装输出。"));
		});
		handle.stderr?.once("error", () => {
			handle.cancel();
			finish(/* @__PURE__ */ new Error("无法读取 DSH Desktop 插件安装输出。"));
		});
		handle.done.then((outcome) => {
			finish(outcome.exitCode === 0 && outcome.signal === null ? void 0 : pluginCommandError(output, "desktop"));
		}, () => {
			finish(pluginCommandError(output, "desktop"));
		});
		const timeout = setTimeout(() => {
			handle.cancel();
			finish(/* @__PURE__ */ new Error("插件安装超时，已终止安装进程。请检查网络后重试。"));
		}, timeoutMs);
		timeout.unref?.();
	});
}
function runDshPlugin(args, runtime = resolveDependencyRuntime(), timeoutMs = PLUGIN_INSTALL_TIMEOUT_MS) {
	const desktopPnpm = runtime.desktopPnpm;
	if (desktopPnpm !== void 0) return monitorDesktopPlugin(withPnpmEntry(() => desktopPnpm.runPlugin(args, runtime.profileDir)), timeoutMs);
	const packageManager = runtime.packageManager;
	if (packageManager !== void 0) return monitorPluginChild(spawn(packageManager.command, [...packageManager.args, ...args], {
		cwd: runtime.profileDir,
		env: {
			...pluginSpawnEnv(),
			...runtime.pluginEnv,
			...packageManager.env
		},
		windowsHide: true,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	}), timeoutMs, "desktop");
	const entry = runtime.cliEntry ?? resolveDshCliEntry();
	if (isOfficialDesktopHostEntry(entry)) throw new Error("无法定位 DSH CLI。请从 DSH 命令启动 Web 服务后重试。");
	return monitorPluginChild(spawn(process.execPath, [
		...pluginExecArgv(),
		entry,
		"plugin",
		"--profile",
		runtime.profileName,
		...args
	], {
		cwd: process.cwd(),
		env: {
			...pluginSpawnEnv(),
			...runtime.pluginEnv
		},
		windowsHide: true,
		stdio: [
			"ignore",
			"pipe",
			"pipe"
		]
	}), timeoutMs, runtime.environmentKind);
}
/** 并发安装互斥：pnpm 锁文件竞争会触发 EPERM/EBUSY，同一时间只允许一个安装进程。 */
let installing = false;
/** 仅允许安装固定依赖，避免把浏览器输入转成任意命令。 */
async function installDependency(id, requestHotUpdate = requestDesktopHotUpdate, runtime = resolveDependencyRuntime()) {
	if (installing) throw new Error("已有依赖安装正在进行，请等待完成后再试。");
	installing = true;
	try {
		return await installDependenciesLocked([id], requestHotUpdate, runtime);
	} finally {
		installing = false;
	}
}
/** 顶部批量操作同时安装缺失插件并更新落后版本。 */
function updatableDependencyIds(statuses) {
	return statuses.filter((status) => !status.installed || status.updateAvailable).map((status) => status.id);
}
/** 把所有待安装/更新版本一次写入清单，最后只请求一次桌面热更新。 */
async function updateAllDependencies(requestHotUpdate = requestDesktopHotUpdate, runtime = resolveDependencyRuntime()) {
	if (installing) throw new Error("已有依赖安装正在进行，请等待完成后再试。");
	installing = true;
	try {
		const current = await dependencyStatuses(runtime);
		const ids = updatableDependencyIds(current);
		if (ids.length === 0) return {
			dependencies: current,
			updatedCount: 0
		};
		return {
			dependencies: await installDependenciesLocked(ids, requestHotUpdate, runtime),
			updatedCount: ids.length
		};
	} finally {
		installing = false;
	}
}
async function installDependenciesLocked(ids, requestHotUpdate, runtime) {
	const dependencies = [...new Set(ids)].map((id) => {
		const dependency = managedDependency(id);
		if (dependency === void 0) throw new Error("不支持安装该依赖。");
		return dependency;
	});
	const declared = await declaredPluginNames(runtime);
	const requestedTargets = await Promise.all(dependencies.map(async (dependency) => {
		const latestVersion = await npmLatestVersion(dependency.packageName);
		if (latestVersion === void 0) throw new Error("无法获取 npm 最新版本，请检查网络或 npm registry 后重试。");
		const packageName = resolveDshPluginTarget(dependency.packageName, declared);
		const version = packageName === dependency.packageName ? latestVersion : await npmLatestVersion(packageName);
		if (version === void 0) throw new Error("无法获取 npm 最新版本，请检查网络或 npm registry 后重试。");
		return {
			packageName,
			version
		};
	}));
	const requestedVersions = new Map(requestedTargets.map((target) => [target.packageName, target.version]));
	const targetPackages = directPackagesForInstall(requestedTargets.map((target) => target.packageName), declared);
	const targets = await Promise.all(targetPackages.map(async (packageName) => {
		const requestedVersion = requestedVersions.get(packageName);
		if (requestedVersion !== void 0) return {
			packageName,
			version: requestedVersion
		};
		const version = await installedPackageVersion(packageName, runtime) ?? await npmLatestVersion(packageName);
		if (version === void 0) throw new Error("无法读取 Suite 成员版本，请检查 npm 安装后重试。");
		return {
			packageName,
			version
		};
	}));
	beginInstallProgress(targets.map((target) => `${target.packageName}@${target.version}`).join(", "));
	try {
		const remove = [...new Set(targets.flatMap((target) => pluginsToRemoveBeforeInstall(declared, target.packageName)))];
		await ensureRequiredBuildPolicies(runtime);
		await ensureReleaseAgeExemptions(runtime, targets.filter((target) => !isOfficialRuntimePackage(target.packageName)).map((target) => `${target.packageName}@${target.version}`));
		for (const target of targets) {
			if (!isOfficialRuntimePackage(target.packageName)) await removeUnmountedPackagePath(target.packageName, runtime);
			await recordPendingUpdate(target.packageName, target.version, runtime);
		}
		if (remove.length > 0) await runDshPlugin(["remove", ...remove], runtime);
		if (runtime.desktopPnpm === void 0 && requestHotUpdate()) {
			for (const target of targets) if (!isOfficialRuntimePackage(target.packageName)) await recordDeclaredVersion(target.packageName, target.version, runtime);
			return dependencyStatuses(runtime);
		}
		const officialTargets = targets.filter((target) => isOfficialRuntimePackage(target.packageName));
		const communityTargets = targets.filter((target) => !isOfficialRuntimePackage(target.packageName));
		const batches = [...officialTargets.map((target) => [target]), ...communityTargets.length === 0 ? [] : [communityTargets]];
		for (const batch of batches) {
			await runDshPlugin([
				"add",
				"--config.minimumReleaseAge=0",
				...batch.map((target) => `${target.packageName}@${target.version}`),
				"--registry=https://registry.npmjs.org/"
			], runtime);
			for (const target of batch) {
				if (runtime.packageManager !== void 0) await declareProfileBundle(target.packageName, runtime);
				await waitUntilPluginMounted(target.packageName, target.version, runtime);
				if (!isOfficialRuntimePackage(target.packageName)) await recordDeclaredVersion(target.packageName, target.version, runtime);
				await removePendingUpdate(target.packageName, runtime);
			}
		}
		return dependencyStatuses(runtime);
	} finally {
		endInstallProgress();
	}
}
//#endregion
//#region src/explorer-path-policy.ts
function normalizedWindowsPath(path) {
	if (!win32.isAbsolute(path)) return void 0;
	const normalized = win32.normalize(path.trim()).replace(/[\\/]+$/, "");
	const root = win32.parse(normalized).root;
	if (root.startsWith("\\\\") || normalized.toLocaleLowerCase("en-US") === root.replace(/[\\/]+$/, "").toLocaleLowerCase("en-US")) return;
	return normalized;
}
/**
* 仅允许打开注册表中已有的工作区根目录。
* 不接受子目录、盘符根或 UNC，避免同源页面把 Host 端点当成任意路径启动器。
*/
function authorizedExplorerWorkspacePath(path, workspaceRoots) {
	const target = normalizedWindowsPath(path);
	if (target === void 0) return void 0;
	const targetKey = target.toLocaleLowerCase("en-US");
	for (const root of workspaceRoots) {
		const normalizedRoot = normalizedWindowsPath(root);
		if (normalizedRoot !== void 0 && normalizedRoot.toLocaleLowerCase("en-US") === targetKey) return normalizedRoot;
	}
}
//#endregion
//#region src/host-services.ts
function requireService(ctx, key, method) {
	const service = ctx.get(key);
	if (service === null || typeof service !== "object" || typeof service[method] !== "function") throw new Error(`michengai-codex-ui 需要宿主服务 “${key}.${String(method)}”`);
	return service;
}
/** 在唯一的宿主边界校验服务能力；宿主 API 变更时立即失败，不会静默返回 503。 */
function hostServices(ctx) {
	const emit = ctx.emit;
	return {
		webServer: requireService(ctx, "webServer", "register"),
		agents: requireService(ctx, "agents", "get"),
		sessions: requireService(ctx, "sessions", "get"),
		sessionPersistence: requireService(ctx, "sessionPersistence", "list"),
		tools: requireService(ctx, "tools", "schemas"),
		workspaceRegistry: requireService(ctx, "workspaceRegistry", "list"),
		sessionProjectionCache: ctx.get("sessionProjectionCache"),
		emit: (event, ...args) => {
			emit.call(ctx, event, ...args);
		},
		logger: {
			warn: (message) => {
				ctx.logger.warn("%s", message);
			},
			info: (message) => {
				ctx.logger.info("%s", message);
			}
		}
	};
}
//#endregion
//#region src/native-explorer.ts
const WINDOWS_EXPLORER_TIMEOUT_MS = 8e3;
const WINDOWS_FOREGROUND_EXPLORER_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DcuWindowFocus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool attach);
  [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hWnd, int command);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
'@

$shell = New-Object -ComObject Shell.Application

function Find-ExplorerWindow([string]$path) {
  foreach ($item in @($shell.Windows())) {
    try {
      $candidate = [IO.Path]::GetFullPath([string]$item.Document.Folder.Self.Path).TrimEnd('\')
      if ($candidate -ieq $path) { return $item }
    } catch {}
  }
  return $null
}

function Open-ExplorerInForeground([string]$target) {
  $target = [IO.Path]::GetFullPath($target).TrimEnd('\')
  $window = Find-ExplorerWindow $target
  if ($null -eq $window) {
    $shell.Explore($target)
    for ($attempt = 0; $attempt -lt 120 -and $null -eq $window; $attempt += 1) {
      Start-Sleep -Milliseconds 25
      $window = Find-ExplorerWindow $target
    }
  }
  if ($null -eq $window) { throw 'Explorer window was not found.' }

  $handle = [IntPtr]([long]$window.HWND)
  $foreground = [DcuWindowFocus]::GetForegroundWindow()
  $foregroundProcessId = 0
  $foregroundThread = [DcuWindowFocus]::GetWindowThreadProcessId($foreground, [ref]$foregroundProcessId)
  $currentThread = [DcuWindowFocus]::GetCurrentThreadId()
  $attached = $foregroundThread -ne 0 -and [DcuWindowFocus]::AttachThreadInput($currentThread, $foregroundThread, $true)
  try {
    [void][DcuWindowFocus]::ShowWindowAsync($handle, 3)
    [void][DcuWindowFocus]::BringWindowToTop($handle)
    if (-not [DcuWindowFocus]::SetForegroundWindow($handle)) { throw 'Explorer could not be activated.' }
  } finally {
    if ($attached) { [void][DcuWindowFocus]::AttachThreadInput($currentThread, $foregroundThread, $false) }
  }
}

[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while (($line = [Console]::In.ReadLine()) -ne $null) {
  if ([string]::IsNullOrWhiteSpace($line)) { continue }
  $parts = $line.Split([char]9, 2)
  $requestId = $parts[0]
  try {
    if ($parts.Count -ne 2) { throw 'Invalid request.' }
    $target = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[1]))
    Open-ExplorerInForeground $target
    [Console]::Out.WriteLine(('OK' + [char]9 + $requestId))
  } catch {
    $message = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$_.Exception.Message))
    [Console]::Out.WriteLine(('ERR' + [char]9 + $requestId + [char]9 + $message))
  }
  [Console]::Out.Flush()
}
`;
/**
* 常驻的 Windows Explorer 前台激活助手。
* PowerShell 与窗口 API 只在 Host 启动时初始化一次，点击时仅发送一行路径请求。
*/
var ForegroundExplorer = class {
	run;
	platform;
	child;
	startupChild;
	starting;
	stdout = "";
	sequence = 0;
	pending = /* @__PURE__ */ new Map();
	disposed = false;
	constructor(run = spawn, platform = process.platform) {
		this.run = run;
		this.platform = platform;
	}
	/** 在用户点击前完成 PowerShell 与窗口 API 初始化。 */
	warmup() {
		if (this.platform !== "win32") return Promise.resolve();
		return this.ensureStarted().then(() => void 0);
	}
	async open(path) {
		if (this.platform !== "win32") throw new Error("foreground Explorer is only available on Windows");
		if (!isAbsolute(path)) throw new Error("Explorer path must be absolute");
		if (this.disposed) throw new Error("Explorer helper has been disposed");
		const child = await this.ensureStarted();
		const requestId = String(++this.sequence);
		const encodedPath = Buffer.from(path, "utf8").toString("base64");
		return await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				this.pending.delete(requestId);
				reject(/* @__PURE__ */ new Error("Explorer activation timed out"));
			}, WINDOWS_EXPLORER_TIMEOUT_MS);
			timeout.unref?.();
			this.pending.set(requestId, {
				resolve,
				reject,
				timeout
			});
			child.stdin.write(`${requestId}\t${encodedPath}\n`, (error) => {
				if (error === null || error === void 0) return;
				const request = this.pending.get(requestId);
				if (request === void 0) return;
				clearTimeout(request.timeout);
				this.pending.delete(requestId);
				request.reject(error);
			});
		});
	}
	dispose() {
		this.disposed = true;
		this.failAll(/* @__PURE__ */ new Error("Explorer helper has been disposed"));
		this.startupChild?.kill();
		this.child?.kill();
		this.startupChild = void 0;
		this.child = void 0;
		this.starting = void 0;
	}
	ensureStarted() {
		if (this.disposed) return Promise.reject(/* @__PURE__ */ new Error("Explorer helper has been disposed"));
		if (this.child !== void 0) return Promise.resolve(this.child);
		if (this.starting !== void 0) return this.starting;
		const encoded = Buffer.from(WINDOWS_FOREGROUND_EXPLORER_SCRIPT, "utf16le").toString("base64");
		this.starting = new Promise((resolve, reject) => {
			const child = this.run("powershell.exe", [
				"-NoLogo",
				"-NoProfile",
				"-NonInteractive",
				"-EncodedCommand",
				encoded
			], { windowsHide: true });
			this.startupChild = child;
			let settled = false;
			const finishStart = (error) => {
				if (settled) return;
				settled = true;
				clearTimeout(startupTimeout);
				if (error !== void 0) {
					this.starting = void 0;
					if (this.startupChild === child) this.startupChild = void 0;
					child.kill();
					reject(error);
					return;
				}
				if (this.disposed) {
					this.starting = void 0;
					if (this.startupChild === child) this.startupChild = void 0;
					child.kill();
					reject(/* @__PURE__ */ new Error("Explorer helper has been disposed"));
					return;
				}
				if (this.startupChild === child) this.startupChild = void 0;
				this.child = child;
				this.starting = void 0;
				resolve(child);
			};
			const startupTimeout = setTimeout(() => finishStart(/* @__PURE__ */ new Error("Explorer helper startup timed out")), WINDOWS_EXPLORER_TIMEOUT_MS);
			startupTimeout.unref?.();
			child.stdout.on("data", (chunk) => {
				this.stdout += String(chunk);
				let newline = this.stdout.indexOf("\n");
				while (newline >= 0) {
					const line = this.stdout.slice(0, newline).trimEnd();
					this.stdout = this.stdout.slice(newline + 1);
					if (line === "READY") finishStart();
					else this.handleResponse(line);
					newline = this.stdout.indexOf("\n");
				}
			});
			child.once("error", (error) => finishStart(error));
			child.once("exit", () => {
				if (!settled) finishStart(/* @__PURE__ */ new Error("Explorer helper exited during startup"));
				if (this.child === child) this.child = void 0;
				this.failAll(/* @__PURE__ */ new Error("Explorer helper exited"));
			});
		});
		return this.starting;
	}
	handleResponse(line) {
		const [status, requestId, encodedMessage] = line.split("	");
		const request = requestId === void 0 ? void 0 : this.pending.get(requestId);
		if (request === void 0) return;
		clearTimeout(request.timeout);
		this.pending.delete(requestId);
		if (status === "OK") {
			request.resolve();
			return;
		}
		const message = encodedMessage === void 0 ? "Explorer activation failed" : Buffer.from(encodedMessage, "base64").toString("utf8");
		request.reject(new Error(message));
	}
	failAll(error) {
		for (const request of this.pending.values()) {
			clearTimeout(request.timeout);
			request.reject(error);
		}
		this.pending.clear();
	}
};
//#endregion
//#region src/session-migration.ts
var SessionMoveError = class extends Error {
	code;
	constructor(code, message, options) {
		super(message, options);
		this.code = code;
		this.name = "SessionMoveError";
	}
};
const movingSessions = /* @__PURE__ */ new Set();
const ZSTD_MAGIC = 4247762216;
/** 旧宿主 list() 直接给会话头；0.1.6 起返回 { header, revision }。 */
function persistedSessionHeader(item) {
	if (item === null || typeof item !== "object") return void 0;
	const record = item;
	if (typeof record.id === "string" && record.id.length > 0) return record;
	const nested = record.header;
	if (nested !== null && typeof nested === "object") {
		const header = nested;
		if (typeof header.id === "string" && header.id.length > 0) return header;
	}
}
async function listPersistedHeader(persistence, sessionId) {
	for (const item of await persistence.list()) {
		const header = persistedSessionHeader(item);
		if (header?.id === sessionId) return header;
	}
}
function isMissingArtifact(error) {
	if (error.code === "ENOENT") return true;
	return error.name === "SessionPersistenceNotFoundError";
}
function missingArtifactError(error) {
	return new SessionMoveError("session-move/session-not-found", "读取会话持久化记录失败。", error === void 0 ? void 0 : { cause: error });
}
async function loadStoredSession(persistence, sessionId) {
	try {
		if (typeof persistence.loadStored === "function") return persistence.loadStored(sessionId);
		if (typeof persistence.open !== "function") return void 0;
		const handle = await persistence.open(sessionId, "read");
		try {
			const { events } = await handle.read();
			return {
				meta: handle.header,
				events,
				inheritedEventCount: handle.inheritedEventCount
			};
		} finally {
			await handle.close();
		}
	} catch (error) {
		if (isMissingArtifact(error)) throw missingArtifactError(error);
		throw error;
	}
}
function locateArtifact(persistence, meta) {
	if (typeof persistence.locate !== "function") return void 0;
	return persistence.locate(meta);
}
async function resolveArtifactPath(persistence, sessionId, meta) {
	const located = locateArtifact(persistence, meta);
	if (located?.path !== void 0 && located.path !== "") return located.path;
	if (typeof persistence.resolveCurrentLog === "function") return persistence.resolveCurrentLog(sessionId);
}
function firstZstdFrameEnd(buffer) {
	if (buffer.length < 4 || buffer.readUInt32LE(0) !== ZSTD_MAGIC) return void 0;
	let offset = 4;
	if (offset >= buffer.length) return void 0;
	const descriptor = buffer.readUInt8(offset);
	offset += 1;
	if ((descriptor & 24) !== 0) return void 0;
	const contentSizeFlag = descriptor >>> 6;
	const singleSegment = (descriptor & 32) !== 0;
	const checksum = (descriptor & 4) !== 0;
	const dictionaryFlag = descriptor & 3;
	const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
	const contentSizeBytes = contentSizeFlag === 0 ? singleSegment ? 1 : 0 : 1 << contentSizeFlag;
	offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
	for (;;) {
		if (buffer.length - offset < 3) return void 0;
		const blockHeader = buffer.readUIntLE(offset, 3);
		offset += 3;
		const lastBlock = (blockHeader & 1) !== 0;
		const blockType = blockHeader >>> 1 & 3;
		const blockSize = blockHeader >>> 3;
		if (blockType === 3) return void 0;
		const payloadBytes = blockType === 1 ? 1 : blockSize;
		if (buffer.length - offset < payloadBytes) return void 0;
		offset += payloadBytes;
		if (lastBlock) break;
	}
	if (checksum) {
		if (buffer.length - offset < 4) return void 0;
		offset += 4;
	}
	return offset;
}
async function zlibZstd(name, data, options) {
	const transform = (await import("node:zlib"))[name];
	if (typeof transform !== "function") throw new SessionMoveError("session-move/zstd-unavailable", "当前 Node.js 运行时不支持 Zstd 会话迁移。");
	return new Promise((resolvePromise, rejectPromise) => {
		const done = (error, output) => {
			if (error === null) resolvePromise(output);
			else rejectPromise(error);
		};
		if (options === void 0) transform(data, done);
		else transform(data, options, done);
	});
}
async function zstdChecksumOptions() {
	const { constants } = await import("node:zlib");
	const flag = constants.ZSTD_c_checksumFlag;
	return typeof flag === "number" ? { params: { [flag]: 1 } } : void 0;
}
function isSessionGenerationFilename(name) {
	return /^session(?:\.v[1-9]\d*)?\.jsonl(?:\.zstd)?$/.test(name);
}
async function decodeArtifactFile(path) {
	let bytes;
	try {
		bytes = await readFile(path);
	} catch (error) {
		if (isMissingArtifact(error)) throw missingArtifactError(error);
		throw error;
	}
	if (!(path.endsWith(".zstd") || bytes.length >= 4 && bytes.readUInt32LE(0) === ZSTD_MAGIC)) {
		const text = bytes.toString("utf8");
		const newlineIndex = text.indexOf("\n");
		return {
			firstLine: newlineIndex < 0 ? text : text.slice(0, newlineIndex),
			body: newlineIndex < 0 ? "" : text.slice(newlineIndex + 1),
			zstd: false
		};
	}
	const frameEnd = firstZstdFrameEnd(bytes);
	if (frameEnd === void 0) throw new SessionMoveError("session-move/artifact-invalid", "会话工件头部无法解析。");
	return {
		firstLine: (await zlibZstd("zstdDecompress", bytes.subarray(0, frameEnd))).toString("utf8").replace(/\n$/, ""),
		body: "",
		zstd: true,
		trailingZstd: bytes.subarray(frameEnd)
	};
}
async function readSessionArtifact(persistence, sessionId, meta) {
	try {
		const path = await resolveArtifactPath(persistence, sessionId, meta);
		if (path === void 0) throw new SessionMoveError("session-move/path-invalid", "宿主无法定位会话工件。");
		if (typeof persistence.readRaw === "function") {
			const raw = await persistence.readRaw(sessionId);
			if (raw === void 0) throw missingArtifactError();
			const newlineIndex = raw.content.indexOf("\n");
			return {
				path,
				decoded: {
					firstLine: newlineIndex < 0 ? raw.content : raw.content.slice(0, newlineIndex),
					body: newlineIndex < 0 ? "" : raw.content.slice(newlineIndex + 1),
					zstd: path.endsWith(".zstd")
				}
			};
		}
		return {
			path,
			decoded: await decodeArtifactFile(path)
		};
	} catch (error) {
		if (error instanceof SessionMoveError) throw error;
		if (isMissingArtifact(error)) throw missingArtifactError(error);
		throw error;
	}
}
async function encodeRewrittenArtifact(firstLine, decoded, encodeArtifact) {
	if (decoded.zstd && decoded.trailingZstd !== void 0) {
		const headerFrame = await zlibZstd("zstdCompress", Buffer.from(`${firstLine}\n`, "utf8"), await zstdChecksumOptions());
		return Buffer.concat([headerFrame, decoded.trailingZstd]);
	}
	return encodeArtifact(firstLine, decoded.body, decoded.zstd);
}
function rawSessionIds(workspace) {
	return Array.isArray(workspace.record?.sessionIds) ? workspace.record.sessionIds : workspace.sessionIds;
}
function validIdentifier(value) {
	return value.length > 0 && value.length <= 512 && !/[\u0000-\u001f\u007f]/.test(value);
}
async function pathExists(path) {
	try {
		await lstat(path);
		return true;
	} catch (error) {
		if (error.code === "ENOENT") return false;
		throw error;
	}
}
async function writeTemporaryFile(finalPath, data) {
	const temporaryPath = `${finalPath}.${randomBytes(6).toString("hex")}.tmp`;
	const handle = await open(temporaryPath, "wx", 384);
	try {
		await handle.writeFile(data);
		await handle.sync();
	} finally {
		await handle.close();
	}
	return temporaryPath;
}
async function encodeSessionArtifact(headerLine, body, zstd) {
	if (!zstd) return Buffer.from(`${headerLine}\n${body}`, "utf8");
	const options = await zstdChecksumOptions();
	const headerFrame = await zlibZstd("zstdCompress", Buffer.from(`${headerLine}\n`, "utf8"), options);
	if (body === "") return headerFrame;
	const bodyFrame = await zlibZstd("zstdCompress", Buffer.from(body, "utf8"), options);
	return Buffer.concat([headerFrame, bodyFrame]);
}
var ArtifactDirectoryMove = class {
	oldArtifact;
	newArtifact;
	directoryMoved = false;
	backupCreated = false;
	published = false;
	temporaryPath;
	extraBackups = [];
	oldDirectory;
	newDirectory;
	movedOldArtifact;
	backupArtifact;
	constructor(oldArtifact, newArtifact) {
		this.oldArtifact = oldArtifact;
		this.newArtifact = newArtifact;
		this.oldDirectory = dirname(oldArtifact);
		this.newDirectory = dirname(newArtifact);
		const relativeArtifact = relative(this.oldDirectory, oldArtifact);
		if (relativeArtifact.startsWith("..") || resolve(this.oldDirectory, relativeArtifact) !== resolve(oldArtifact)) throw new SessionMoveError("session-move/path-invalid", "会话工件路径无效。");
		this.movedOldArtifact = join(this.newDirectory, relativeArtifact);
		this.backupArtifact = join(this.newDirectory, `${basename(oldArtifact)}.${randomBytes(6).toString("hex")}.dcu-backup`);
	}
	async publish(bytes, siblings) {
		if (resolve(this.oldDirectory).toLowerCase() === resolve(this.newDirectory).toLowerCase()) throw new SessionMoveError("session-move/path-conflict", "源项目和目标项目使用了相同的会话目录。");
		if (await pathExists(this.newDirectory)) throw new SessionMoveError("session-move/destination-occupied", "目标项目已经存在同名会话工件。");
		try {
			await mkdir(dirname(this.newDirectory), { recursive: true });
			await rename(this.oldDirectory, this.newDirectory);
			this.directoryMoved = true;
			await rename(this.movedOldArtifact, this.backupArtifact);
			this.backupCreated = true;
			this.temporaryPath = await writeTemporaryFile(this.newArtifact, bytes);
			await rename(this.temporaryPath, this.newArtifact);
			this.temporaryPath = void 0;
			this.published = true;
			if (siblings !== void 0) await this.rewriteSiblingGenerations(siblings);
		} catch (error) {
			try {
				await this.rollback();
			} catch (rollbackError) {
				throw new SessionMoveError("session-move/rollback-failed", "迁移会话工件失败，且自动回滚未完整完成。", { cause: rollbackError });
			}
			if (error instanceof SessionMoveError) throw error;
			throw new SessionMoveError("session-move/artifact-failed", "迁移会话工件失败，原会话已恢复。", { cause: error });
		}
	}
	async rewriteSiblingGenerations(siblings) {
		for (const name of await readdir(this.newDirectory)) {
			if (!isSessionGenerationFilename(name)) continue;
			const path = join(this.newDirectory, name);
			if (resolve(path) === resolve(this.newArtifact) || resolve(path) === resolve(this.backupArtifact)) continue;
			let decoded;
			try {
				decoded = await decodeArtifactFile(path);
			} catch {
				continue;
			}
			let header;
			try {
				header = JSON.parse(decoded.firstLine);
			} catch {
				continue;
			}
			if (header.id !== siblings.sessionId) continue;
			const backup = join(this.newDirectory, `${name}.${randomBytes(6).toString("hex")}.dcu-backup`);
			await rename(path, backup);
			this.extraBackups.push({
				path,
				backup
			});
			const rewritten = await encodeRewrittenArtifact(JSON.stringify({
				...header,
				cwd: siblings.targetCwd
			}), decoded, siblings.encodeArtifact);
			this.temporaryPath = await writeTemporaryFile(path, rewritten);
			await rename(this.temporaryPath, path);
			this.temporaryPath = void 0;
		}
	}
	async rollback() {
		const failures = [];
		if (this.temporaryPath !== void 0) {
			try {
				await rm(this.temporaryPath, { force: true });
			} catch (error) {
				failures.push(error);
			}
			this.temporaryPath = void 0;
		}
		for (const extra of this.extraBackups.splice(0).reverse()) {
			try {
				await rm(extra.path, { force: true });
			} catch (error) {
				failures.push(error);
			}
			try {
				await rename(extra.backup, extra.path);
			} catch (error) {
				failures.push(error);
			}
		}
		if (this.published) try {
			await rm(this.newArtifact, { force: true });
			this.published = false;
		} catch (error) {
			failures.push(error);
		}
		if (this.backupCreated) try {
			await rename(this.backupArtifact, this.movedOldArtifact);
			this.backupCreated = false;
		} catch (error) {
			failures.push(error);
		}
		if (this.directoryMoved) try {
			await mkdir(dirname(this.oldDirectory), { recursive: true });
			await rename(this.newDirectory, this.oldDirectory);
			this.directoryMoved = false;
		} catch (error) {
			failures.push(error);
		}
		if (failures.length > 0) throw new AggregateError(failures, "会话工件回滚失败");
	}
	async commit(logger) {
		const leftovers = [...this.backupCreated ? [this.backupArtifact] : [], ...this.extraBackups.splice(0).map((extra) => extra.backup)];
		this.backupCreated = false;
		for (const backup of leftovers) try {
			await rm(backup, { force: true });
		} catch (error) {
			logger?.warn(`会话迁移成功，但旧工件备份清理失败：${String(error)}`);
		}
	}
};
function workspaceSnapshots(workspaces, sessionId) {
	return workspaces.map((workspace) => {
		const ids = [...rawSessionIds(workspace)];
		const index = ids.indexOf(sessionId);
		return {
			workspace,
			contained: index >= 0,
			beforeId: index >= 0 ? ids[index + 1] : void 0
		};
	});
}
async function restoreWorkspaceSnapshots(snapshots, sessionId) {
	for (const snapshot of snapshots) if (!snapshot.contained && rawSessionIds(snapshot.workspace).includes(sessionId)) await snapshot.workspace.detachSession(sessionId);
	for (const snapshot of snapshots) {
		if (!snapshot.contained) continue;
		if (!rawSessionIds(snapshot.workspace).includes(sessionId)) await snapshot.workspace.attachSession(sessionId);
		const currentIds = rawSessionIds(snapshot.workspace);
		const beforeId = snapshot.beforeId !== void 0 && currentIds.includes(snapshot.beforeId) ? snapshot.beforeId : void 0;
		await snapshot.workspace.insertSessionBefore(sessionId, beforeId);
	}
}
async function enterStoredSession(services, sessionId, stored) {
	const preparation = services.sessionPersistence.prepare === void 0 ? void 0 : await services.sessionPersistence.prepare(sessionId);
	const session = preparation?.session ?? services.sessions.prepare(sessionId, {
		seedSource: "persistence",
		seed: stored.events,
		meta: stored.meta,
		inheritedEventCount: stored.inheritedEventCount
	});
	const detach = services.sessions.enter(session);
	try {
		services.sessions.announce?.(session);
	} catch (error) {
		detach();
		preparation?.[Symbol.dispose]();
		throw error;
	}
	return {
		detach,
		releasePreparation: () => {
			preparation?.[Symbol.dispose]();
		}
	};
}
function detachOriginalEntry(store, sessionId, entry) {
	if (store === void 0 || entry === void 0 || store.get(sessionId) !== entry) return;
	if (entry.detach === void 0) throw new SessionMoveError("session-move/service-unavailable", "宿主无法安全释放原会话入口。");
	entry.detach();
	if (store.get(sessionId) === entry) throw new SessionMoveError("session-move/quiesce-failed", "原会话入口未能完整释放。");
}
async function rollbackMove(services, sessionId, transaction, snapshots, originalStored, originalEntry, enteredPlaceholder) {
	const failures = [];
	try {
		enteredPlaceholder?.detach();
	} catch (error) {
		failures.push(error);
	}
	try {
		enteredPlaceholder?.releasePreparation();
	} catch (error) {
		failures.push(error);
	}
	try {
		await transaction.rollback();
	} catch (error) {
		failures.push(error);
	}
	let restored;
	try {
		if (services.sessions.get(sessionId) === void 0) restored = await enterStoredSession(services, sessionId, originalStored);
		await restoreWorkspaceSnapshots(snapshots, sessionId);
	} catch (error) {
		failures.push(error);
	} finally {
		try {
			if (originalEntry === void 0) restored?.detach();
			restored?.releasePreparation();
		} catch (error) {
			failures.push(error);
		}
	}
	if (failures.length > 0) throw new AggregateError(failures, "会话迁移回滚失败");
}
async function moveAccounting(target, snapshots, sessionId) {
	for (const snapshot of snapshots) if (snapshot.workspace.id !== target.id && snapshot.contained) await snapshot.workspace.detachSession(sessionId);
	await target.attachSession(sessionId);
}
/**
* 把持久化会话完整迁移到目标项目。整个会话目录一起移动，当前代际和同目录旧代际的 cwd 一并改写；任何提交前失败都会恢复原工件和项目顺序。
*/
async function moveSessionToWorkspace(services, sessionId, targetWorkspaceId, options = {}) {
	if (!validIdentifier(sessionId) || !validIdentifier(targetWorkspaceId)) throw new SessionMoveError("session-move/invalid-request", "会话或目标项目标识无效。");
	if (movingSessions.has(sessionId)) throw new SessionMoveError("session-move/busy", "该会话正在移动，请稍后重试。");
	movingSessions.add(sessionId);
	try {
		const workspaces = services.workspaceRegistry.list();
		const target = workspaces.find((workspace) => workspace.id === targetWorkspaceId);
		if (target === void 0) throw new SessionMoveError("session-move/workspace-not-found", "目标项目不存在。");
		const snapshots = workspaceSnapshots(workspaces, sessionId);
		const targetSnapshot = snapshots.find((snapshot) => snapshot.workspace.id === target.id);
		const sources = snapshots.filter((snapshot) => snapshot.contained && snapshot.workspace.id !== target.id);
		if (sources.length > 1 || targetSnapshot?.contained === true && sources.length > 0) throw new SessionMoveError("session-move/accounting-invalid", "会话当前的项目归属不一致，无法安全移动。");
		const persistedHeader = await listPersistedHeader(services.sessionPersistence, sessionId);
		if (persistedHeader === void 0) throw new SessionMoveError("session-move/session-not-found", "该会话没有可迁移的持久化记录。");
		if (persistedHeader.origin === "subagent") throw new SessionMoveError("session-move/subagent-unsupported", "子代理会话不能移动到其他项目。");
		const targetPath = await realpath(target.path);
		let currentPath;
		if (persistedHeader.cwd !== void 0) try {
			currentPath = await realpath(persistedHeader.cwd);
		} catch {
			currentPath = void 0;
		}
		if (currentPath === targetPath && targetSnapshot?.contained === true && sources.length === 0) return {
			sessionId,
			moved: false,
			fromWorkspaceIds: [target.id],
			toWorkspaceId: target.id,
			toWorkspaceTitle: target.title || target.id
		};
		const liveSession = services.sessions.get(sessionId);
		const originalEntry = services.sessions.store?.get(sessionId);
		if (liveSession !== void 0 && (services.sessions.store === void 0 || originalEntry === void 0)) throw new SessionMoveError("session-move/service-unavailable", "宿主无法提供可恢复的会话入口，暂时不能移动活跃会话。");
		if (currentPath === targetPath) {
			const stored = liveSession === void 0 ? await loadStoredSession(services.sessionPersistence, sessionId) : void 0;
			if (liveSession === void 0 && stored === void 0) throw new SessionMoveError("session-move/session-not-found", "读取会话持久化记录失败。");
			let enteredPlaceholder;
			try {
				if (stored !== void 0) enteredPlaceholder = await enterStoredSession(services, sessionId, stored);
				await moveAccounting(target, snapshots, sessionId);
			} catch (error) {
				try {
					await restoreWorkspaceSnapshots(snapshots, sessionId);
				} catch (rollbackError) {
					throw new SessionMoveError("session-move/rollback-failed", "恢复项目归属失败。", { cause: rollbackError });
				}
				throw new SessionMoveError("session-move/accounting-failed", "更新项目归属失败，原会话已恢复。", { cause: error });
			} finally {
				enteredPlaceholder?.detach();
				enteredPlaceholder?.releasePreparation();
			}
			return {
				sessionId,
				moved: true,
				fromWorkspaceIds: sources.map((snapshot) => snapshot.workspace.id),
				toWorkspaceId: target.id,
				toWorkspaceTitle: target.title || target.id
			};
		}
		const agent = services.agents.get(sessionId);
		try {
			if (agent !== void 0) {
				agent.cancel({ kind: "disposed" });
				await agent.whenIdle?.();
			}
			if (liveSession !== void 0) await services.sessions.flush(liveSession);
		} catch (error) {
			throw new SessionMoveError("session-move/quiesce-failed", "会话仍在运行，暂时无法移动。", { cause: error });
		}
		const originalStored = await loadStoredSession(services.sessionPersistence, sessionId);
		if (originalStored === void 0) throw new SessionMoveError("session-move/session-not-found", "读取会话持久化记录失败。");
		const artifact = await readSessionArtifact(services.sessionPersistence, sessionId, persistedHeader);
		let header;
		try {
			header = JSON.parse(artifact.decoded.firstLine);
		} catch (error) {
			throw new SessionMoveError("session-move/artifact-invalid", "会话工件头部无法解析。", { cause: error });
		}
		if (header.id !== sessionId) throw new SessionMoveError("session-move/artifact-invalid", "会话工件标识与请求不一致。");
		const targetHeader = {
			...header,
			cwd: targetPath
		};
		const targetMeta = {
			...originalStored.meta,
			cwd: targetPath
		};
		const newPath = locateArtifact(services.sessionPersistence, targetMeta)?.path;
		if (newPath === void 0) throw new SessionMoveError("session-move/path-invalid", "宿主无法定位会话工件。");
		const encoder = options.encodeArtifact ?? encodeSessionArtifact;
		const bytes = await encodeRewrittenArtifact(JSON.stringify(targetHeader), artifact.decoded, encoder);
		const transaction = new ArtifactDirectoryMove(artifact.path, newPath);
		try {
			await agent?.scope?.dispose?.();
			services.agents.store?.delete(sessionId);
			detachOriginalEntry(services.sessions.store, sessionId, originalEntry);
		} catch (error) {
			if (originalEntry !== void 0 && services.sessions.get(sessionId) === void 0) try {
				(await enterStoredSession(services, sessionId, originalStored)).releasePreparation();
			} catch (restoreError) {
				throw new SessionMoveError("session-move/rollback-failed", "恢复原会话入口失败。", { cause: restoreError });
			}
			throw new SessionMoveError("session-move/quiesce-failed", "会话仍在运行，暂时无法移动。", { cause: error });
		}
		let enteredPlaceholder;
		try {
			await transaction.publish(bytes, {
				sessionId,
				targetCwd: targetPath,
				encodeArtifact: encoder
			});
			let movedStored;
			try {
				movedStored = await loadStoredSession(services.sessionPersistence, sessionId);
			} catch (error) {
				throw new SessionMoveError("session-move/validation-failed", "迁移后的会话工件校验失败。", { cause: error });
			}
			if (movedStored === void 0 || movedStored.meta.cwd !== targetPath) throw new SessionMoveError("session-move/validation-failed", "迁移后的会话工件校验失败。");
			enteredPlaceholder = await enterStoredSession(services, sessionId, movedStored);
			try {
				await moveAccounting(target, snapshots, sessionId);
			} catch (error) {
				throw new SessionMoveError("session-move/accounting-failed", "更新项目归属失败。", { cause: error });
			}
			enteredPlaceholder.detach();
			enteredPlaceholder.releasePreparation();
			enteredPlaceholder = void 0;
			await transaction.commit(services.logger);
		} catch (error) {
			try {
				await rollbackMove(services, sessionId, transaction, snapshots, originalStored, originalEntry, enteredPlaceholder);
			} catch (rollbackError) {
				throw new SessionMoveError("session-move/rollback-failed", "会话移动失败，且自动回滚未完整完成。", { cause: rollbackError });
			}
			if (error instanceof SessionMoveError) throw error;
			throw new SessionMoveError("session-move/failed", "会话移动失败，原会话已恢复。", { cause: error });
		}
		try {
			await services.sessionProjectionCache?.coldSnapshot?.(sessionId);
		} catch (error) {
			services.logger?.warn(`会话已移动，但投影缓存刷新失败：${String(error)}`);
		}
		services.logger?.info?.(`会话 ${sessionId} 已移动到项目 ${target.id}`);
		return {
			sessionId,
			moved: true,
			fromWorkspaceIds: sources.map((snapshot) => snapshot.workspace.id),
			toWorkspaceId: target.id,
			toWorkspaceTitle: target.title || target.id
		};
	} finally {
		movingSessions.delete(sessionId);
	}
}
//#endregion
//#region src/onboarding-settings.ts
/**
* 停用官方设置壳后，仍登记引导设置。
* 不能 import `@deepseek-ai/dsh-client-ui-settings-general`：裸模块名会向上解析到
* `~/.dsh/profiles/node_modules` 里的 0.1.2 残留，其 `settings.register` 在新宿主上不存在，
* 会让整个渲染进程启动失败。
*/
function registerOnboardingSettings(ctx) {
	ctx.inject(["settings"], (settingsCtx) => {
		const bound = settingsCtx;
		const settings = bound.settings;
		try {
			if (typeof settings?.configure === "function") return bound.effect(() => {
				const dispose = settings.configure({ auto: false }, ctx.fiber);
				return typeof dispose === "function" ? dispose : () => {};
			});
			ctx.logger.warn("[michengai-codex-ui] 当前宿主缺少 settings.configure 接口，跳过引导设置注册。");
		} catch (error) {
			ctx.logger.warn("[michengai-codex-ui] 引导设置注册已跳过：%s", error);
		}
	});
}
//#endregion
//#region src/jw-client.ts
/**
* 教务系统（正方）数据客户端 —— Host 端。
*
* 只做「登录态 + 数据接口」，不解析页面结构（除登录页取 csrftoken 这一必要步骤）。
* 与 jw-api/jwclient.py 同一套协议，已在 Node 侧实测跑通：
*
*   1. GET  登录页            → 取 id="csrftoken" 隐藏域
*   2. GET  login_getPublicKey → 拿本次会话的 RSA 公钥（每次会话都不同，不可缓存）
*   3. POST login_slogin       → 302（成功）；失败会 200 回页面并在 id="tips" 里给中文原因
*   4. GET  login_slogin(再跟一次) → 302 到 index_initMenu，此时会话才真正建立
*   5. GET  index_initMenu?jsdm=js → 切到教师角色
*
* 注意：正方登录成功后第一次 302 的 Location 仍是登录页，必须再请求一次才会跳到工作台。
* 这一点在 HAR 里同样可见（index 10 → 11 → 12），漏掉就会误判成「密码错误」。
*/
const JW_BASE = "https://jw.shzvce.cn:6081";
const UA$1 = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36";
/** 会话 Cookie 容器。正方靠 JSESSIONID + route 两个 cookie 维持会话。 */
var CookieJar = class {
	map = /* @__PURE__ */ new Map();
	absorb(setCookie) {
		for (const raw of setCookie ?? []) {
			const [pair] = raw.split(";");
			const index = pair.indexOf("=");
			if (index <= 0) continue;
			this.map.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
		}
	}
	header() {
		return [...this.map].map(([k, v]) => `${k}=${v}`).join("; ");
	}
	get size() {
		return this.map.size;
	}
	clear() {
		this.map.clear();
	}
	/** 导出为可持久化的纯对象，用于「重启后保持登录」。 */
	toJSON() {
		return Object.fromEntries(this.map);
	}
	/** 从磁盘恢复 Cookie。丢弃空值，避免写出无效头。 */
	restore(data) {
		this.map.clear();
		for (const [key, value] of Object.entries(data ?? {})) {
			if (key.trim() === "" || typeof value !== "string" || value === "") continue;
			this.map.set(key.trim(), value);
		}
	}
};
/**
* 手工 https 请求。
*
* 不用全局 fetch：校内服务器证书不受信任（rejectUnauthorized 需关闭），
* 且需要精确拿到 302 的 Location 与 Set-Cookie，不能自动跟随重定向。
*/
/**
* 默认请求超时。
*
* 教务的班级列表在不加学院/专业过滤时会全表扫描，实测 2025-2026 学年
* 需要 20 秒以上（浏览器能出数据是因为它不限时）。这里给足 60 秒，
* 宁可多等，也不要在用户看来「明明有数据却说超时」。
*/
const DEFAULT_TIMEOUT_MS = 6e4;
function httpRequest(url, options = {}) {
	const { method = "GET", headers = {}, body, jar, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
	return new Promise((resolve, reject) => {
		const target = new URL(url);
		const cookie = jar !== void 0 && jar.size > 0 ? jar.header() : "";
		const req = https.request({
			hostname: target.hostname,
			port: target.port,
			path: target.pathname + target.search,
			method,
			rejectUnauthorized: false,
			headers: {
				"User-Agent": UA$1,
				"Accept-Language": "zh-CN,zh;q=0.9",
				...cookie === "" ? {} : { Cookie: cookie },
				...headers
			}
		}, (res) => {
			const chunks = [];
			res.on("data", (chunk) => chunks.push(chunk));
			res.on("end", () => {
				jar?.absorb(res.headers["set-cookie"]);
				resolve({
					status: res.statusCode ?? 0,
					location: res.headers.location,
					body: Buffer.concat(chunks).toString("utf8")
				});
			});
		});
		req.setTimeout(timeoutMs, () => {
			req.destroy(/* @__PURE__ */ new Error(`教务系统响应超时（已等待 ${Math.round(timeoutMs / 1e3)} 秒）。该条件下数据量较大，可再选上「学院」或「专业」缩小范围后重试。`));
		});
		req.on("error", reject);
		if (body !== void 0) req.write(body);
		req.end();
	});
}
/**
* 表单编码（标准 application/x-www-form-urlencoded）。
*
* 所有值都必须完整百分号编码 —— 曾经为了迁就 jqGrid 的
* `queryModel.sortName=+`，把 `+` 保留成字面量，结果**登录直接坏掉**：
* RSA 密文是 Base64，字母表里本来就含 `+`，字面量 `+` 到了服务端
* 会被解码成空格，密文一坏服务端就报「用户名或密码不正确」。
*
* 结论：编码函数必须老实遵守标准，个别接口的特殊需求（如 sortName
* 要发字面量 `+`）在**调用方**单独处理，不能污染全局。
*/
function encodeForm(data) {
	return Object.entries(data).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&");
}
/**
* RSA 加密，等价前端 rsa.js 的 RSAKey.encrypt + hex2b64。
*
* 是 PKCS#1 v1.5 block type 2（随机非零填充），密文长度 = 密钥字节数。
* 已与 Python 实现和前端 JS 交叉验证一致（1024bit → 128 字节 → Base64 172 字符）。
*/
function rsaEncrypt(password, modulusB64, exponentB64) {
	const n = BigInt("0x" + Buffer.from(modulusB64, "base64").toString("hex"));
	const e = BigInt("0x" + Buffer.from(exponentB64, "base64").toString("hex"));
	const k = Math.ceil(n.toString(2).length / 8);
	const message = Buffer.from(password, "utf8");
	if (k < message.length + 11) throw new Error("密码过长，超出 RSA 可加密长度");
	const ps = Buffer.alloc(k - 3 - message.length);
	for (let i = 0; i < ps.length; i += 1) {
		let value = 0;
		while (value === 0) value = randomInt(1, 256);
		ps[i] = value;
	}
	const block = Buffer.concat([
		Buffer.from([0, 2]),
		ps,
		Buffer.from([0]),
		message
	]);
	let base = BigInt("0x" + block.toString("hex"));
	let result = 1n;
	let exp = e;
	while (exp > 0n) {
		if (exp & 1n) result = result * base % n;
		base = base * base % n;
		exp >>= 1n;
	}
	return Buffer.from(result.toString(16).padStart(k * 2, "0"), "hex").toString("base64");
}
/**
* 教务会话已失效。
*
* 单独一个错误类型，而不是普通 Error —— 上层要靠它区分
* 「会话过期，可以自动重登」和「密码错/网络故障，重登也没用」。
* 只有前者才值得自动重试，后者重试只会白白多打几次登录接口。
*/
var JwSessionExpiredError = class extends Error {
	constructor(message = "教务会话已失效，请重新登录") {
		super(message);
		this.name = "JwSessionExpiredError";
	}
};
var JwClient = class {
	jar = new CookieJar();
	base;
	lastOkAt = 0;
	/** 上一次的 Cookie 快照，用于判断是否需要回写磁盘。 */
	cookieSnapshot = "";
	/** Cookie 变化回调：会话层用它把最新 Cookie 回写磁盘。 */
	onCookiesChanged;
	constructor(base = JW_BASE) {
		this.base = base;
	}
	/** 记录一次可能改动 Cookie 的响应，变了才通知。 */
	syncCookies() {
		const snapshot = this.jar.header();
		if (snapshot === this.cookieSnapshot) return;
		this.cookieSnapshot = snapshot;
		this.onCookiesChanged?.();
	}
	/** 登录。失败抛错，错误文案取自服务器返回的 id="tips"。 */
	async login(username, password) {
		this.jar.clear();
		const page = await httpRequest(`${this.base}/jwglxt/xtgl/login_slogin.html`);
		const token = /id="csrftoken"[^>]*value="([^"]+)"/.exec(page.body);
		if (token === null) throw new Error("登录页取不到 csrftoken");
		const csrftoken = token[1];
		const keyRes = await httpRequest(`${this.base}/jwglxt/xtgl/login_getPublicKey.html?time=${Date.now()}`, {
			jar: this.jar,
			headers: {
				"X-Requested-With": "XMLHttpRequest",
				Referer: `${this.base}/jwglxt/xtgl/login_slogin.html`
			}
		});
		let key;
		try {
			key = JSON.parse(keyRes.body);
		} catch {
			throw new Error("取 RSA 公钥失败，教务系统可能不可达");
		}
		const post = await httpRequest(`${this.base}/jwglxt/xtgl/login_slogin.html?time=${Date.now()}`, {
			method: "POST",
			jar: this.jar,
			body: encodeForm({
				csrftoken,
				language: "zh_CN",
				ydType: "",
				yhm: username,
				mm: rsaEncrypt(password, key.modulus, key.exponent)
			}),
			headers: {
				"Content-Type": "application/x-www-form-urlencoded",
				Referer: `${this.base}/jwglxt/xtgl/login_slogin.html`
			}
		});
		if (post.status !== 302) throw new Error(extractTip(post.body) ?? "账号或密码不正确");
		const follow = await httpRequest(`${this.base}/jwglxt/xtgl/login_slogin.html`, {
			jar: this.jar,
			headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` }
		});
		if (follow.location?.includes("index_initMenu") !== true) throw new Error(extractTip(follow.body) ?? "登录后未能进入工作台，请检查账号权限");
		this.lastOkAt = Date.now();
	}
	/**
	* 切换业务角色。
	*
	* 角色码是上游的 `jsdm`（教师 js / 班主任 bzr / 学生 xs…）。
	* 不同功能要求不同角色：课表要 js，成绩查询要 bzr，
	* 切错了上游既不报错也不给数据（表现为卡到超时）。
	*
	* 这里不把角色码限死在几个枚举上 —— 上游可能给一个账号配
	* 更多角色（如教务管理员），硬编码会让那些账号用不了。
	*/
	async useRole(role) {
		await httpRequest(`${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=${encodeURIComponent(role)}&echarts=1`, {
			jar: this.jar,
			headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` }
		});
	}
	/** 导出当前会话 Cookie，供「重启后保持登录」写盘。 */
	exportCookies() {
		return this.jar.toJSON();
	}
	/** 恢复上次保存的 Cookie（不触发登录）。 */
	restoreCookies(cookies) {
		this.jar.restore(cookies);
	}
	/**
	* 用现有 Cookie 探测会话是否仍然有效。
	*
	* 拿一个必须登录才能访问的页面试一次：如果被重定向回 login_slogin，
	* 说明教务那边的会话已经过期（重启、超时、改密码都会导致），
	* 这时才需要走账号密码登录。
	*
	* 注意：这里不能复用 request()，因为它会把失效当异常抛出，
	* 而我们需要的正是「失效」这个布尔结论。
	*/
	async isSessionValid() {
		if (this.jar.size === 0) return false;
		try {
			const res = await httpRequest(`${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=js`, {
				jar: this.jar,
				headers: { Referer: `${this.base}/jwglxt/xtgl/login_slogin.html` }
			});
			if (res.location?.includes("login_slogin") === true) return false;
			if (/login_slogin\.html/.test(res.body) && !/initMenu/.test(res.body)) return false;
			this.lastOkAt = Date.now();
			this.syncCookies();
			return true;
		} catch {
			return false;
		}
	}
	/** 通用 GET/POST，供后续任何数据接口复用登录态。 */
	async request(path, options = {}) {
		const { method = "GET", data, ajax = false, referer, headers } = options;
		const isPost = method === "POST";
		const res = await httpRequest(path.startsWith("http") ? path : `${this.base}${path.startsWith("/") ? "" : "/"}${path}`, {
			method,
			jar: this.jar,
			body: isPost ? encodeForm(data ?? {}) : void 0,
			headers: {
				...isPost ? { "Content-Type": "application/x-www-form-urlencoded" } : {},
				...ajax ? { "X-Requested-With": "XMLHttpRequest" } : {},
				Referer: referer ?? `${this.base}/jwglxt/xtgl/index_initMenu.html?jsdm=js`,
				...headers
			}
		});
		if (res.location?.includes("login_slogin") === true) throw new JwSessionExpiredError();
		if (res.body.includes("没有访问权限")) throw new Error("当前教务角色没有该功能的访问权限");
		this.lastOkAt = Date.now();
		this.syncCookies();
		return res.body;
	}
	async requestJson(path, options = {}) {
		const { headers, ...rest } = options;
		const text = await this.request(path, {
			...rest,
			ajax: true,
			headers
		});
		try {
			return JSON.parse(text);
		} catch {
			throw new Error(`教务接口返回的不是 JSON：${text.slice(0, 80)}`);
		}
	}
	get lastSuccessAt() {
		return this.lastOkAt;
	}
};
/** 从登录失败页里抠出中文原因。 */
function extractTip(html) {
	const match = /id="tips"[^>]*>([\s\S]*?)<\/p>/.exec(html);
	if (match === null) return void 0;
	const text = match[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
	return text === "" ? void 0 : text;
}
/** 教师课表原始接口（N2150）。 */
async function fetchTimetableRaw(client, xnm, xqm) {
	return client.requestJson("/jwglxt/kbcx/jskbcx_cxJsKb1.html", {
		method: "POST",
		data: {
			xnm,
			xqm,
			kzlx: "ck",
			djsktkb: "0",
			xsdm: "",
			ccdm: "",
			xsewkbnr: "0"
		},
		referer: `${JW_BASE}/jwglxt/kbcx/jskbcx_cxJskbcxIndex.html?gnmkdm=N2150&layout=default`
	});
}
/**
* 学年学期选项与当前选中项，全部取自教务课表页的 select。
*
* 不自己拼「2026-2027」这种名字，也不用本地时钟推学年：
* 服务端在选项上打了 selected="selected"，那就是权威的当前学年学期。
* 学校若调整了学年学期范围或改名，这里会跟着变。
*/
async function fetchTermOptions(client) {
	const html = await client.request("/jwglxt/kbcx/jskbcx_cxJskbcxIndex.html?gnmkdm=N2150&layout=default");
	const pick = (id) => {
		const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
		if (block === null) return [];
		return [...block[1].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)].map((m) => {
			const attrs = m[1];
			return {
				value: /value="([^"]*)"/.exec(attrs)?.[1] ?? "",
				label: m[2].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim(),
				selected: /selected/.test(attrs)
			};
		});
	};
	const years = pick("xnm");
	const terms = pick("xqm");
	const currentYear = years.find((option) => option.selected && option.value !== "");
	const currentTerm = terms.find((option) => option.selected && option.value !== "");
	return {
		years,
		terms,
		current: {
			xnm: currentYear?.value ?? years.find((o) => o.value !== "")?.value ?? "",
			xqm: currentTerm?.value ?? terms.find((o) => o.value !== "")?.value ?? ""
		}
	};
}
//#endregion
//#region src/jw-class-timetable.ts
const PAGE_REF$1 = "/jwglxt/kbdy/bjkbdy_cxBjkbdyIndex.html?gnmkdm=N214505&layout=default";
function text$1(html, id) {
	const m = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
	if (m === null) return "";
	return m[1];
}
/** 从页面 select 里解析选项（含 selected）。 */
function pickOptions$1(html, id) {
	const block = text$1(html, id);
	if (block === "") return {
		values: [],
		selected: ""
	};
	const values = [];
	let selected = "";
	for (const m of block.matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)) {
		const attrs = m[1];
		const value = /value="([^"]*)"/.exec(attrs)?.[1] ?? "";
		const label = m[2].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
		if (value !== "") values.push({
			value,
			label
		});
		if (/selected/.test(attrs) && value !== "") selected = value;
	}
	return {
		values,
		selected
	};
}
const str$3 = (v) => typeof v === "string" ? v.trim() : v === void 0 || v === null ? "" : String(v);
/**
* 级联选项：校区 → 学院 → 专业 → 年级。
*
* 实测结论（都有接口依据，前端不自己过滤）：
*   - 校区 / 学院：页面 select#xqh_id、select#jg_id
*   - 专业：POST comm_cxZydmList.html 按 jg_id 过滤
*   - 年级：教务没有独立接口，由班级记录里的 njdm_id 去重反推
*
* 所以改学院必须重新拉专业；改学院/专业必须重新拉年级和班级。
*/
async function fetchMajors(client, collegeId) {
	const raw = await client.request("/jwglxt/xtgl/comm_cxZydmList.html", {
		method: "POST",
		data: { jg_id: collegeId },
		ajax: true,
		referer: PAGE_REF$1
	});
	const list = JSON.parse(raw);
	if (!Array.isArray(list)) return [];
	const out = [];
	const seen = /* @__PURE__ */ new Set();
	for (const it of list) {
		const value = str$3(it.zyh_id);
		if (value === "" || seen.has(value)) continue;
		seen.add(value);
		out.push({
			value,
			label: str$3(it.zymc) || value
		});
	}
	return out;
}
/** 年级：从班级记录反推（按当前学院/专业过滤）。 */
async function fetchGrades(client, filter) {
	const raw = await client.request("/jwglxt/xtgl/comm_cxBjdmList.html", {
		method: "POST",
		data: {
			jg_id: filter.colleges ?? "",
			zyh_id: filter.majors ?? ""
		},
		ajax: true,
		referer: PAGE_REF$1
	});
	const list = JSON.parse(raw);
	if (!Array.isArray(list)) return [];
	const seen = /* @__PURE__ */ new Map();
	for (const it of list) {
		const value = str$3(it.njdm_id) || str$3(it.njmc);
		if (value === "" || seen.has(value)) continue;
		seen.set(value, str$3(it.njmc) || value);
	}
	return [...seen].sort((a, b) => b[0].localeCompare(a[0])).map(([value, label]) => ({
		value,
		label
	}));
}
/** 读班级课表页的页面骨架，取出筛选选项。 */
async function fetchClassOptions(client) {
	const html = await client.request(PAGE_REF$1);
	const years = pickOptions$1(html, "xnm");
	const terms = pickOptions$1(html, "xqm");
	return {
		years: years.values,
		terms: terms.values,
		grades: pickOptions$1(html, "njdm_id").values,
		colleges: pickOptions$1(html, "jg_id").values,
		majors: pickOptions$1(html, "zyh_id").values,
		campuses: pickOptions$1(html, "xqh_id").values,
		current: {
			xnm: years.selected !== "" ? years.selected : years.values[0]?.value ?? "",
			xqm: terms.selected !== "" ? terms.selected : terms.values[0]?.value ?? ""
		}
	};
}
/**
* 查班级列表（N214505 的主列表）。
*
* 分页策略（有实测依据，别随手改大）：
* 教务这个接口对 showCount 有硬阈值 —— 实测 450 正常（0.6 秒），
* 500 会卡死 60 秒以上。这不是「数据量大就慢」，是 500 这个值本身踩到服务端限制。
* 所以单页固定取一个安全值，再按 totalResult 逐页补齐：
* 班级涨到 500、1000 也不会漏，只是多翻几页，不需要改代码。
*/
const CLASS_PAGE_SIZE = 200;
async function fetchClassRows(client, filter = {}) {
	const base = {
		xnm: filter.xnm ?? "",
		xqm: filter.xqm ?? "",
		xqh_id: filter.campuses ?? "",
		njdm_id: filter.grades ?? "",
		xb_id: "",
		jg_id: filter.colleges ?? "",
		zyh_id: filter.majors ?? "",
		zyfx_id: "",
		bh_id: "",
		xsdm: "",
		pyccdm: "",
		kclxdm: "",
		kclbdm: "",
		sfzhsjk: "",
		kbsjlyqz: "",
		zs: "",
		yf: "",
		sfcxxqh: (filter.campuses ?? "") !== "" ? "1" : "0",
		"queryModel.sortName": "",
		"queryModel.sortOrder": "asc"
	};
	const str = (v) => typeof v === "string" ? v.trim() : v === void 0 || v === null ? "" : String(v);
	const fetchPage = async (page) => {
		const raw = await client.request("/jwglxt/kbdy/bjkbdy_cxBjkbdyTjkbList.html", {
			method: "POST",
			data: {
				...base,
				"queryModel.showCount": String(CLASS_PAGE_SIZE),
				"queryModel.currentPage": String(page)
			},
			ajax: true,
			referer: PAGE_REF$1
		});
		const parsed = JSON.parse(raw);
		return {
			items: parsed.items ?? [],
			total: Number.parseInt(str(parsed.totalResult), 10) || 0
		};
	};
	const first = await fetchPage(1);
	const collected = [...first.items];
	const MAX_PAGES = 50;
	if (first.total > collected.length) {
		const pages = Math.ceil(first.total / CLASS_PAGE_SIZE);
		if (pages > MAX_PAGES) throw new Error(`班级数量异常（${first.total} 个），已停止加载以免数据不完整，请缩小筛选范围`);
		for (let page = 2; page <= pages; page += 1) {
			const next = await fetchPage(page);
			if (next.items.length === 0) break;
			collected.push(...next.items);
			if (collected.length >= first.total) break;
		}
	}
	const rows = [];
	for (const it of collected) {
		const bhId = str(it.bh_id);
		if (bhId === "") continue;
		rows.push({
			bh_id: bhId,
			name: str(it.bjmc) || str(it.bj),
			bh: str(it.bh),
			njdm: str(it.njdm_id) || str(it.njdm),
			njmc: str(it.njmc) || str(it.njdm_id) || str(it.njdm),
			zyh_id: str(it.zyh_id),
			zymc: str(it.zymc),
			jgmc: str(it.jgmc),
			xqh_id: str(it.xqh_id),
			xqmc: str(it.xqmc),
			xnm: str(it.xnm),
			xqm: str(it.xqm),
			xnmc: str(it.xnmc),
			xqmmc: str(it.xqmmc),
			xkrs: str(it.xkrs),
			tjkbmc: str(it.tjkbmc)
		});
	}
	return rows;
}
/** 某班的课表（原始 kbList）。 */
async function fetchClassTimetableRaw(client, row) {
	const data = {
		xnm: row.xnm,
		xqm: row.xqm,
		xnmc: row.xnmc,
		xqmmc: row.xqmmc,
		xqh_id: row.xqh_id,
		njdm_id: row.njdm,
		zyh_id: row.zyh_id,
		bh_id: row.bh_id,
		tjkbzdm: "1",
		tjkbzxsdm: "0",
		zymc: row.zymc,
		jgmc: row.jgmc,
		njmc: row.njmc,
		bj: row.name,
		xkrs: row.xkrs,
		jsxm: "",
		lxdh: "",
		bh: row.bh,
		zs: "",
		zxszjjs: "false",
		akcxqjchb: "false",
		xsdm: "",
		kclxdm: "",
		kclbdm: "",
		kbsjlyqz: "",
		yf: "",
		kzlx: "ck",
		sfcxxqh: row.xqh_id !== "" ? "1" : "0"
	};
	return client.requestJson("/jwglxt/kbdy/bjkbdy_cxBjKb.html", {
		method: "POST",
		data,
		referer: PAGE_REF$1
	});
}
//#endregion
//#region src/jw-room-timetable.ts
const PAGE_REF = "/jwglxt/kbdy/cdkbdy_cxCdkbdyIndex.html?gnmkdm=N214515&layout=default";
const str$2 = (v) => typeof v === "string" ? v.trim() : v === void 0 || v === null ? "" : String(v);
/** 从页面 select 里解析选项。 */
function pickOptions(html, id) {
	const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`).exec(html);
	if (block === null) return {
		values: [],
		selected: ""
	};
	const values = [];
	let selected = "";
	for (const m of block[1].matchAll(/<option([^>]*)>([\s\S]*?)<\/option>/g)) {
		const attrs = m[1];
		const value = /value="([^"]*)"/.exec(attrs)?.[1] ?? "";
		const label = m[2].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
		if (value !== "" && !/^[-—]+.*选择.*[-—]+$/.test(label)) values.push({
			value,
			label
		});
		if (/selected/.test(attrs) && value !== "") selected = value;
	}
	return {
		values,
		selected
	};
}
/**
* 教学楼选项：来自 query_cxJxlList（真实接口）。
*
* 关键：lh 参数要传**楼栋代码**（如 10108），不是楼栋名「图书馆」。
* 传中文名时服务端静默返回 0 条 —— 这就是「一选教学楼就查不到」的原因。
*/
async function fetchBuildingList(client, campusId) {
	const raw = await client.request(`/jwglxt/query/query_cxJxlList.html?xqh_id=${encodeURIComponent(campusId)}&_=${Date.now()}`, { referer: PAGE_REF });
	const list = JSON.parse(raw);
	if (!Array.isArray(list)) return [];
	return list.filter((it) => str$2(it.JXLDM) !== "").map((it) => ({
		value: str$2(it.JXLDM),
		label: str$2(it.JXLMC) || str$2(it.JXLDM)
	}));
}
/** 场地页的筛选选项与当前学年学期。 */
async function fetchRoomOptions(client) {
	const html = await client.request(PAGE_REF);
	const years = pickOptions(html, "xnm");
	const terms = pickOptions(html, "xqm");
	const campuses = pickOptions(html, "xqh_id");
	const campus = campuses.selected !== "" ? campuses.selected : campuses.values[0]?.value ?? "";
	let buildings = [];
	try {
		buildings = await fetchBuildingList(client, campus);
	} catch {}
	return {
		years: years.values,
		terms: terms.values,
		campuses: campuses.values,
		buildings,
		current: {
			xnm: years.selected !== "" ? years.selected : years.values[0]?.value ?? "",
			xqm: terms.selected !== "" ? terms.selected : terms.values[0]?.value ?? "",
			campus
		}
	};
}
/** 单页上限：与班级课表一致，200 是本接口的稳定区间（500 会卡死）。 */
const ROOM_PAGE_SIZE = 200;
/**
* 查场地列表。
*
* 注意：xqh_id（校区）**必须有值**，留空时服务端返回 0 条而不是「全部校区」。
* 这是场地接口特有的行为（班级接口留空是全部），所以：
*   - 用户没选校区时，默认用页面里的第一个校区
*   - 单校区学校等效于「全部」，多校区时需要用户自己切换
*/
async function fetchRoomRows(client, filter = {}) {
	let campus = filter.campuses ?? "";
	if (campus === "") campus = (await fetchRoomOptions(client)).campuses[0]?.value ?? "";
	const base = {
		xnm: filter.xnm ?? "",
		xqm: filter.xqm ?? "",
		xqh_id: campus,
		lh: filter.buildings ?? "",
		cdbh: "",
		cdlbid: "",
		cdejlbid: "",
		kkbm_id: "",
		xb_id: "",
		kkxb_id: "",
		jg_id: "",
		cdzt: "1",
		zcd: filter.zcd ?? "",
		kbsjlyqz: "",
		cdkyzt: "",
		sydx_id: "",
		ccdm: "",
		kclbdm: "",
		sjly: "",
		_search: "false",
		time: "0",
		"queryModel.sortName": "lh,cdbh",
		"queryModel.sortOrder": "asc"
	};
	const fetchPage = async (page) => {
		const raw = await client.request("/jwglxt/kbdy/cdkbdy_cxCdkbdyList.html", {
			method: "POST",
			data: {
				...base,
				nd: String(Date.now()),
				"queryModel.showCount": String(ROOM_PAGE_SIZE),
				"queryModel.currentPage": String(page)
			},
			ajax: true,
			referer: PAGE_REF
		});
		const parsed = JSON.parse(raw);
		return {
			items: parsed.items ?? [],
			total: Number.parseInt(str$2(parsed.totalResult), 10) || 0
		};
	};
	const first = await fetchPage(1);
	const collected = [...first.items];
	const MAX_PAGES = 50;
	if (first.total > collected.length) {
		const pages = Math.ceil(first.total / ROOM_PAGE_SIZE);
		if (pages > MAX_PAGES) throw new Error(`场地数量异常（${first.total} 个），已停止加载以免数据不完整，请缩小筛选范围`);
		for (let page = 2; page <= pages; page += 1) {
			const next = await fetchPage(page);
			if (next.items.length === 0) break;
			collected.push(...next.items);
			if (collected.length >= first.total) break;
		}
	}
	const rows = [];
	for (const it of collected) {
		const cdId = str$2(it.cd_id);
		if (cdId === "") continue;
		rows.push({
			cd_id: cdId,
			name: str$2(it.cdmc),
			cdbh: str$2(it.cdbh),
			building: str$2(it.lh),
			category: str$2(it.cdlbmc),
			seats: str$2(it.zws) || str$2(it.kszws),
			xqh_id: str$2(it.xqh_id),
			campus: str$2(it.xqmc),
			college: str$2(it.jgmc),
			xnm: str$2(it.xnm),
			xqm: str$2(it.xqm),
			xnmc: str$2(it.xnmc),
			xqmmc: str$2(it.xqmmc)
		});
	}
	return rows;
}
/**
* 场地课表（原始 kbList）。
*
* 传 zcd 时只返回该周（或该区间）实际发生的课，且每门课的 zcd
* 会被服务端改写成「N周」；不传则返回整学期课程与完整周次（如「3-17周(单)」）。
*/
async function fetchRoomTimetableRaw(client, row, zcd = "") {
	const data = {
		xnm: row.xnm,
		xqm: row.xqm,
		xnmc: row.xnmc,
		xqmmc: row.xqmmc,
		cd_id: row.cd_id,
		cdlbmc: row.category,
		cdmc: row.name,
		bz: "",
		xqh_id: row.xqh_id,
		zws: row.seats,
		zcd,
		kbsjlyqz: "",
		ccdm: "",
		cdbh: row.cdbh,
		zxszjjs: "false",
		kzlx: "ck",
		lh: row.building,
		xqmc: row.campus,
		kclbdm: "",
		sjly: "",
		"xszd[kch]": "true",
		"xszd[sj]": "true",
		"xszd[kc]": "true",
		"xszd[js]": "true",
		"xszd[fx]": "false",
		"xszd[jszc]": "false",
		"xszd[jxb]": "false",
		"xszd[jxbzc]": "true",
		"xszd[kcxzjc]": "false",
		"xszd[jxbrs]": "false",
		"xszd[xkrs]": "false",
		"xszd[khfs]": "false",
		"xszd[cdjyxx]": "false",
		"xszd[zxxx]": "false",
		"xszd[xkbz]": "false",
		"xszd[kcxszc]": "false",
		"xszd[zxs]": "false",
		"xszd[zzrl]": "false",
		"xszd[kczxs]": "false",
		"xszd[ksfs]": "false"
	};
	return client.requestJson("/jwglxt/kbdy/cdkbdy_cxCdKb.html", {
		method: "POST",
		data,
		referer: PAGE_REF
	});
}
//#endregion
//#region src/jw-teacher-timetable.ts
const TEACHER_PAGE_REF = "/jwglxt/kbdy/jskbdy_cxJskbdyIndex.html?gnmkdm=N214510&layout=default";
function str$1(value) {
	return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}
function toRow(item) {
	return {
		jgh: str$1(item.jgh).trim(),
		jghId: str$1(item.jgh_id).trim(),
		name: str$1(item.xm).trim(),
		college: str$1(item.jgmc).trim(),
		collegeId: str$1(item.jg_id).trim()
	};
}
/**
* 教师名册。按 totalResult 翻页拉全，不截断：
* 少返回老师会让「查不到某位老师」，比慢一点更糟。
*/
async function fetchTeacherRows(client, term) {
	const fetchPage = async (page) => {
		const raw = await client.request("/jwglxt/kbdy/jskbdy_cxJskbdyList.html?gnmkdm=N214510", {
			method: "POST",
			ajax: true,
			referer: TEACHER_PAGE_REF,
			data: {
				jgh: "",
				xnm: term.xnm,
				xqm: term.xqm,
				zcm: "",
				jsxb_id: "",
				jg_id: "",
				xqh_id: "",
				kkxb_id: "",
				kkbm_id: "",
				xzzw: "",
				tsxxkcxbj: "",
				xsdm: "",
				sfwp: "",
				zxsypkjs: "false",
				kclxdm: "",
				kclbdm: "",
				zs: "",
				yf: "",
				jsdm_query: "",
				kbsjlyqz: "",
				xb_id: "",
				xsxy: "",
				ccdm: "",
				rkxy_id: "",
				drcx_id: "",
				jzglbm: "",
				_search: "false",
				nd: String(Date.now()),
				time: "0",
				"queryModel.showCount": String(400),
				"queryModel.currentPage": String(page),
				"queryModel.sortName": " ",
				"queryModel.sortOrder": "asc"
			}
		});
		const parsed = JSON.parse(raw);
		return {
			rows: (parsed.items ?? []).map(toRow).filter((row) => row.jgh !== "" && row.jghId !== ""),
			total: Number.parseInt(str$1(parsed.totalResult), 10) || 0
		};
	};
	const first = await fetchPage(1);
	const total = first.total;
	const pages = Math.max(1, Math.ceil(total / 400));
	if (pages > 10) throw new Error(`教师人数异常（${total} 人），已停止加载以免名册不完整，请稍后重试`);
	const rest = [];
	for (let page = 2; page <= pages; page += 1) {
		const next = await fetchPage(page);
		if (next.rows.length === 0) break;
		rest.push(...next.rows);
	}
	const seen = /* @__PURE__ */ new Set();
	const out = [];
	for (const row of [...first.rows, ...rest]) {
		if (seen.has(row.jgh)) continue;
		seen.add(row.jgh);
		out.push(row);
	}
	return out;
}
/**
* 名册缓存：**跟随所选学年学期**，会话内复用。
*
* 教务这个接口是「任课教师列表」，按学期过滤：2026 有 277 人、2025 有 239 人、
* 2024 及更早整体没数据。交互就是「先选学期 → 列出该学期老师」，
* 所以名册必须按所选学期取，不能跨学期合并，否则名单和学期对不上。
*/
const rosterCache = /* @__PURE__ */ new Map();
const ROSTER_TTL_MS = 6e5;
async function fetchTeacherRoster(client, term) {
	const key = `${term.xnm}\u0000${term.xqm}`;
	const hit = rosterCache.get(key);
	if (hit !== void 0 && Date.now() - hit.at < ROSTER_TTL_MS) return hit.rows;
	const rows = await fetchTeacherRows(client, term);
	if (rows.length > 0) rosterCache.set(key, {
		rows,
		at: Date.now()
	});
	return rows;
}
/** 指定老师的课表（原始 kbList）。学期显示名由调用方按所选学期给出。 */
async function fetchTeacherTimetableRaw(client, teacher, term) {
	return client.requestJson("/jwglxt/kbdy/jskbdy_cxJsKb.html?gnmkdm=N214510", {
		method: "POST",
		referer: TEACHER_PAGE_REF,
		data: {
			xqh_id: "101",
			xnm: term.xnm,
			xqm: term.xqm,
			jgh_id: teacher.jghId,
			xnmc: term.xnmc,
			xqmmc: term.xqmmc,
			jgmc: teacher.college,
			xm: teacher.name,
			jgh: teacher.jgh,
			rkxy: "",
			zs: "",
			xsdm: "",
			kclxdm: "",
			kclbdm: "",
			kbsjlyqz: "",
			kkbm_id: "",
			zxszjjs: "false",
			djsktkb: "0",
			bxscxkc: "0",
			xsewkbnr: "0",
			sfwp: "",
			zxsypkjs: "false",
			yf: "",
			ccdm: "",
			rkxy_id: "",
			kzlx: "ck",
			"xszd[kch]": "false",
			"xszd[sj]": "true",
			"xszd[cd]": "true",
			"xszd[fx]": "false",
			"xszd[jxb]": "false",
			"xszd[jxbzc]": "true",
			"xszd[kcxzjc]": "false",
			"xszd[jxbrs]": "false",
			"xszd[xkrs]": "false",
			"xszd[khfs]": "false",
			"xszd[xkbz]": "false",
			"xszd[zxxx]": "false",
			"xszd[kcxszc]": "false",
			"xszd[zxs]": "false",
			"xszd[cxbj]": "false",
			"xszd[zzrl]": "false",
			"xszd[bkmc]": "false",
			"xszd[xq]": "false",
			"xszd[kczxs]": "false",
			"xszd[ksfs]": "false"
		}
	});
}
//#endregion
//#region src/jw-credentials.ts
/**
* 本校（教务平台）账号密码的持久化存储 —— Host 端。
*
* 为什么放 Host 而不是浏览器：
* - 教务登录要拿 Cookie 会话，密码不该下发到页面；
* - 浏览器 localStorage 同源其它脚本可读，写盘 + 仅本机接口暴露更可控；
* - 后续「教师工作」会加很多教务功能，都从这里取同一份凭据。
*
* 存储位置跟随 Profile（与服务偏好同目录），换端口或重启都还在。
* 文件权限收到 0o600，只允许当前用户读取。
*/
const JW_CREDENTIALS_FILE = ".dsh-jw-credentials.json";
/**
* 解析当前运行所在的 Profile 目录。
*
* 优先级：
*   1. DSH_PROFILE_DIR —— 宿主注入的权威值，运行在哪个 profile 就用哪个
*   2. 按可执行文件名推断：DSH Desktop 跑在 profiles/desktop，Web 跑在 profiles/web
*   3. 最后才退回 profiles/desktop
*
* 之前写死回退到 'web'，导致 Desktop 版读到的是 Web 版那份凭据，
* 表现为「设置里明明登录过，却像换了账号」。
*/
function resolveProfileDir$2() {
	const injected = process.env.DSH_PROFILE_DIR;
	if (typeof injected === "string" && injected.trim() !== "") return resolve(injected.trim());
	const base = resolve(homedir(), ".dsh", "profiles");
	const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== void 0;
	return resolve(base, looksDesktop ? "desktop" : "web");
}
/** 凭据文件路径：跟随当前运行的 Profile。 */
function jwCredentialsPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir$2(), JW_CREDENTIALS_FILE);
}
function cleanField$2(value) {
	if (typeof value !== "string") return void 0;
	const text = value.trim();
	if (text === "" || text.length > 200) return void 0;
	if (/[\r\n]/.test(text)) return void 0;
	return text;
}
/** 校验来自 HTTP 的凭据写入请求。 */
function parseJwCredentials(value) {
	if (value === null || typeof value !== "object") return void 0;
	const record = value;
	const username = cleanField$2(record.username);
	const rawPassword = typeof record.password === "string" ? record.password : void 0;
	if (rawPassword === void 0 || rawPassword === "" || rawPassword.length > 200) return void 0;
	if (/[\r\n]/.test(rawPassword)) return void 0;
	if (username === void 0) return void 0;
	return {
		username,
		password: rawPassword
	};
}
async function readJwCredentials(path = jwCredentialsPath()) {
	try {
		const parsed = JSON.parse(await readFile(path, "utf8"));
		if (parsed === null || typeof parsed !== "object") return void 0;
		const record = parsed;
		const credentials = parseJwCredentials(record);
		if (credentials === void 0) return void 0;
		return {
			...credentials,
			exists: true,
			updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : ""
		};
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		return;
	}
}
/**
* 临时文件路径。
*
* 名字里**不能再加点前缀** —— 目标文件名本身就以点开头
*（`.dsh-jw-credentials.json`），原来写成 `.${basename(path)}...`
* 会得到 `..dsh-jw-credentials.json.xxx.tmp`，即**以 `..` 开头**的名字。
* 这种名字 Windows 的 `rename` 会直接拒绝（EPERM: operation not permitted），
* 于是保存凭据必然失败，界面上就是那条 rename 报错。
*
* 现在把临时文件名放在目标目录下、用明确的前缀，不再依赖目标文件名。
*/
function temporaryPath$3(path) {
	return join(dirname(path), `.dsh-tmp-${process.pid}-${randomUUID()}.json`);
}
let writeQueue$4 = Promise.resolve();
/**
* 落位：优先用 rename（原子操作），失败则退化为「直接写目标文件」。
*
* Windows 上目标文件被其他进程占用（比如杀软扫描、编辑器持有句柄）时
* rename 会 EPERM。这时直接写覆盖，虽然失去了原子性，
* 但至少能把凭据存下来 —— 凭据是小文件，覆盖写不会出现半截内容。
*/
async function replaceFile$1(temporary, path, content) {
	try {
		await rename(temporary, path);
		return;
	} catch {}
	try {
		await writeFile(temporary, content, "utf8");
		await chmod(temporary, 384).catch(() => {});
	} catch {}
	try {
		await unlink(temporary).catch(() => {});
	} finally {
		await writeFile(path, content, "utf8");
	}
}
async function writeJwCredentials(credentials, path = jwCredentialsPath()) {
	const stored = {
		version: 1,
		username: credentials.username,
		password: credentials.password,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	const content = `${JSON.stringify(stored, null, 2)}\n`;
	writeQueue$4 = writeQueue$4.then(async () => {
		await mkdir(dirname(path), { recursive: true });
		const temporary = temporaryPath$3(path);
		await writeFile(temporary, content, "utf8");
		try {
			await chmod(temporary, 384);
		} catch {}
		await replaceFile$1(temporary, path, content);
	});
	await writeQueue$4;
}
async function clearJwCredentials(path = jwCredentialsPath()) {
	writeQueue$4 = writeQueue$4.then(async () => {
		try {
			await unlink(path);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	});
	await writeQueue$4;
}
//#endregion
//#region src/jw-grades.ts
const EMPTY_GRADE_FILTER = {
	termFrom: "",
	termTo: "",
	campus: "",
	college: "",
	grade: "",
	major: "",
	classNames: [],
	statusKind: "",
	atSchool: "",
	studentKind: "",
	studentNo: "",
	name: "",
	graduated: false,
	graduationYear: "",
	course: "",
	teacher: "",
	failingOnly: true
};
/** 把任意值转成展示用字符串；null/undefined → 空串。 */
function text(value) {
	if (value === void 0 || value === null) return "";
	return String(value);
}
/** 把服务端一条记录转成界面用的结构。 */
function toGradeRow(raw) {
	let gender = text(raw.xb).trim();
	if (gender === "") {
		const code = text(raw.xbm).trim();
		if (code === "1") gender = "男";
		else if (code === "2") gender = "女";
	}
	const finalScore = text(raw.zgcj) !== "" ? text(raw.zgcj) : text(raw.zgbfzcj);
	return {
		studentNo: text(raw.xh),
		name: text(raw.xm),
		gender,
		idCard: text(raw.zjhm),
		className: text(raw.bj),
		major: text(raw.zymc),
		college: text(raw.jgmc),
		grade: text(raw.njmc),
		course: text(raw.kcmc),
		credit: text(raw.xf),
		finalScore,
		gpa: text(raw.jd),
		makeupScore: text(raw.bkcj),
		retakeScore: text(raw.cxcj),
		examType: text(raw.cjxzm) !== "" ? text(raw.cjxzm) : text(raw.cjxm),
		teacher: text(raw.jsxm),
		voided: text(raw.zfztmc),
		year: text(raw.xnmmc),
		term: text(raw.xqmmc),
		courseType: text(raw.kcxzmc),
		degreeCourse: text(raw.sfxwkc)
	};
}
/** 挂科区间：0 ≤ 成绩 < 60。 */
const FAILING_RANGE = {
	left: "0",
	leftOperator: ">=",
	right: "60",
	rightOperator: "<"
};
/**
* 组装请求参数。
*
* 参数名必须与学校前端 `paramMap()` 一致 —— 少一个都可能返回
* 「系统运行异常」，所以这里把整套字段都带上，空值也发。
*/
function gradeQueryParams(filter, pageNum, pageSize = 200) {
	const range = filter.failingOnly ? FAILING_RANGE : void 0;
	return {
		xnxq_s: filter.termFrom,
		xnxq_e: filter.termTo,
		xqh_id: filter.campus,
		jg_id: filter.college,
		xb_id: "",
		kkxb_id: "",
		zyh_id: filter.major,
		njdm_id: filter.grade,
		bh_id: filter.classNames[0] ?? "",
		sydm: "",
		xh: filter.studentNo,
		xm: filter.name,
		tjgx: "0",
		zfzt: "0",
		xjzt: "",
		zczt: "",
		sfzx: filter.atSchool,
		cjbj: "",
		kcmc: filter.course,
		kch: "",
		cjbz: "",
		kcxzarr: "",
		kclbarr: "",
		xslbdm: filter.studentKind,
		jsxm: filter.teacher,
		xjztdm: filter.statusKind,
		xz: "",
		cxfkxskz: "0",
		sfxscx: "1",
		cjxzm: "zdz",
		tjcjks: range?.left ?? "",
		tjcjjs: range?.right ?? "",
		lbj: range === void 0 ? "01" : range.leftOperator === ">=" ? "01" : "02",
		rbj: range === void 0 ? "01" : range.rightOperator === "<=" ? "01" : "02",
		xsbj: "",
		kkbm_id: "",
		khfsdm: "",
		zyfx_id: "",
		sfbys: filter.graduated ? "bys" : "",
		bynf: filter.graduated ? filter.graduationYear : "",
		kch1: "",
		kcgsarr: "",
		sfztjxwk: "",
		pyccdm: "",
		_search: "false",
		nd: String(Date.now()),
		"queryModel.showCount": String(pageSize),
		"queryModel.currentPage": String(pageNum),
		"queryModel.sortName": "xh,xnmmc,xqmmc",
		"queryModel.sortOrder": "asc",
		time: "0"
	};
}
/** 查一页成绩。 */
async function fetchGradePage(client, filter, pageNum, pageSize = 200) {
	const payload = await client.requestJson("/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?doType=query&gnmkdm=N309003", {
		method: "POST",
		data: gradeQueryParams(filter, pageNum, pageSize),
		referer: "https://jw.shzvce.cn:6081/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?gnmkdm=N309003&layout=default"
	});
	const items = payload.items ?? [];
	return {
		rows: items.map(toGradeRow),
		total: payload.totalCount ?? items.length,
		totalPage: payload.totalPage ?? 1,
		pageNum: payload.currentPage ?? pageNum,
		pageSize
	};
}
/**
* 从成绩页 HTML 里解析某个 `<select>` 的选项。
*
* 为什么不硬编码：学年学期有 52 项、学生类别 25 项，学校随时会加。
* 直接读页面上的 `<select>` 才能自动跟上。
* `id` 与参数名的对应见 GRADE_META_SELECTS。
*/
function parseSelectOptions(html, id) {
	const block = new RegExp(`<select[^>]*id="${id}"[^>]*>([\\s\\S]*?)</select>`, "i").exec(html);
	if (block === null) return [];
	const options = [];
	for (const match of block[1].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)<\/option>/g)) {
		const value = match[1] ?? "";
		const label = (match[2] ?? "").trim();
		if (value === "") continue;
		options.push({
			value,
			label: label === "" ? value : label
		});
	}
	return options;
}
/** 各字典对应的 select id（实测取自成绩页）。 */
const GRADE_META_SELECTS = {
	terms: "xnxq_s",
	campuses: "xqh_id",
	colleges: "jg_id",
	grades: "njdm_id",
	statusKinds: "xjztdm",
	atSchool: "sfzx",
	studentKinds: "xslbdm",
	graduationYears: "bynf_cx"
};
/**
* 从首页 HTML 里解析该账号的角色列表。
*
* 角色的来源是右上角那个「角色切换」下拉（`#jsqhUl`），
* 服务端已经把**这个账号拥有的全部角色**渲染好了：
*
* ```html
* <ul id="jsqhUl">
*   <li><a class="zh" href="#"> 教师 <span class="glyphicon-ok"></span></a></li>
*   <li><a class="zh" data-jsdm="bzr" href="...jsdm=bzr..."> 班主任 </a></li>
* </ul>
* ```
*
* - 中文名取 `<a class="zh">` 的文字
* - 角色码取 `data-jsdm`；没有这个属性的那个是当前角色，回落到 `fallbackCode`
* - 带 `glyphicon-ok` 的是当前角色
*/
function parseRoles(html, fallbackCode = "js") {
	const block = /id="jsqhUl"([\s\S]*?)<\/ul>/.exec(html);
	if (block === null) return [];
	const roles = [];
	const seen = /* @__PURE__ */ new Set();
	for (const li of block[1].matchAll(/<li>([\s\S]*?)<\/li>/g)) {
		const body = li[1];
		const zh = /class="zh"[^>]*>([\s\S]*?)<\/a>/.exec(body);
		const name = zh === null ? "" : zh[1].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
		if (name === "") continue;
		const codeMatch = /data-jsdm="([^"]+)"/.exec(body);
		const code = codeMatch === null ? fallbackCode : codeMatch[1];
		if (seen.has(code)) continue;
		seen.add(code);
		roles.push({
			code,
			name,
			current: /glyphicon-ok/.test(body),
			canQueryGrades: true,
			isTeacher: code === "js" || name === "教师",
			classCount: 0
		});
	}
	return roles;
}
/**
* 取当前账号的角色列表，并标出哪些能查成绩。
*
* 做法：先按当前角色读一次首页拿到角色表，再逐个角色读一次首页，
* 看哪个角色的菜单里有成绩查询（`N309003`）。
* 角色数量一般就两三个，多几次请求可以接受；结果由前端缓存。
*/
async function fetchJwRoles(client, currentRole) {
	const base = "https://jw.shzvce.cn:6081";
	const referer = `${base}/jwglxt/xtgl/login_slogin.html`;
	const readHome = async (role) => client.request(`/jwglxt/xtgl/index_initMenu.html?jsdm=${encodeURIComponent(role)}`, { referer });
	const roles = parseRoles(await readHome(currentRole), currentRole);
	if (roles.length === 0) return [];
	const gradeReferer = `${base}/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?gnmkdm=N309003&layout=default`;
	const ajaxHeaders = { "X-Requested-With": "XMLHttpRequest" };
	for (const role of roles) try {
		await client.useRole(role.code);
		let raw = [];
		try {
			raw = await client.requestJson(`/jwglxt/xtgl/comm_cxBjdmList.html?_=${Date.now()}&gnmkdm=N309003`, {
				headers: ajaxHeaders,
				referer: gradeReferer
			});
		} catch {
			raw = [];
		}
		role.classCount = raw.length;
		role.canQueryGrades = raw.length > 0;
	} catch {
		role.canQueryGrades = false;
		role.classCount = 0;
	}
	await client.useRole(currentRole);
	return roles;
}
/** 取筛选项字典：读一次成绩页，把各下拉的选项抠出来。 */
async function fetchGradeMeta(client) {
	const html = await client.request("/jwglxt/cxxscj/cxxscj_cxXscjIndex.html?gnmkdm=N309003&layout=default", { referer: "https://jw.shzvce.cn:6081/jwglxt/xtgl/index_initMenu.html?jsdm=bzr" });
	const meta = {};
	for (const [key, id] of Object.entries(GRADE_META_SELECTS)) meta[key] = parseSelectOptions(html, id);
	return meta;
}
/**
* 取级联选项，**逐级往下放**。
*
* 需求：先选学院 → 才出年级 → 选年级 → 才出专业 → 选专业 → 才出班级。
* 前面没选完，后面的下拉就是空的（不给「全部」）。
*
* **不做校区这一级**：学校目前只有一个校区（本校区），上游学院接口
* 虽然认 `xqh_id`，但选了没有任何收窄效果，放在最前只是白多一次点击。
*
* 上游能提供的过滤能力（实测，教师角色）：
*   `comm_cxJgdmList`（学院） 返回全部学院。
*   `comm_cxZydmList`（专业） 只认 `jg_id`，**不认 njdm_id** —— 没法按年级收窄。
*   `comm_cxBjdmList`（班级） 认 `jg_id` + `njdm_id` + `zyh_id`。
*
* 年级和专业都不走通用接口，而是**从该学院的班级数据反推**：
* 班级记录同时带 `njdm_id` 和 `zyh_id`，正好能还原
*「这个学院有哪些年级」「这个年级开了哪些专业」。
*
* 拿不到就返回空数组 —— 级联是辅助，不该拖垮主流程。
*/
async function fetchGradeCascade(client, input) {
	const referer = "https://jw.shzvce.cn:6081/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?gnmkdm=N309003&layout=default";
	const headers = { "X-Requested-With": "XMLHttpRequest" };
	/** 打一次上游接口；任何失败都当空数组，不影响其它级。 */
	const query = async (path, params) => {
		const search = new URLSearchParams({
			...params,
			_: String(Date.now()),
			gnmkdm: "N309003"
		});
		try {
			return await client.requestJson(`/jwglxt/xtgl/${path}?${search.toString()}`, {
				headers,
				referer
			});
		} catch {
			return [];
		}
	};
	const colleges = [];
	const grades = [];
	const majors = [];
	const classes = [];
	const rawColleges = await query("comm_cxJgdmList.html", {});
	const allClasses = await query("comm_cxBjdmList.html", {});
	const teachingColleges = /* @__PURE__ */ new Set();
	for (const item of allClasses) {
		const jg = text(item.jg_id);
		if (jg !== "") teachingColleges.add(jg);
	}
	for (const item of rawColleges) {
		const record = item;
		const value = text(record.jg_id);
		const label = text(record.jgmc);
		if (value === "" || label === "") continue;
		if (teachingColleges.size > 0 && !teachingColleges.has(value)) continue;
		colleges.push({
			value,
			label
		});
	}
	colleges.sort((a, b) => a.label.localeCompare(b.label, "zh-Hans-CN"));
	if (input.college === "") return {
		colleges,
		grades,
		majors,
		classes
	};
	const collegeClasses = await query("comm_cxBjdmList.html", { jg_id: input.college });
	const seenGrade = /* @__PURE__ */ new Set();
	for (const item of collegeClasses) {
		const record = item;
		const value = text(record.njdm_id);
		const label = text(record.njmc) !== "" ? text(record.njmc) : value;
		if (value === "" || seenGrade.has(value)) continue;
		seenGrade.add(value);
		grades.push({
			value,
			label
		});
	}
	grades.sort((a, b) => b.value.localeCompare(a.value));
	if (input.grade === "") return {
		colleges,
		grades,
		majors,
		classes
	};
	const seenMajor = /* @__PURE__ */ new Set();
	for (const item of collegeClasses) {
		const record = item;
		if (text(record.njdm_id) !== input.grade) continue;
		const value = text(record.zyh_id);
		const label = text(record.zymc);
		if (value === "" || label === "" || seenMajor.has(value)) continue;
		seenMajor.add(value);
		majors.push({
			value,
			label
		});
	}
	if (majors.length === 0) for (const item of await query("comm_cxZydmList.html", { jg_id: input.college })) {
		const record = item;
		const value = text(record.zyh_id);
		const label = text(record.zymc);
		if (value !== "" && label !== "") majors.push({
			value,
			label
		});
	}
	majors.sort((a, b) => a.label.localeCompare(b.label, "zh-Hans-CN"));
	if (input.grade === "") return {
		colleges,
		grades,
		majors,
		classes
	};
	const known = /* @__PURE__ */ new Set();
	for (const item of collegeClasses) {
		const record = item;
		const value = text(record.bh_id);
		const label = text(record.bj);
		if (value === "" || label === "" || known.has(value)) continue;
		if (text(record.njdm_id) !== input.grade) continue;
		if (input.major !== "" && text(record.zyh_id) !== input.major) continue;
		known.add(value);
		classes.push({
			value,
			label
		});
	}
	const FILL_PAGE_SIZE = 100;
	if (input.includeGraduated === true) try {
		const payload = await client.requestJson("/jwglxt/cxxscj/cxxscj_cxXScjIndex.html?doType=query&gnmkdm=N309003", {
			method: "POST",
			data: gradeQueryParams({
				...EMPTY_GRADE_FILTER,
				college: input.college,
				grade: input.grade,
				major: input.major,
				failingOnly: false
			}, 1, FILL_PAGE_SIZE),
			referer
		});
		for (const row of payload.items ?? []) {
			const value = text(row.bh_id);
			const label = text(row.bj);
			if (value === "" || label === "" || known.has(value)) continue;
			known.add(value);
			classes.push({
				value,
				label
			});
		}
	} catch {}
	classes.sort((a, b) => a.label.localeCompare(b.label, "zh-Hans-CN"));
	return {
		colleges,
		grades,
		majors,
		classes
	};
}
//#endregion
//#region src/jw-session-store.ts
/**
* 教务会话（Cookie）的持久化存储 —— Host 端。
*
* 目的：像浏览器一样「登录一次，重启后仍是登录态」。
* 启动时不立刻用账号密码登录，而是先拿这里存下的 Cookie 去教务验一下：
*   - 还有效 → 直接复用，完全不触发登录
*   - 已失效（教务重启/超时/改密码）→ 才回落到账号密码登录
*
* 安全：
*   - 只存 Cookie（JSESSIONID + route），不含账号密码；
*   - 文件权限 0o600，与凭据文件同目录；
*   - 写盘用临时文件 + rename，避免半截文件；
*   - 内容损坏一律当作「没有会话」，退回正常登录，不让用户卡住。
*/
const JW_SESSION_FILE = ".dsh-jw-session.json";
/** 会话文件与凭据文件放同一目录，跟随当前 Profile。 */
function jwSessionPath(profileDir) {
	return resolve(dirname(jwCredentialsPath(profileDir)), JW_SESSION_FILE);
}
function cleanCookies(value) {
	if (value === null || typeof value !== "object") return void 0;
	const out = {};
	for (const [key, raw] of Object.entries(value)) {
		const name = key.trim();
		if (name === "" || /[\r\n;]/.test(name)) continue;
		if (typeof raw !== "string" || raw === "" || /[\r\n]/.test(raw)) continue;
		out[name] = raw;
	}
	return Object.keys(out).length === 0 ? void 0 : out;
}
async function readJwSession(path = jwSessionPath()) {
	try {
		const parsed = JSON.parse(await readFile(path, "utf8"));
		if (parsed === null || typeof parsed !== "object") return void 0;
		const record = parsed;
		const cookies = cleanCookies(record.cookies);
		if (cookies === void 0) return void 0;
		const username = typeof record.username === "string" ? record.username.trim() : "";
		if (username === "") return void 0;
		return {
			username,
			cookies,
			savedAt: typeof record.savedAt === "string" ? record.savedAt : ""
		};
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		return;
	}
}
function temporaryPath$2(path) {
	return join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
}
let writeQueue$3 = Promise.resolve();
async function writeJwSession(username, cookies, path = jwSessionPath()) {
	const cleaned = cleanCookies(cookies);
	if (cleaned === void 0 || username.trim() === "") return;
	const stored = {
		version: 1,
		username: username.trim(),
		cookies: cleaned,
		savedAt: (/* @__PURE__ */ new Date()).toISOString()
	};
	writeQueue$3 = writeQueue$3.then(async () => {
		await mkdir(dirname(path), { recursive: true });
		const temporary = temporaryPath$2(path);
		await writeFile(temporary, `${JSON.stringify(stored, null, 2)}\n`, "utf8");
		try {
			await chmod(temporary, 384);
		} catch {}
		await rename(temporary, path);
	});
	await writeQueue$3;
}
async function clearJwSession(path = jwSessionPath()) {
	writeQueue$3 = writeQueue$3.then(async () => {
		try {
			await unlink(path);
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
	});
	await writeQueue$3;
}
//#endregion
//#region src/jw-session.ts
/**
* 教务数据会话管理 —— Host 端。
*
* 一个进程内维护一份教务登录态，供浏览器端通过 REST 取数据。
*
* 凭据只来自用户在「设置 → 本校账号密码」里保存的那一份：
* 代码里**不含任何预置账号或密码**，首次使用时由用户自己填写。
* 密码始终留在 Host 进程内，绝不下发到浏览器。
*/
/** 未配置教务凭据时抛出，前端据此弹出账号密码输入框。 */
var JwCredentialsMissingError = class extends Error {
	constructor() {
		super("尚未配置本校教务账号密码");
		this.name = "JwCredentialsMissingError";
	}
};
/**
* 把一条教务课程展开成「每一节一个格子」。
*
* 教务给的是跨节区间（如 jcs="3-6" 表示第 3 到第 6 节连上），
* 按产品要求不做合并单元格，而是每一节都放同样的内容。
* 「单/双周」不影响展开方式，仍按区间铺满，周次信息保留在文字上。
*/
function expandCourses(list) {
	const cells = [];
	for (const item of list) {
		const course = (item.kcmc ?? "").trim();
		if (course === "") continue;
		const weekday = Number.parseInt(item.xqj ?? "", 10);
		if (!Number.isFinite(weekday) || weekday < 1 || weekday > 7) continue;
		const range = /^(\d+)\s*-\s*(\d+)$/.exec((item.jcs ?? "").trim());
		const first = range === null ? Number.parseInt(item.jcs ?? "", 10) : Number.parseInt(range[1], 10);
		const last = range === null ? first : Number.parseInt(range[2], 10);
		if (!Number.isFinite(first)) continue;
		const room = (item.cdmc ?? "").trim();
		const weeks = (item.zcd ?? "").trim();
		const classes = (item.jxbzc ?? "").trim();
		const teacher = (item.xm ?? item.jsxm ?? "").trim();
		for (let section = first; section <= (Number.isFinite(last) ? last : first); section += 1) cells.push({
			course,
			room,
			weeks,
			classes,
			weekday,
			section,
			teacher
		});
	}
	return cells;
}
/** 进程内的单例会话。 */
var JwSessionStore = class JwSessionStore {
	client;
	signature = "";
	termCache;
	/** 上一次登录失败的原因，用于给前端更准确的提示。 */
	lastError = "";
	/**
	* 当前会话处在哪个角色。
	*
	* 教务是「一次登录、按角色切换」：同一个会话里，教师课表要 `js`，
	* 成绩查询要 `bzr`。切错了接口会一直卡到超时（服务端不报错）。
	* 记住当前角色，避免每次请求都白切一次。
	*/
	activeRole = "js";
	/**
	* 角色列表缓存。
	*
	* 角色是账号属性，一次运行内不会变；而探测要按角色逐个读首页，
	* 没必要每次进页面都跑一遍。登录成功时清空。
	*/
	roleCache;
	/**
	* 解析当前生效的凭据。
	*
	* 只认设置页保存过的那一份。代码里没有预置账号，
	* 没配置就抛 JwCredentialsMissingError，让前端弹窗请用户填写。
	*/
	async resolveConfig(config) {
		if (config !== void 0) return config;
		const stored = await readJwCredentials();
		if (stored !== void 0) return {
			enabled: true,
			username: stored.username,
			password: stored.password
		};
		throw new JwCredentialsMissingError();
	}
	/**
	* 内存里的客户端「多久没用过」就值得先探测一次。
	*
	* 为什么需要这个：教务会话会超时（也可能被别处登录踢掉），
	* 但内存里的 JwClient 不会自己知道。如果一直无脑复用，
	* 就会出现「明明保存了密码，却一直提示会话已失效」——
	* 而且点多少次刷新都没用，因为每次都在复用一个死会话。
	*
	* 5 分钟是个折中：太短会频繁探测（每次都多一个 HTTP 往返），
	* 太长则用户隔一会儿回来就会撞上过期。
	*/
	static PROBE_AFTER_MS = 3e5;
	/**
	* 确保有可用会话。
	*
	* 顺序刻意这样排，为的是「重启后保持登录」：
	*   1. 内存里已有同账号的客户端 → 先看它多久没用了
	*        刚用过（< 5 分钟）→ 直接复用，不探测（省一次往返）
	*        久未使用          → 先 isSessionValid() 探一下
	*          有效 → 复用；无效 → 丢掉，落到第 2 步
	*   2. 磁盘上有同账号的 Cookie → 恢复后探测是否仍有效
	*        有效   → 直接复用，全程不碰账号密码
	*        无效   → 清掉，落到第 3 步
	*   3. 用账号密码登录，成功后把 Cookie 写盘，供下次启动复用
	*
	* 所以只有「会话真的过期/被清」时才会重新登录，符合浏览器式的体验。
	*/
	async ensure(config) {
		const signature = `${config.username}\u0000${config.password}`;
		if (this.client !== void 0 && this.signature === signature) {
			if (Date.now() - this.client.lastSuccessAt < JwSessionStore.PROBE_AFTER_MS) return this.client;
			if (await this.client.isSessionValid()) return this.client;
			this.invalidate();
		}
		if (this.client === void 0) {
			const stored = await readJwSession();
			if (stored !== void 0 && stored.username === config.username) {
				const reuse = new JwClient();
				reuse.restoreCookies(stored.cookies);
				if (await reuse.isSessionValid()) {
					this.client = reuse;
					this.signature = signature;
					this.termCache = void 0;
					this.lastError = "";
					this.watchCookies(config.username, reuse);
					return reuse;
				}
				await clearJwSession();
			}
		}
		const client = new JwClient();
		try {
			await client.login(config.username, config.password);
			await client.useRole("js");
			this.activeRole = "js";
		} catch (error) {
			this.lastError = error instanceof Error ? error.message : String(error);
			throw error;
		}
		this.client = client;
		this.signature = signature;
		this.termCache = void 0;
		this.roleCache = void 0;
		this.lastError = "";
		this.watchCookies(config.username, client);
		await this.persistSession(config.username, client);
		return client;
	}
	/**
	* 确保会话处在指定角色。
	*
	* 教务是「一次登录、按角色切换」：教师课表要 `js`，成绩查询要 `bzr`。
	* 切错了接口会一直卡到超时（服务端既不报错也不给数据），
	* 所以每次取数前都要确认角色对。
	*
	* 已经是目标角色就跳过 —— 切角色本身是一次 HTTP 往返。
	*/
	async switchRole(client, role) {
		if (this.activeRole === role) return;
		await client.useRole(role);
		this.activeRole = role;
	}
	/**
	* 取当前账号的角色列表。
	*
	* 结果缓存到下次登录为止 —— 角色是账号属性，一次运行内不会变，
	* 而探测要按角色逐个读首页，没必要每次进页面都跑一遍。
	*/
	async roles(input) {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			if (this.roleCache !== void 0) return this.roleCache;
			const list = await fetchJwRoles(client, this.activeRole);
			this.activeRole = "js";
			this.roleCache = list;
			return list;
		});
	}
	/** 让客户端在 Cookie 变化时自动回写磁盘。 */
	watchCookies(username, client) {
		client.onCookiesChanged = () => {
			this.persistSession(username, client);
		};
	}
	/** 把当前 Cookie 写盘。失败不影响本次使用，只是下次要重新登录。 */
	async persistSession(username, client) {
		try {
			await writeJwSession(username, client.exportCookies());
		} catch {}
	}
	/** 登录失败时清掉坏会话，下次重新尝试。 */
	invalidate() {
		this.client = void 0;
		this.signature = "";
		this.termCache = void 0;
	}
	/**
	* 带自动重登的取数。
	*
	* 所有课表/选项类接口都走这里，而不是直接 `ensure()` + 请求：
	*
	*   try  取数
	*   catch 如果错误是「会话已失效」→ 丢掉死会话、重新登录、再取一次
	*
	* 为什么值得这么做：用户已经把密码存下来了，重新登录是秒级的、
	* 完全在后台完成。让他看到「会话已失效，请重新登录」然后发现自己
	* 根本没有「重新登录」的按钮（因为密码早就存好了），是纯粹的挫败。
	*
	* 只对 JwSessionExpiredError 重试**一次**：
	*   - 密码错 → 不是这个错误类型，直接抛（重试也没用，还会被锁号）
	*   - 网络故障 → 不是这个错误类型，直接抛
	*   - 重登后仍然过期 → 抛出去，说明不是单纯的超时，该让用户看见
	* 不做无限重试，避免教务那边异常时把登录接口打爆。
	*/
	async withRelogin(config, run) {
		const client = await this.ensure(config);
		try {
			return await run(client);
		} catch (error) {
			if (!(error instanceof JwSessionExpiredError)) throw error;
			this.invalidate();
			return await run(await this.ensure(config));
		}
	}
	/** 用户改了凭据（或清空）后调用，强制下次重新登录。 */
	reset() {
		this.invalidate();
		this.lastError = "";
		clearJwSession().catch(() => {});
	}
	get error() {
		return this.lastError;
	}
	/**
	* 学生成绩：查一页。
	*
	* 走 withRelogin，和课表一致 —— 会话中途过期会自动重登。
	* 数据只覆盖「自己带的班」，接口本身就是这样，不是我们过滤的。
	*
	* `role` 是用户在界面上选的角色（默认 bzr）。教师角色看不到成绩菜单，
	* 所以由前端根据角色列表决定传哪个。
	*
	* **班级只能单选**：上游 `bh_id` 只认单个值（实测传 `A,B` 直接 0 条），
	* 而每个班一次查询实测要 29 秒，串行查多个班不可接受
	* （两个班 53 秒）。所以界面上只让选一个班，
	* 这里也就只按单个班查，不再做合并分页。
	*/
	async grades(input, filter, pageNum, pageSize = 200, role = "bzr") {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			await this.switchRole(client, role);
			return await fetchGradePage(client, filter, pageNum, pageSize);
		});
	}
	/**
	* 学生成绩：把某个范围的全部数据拉下来（供统计用）。
	*
	* 分页大小用 2000（实测上游 `showCount=2000` 可用，一次约 1.4MB / 2 秒），
	* 所以 2667 条两页就拉完。页数上限仍留着兜底，防止条件过宽时拖太久；
	* 没拉全就标 `truncated`，由界面如实说明「统计基于已拉取的部分」。
	*/
	async gradesAll(input, filter, maxPages = 3, role = "bzr") {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			await this.switchRole(client, role);
			const pageSize = 2e3;
			const first = await fetchGradePage(client, filter, 1, pageSize);
			const rows = [...first.rows];
			const pages = Math.min(first.totalPage, maxPages);
			for (let page = 2; page <= pages; page += 1) {
				const next = await fetchGradePage(client, filter, page, pageSize);
				if (next.rows.length === 0) break;
				rows.push(...next.rows);
			}
			return {
				rows,
				total: first.total,
				truncated: rows.length < first.total
			};
		});
	}
	/** 学生成绩：筛选项字典（学年学期/学院/年级/学籍状态/学生类别/毕业年份…）。 */
	async gradesMeta(input, role = "bzr") {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			await this.switchRole(client, role);
			return await fetchGradeMeta(client);
		});
	}
	/** 学生成绩：专业/班级级联。专业会影响班级列表，所以三个参数都要透传。 */
	async gradesCascade(input, scope, role = "bzr") {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			await this.switchRole(client, role);
			return await fetchGradeCascade(client, scope);
		});
	}
	/**
	* 登录态检查：已登录返回 true；未登录则尝试用现有凭据自动登录。
	*
	* 这就是「点教师工作任意子项前先验证登录」的 Host 端实现：
	* 有凭据就静默登录，没凭据返回需要用户填写。
	*/
	async status(config) {
		let effective;
		try {
			effective = await this.resolveConfig(config);
		} catch (error) {
			if (error instanceof JwCredentialsMissingError) return {
				loggedIn: false,
				username: "",
				needsCredentials: true,
				error: ""
			};
			throw error;
		}
		try {
			await this.ensure(effective);
			return {
				loggedIn: true,
				username: effective.username,
				needsCredentials: false,
				error: ""
			};
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return {
				loggedIn: false,
				username: effective.username,
				needsCredentials: /密码|账号/.test(message),
				error: message
			};
		}
	}
	/** 手工登录一次并立即返回结果，用于弹窗里「登录」按钮。 */
	async loginWith(credentials) {
		try {
			await this.ensure({
				enabled: true,
				username: credentials.username,
				password: credentials.password
			});
			return {
				loggedIn: true,
				username: credentials.username,
				error: ""
			};
		} catch (error) {
			this.invalidate();
			return {
				loggedIn: false,
				username: credentials.username,
				error: error instanceof Error ? error.message : String(error)
			};
		}
	}
	/** 学年学期选项与当前项，都来自教务。 */
	async terms(input) {
		if (this.termCache !== void 0 && Date.now() - this.termCache.at < 6e5) {
			const { years, terms, current } = this.termCache;
			return {
				years,
				terms,
				current
			};
		}
		const config = await this.resolveConfig(input);
		const options = await this.withRelogin(config, (client) => fetchTermOptions(client));
		this.termCache = {
			...options,
			at: Date.now()
		};
		return options;
	}
	/**
	* 级联选项：校区 → 学院 → 专业 → 年级。
	*
	* 校区/学院来自页面；专业按学院从接口过滤；年级由班级记录反推。
	* 前端改上级时必须重新调这里，不能拿旧列表自己过滤。
	*/
	async classCascade(input, filter = {}) {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			const options = await fetchClassOptions(client);
			const majors = await fetchMajors(client, filter.colleges ?? "");
			const grades = await fetchGrades(client, filter);
			return {
				colleges: options.colleges,
				campuses: options.campuses,
				majors,
				grades
			};
		});
	}
	/**
	* 班级课表：班级列表 + 指定班级的课表。
	*
	* 不传 bhId 时返回班级清单与筛选选项；
	* 传 bhId 时返回该班课表（参数由列表行原样透传，见 jw-class-timetable.ts）。
	*/
	async classTimetable(input, options = {}) {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			const filters = await fetchClassOptions(client);
			const rows = await fetchClassRows(client, {
				...options,
				xnm: options.xnm !== void 0 && options.xnm !== "" ? options.xnm : filters.current.xnm,
				xqm: options.xqm !== void 0 && options.xqm !== "" ? options.xqm : filters.current.xqm
			});
			if (options.bhId === void 0 || options.bhId === "") return {
				ok: true,
				mode: "list",
				filterOptions: filters,
				classes: rows.map((row) => ({
					bhId: row.bh_id,
					name: row.name,
					grade: row.njmc,
					major: row.zymc,
					college: row.jgmc,
					campus: row.xqmc,
					students: row.xkrs,
					term: `${row.xnmc} 第${row.xqmmc}学期`
				})),
				termLabel: "",
				cells: [],
				courseCount: 0,
				classLabel: ""
			};
			const target = rows.find((row) => row.bh_id === options.bhId);
			if (target === void 0) throw new Error("未找到该班级，可能已被调整，请刷新班级列表");
			const cells = expandCourses((await fetchClassTimetableRaw(client, target)).kbList ?? []);
			return {
				ok: true,
				mode: "timetable",
				filterOptions: filters,
				classes: [],
				termLabel: `${target.xnmc} 第${target.xqmmc}学期`,
				cells,
				courseCount: new Set(cells.map((cell) => cell.course)).size,
				classLabel: target.name
			};
		});
	}
	/**
	* 场地课表：场地列表 + 指定场地的课表。
	*
	* 与班级课表同构：不传 cdId 返回列表，传 cdId 返回该场地课表。
	* zcd 是周次（"3" 或 "1-3"），留空表示整学期；它同时作用于
	* 列表（只列该周有课的场地）和课表（只显示该周的课）。
	*/
	async roomTimetable(input, options = {}) {
		const config = await this.resolveConfig(input);
		return await this.withRelogin(config, async (client) => {
			const filters = await fetchRoomOptions(client);
			const effective = {
				...options,
				xnm: options.xnm !== void 0 && options.xnm !== "" ? options.xnm : filters.current.xnm,
				xqm: options.xqm !== void 0 && options.xqm !== "" ? options.xqm : filters.current.xqm,
				zcd: options.zcd ?? ""
			};
			const rows = await fetchRoomRows(client, effective);
			if (options.cdId === void 0 || options.cdId === "") return {
				ok: true,
				mode: "list",
				filterOptions: filters,
				rooms: rows.map((row) => ({
					cdId: row.cd_id,
					name: row.name,
					code: row.cdbh,
					building: row.building,
					category: row.category,
					seats: row.seats,
					campus: row.campus,
					term: `${row.xnmc} 第${row.xqmmc}学期`
				})),
				termLabel: "",
				cells: [],
				courseCount: 0,
				roomLabel: "",
				weekLabel: ""
			};
			const target = rows.find((row) => row.cd_id === options.cdId);
			if (target === void 0) throw new Error("未找到该场地，可能已被调整，请刷新场地列表");
			const cells = expandCourses((await fetchRoomTimetableRaw(client, target, effective.zcd)).kbList ?? []);
			return {
				ok: true,
				mode: "timetable",
				filterOptions: filters,
				rooms: [],
				termLabel: `${target.xnmc} 第${target.xqmmc}学期`,
				cells,
				courseCount: new Set(cells.map((cell) => cell.course)).size,
				roomLabel: `${target.name}${target.building !== "" ? `（${target.building}）` : ""}`,
				weekLabel: effective.zcd === "" ? "" : `第${effective.zcd.replace("-", "–")}周`
			};
		});
	}
	/**
	* 课表。
	*
	* xnm/xqm 留空时用教务标为 selected 的当前学年学期（不是本地时钟推算）。
	* 返回体里带上学年学期下拉选项，前端不再自己造选项或拼学期名。
	*/
	async timetable(input, xnm, xqm) {
		try {
			const config = await this.resolveConfig(input);
			const options = await this.terms(config);
			const year = xnm !== void 0 && xnm !== "" ? xnm : options.current.xnm;
			const term = xqm !== void 0 && xqm !== "" ? xqm : options.current.xqm;
			if (year === "" || term === "") throw new Error("教务系统未返回当前学年学期");
			const cells = await this.withRelogin(config, async (client) => {
				return expandCourses((await fetchTimetableRaw(client, year, term)).kbList ?? []);
			});
			return {
				ok: true,
				xnm: year,
				xqm: term,
				termLabel: termLabelFromOptions(options.years, options.terms, year, term),
				cells,
				courseCount: new Set(cells.map((cell) => cell.course)).size,
				years: options.years,
				terms: options.terms,
				fetchedAt: (/* @__PURE__ */ new Date()).toISOString()
			};
		} catch (error) {
			this.invalidate();
			throw error;
		}
	}
	/**
	* 教师课表（可按老师查）。
	*
	* 默认查当前登录账号本人：登录账号就是工号，拿它去教师名册里匹配 jgh。
	* 传 jgh 则查指定老师，用于「查看其他老师的课表」。
	*
	* 不传 jgh 时同时返回名册（供前端做老师下拉），传 jgh 时只返回课表。
	*/
	async teacherTimetable(input, options = {}) {
		const config = await this.resolveConfig(input);
		const termOptions = await this.terms(config);
		const xnm = options.xnm !== void 0 && options.xnm !== "" ? options.xnm : termOptions.current.xnm;
		const xqm = options.xqm !== void 0 && options.xqm !== "" ? options.xqm : termOptions.current.xqm;
		if (xnm === "" || xqm === "") throw new Error("教务系统未返回当前学年学期");
		return await this.withRelogin(config, async (client) => {
			const roster = await fetchTeacherRoster(client, {
				xnm,
				xqm
			});
			const selfRow = roster.find((row) => row.jgh === config.username);
			const self = selfRow === void 0 ? void 0 : {
				jgh: selfRow.jgh,
				name: selfRow.name
			};
			const filterOptions = {
				years: termOptions.years,
				terms: termOptions.terms,
				current: {
					xnm,
					xqm
				}
			};
			if (options.jgh === void 0 || options.jgh === "") return {
				ok: true,
				mode: "list",
				filterOptions,
				teachers: roster.map((row) => ({
					jgh: row.jgh,
					jghId: row.jghId,
					name: row.name,
					college: row.college
				})),
				self,
				termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
				cells: [],
				courseCount: 0,
				teacherLabel: "",
				selectedJgh: "",
				isSelf: false
			};
			const target = roster.find((row) => row.jgh === options.jgh) ?? selfRow ?? roster[0];
			if (target === void 0) return {
				ok: true,
				mode: "timetable",
				filterOptions,
				teachers: [],
				self,
				termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
				cells: [],
				courseCount: 0,
				teacherLabel: "",
				selectedJgh: "",
				isSelf: false
			};
			const labelOf = (list, value) => list.find((option) => option.value === value)?.label ?? "";
			const cells = expandCourses((await fetchTeacherTimetableRaw(client, target, {
				xnm,
				xqm,
				xnmc: labelOf(termOptions.years, xnm),
				xqmmc: labelOf(termOptions.terms, xqm)
			})).kbList ?? []);
			return {
				ok: true,
				mode: "timetable",
				filterOptions,
				teachers: roster.map((row) => ({
					jgh: row.jgh,
					jghId: row.jghId,
					name: row.name,
					college: row.college
				})),
				self,
				termLabel: termLabelFromOptions(termOptions.years, termOptions.terms, xnm, xqm),
				cells,
				courseCount: new Set(cells.map((cell) => cell.course)).size,
				teacherLabel: target.name,
				selectedJgh: target.jgh,
				isSelf: selfRow !== void 0 && selfRow.jgh === target.jgh
			};
		});
	}
};
/**
* 学期显示名：用教务下拉框里的文字拼，例如「2026-2027 第1学期」。
*
* 学年文字直接取服务端 label（如「2026-2027」），
* 学期文字服务端给的是「1/2/3」，补成「第N学期」；拿不到就原样显示。
*/
function termLabelFromOptions(years, terms, xnm, xqm) {
	const yearLabel = years.find((option) => option.value === xnm)?.label ?? xnm;
	const rawTerm = terms.find((option) => option.value === xqm)?.label ?? xqm;
	return `${yearLabel} ${/^\d+$/.test(rawTerm) ? `第${rawTerm}学期` : rawTerm}`;
}
const jwSession = new JwSessionStore();
//#endregion
//#region src/xsg-session.ts
/**
* 小石工账号 token 的持久化存储 —— Host 端。
*
* ## 为什么 token 存在 Host，而不是浏览器
*
* 这是「凭据不出 Host」原则的直接延伸，和 `jw-credentials.ts`、
* `yiban-credentials.ts` 一致：
*
*   · 浏览器 localStorage 同源其他脚本可读，插件也跑在页面里
*   · Host 是 Node 进程，写盘 + 仅本机接口暴露，攻击面小得多
*   · 前端只需要知道「登着谁、能管哪些班」，**根本用不到 token**
*
* 所以：Host 拿 token → 存文件 → 之后每次请求云端时自动加
* `Authorization: Bearer`。浏览器永远看不到它。
*
* ## 存在哪
*
* 跟随 Profile 目录（和教务凭据同一个地方），换端口、重启都还在。
* 文件权限 0o600（Windows 上无意义，Linux 上生效）。
*
* ## 兼容性与容错
*
* 文件损坏、字段缺失一律当作「没登录」——
* 让用户重新登录，而不是抛异常把整个状态接口搞挂。
*/
const XSG_SESSION_FILE = ".dsh-xiaoshigong-session.json";
/** token 最长多少 —— JWT 正常 200~800 字符，留足余量。 */
const MAX_TOKEN_LENGTH = 4096;
/** 会话文件路径：跟随当前运行的 Profile。 */
function xsgSessionPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir$2(), XSG_SESSION_FILE);
}
function cleanText(value, max = 256) {
	if (typeof value !== "string") return "";
	const text = value.trim();
	if (text === "" || text.length > max) return "";
	if (/[\r\n]/.test(text)) return "";
	return text;
}
/**
* 读会话。没有、损坏、字段不全都返回 undefined。
*
* **不抛异常**：状态接口靠它决定"登录了没"，
* 一个坏文件不该让整个界面报 500。
*/
async function readXsgSession(path = xsgSessionPath()) {
	try {
		const raw = await readFile(path, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object") return void 0;
		const record = parsed;
		const token = cleanText(record.token, MAX_TOKEN_LENGTH);
		if (token === "") return void 0;
		return {
			token,
			username: cleanText(record.username, 64),
			displayName: cleanText(record.displayName, 64),
			role: cleanText(record.role, 16),
			classes: Array.isArray(record.classes) ? record.classes.map((item) => cleanText(item, 64)).filter((item) => item !== "") : [],
			loggedInAt: cleanText(record.loggedInAt, 40),
			mustChangePassword: record.mustChangePassword === true
		};
	} catch (error) {
		if (error.code === "ENOENT") return void 0;
		return;
	}
}
/** 临时文件路径。前缀放在目标目录下，避免 Windows 对 `..` 开头的名字拒绝 rename。 */
function temporaryPath$1(path) {
	return join(dirname(path), `.dsh-tmp-${process.pid}-${randomUUID()}.json`);
}
/** 串行化写入，避免并发登录互相覆盖。 */
let writeQueue$2 = Promise.resolve();
/** 落位：优先 rename（原子），Windows 上被占用时退化为直接覆盖写。 */
async function replaceFile(temporary, path, content) {
	try {
		await rename(temporary, path);
		return;
	} catch {}
	try {
		await writeFile(temporary, content, "utf8");
		await chmod(temporary, 384).catch(() => {});
	} catch {}
	try {
		await unlink(temporary).catch(() => {});
	} finally {
		await writeFile(path, content, "utf8");
	}
}
/** 保存会话（登录成功后调）。 */
function writeXsgSession(session, path = xsgSessionPath()) {
	const stored = {
		version: 1,
		...session
	};
	const content = JSON.stringify(stored, null, 2);
	writeQueue$2 = writeQueue$2.then(async () => {
		const temporary = temporaryPath$1(path);
		await writeFile(temporary, content, "utf8");
		await chmod(temporary, 384).catch(() => {});
		await replaceFile(temporary, path, content);
	}).catch(() => {});
	return writeQueue$2;
}
/** 清除会话（退出登录）。清不掉也不报错 —— 下次读不到一样是未登录。 */
async function clearXsgSession(path = xsgSessionPath()) {
	try {
		await unlink(path);
	} catch (error) {
		if (error.code === "ENOENT") return;
	}
}
//#endregion
//#region src/xsg-credentials.ts
/**
* 小石工账号的凭据存储。
*
* ## 和会话分开存
*
* ```
* xsg-session.json     登录令牌（退出时清掉）
* xsg-credentials.json 账号密码（退出时保留，供下次预填）
* ```
*
* ## 为什么现在才加
*
* 之前只会话没有凭据 —— 退出后 `clearXsgSession()` 把整个文件删掉，
* 账号密码一起没了，下次得重新输。
*
* 照 `yiban-credentials.ts` 的结构来（同样的位置、同样的权限、
* 同样的原子写入），不混在一起是因为「清了会话不等于要清凭据」。
*/
const CREDENTIALS_FILE$1 = "xsg-credentials.json";
const MAX_FIELD_LENGTH$2 = 512;
/** 与其它凭据文件一致的 Profile 解析：DSH_PROFILE_DIR 优先。 */
function resolveProfileDir$1() {
	const injected = process.env.DSH_PROFILE_DIR;
	if (typeof injected === "string" && injected.trim() !== "") return resolve(injected.trim());
	const base = resolve(homedir(), ".dsh", "profiles");
	const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== void 0;
	return resolve(base, looksDesktop ? "desktop" : "web");
}
function xsgCredentialsPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir$1(), CREDENTIALS_FILE$1);
}
function cleanField$1(value) {
	if (typeof value !== "string") return void 0;
	const text = value.trim();
	if (text === "" || text.length > MAX_FIELD_LENGTH$2) return void 0;
	if (/[\r\n]/.test(text)) return void 0;
	return text;
}
/** 解析凭据；结构不对就当没有，而不是抛错让上层崩。 */
function parseXsgCredentials(value) {
	if (value === null || typeof value !== "object") return void 0;
	const inner = value["credentials"];
	if (inner === null || typeof inner !== "object") return void 0;
	const fields = inner;
	const username = cleanField$1(fields["username"]);
	const password = typeof fields["password"] === "string" && fields["password"].length <= MAX_FIELD_LENGTH$2 ? fields["password"] : void 0;
	if (username === void 0 || password === void 0 || password === "") return void 0;
	return {
		username,
		password
	};
}
/** 原子写 JSON（先写临时文件再 rename，避免写到一半断电留个坏文件）。 */
async function writeJsonAtomic$1(path, value) {
	await mkdir(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
	await rename(temp, path);
	await chmod(path, 384).catch(() => {});
}
/** 读已保存的凭据。 */
async function readXsgCredentials(path = xsgCredentialsPath()) {
	try {
		const raw = await readFile(path, "utf8");
		const parsed = parseXsgCredentials(JSON.parse(raw));
		if (parsed === void 0) return void 0;
		const record = JSON.parse(raw);
		return {
			credentials: parsed,
			updatedAt: typeof record["updatedAt"] === "string" ? record["updatedAt"] : ""
		};
	} catch {
		return;
	}
}
/** 保存凭据。 */
async function writeXsgCredentials(credentials, path = xsgCredentialsPath()) {
	await writeJsonAtomic$1(path, {
		version: 1,
		credentials: {
			username: credentials.username,
			password: credentials.password
		},
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	});
}
/** 校验结构和归属；存储兼容模式保留旧 locale 下合法的大小写变体名称。 */
function parseGroups(value, preserveCaseVariants) {
	if (!Array.isArray(value) || value.length > 100) return void 0;
	const groupIds = /* @__PURE__ */ new Set();
	const groupTitles = /* @__PURE__ */ new Set();
	const workspaceIds = /* @__PURE__ */ new Set();
	const groups = [];
	for (const valueGroup of value) {
		if (valueGroup === null || typeof valueGroup !== "object") return void 0;
		const group = valueGroup;
		const id = typeof group.id === "string" ? group.id.trim() : "";
		const title = typeof group.title === "string" ? group.title.trim() : "";
		if (id === "" || id.length > 128 || title === "" || title.length > 80) return void 0;
		const titleKey = preserveCaseVariants ? title : title.toLowerCase();
		if (groupIds.has(id) || groupTitles.has(titleKey)) return void 0;
		if (!Array.isArray(group.workspaceIds) || group.workspaceIds.length > 1e3) return void 0;
		const normalizedIds = [...new Set(group.workspaceIds)];
		if (!normalizedIds.every((workspaceId) => typeof workspaceId === "string" && workspaceId.trim() !== "" && workspaceId.length <= 256)) return void 0;
		if (normalizedIds.some((workspaceId) => workspaceIds.has(workspaceId))) return void 0;
		groupIds.add(id);
		groupTitles.add(titleKey);
		normalizedIds.forEach((workspaceId) => workspaceIds.add(workspaceId));
		groups.push({
			id,
			title,
			workspaceIds: normalizedIds
		});
	}
	return groups;
}
/** 旧数据可往返保存且不改名；新名称的大小写判重由创建、重命名操作执行。 */
function parseStoredWorkspaceGroups(value) {
	return parseGroups(value, true);
}
//#endregion
//#region src/workspace-preferences.ts
const WORKSPACE_PREFERENCES_FILE = ".dsh-codex-ui-preferences.json";
/** Desktop 和普通 DSH Web 共用 Profile；服务换端口或重启后目录仍保持稳定。 */
function workspacePreferencesPath(profileDir = process.env.DSH_PROFILE_DIR ?? resolve(homedir(), ".dsh", "profiles", "web")) {
	return resolve(profileDir, WORKSPACE_PREFERENCES_FILE);
}
/** 严格校验来自 HTTP 或磁盘的数据，避免损坏配置被静默写回。 */
function parsePinnedWorkspaceIds(value) {
	if (!Array.isArray(value) || value.length > 1e3) return void 0;
	if (!value.every((id) => typeof id === "string" && id.trim() !== "" && id.length <= 256)) return void 0;
	return [...new Set(value)];
}
function parseWorkspacePreferences(value) {
	if (value === null || typeof value !== "object") return void 0;
	const record = value;
	const pinnedWorkspaceIds = parsePinnedWorkspaceIds(record.pinnedWorkspaceIds);
	if (pinnedWorkspaceIds === void 0) return void 0;
	if (record.version === 1) return {
		version: 2,
		pinnedWorkspaceIds,
		workspaceGroups: []
	};
	if (record.version !== 2) return void 0;
	const workspaceGroups = parseStoredWorkspaceGroups(record.workspaceGroups);
	return workspaceGroups === void 0 ? void 0 : {
		version: 2,
		pinnedWorkspaceIds,
		workspaceGroups
	};
}
async function readWorkspacePreferences(path = workspacePreferencesPath()) {
	try {
		const preferences = parseWorkspacePreferences(JSON.parse(await readFile(path, "utf8")));
		if (preferences === void 0) throw new Error("置顶偏好文件格式无效。");
		return {
			...preferences,
			exists: true
		};
	} catch (error) {
		if (error.code === "ENOENT") return {
			version: 2,
			pinnedWorkspaceIds: [],
			workspaceGroups: [],
			exists: false
		};
		throw error;
	}
}
function temporaryPath(path) {
	return join(dirname(path), `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
}
let writeQueue$1 = Promise.resolve();
/** 串行、原子保存，避免快速拖动排序产生乱序或半截 JSON。 */
function writeWorkspacePreferences(pinnedWorkspaceIds, workspaceGroups = [], path = workspacePreferencesPath()) {
	const normalized = parsePinnedWorkspaceIds([...pinnedWorkspaceIds]);
	const normalizedGroups = parseStoredWorkspaceGroups([...workspaceGroups]);
	if (normalized === void 0 || normalizedGroups === void 0) return Promise.reject(/* @__PURE__ */ new Error("工作区偏好数据无效。"));
	const task = writeQueue$1.catch(() => void 0).then(async () => {
		await mkdir(dirname(path), { recursive: true });
		const temporary = temporaryPath(path);
		try {
			await writeFile(temporary, `${JSON.stringify({
				version: 2,
				pinnedWorkspaceIds: normalized,
				workspaceGroups: normalizedGroups
			}, void 0, 2)}\n`, "utf8");
			await rename(temporary, path);
		} finally {
			await rm(temporary, { force: true }).catch(() => void 0);
		}
	});
	writeQueue$1 = task;
	return task;
}
//#endregion
//#region src/skill-constants.ts
/**
* 随包内置技能的稳定标识。
*
* 单独一个文件，是为了让 Host（注册技能、工具守卫）与浏览器客户端（教学设计页
* 拼提示词）引用同一个常量：两边各写一遍字面量，改一处漏一处就会让模型按错名字加载。
* 这里不能引入任何 Node 内置模块，客户端 bundle 也会引用它。
*/
const TEACHING_PLAN_SKILL = "shzgczyjsxy-teaching-plan-zmx";
//#endregion
//#region src/lesson-design-sessions.ts
/**
* 「教学设计」会话登记表（Host 端内存态）。
*
* 用途只有一个：把「从教学设计菜单发起的生成」和「用户在对话里随口聊到的教案」
* 区分开。只有前者需要强制走内置教案技能；后者属于普通对话，不该被拦。
*
* 登记发生在客户端把提示词写进新会话之后（见 lesson-design 的生成通道），
* 因此这是「本次会话由教学设计功能发起」的可靠信号，而不是靠文案猜测。
*/
/** 同时登记的会话上限；超限丢最早的一条，避免长进程里无限增长。 */
const LIMIT = 500;
const sessions$1 = /* @__PURE__ */ new Map();
/** 登记一个由「教学设计」发起的会话。重复登记只刷新顺序。 */
function markLessonDesignSession(sessionId) {
	if (sessionId === "") return;
	sessions$1.delete(sessionId);
	sessions$1.set(sessionId, true);
	if (sessions$1.size <= LIMIT) return;
	const oldest = sessions$1.keys().next();
	if (!oldest.done) sessions$1.delete(oldest.value);
}
/** 该会话是否由「教学设计」发起。 */
function isLessonDesignSession(sessionId) {
	return sessions$1.has(sessionId);
}
//#endregion
//#region src/teaching-plan-skill.ts
/**
* 内置「石河子工程职业技术学院教案生成」技能。
*
* 三件事：
* 1. 把随包发布的技能目录注册成 `skills` 服务里的 bundled 提供方，
*    这样模型看到的技能说明、资源目录（模板、脚本、参考文档）都来自本插件，
*    不依赖用户机器上是否另外装过同一份技能。
* 2. 用一条系统提示段落说明：本校教案必须走这份技能，不得自己排版 docx。
* 3. 用工具守卫硬性拦住「绕过技能直接产出教案」的调用：
*    未在本会话加载过该技能时，禁止运行填充脚本或写出教案 .docx。
*    提示词只能劝，守卫才能保证——这两层缺一层都可能被模型跳过去。
*/
/** 与宿主 bundled 技能同级的名次；数值越小越优先，600 是宿主给随包技能的固定档。 */
const BUNDLED_SKILL_RANK = 600;
/** 提示段落位置：排在计划策略之后、工具说明之前，模型先读规则再看工具。 */
const PROMPT_SECTION_ORDER = 700;
/** 记住「哪些会话已加载过本技能」的上限，防止长进程里无限增长。 */
const LOADED_SESSIONS_LIMIT = 500;
/**
* 随包技能目录。
*
* 构建产物是 `lib/index.mjs`，技能目录在包根的 `skills/` 下；
* 用 import.meta.url 推算，安装到 profile 的 node_modules 后仍然成立。
*/
function teachingPlanSkillDirectory() {
	return fileURLToPath(new URL("../skills/shzgczyjsxy-teaching-plan-zmx/", import.meta.url));
}
/** 从 SKILL.md 的 YAML frontmatter 取 description；取不到就让注册失败，不要静默用空描述。 */
function readSkillDescription(markdown) {
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
	if (frontmatter?.[1] === void 0) throw new Error("教案技能的 SKILL.md 缺少 YAML frontmatter");
	const line = /^description:\s*(.*)$/m.exec(frontmatter[1]);
	if (line === null) throw new Error("教案技能的 SKILL.md 缺少 description");
	const raw = line[1].trim();
	const unquoted = /^(['"])([\s\S]*)\1$/.exec(raw);
	const value = (unquoted === null ? raw : unquoted[2]).trim();
	if (value === "") throw new Error("教案技能的 SKILL.md description 为空");
	return value;
}
/** 技能正文：去掉 frontmatter，只留模型要读的指令部分。 */
function skillBody(markdown) {
	const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(markdown);
	return (frontmatter === null ? markdown : markdown.slice(frontmatter[0].length)).trim();
}
/** 判断一次工具调用是不是「在产出教案」，而不是普通读写。 */
function lessonPlanIntent(execution) {
	const args = execution.arguments;
	if (args === null || typeof args !== "object") return void 0;
	const record = args;
	if (execution.name === "pwsh" || execution.name === "bash") {
		const command = typeof record.command === "string" ? record.command : "";
		if (command.includes("fill_lesson_plan.py")) return "script";
		if (/\.docx/i.test(command) && /教案|教学设计/.test(command)) return "document";
		return;
	}
	if (execution.name === "write" || execution.name === "edit") {
		const path = typeof record.file_path === "string" ? record.file_path : "";
		if (!/\.docx$/i.test(path)) return void 0;
		return /教案|教学设计/.test(path) ? "document" : void 0;
	}
}
/**
* 注册随包教案技能与它的强制约束。
*
* `skills` 用可选注入：宿主没有技能服务时插件其余功能照常，
* 只是这份技能不可用——比整个插件激活失败要好。
*/
function registerTeachingPlanSkill(ctx) {
	const directory = teachingPlanSkillDirectory();
	const documentPath = join(directory, "SKILL.md");
	let markdown;
	try {
		if (!statSync(directory).isDirectory()) throw new Error("技能目录不是目录");
		markdown = readFileSync(documentPath, "utf8");
	} catch (error) {
		ctx.logger.warn("[michengai-codex-ui] 内置教案技能不可用（%s）：%s", documentPath, error);
		return;
	}
	const description = readSkillDescription(markdown);
	const body = skillBody(markdown);
	const candidate = {
		name: TEACHING_PLAN_SKILL,
		description,
		invocation: {
			modelInvocable: true,
			userInvocable: true
		},
		provider: "shzgczyjsxy-tool",
		source: "bundled",
		rank: BUNDLED_SKILL_RANK,
		resourceBase: {
			kind: "directory",
			path: directory
		},
		locator: documentPath
	};
	ctx.inject(["skills"], (skillCtx) => {
		const skills = skillCtx.get("skills");
		if (skills === void 0 || typeof skills.registerProvider !== "function") {
			ctx.logger.warn("[michengai-codex-ui] 宿主没有 skills 服务，内置教案技能未注册。");
			return;
		}
		skillCtx.effect(() => skills.registerProvider(() => ({
			name: "shzgczyjsxy-tool",
			list: () => Promise.resolve([candidate]),
			async get(_candidate) {
				const { rank: _rank, locator: _locator, ...summary } = candidate;
				return {
					...summary,
					content: body
				};
			}
		})), "michengai-codex-ui: teaching plan skill");
	});
	registerTeachingPlanPrompt(ctx);
	registerTeachingPlanGuard(ctx);
}
/**
* 系统提示：说明随包技能的存在与用途。
*
* 这里只做「告知」——本校教案技能随插件内置、用它生成才符合学校模板。
* 真正的强制在工具守卫里，而且只作用于教学设计菜单发起的会话；
* 全局硬性要求会让普通对话里的一句「帮我写份教案」也被拦，那是过度约束。
*/
function registerTeachingPlanPrompt(ctx) {
	ctx.inject(["systemPrompt"], (promptCtx) => {
		const prompts = promptCtx.get("systemPrompt");
		if (prompts === void 0 || typeof prompts.section !== "function") return;
		promptCtx.effect(() => prompts.section({
			name: "michengai:teaching-plan-skill",
			order: PROMPT_SECTION_ORDER,
			text: [
				"本校（石河子工程职业技术学院）教案生成技能 shzgczyjsxy-teaching-plan-zmx 已随插件内置，模板与填充脚本都在它的 resourceBase 目录下，无需另行安装。",
				"需要按本校模板产出教案/教学设计 .docx 时，先用 skill 工具加载它，再按它的工作流执行：读模板结构 → 编排课次 → 写 data.json → 运行 fill_lesson_plan.py 填充 → 自检后交付。",
				"不要用 python-docx、Word COM 或其它方式自行排版本校教案 .docx，也不要在未加载该技能时跳过它的填充脚本。"
			].join("\n")
		}), "michengai-codex-ui: teaching plan prompt");
	});
}
/**
* 工具守卫：只对「教学设计」菜单发起的会话，强制先加载技能再产出教案。
*
* 范围是刻意的：用户随口让模型写一份教案属于普通对话，不该被插件的守卫拦下；
* 只有从教学设计页面点「生成教学设计」带出来的会话（Host 端已登记）才强制走技能。
* 判定只认两类明确信号——运行填充脚本、写出教案 .docx——
* 读文件、写 data.json、其它课程的 docx 都不受影响。
*/
function registerTeachingPlanGuard(ctx) {
	const loaded = /* @__PURE__ */ new Map();
	const markLoaded = (sessionId) => {
		loaded.delete(sessionId);
		loaded.set(sessionId, true);
		if (loaded.size > LOADED_SESSIONS_LIMIT) {
			const oldest = loaded.keys().next();
			if (!oldest.done) loaded.delete(oldest.value);
		}
	};
	const onEvent = ctx.on;
	if (typeof onEvent === "function") onEvent.call(ctx, "tools/result", (...args) => {
		const exec = args[0];
		const result = args[1];
		if (exec === void 0 || result === void 0) return;
		if (exec.name !== "skill" || result.isError === true) return;
		if (exec.arguments?.name !== "shzgczyjsxy-teaching-plan-zmx") return;
		const sessionId = exec.agent?.id;
		if (typeof sessionId === "string" && sessionId !== "") markLoaded(sessionId);
	});
	else ctx.logger.warn("[michengai-codex-ui] 宿主没有事件总线，无法识别技能加载，教案守卫会一直要求先加载技能。");
	ctx.effect(() => {
		const tools = ctx.get("tools");
		if (tools === void 0 || typeof tools.guard !== "function") {
			ctx.logger.warn("[michengai-codex-ui] 宿主没有 tools 服务，教案技能守卫未启用。");
			return () => {};
		}
		return tools.guard((execution) => {
			const intent = lessonPlanIntent(execution);
			if (intent === void 0) return void 0;
			const sessionId = execution.agent?.id;
			if (typeof sessionId !== "string" || sessionId === "") return void 0;
			if (!isLessonDesignSession(sessionId)) return void 0;
			if (loaded.has(sessionId)) return void 0;
			return intent === "script" ? "这个会话由「教学设计」生成：必须先加载技能 shzgczyjsxy-teaching-plan-zmx，请先调用 skill 工具读取该技能，再按其工作流运行 fill_lesson_plan.py。" : "这个会话由「教学设计」生成：写出教案文档前必须先加载技能 shzgczyjsxy-teaching-plan-zmx，请先调用 skill 工具，用技能自带的 fill_lesson_plan.py 按模板生成，不要自行排版 .docx。";
		});
	}, "michengai-codex-ui: teaching plan guard");
}
//#endregion
//#region src/timetable-pdf.ts
/**
* 课表 PDF 导出（Host 侧）。
*
* 思路：把客户端传来的「打印用 HTML」写进临时文件，再调用本机
* Chrome / Edge 的无头模式 `--print-to-pdf` 生成 PDF，最后按用户
* 在原生目录对话框里选的目录落盘。
*
* 为什么不用 Playwright：它要额外带一个 ~150MB 的 Chromium，而插件
* 已经用 link 方式挂在用户自己的 DSH 上，为了一个导出功能塞进这么
* 大一个依赖不值得。系统里现成的 Chrome/Edge 就够用，实测单页
* 约 1.1 秒。
*
* 为什么要降级：不能假定每台教师机都装了 Chrome/Edge（有的只装了
* 国产浏览器或干脆只有 IE 壳）。找不到浏览器时不能假装成功，要把
* 原因如实返回，由界面提示用户改用「浏览器打印」。
*/
var PdfBrowserMissingError = class extends Error {
	constructor() {
		super("未找到 Chrome 或 Edge，无法生成 PDF。");
		this.name = "PdfBrowserMissingError";
	}
};
/**
* 常见的 Chrome / Edge 安装位置。
*
* 只看固定路径而不扫注册表：注册表读取在部分企业策略下会卡住或报错，
* 而这两种浏览器的默认安装位置是稳定的。找不到就降级，不做模糊搜索。
*/
const BROWSER_CANDIDATES = [
	"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
	"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
	"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
	join(process.env.LOCALAPPDATA ?? "", "Google\\Chrome\\Application\\chrome.exe"),
	join(process.env.LOCALAPPDATA ?? "", "Microsoft\\Edge\\Application\\msedge.exe")
];
/** 找可用的无头浏览器；返回 undefined 表示这台机器没有。 */
function findPdfBrowser() {
	for (const candidate of BROWSER_CANDIDATES) if (candidate !== "" && existsSync(candidate)) return candidate;
}
/** 清洗文件名：去掉 Windows 不允许的字符，限制长度。 */
function sanitizeFileName(name) {
	const cleaned = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
	return cleaned.slice(0, 120) === "" ? "课表" : cleaned.slice(0, 120);
}
/** 目标目录必须是已存在的绝对路径，避免被拼出相对路径写到意外位置。 */
function normalizeTargetDirectory(input) {
	if (typeof input !== "string" || input.trim() === "") throw new Error("未指定导出目录。");
	if (!isAbsolute(input)) throw new Error("导出目录必须是绝对路径。");
	const target = resolve(input);
	if (!existsSync(target)) throw new Error("导出目录不存在，请重新选择。");
	return target;
}
/** 调一次无头浏览器，把 html 渲染成 pdf 字节。 */
function printToPdf(browser, htmlPath, pdfPath) {
	return new Promise((resolvePromise, rejectPromise) => {
		const args = [
			"--headless",
			"--disable-gpu",
			"--no-sandbox",
			"--disable-extensions",
			"--disable-background-networking",
			"--no-pdf-header-footer",
			"--print-to-pdf-no-header",
			`--print-to-pdf=${pdfPath}`,
			`file:///${htmlPath.replace(/\\/g, "/")}`
		];
		const child = spawn(browser, args, {
			stdio: "ignore",
			windowsHide: true
		});
		const timer = setTimeout(() => {
			child.kill();
			rejectPromise(/* @__PURE__ */ new Error("生成 PDF 超时（60 秒）。"));
		}, 6e4);
		child.on("error", (error) => {
			clearTimeout(timer);
			rejectPromise(error);
		});
		child.on("exit", () => {
			clearTimeout(timer);
			if (existsSync(pdfPath)) resolvePromise();
			else rejectPromise(/* @__PURE__ */ new Error("浏览器没有生成 PDF 文件。"));
		});
	});
}
/** 同一个目录里已有同名文件时，追加 (2)(3) 避免覆盖。 */
function uniquePath(directory, baseName, used) {
	let candidate = join(directory, `${baseName}.pdf`);
	let counter = 2;
	while (existsSync(candidate) || used.has(candidate)) {
		candidate = join(directory, `${baseName} (${counter}).pdf`);
		counter += 1;
	}
	used.add(candidate);
	return candidate;
}
/**
* 批量把若干 HTML 渲染成 PDF 并写入目录。
*
* 一个任务失败不中断其余任务：批量导出里某个老师课表出错，
* 不该让整批作废，最后把失败项一并报给用户。
*/
async function exportTimetablePdfs(jobs, directory, onProgress) {
	if (jobs.length === 0) throw new Error("没有要导出的课表。");
	const browser = findPdfBrowser();
	if (browser === void 0) throw new PdfBrowserMissingError();
	await mkdir(directory, { recursive: true });
	const workDir = await mkdtemp(join(tmpdir(), "dsh-timetable-pdf-"));
	const used = /* @__PURE__ */ new Set();
	const files = [];
	const failures = [];
	try {
		for (let index = 0; index < jobs.length; index += 1) {
			const job = jobs[index];
			const baseName = sanitizeFileName(job.name);
			const htmlPath = join(workDir, `job-${index}.html`);
			const pdfPath = join(workDir, `job-${index}.pdf`);
			try {
				await writeFile(htmlPath, job.html, "utf8");
				await printToPdf(browser, htmlPath, pdfPath);
				const bytes = await readFile(pdfPath);
				const target = uniquePath(directory, baseName, used);
				await writeFile(target, bytes);
				files.push(target);
				onProgress?.(index + 1, jobs.length, baseName);
			} catch (error) {
				failures.push({
					name: baseName,
					reason: error instanceof Error ? error.message : String(error)
				});
				onProgress?.(index + 1, jobs.length, baseName);
			}
		}
	} finally {
		await rm(workDir, {
			recursive: true,
			force: true
		}).catch(() => {});
	}
	return {
		files,
		failures
	};
}
//#endregion
//#region src/timetable-cache.ts
/**
* 课表数据的进程内缓存。
*
* 为什么需要：四个课表视图（教师/班级/场地/带班）每次进入都会重新打教务接口，
* 带班课表更是「2 + 班级数」次串行请求，点进去要等好几秒。
* 而课表一天变不了几次，5 分钟内的重复读取纯属浪费。
*
* 设计取舍：
*   - **只放内存，不落盘**。课表会因调课、临时换教室而变；落盘后可能
*     读到昨天的安排，风险高于收益。内存缓存随进程重启清空，最坏也旧 5 分钟。
*   - **TTL 5 分钟**（需求确认）。调课不频繁，5 分钟内看到旧数据可接受。
*   - **有容量上限 + LRU 淘汰**。防止长时间运行后内存无限增长
*     （每个班级、每位老师都是一条缓存）。
*   - **刷新按钮绕过缓存**：用户主动点刷新时传 bypass，保证能拿到最新。
*   - **只缓存成功结果**：失败不缓存，否则一次网络抖动会让错误结果停留 5 分钟。
*/
/** 默认有效期：5 分钟（需求确认）。 */
const TIMETABLE_CACHE_TTL_MS = 3e5;
/**
* 一个带 TTL 与 LRU 的小缓存。
*
* 用 Map 的插入顺序实现 LRU：命中时把条目重新 set 一遍（移到末尾），
* 淘汰时删掉第一个 key（最久未使用）。
*/
var TimetableCache = class {
	ttlMs;
	maxEntries;
	now;
	entries = /* @__PURE__ */ new Map();
	hits = 0;
	misses = 0;
	constructor(ttlMs = TIMETABLE_CACHE_TTL_MS, maxEntries = 400, now = () => Date.now()) {
		this.ttlMs = ttlMs;
		this.maxEntries = maxEntries;
		this.now = now;
	}
	/** 读缓存；过期或不存在返回 undefined。 */
	get(key) {
		const entry = this.entries.get(key);
		if (entry === void 0) {
			this.misses += 1;
			return;
		}
		if (this.now() - entry.at >= this.ttlMs) {
			this.entries.delete(key);
			this.misses += 1;
			return;
		}
		this.entries.delete(key);
		this.entries.set(key, entry);
		this.hits += 1;
		return entry.value;
	}
	/** 写缓存，超容量时淘汰最久未使用的。 */
	set(key, value) {
		this.entries.delete(key);
		this.entries.set(key, {
			value,
			at: this.now()
		});
		while (this.entries.size > this.maxEntries) {
			const oldest = this.entries.keys().next();
			if (oldest.done === true) break;
			this.entries.delete(oldest.value);
		}
	}
	/** 清空（如切换教务账号、退出登录时调用）。 */
	clear() {
		this.entries.clear();
	}
	stats() {
		return {
			size: this.entries.size,
			hits: this.hits,
			misses: this.misses
		};
	}
};
/**
* 按 URL 查询参数拼缓存键。
*
* 参数排序后再拼，保证「同条件不同顺序」得到同一个键
* （否则 a=1&b=2 与 b=2&a=1 会被当成两条缓存，白占容量）。
*/
function cacheKeyFrom(scope, params, ignoreKeys = []) {
	const ignore = new Set(ignoreKeys);
	const pairs = [];
	for (const [key, value] of params) {
		if (ignore.has(key)) continue;
		pairs.push(`${key}=${value}`);
	}
	pairs.sort();
	return `${scope}?${pairs.join("&")}`;
}
//#endregion
//#region src/timetable-preload.ts
/** 启动后延迟多久开始预热。留出时间让宿主先把界面渲染出来。 */
const PRELOAD_DELAY_MS = 8e3;
/** 预热时写入缓存用的键：与路由里 cacheKeyFrom(scope, 空参数) 保持一致。 */
function preloadKey(scope) {
	return cacheKeyFrom(scope, new URLSearchParams());
}
/**
* 安排一次课表预加载。
*
* 串行执行，不并发：教务接口对并发敏感，预热是后台任务，
* 慢一点无所谓，抢资源反而拖慢用户正在做的事。
*
* @returns 取消函数，插件卸载时调用
*/
function scheduleTimetablePreload(ctx, cache, sources) {
	let cancelled = false;
	const run = async () => {
		const tasks = [
			{
				label: "教师课表名册",
				scope: "teacher",
				load: sources.teacherRoster
			},
			{
				label: "班级课表列表",
				scope: "class",
				load: sources.classList
			},
			{
				label: "场地课表列表",
				scope: "room",
				load: sources.roomList
			}
		];
		for (const task of tasks) {
			if (cancelled) return;
			try {
				const payload = await task.load();
				if (cancelled) return;
				cache.set(preloadKey(task.scope), payload);
				ctx.logger.debug(`课表预热完成：${task.label}`);
			} catch (error) {
				ctx.logger.debug(`课表预热跳过（${task.label}）：%s`, error);
			}
		}
	};
	const timer = setTimeout(() => {
		if (cancelled) return;
		run();
	}, PRELOAD_DELAY_MS);
	return () => {
		cancelled = true;
		clearTimeout(timer);
	};
}
//#endregion
//#region src/yiban-login.ts
/**
* 请假审批系统（易班 yiban.shzvce.cn）登录。
*
* 流程与学校前端 loginsso.js 完全一致：
*   1. GET  /gaut/logininit  → RSA 公钥（module 十六进制、empoent 十六进制）
*   2. GET  /gaut/captcha    → 图形验证码（与 JSESSIONID 绑定）
*   3. POST /gaut/loginsso   → username/password 用 RSA 加密 + captcha 明文
*
* 两个必须照抄的细节：
*   - **裸 RSA，无填充**。学校用的是 BigInt 版 RSA.js，对明文分块做
*     powMod 后直接转十六进制，不是 PKCS#1。用 Node 的 publicEncrypt
*     会加上随机填充，服务器解不出来，必须自己算模幂。
*   - 加密前先 encodeURIComponent，与前端 `encryptedString(m, encodeURIComponent(...))` 一致。
*
* 验证码判定在服务端（实测：不带 captcha 字段也返回「验证码错误」），
* 所以这里必须让用户真的看图输入，无法绕过。
*/
/** 学校登录接口基址。 */
const BASE$2 = "https://yiban.shzvce.cn/gaut";
/**
* 请求超时（毫秒）。
*
* ## 为什么需要

* 没有超时的话，易班服务器一旦卡住，请求会无限挂起 ——
* 前端按钮一直显示「登录中…」，用户以为「点了没反应」（踩过）。
*/
const TIMEOUT_FAST_MS = 15e3;
/** 与前端一致的请求头：服务端会看 X-Requested-With。 */
const AJAX_HEADERS = {
	"X-Requested-With": "XMLHttpRequest",
	Accept: "application/json, text/javascript, */*; q=0.01"
};
/** 内存里保存的登录会话；进程重启即失效（重登一次即可，无需持久化）。 */
const sessions = /* @__PURE__ */ new Map();
/** 上限：防止长时间运行堆积。 */
const MAX_SESSIONS = 200;
function rememberSession(session) {
	sessions.set(session.id, session);
	if (sessions.size <= MAX_SESSIONS) return;
	const oldest = [...sessions.values()].sort((a, b) => a.createdAt - b.createdAt)[0];
	if (oldest !== void 0) sessions.delete(oldest.id);
}
/** 取一个登录会话；过期（10 分钟）视为不存在。 */
function getLoginSession(id) {
	const session = sessions.get(id);
	if (session === void 0) return void 0;
	if (Date.now() - session.createdAt > 6e5) {
		sessions.delete(id);
		return;
	}
	return session;
}
/** 把 Set-Cookie 响应头收成一条 Cookie 字符串。 */
function collectCookie(headers) {
	return (typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") ?? ""].filter((text) => text !== "")).map((item) => item.split(";")[0].trim()).filter((text) => text !== "").join("; ");
}
/** 合并新旧 Cookie：同名覆盖，保留旧的其它项。 */
function mergeCookie(previous, next) {
	const map = /* @__PURE__ */ new Map();
	for (const part of `${previous}; ${next}`.split(";")) {
		const text = part.trim();
		if (text === "") continue;
		const index = text.indexOf("=");
		if (index <= 0) continue;
		map.set(text.slice(0, index), text.slice(index + 1));
	}
	return [...map].map(([key, value]) => `${key}=${value}`).join("; ");
}
/**
* 裸 RSA 加密，**完全照抄学校的 RSA.js**。
*
* 这里踩过一个坑：直接对整个明文做一次 powMod 得到的密文与浏览器不同，
* 服务器解不出来。原因是 RSA.js 会分块：
*
*   chunkSize = 2 * biHighIndex(m)     // 1024 位模数 → 127，不是 128
*   明文按 UTF-16 低字节拆成数组，补 0 到 chunkSize 的整数倍
*   每 chunkSize 个字节组成一个 BigInt（小端，每 2 字节一个 digit）
*   逐块 powMod，每块输出十六进制，块间用空格连接
*
* 学校只支持短账号密码（远小于一块），但为了与前端逐字节一致，
* 分块与补零必须照做。
*/
function rsaRawEncrypt(plain, modulusHex, exponentHex) {
	const m = BigInt(`0x${modulusHex}`);
	const e = BigInt(`0x${exponentHex}`);
	const bits = modulusHex.replace(/^0+/, "").length * 4;
	const chunkSize = 2 * (Math.ceil(bits / 16) - 1);
	const codes = [];
	for (let index = 0; index < plain.length; index += 1) codes.push(plain.charCodeAt(index) & 255);
	while (codes.length % chunkSize !== 0) codes.push(0);
	const parts = [];
	for (let offset = 0; offset < codes.length; offset += chunkSize) {
		let value = 0n;
		for (let cursor = offset + chunkSize - 1; cursor >= offset; cursor -= 1) value = value << 8n | BigInt(codes[cursor]);
		let result = 1n;
		let base = value % m;
		let exp = e;
		while (exp > 0n) {
			if ((exp & 1n) === 1n) result = result * base % m;
			base = base * base % m;
			exp >>= 1n;
		}
		parts.push(result.toString(16).padStart(modulusHex.length, "0"));
	}
	return parts.join(" ");
}
/** 取 RSA 公钥。 */
async function fetchPublicKey(cookie) {
	const response = await fetch(`${BASE$2}/logininit?t=${Date.now()}`, {
		signal: AbortSignal.timeout(TIMEOUT_FAST_MS),
		headers: {
			...AJAX_HEADERS,
			...cookie === "" ? {} : { Cookie: cookie }
		}
	});
	if (!response.ok) throw new Error(`获取公钥失败（${response.status}）`);
	const data = await response.json();
	const modulus = typeof data.module === "string" ? data.module : "";
	const exponent = typeof data.empoent === "string" ? data.empoent : "";
	if (modulus === "" || exponent === "") throw new Error("公钥格式异常");
	return {
		modulus,
		exponent,
		cookie: mergeCookie(cookie, collectCookie(response.headers))
	};
}
/**
* 开始一次登录：取验证码图片。
*
* 每次都新建会话（新的 JSESSIONID），保证图片与后续提交严格配对 ——
* 验证码是绑定 session 的，混用会导致「明明填对了却说错误」。
*/
async function startLogin() {
	let cookie = "";
	try {
		cookie = collectCookie((await fetch(`${BASE$2}/html/loginsso.html`, {
			headers: { Accept: "text/html" },
			signal: AbortSignal.timeout(TIMEOUT_FAST_MS)
		})).headers);
	} catch {}
	cookie = (await fetchPublicKey(cookie)).cookie;
	const response = await fetch(`${BASE$2}/captcha?t=${Date.now()}`, {
		headers: {
			...AJAX_HEADERS,
			...cookie === "" ? {} : { Cookie: cookie }
		},
		signal: AbortSignal.timeout(TIMEOUT_FAST_MS)
	});
	if (!response.ok) throw new Error(`获取验证码失败（${response.status}）`);
	cookie = mergeCookie(cookie, collectCookie(response.headers));
	const bytes = Buffer.from(await response.arrayBuffer());
	if (bytes.length === 0) throw new Error("验证码图片为空");
	const sessionId = randomUUID();
	rememberSession({
		id: sessionId,
		cookie,
		createdAt: Date.now()
	});
	return {
		sessionId,
		image: `data:image/jpeg;base64,${bytes.toString("base64")}`
	};
}
/**
* 在同一会话里换一张验证码。
*
* 保留原 JSESSIONID：服务端把验证码存在这个 session 里，换图会覆盖旧值，
* 所以换图后旧验证码自动失效，不会出现「填了上一张的码」的混淆。
*/
async function refreshCaptcha(sessionId) {
	const session = getLoginSession(sessionId);
	if (session === void 0) throw new Error("登录会话已过期，请重新打开登录窗口。");
	const response = await fetch(`${BASE$2}/captcha?t=${Date.now()}`, { headers: {
		...AJAX_HEADERS,
		Cookie: session.cookie
	} });
	if (!response.ok) throw new Error(`获取验证码失败（${response.status}）`);
	session.cookie = mergeCookie(session.cookie, collectCookie(response.headers));
	const bytes = Buffer.from(await response.arrayBuffer());
	if (bytes.length === 0) throw new Error("验证码图片为空");
	return {
		sessionId,
		image: `data:image/jpeg;base64,${bytes.toString("base64")}`
	};
}
/**
* 提交登录。
*
* 失败原因直接采用服务端返回的 msg（如「您输入的验证码错误！」），
* 让用户知道是验证码错还是账号密码错，而不是笼统的「登录失败」。
*/
async function submitLogin(sessionId, username, password, captcha) {
	const session = getLoginSession(sessionId);
	if (session === void 0) return {
		ok: false,
		error: "登录会话已过期，请重新打开登录窗口。"
	};
	if (username.trim() === "") return {
		ok: false,
		error: "请输入用户名。"
	};
	if (password === "") return {
		ok: false,
		error: "请输入密码。"
	};
	if (captcha.trim().length < 4) return {
		ok: false,
		error: "请输入 4 位验证码。"
	};
	const key = await fetchPublicKey(session.cookie);
	session.cookie = key.cookie;
	const encryptedUser = rsaRawEncrypt(encodeURIComponent(username), key.modulus, key.exponent);
	const encryptedPass = rsaRawEncrypt(encodeURIComponent(password), key.modulus, key.exponent);
	const body = new URLSearchParams({
		username: encryptedUser,
		password: encryptedPass,
		captcha: captcha.trim()
	});
	const response = await fetch(`${BASE$2}/loginsso?redirectURL=`, {
		signal: AbortSignal.timeout(3e4),
		method: "POST",
		headers: {
			...AJAX_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
			Origin: "https://yiban.shzvce.cn",
			Referer: `${BASE$2}/html/loginsso.html`,
			Cookie: session.cookie
		},
		body: body.toString()
	});
	if (!response.ok) return {
		ok: false,
		error: `登录请求失败（${response.status}）`
	};
	let payload = {};
	try {
		payload = await response.json();
	} catch {
		return {
			ok: false,
			error: "登录响应格式异常，请稍后重试。"
		};
	}
	if (payload.code === 0) {
		const cookie = mergeCookie(session.cookie, collectCookie(response.headers));
		sessions.delete(sessionId);
		return {
			ok: true,
			cookie
		};
	}
	return {
		ok: false,
		error: typeof payload.msg === "string" && payload.msg !== "" ? payload.msg : "登录失败，请检查账号密码与验证码。"
	};
}
//#endregion
//#region src/yiban-credentials.ts
/**
* 请假审批系统（易班）的凭据与会话存储。
*
* 两件事分开存：
*   - 凭据（用户名/密码）：供下次登录预填，加密落在本机 Profile 目录，
*     与教务账号同一套存放位置与权限，不上传、不同步。
*   - 会话（Cookie）：登录成功后拿到的 JSESSIONID，用于后续请求。
*     同样只落本机，并记录过期时间，过期就要求重新登录。
*
* 为什么不复用 jw-credentials.ts：那个文件是教务系统的结构，
* 混在一起会让「改了教务密码」误伤请假系统。宁可多一个文件。
*/
const CREDENTIALS_FILE = "yiban-credentials.json";
const SESSION_FILE = "yiban-session.json";
const MAX_FIELD_LENGTH$1 = 512;
/** 与 jw-credentials 一致的 Profile 解析：DSH_PROFILE_DIR 优先。 */
function resolveProfileDir() {
	const injected = process.env.DSH_PROFILE_DIR;
	if (typeof injected === "string" && injected.trim() !== "") return resolve(injected.trim());
	const base = resolve(homedir(), ".dsh", "profiles");
	const looksDesktop = /desktop/i.test(process.execPath) || process.versions.electron !== void 0;
	return resolve(base, looksDesktop ? "desktop" : "web");
}
function yibanCredentialsPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir(), CREDENTIALS_FILE);
}
function yibanSessionPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir(), SESSION_FILE);
}
function cleanField(value) {
	if (typeof value !== "string") return void 0;
	const text = value.trim();
	if (text === "" || text.length > MAX_FIELD_LENGTH$1) return void 0;
	if (/[\r\n]/.test(text)) return void 0;
	return text;
}
/** 解析凭据；结构不对就当作没有，而不是抛错让上层崩。 */
function parseYibanCredentials(value) {
	if (value === null || typeof value !== "object") return void 0;
	const record = value;
	const username = cleanField(record.username);
	const password = typeof record.password === "string" && record.password.length <= MAX_FIELD_LENGTH$1 ? record.password : void 0;
	if (username === void 0 || password === void 0 || password === "") return void 0;
	return {
		username,
		password
	};
}
/** 读取已保存的凭据；不存在或损坏都返回 undefined。 */
async function readYibanCredentials(path = yibanCredentialsPath()) {
	try {
		const parsed = JSON.parse(await readFile(path, "utf8"));
		if (parsed === null || typeof parsed !== "object") return void 0;
		const record = parsed;
		const credentials = parseYibanCredentials(record.credentials);
		if (credentials === void 0) return void 0;
		return {
			credentials,
			updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : ""
		};
	} catch {
		return;
	}
}
/** 原子写入：先写临时文件再 rename，避免写一半留下坏文件。 */
async function writeJsonAtomic(path, value) {
	await mkdir(dirname(path), { recursive: true });
	const temporary = `${path}.${process.pid}.tmp`;
	await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
	await rename(temporary, path);
	await chmod(path, 384).catch(() => {});
}
/** 保存凭据。 */
async function writeYibanCredentials(credentials, path = yibanCredentialsPath()) {
	const username = cleanField(credentials.username);
	if (username === void 0) throw new Error("用户名无效。");
	if (credentials.password === "" || credentials.password.length > MAX_FIELD_LENGTH$1) throw new Error("密码无效。");
	await writeJsonAtomic(path, {
		version: 1,
		credentials: {
			username,
			password: credentials.password
		},
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	});
}
/** 读取已保存的会话。 */
async function readYibanSession(path = yibanSessionPath()) {
	try {
		const parsed = JSON.parse(await readFile(path, "utf8"));
		if (parsed === null || typeof parsed !== "object") return void 0;
		const record = parsed;
		const cookie = typeof record.cookie === "string" ? record.cookie : "";
		const loggedInAt = typeof record.loggedInAt === "string" ? record.loggedInAt : "";
		const username = typeof record.username === "string" ? record.username : "";
		if (cookie === "" || !/JSESSIONID=/i.test(cookie)) return void 0;
		return {
			cookie,
			loggedInAt,
			username
		};
	} catch {
		return;
	}
}
/** 保存会话。 */
async function writeYibanSession(session, path = yibanSessionPath()) {
	await writeJsonAtomic(path, {
		version: 1,
		...session
	});
}
/** 清除会话（退出登录）。 */
async function clearYibanSession(path = yibanSessionPath()) {
	await unlink(path).catch(() => {});
}
/** 学工系统基址。 */
const LEAVE_BASE = "https://yiban.shzvce.cn/gxqtxiaoyingyong";
/** 探测结果缓存：避免每次开页面都打一次接口。 */
let probeCache;
/** 探测结果保留多久。太短就没意义，太长会误报。 */
const PROBE_TTL_MS = 6e4;
/**
* 真正去服务器问一次「这个会话还活着吗」。
*
* ## 为什么需要
*
* 之前 `loggedIn` 只看本地文件在不在（`session !== undefined`），
* 于是会出现「页面上方显示已登录、下方列表报会话已过期」——
* 两个判断依据不同，用户完全不知道该信哪个。
*
* 现在改成实测：拿会话 Cookie 打一次院系字典（最小的那个接口），
* 被退回登录页就是死了。
*
* ## 为什么不用自动重新登录
*
* 正方教务不需要验证码，所以 `jw-session` 能在后台静默重登；
* 易班登录**必须人工输入验证码**，做不到静默重登。
* 所以这里只负责「诚实报告状态」，让界面弹登录框让用户填一次。
*
* 探测失败（网络异常等）**不算会话失效**，避免把网络问题误判成掉线。
*/
async function probeYibanSessionAlive(cookie) {
	if (probeCache !== void 0 && Date.now() - probeCache.at < PROBE_TTL_MS) return probeCache.alive;
	let alive = true;
	try {
		const response = await fetch(`${LEAVE_BASE}/framegxqt/getGxqtDeptAllForStu.do`, {
			method: "POST",
			headers: {
				Accept: "application/json, text/javascript, */*; q=0.01",
				"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
				Cookie: cookie,
				"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36"
			},
			body: ""
		});
		if (response.status >= 300 && response.status < 400) alive = false;
		else if (response.ok) {
			const text = await response.text();
			if (/统一身份认证登录/.test(text) || /loginssopage/.test(text)) alive = false;
			else try {
				const payload = JSON.parse(text);
				if (String(payload.code) === "301") alive = false;
			} catch {}
		}
	} catch {
		return true;
	}
	probeCache = {
		at: Date.now(),
		alive
	};
	return alive;
}
/** 会话变化后清掉探测缓存（登录、登出、切换账号时用）。 */
function invalidateYibanProbe() {
	probeCache = void 0;
}
//#endregion
//#region src/yiban-leave.ts
/**
* 请假审批系统（易班 yiban.shzvce.cn）业务。
*
* 查询接口（只读）：
*   - POST /rcsw/listjsonGxqtQingJia.do   请假列表（分页 + 筛选）
*   - GET  /rcsw/viewGxqtQingJia.do       请假详情（HTML，含审核历史）
*
* **唯一允许的写操作**（需求明确：只做单条审核）：
*   - POST /rcsw/saveapproveGxqtQingJia.do?approvestatus=Y|N
*       审核通过 / 退回，body 是 dataids=<id>&approvememo=<备注>。
*       「教师撤销」走的也是它，同样传 approvestatus=Y
*       （依据：撤销后审核历史里多出的那条记录，状态列写的是「通过」）。
*
* 仍然**不碰**的写操作：
*   - POST /rcsw/batchApproveGxqtQingJia.do   批量审核（一次影响多条，暂不做）
*   - DELETE /rcsw/delGxqtQingJia.do          删除整条记录（硬删除，不可逆）
*   - POST /rcsw/chexiaoGxqtQingJia.do        撤销（端点存在，但列表页并不使用它）
*   - /rcsw/editGxqtQingJia.do                修改记录内容（教师无权限）
*   - 附件上传 / 删除、销假等
*
* 详情页有两条 URL，差别很关键：
*   - 不带 approveFlag → 纯只读页，页脚只有「关闭」        ← 「查看」用这条
*   - 带 approveFlag=Y → 多出「审核备注」与「审核通过/退回」  ← 「审核」用这条
*     实测「审核」和「教师撤销」两个按钮指向的是**同一个** approveFlag=Y 页面，
*     页面内容逐字节相同，只有列表按钮的文案不同。
*
* 「是否出校」这个字段要单独说：**列表接口里没有它**（38 个字段全看过），
* 但它存在于学校的 GBI 报表「请假列表」里。所以走报表接口补一列，
* 用「学号 + 开始时间 + 结束时间」和主列表对齐（实测 529/529 全命中）。
*/
/** 学工系统基址。 */
const BASE$1 = "https://yiban.shzvce.cn/gxqtxiaoyingyong";
/** GBI 报表系统基址（另一套应用，「是否出校」只有这里才有）。 */
const GBI_BASE = "https://yiban.shzvce.cn";
/** 「请假列表」报表的 publicid。 */
const LEAVE_REPORT_PUBLIC_ID = "669f6b27dd3641589f62bfb053de8a8d";
/** 与学校前端一致的请求头。服务端会看 X-Requested-With 与 Referer。 */
const BASE_HEADERS = {
	Accept: "application/json, text/javascript, */*; q=0.01",
	"X-Requested-With": "XMLHttpRequest",
	Referer: `${BASE$1}/rcsw/listGxqtQingJia.do`,
	Origin: "https://yiban.shzvce.cn"
};
/** 会话失效时抛这个，让上层提示「重新登录」而不是当成空列表。 */
var YibanSessionExpiredError = class extends Error {
	constructor(message = "易班会话已过期，请重新登录请假审批系统。") {
		super(message);
		this.name = "YibanSessionExpiredError";
	}
};
/** 服务端明确说「没有数据」（code 9999），不是错误。 */
var YibanEmptyResultError = class extends Error {
	constructor(message = "没有查找到任何数据！") {
		super(message);
		this.name = "YibanEmptyResultError";
	}
};
async function sessionCookie$1() {
	const session = await readYibanSession();
	if (session === void 0) throw new YibanSessionExpiredError();
	return session.cookie;
}
/**
* 判断响应是不是「登录已超时」。
*
* 实测：列表接口在会话过期时仍返回 HTTP 200，body 是
* `{"code":"301","data":"<SSO 登录页 URL>","msg":"登陆已超时..."}`；
* 详情接口则直接吐 SSO 登录页 HTML。两种都要识别出来。
*/
function looksExpiredJson(payload) {
	if (payload === null || typeof payload !== "object") return false;
	return String(payload.code) === "301";
}
function looksExpiredHtml(html) {
	return /统一身份认证登录/.test(html) || /loginssopage/.test(html);
}
/** 去掉 HTML 标签与多余空白，把详情页的 value 单元格变成纯文本。 */
function textOf(html) {
	return html.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/\s+/g, " ").trim();
}
/**
* 从 `samplewfcode` 里解析出可执行的操作。
*
* 该字段是服务端渲染的按钮 HTML，形如：
*   `<a class="layui-btn ..." lay-event="edit" gxqt-url="...approveFlag=Y" ...>审核</a>`
* 所以直接按按钮文案判定，不解析 URL —— URL 里的 approveFlag 两者都一样，
* 区分不出是「审核」还是「教师撤销」。
*/
function parseRowAction(samplewfcode) {
	if (typeof samplewfcode !== "string" || samplewfcode === "") return "";
	const text = (/<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(samplewfcode)?.[1] ?? "").replace(/<[^>]+>/g, "").trim();
	if (text === "审核") return "review";
	if (text === "教师撤销") return "revoke";
	return "";
}
/** 默认筛选：只看 15 天内（fifteenDays=Y）。 */
const EMPTY_LEAVE_FILTER = {
	studentNo: "",
	name: "",
	college: "",
	major: "",
	className: "",
	days: "",
	travelType: "",
	phone: "",
	status: "",
	fifteenDays: "Y"
};
/** 筛选项 → 表单参数。服务端要求 `gxqtQingJia.` 前缀，空值会被忽略。 */
function leaveFilterParams(filter) {
	const params = new URLSearchParams();
	for (const [key, field] of [
		["studentNo", "gxqt_qingjia_xh"],
		["name", "gxqt_qingjia_xm"],
		["college", "gxqt_qingjia_xy"],
		["major", "gxqt_qingjia_zy"],
		["className", "deptid"],
		["days", "gxqt_qingjia_days"],
		["travelType", "gxqt_qingjia_chuxingtype"],
		["phone", "gxqt_qingjia_lxdh"],
		["status", "status"],
		["fifteenDays", "fifteenDays"]
	]) {
		const value = filter[key];
		if (value !== "") params.set(`gxqtQingJia.${field}`, value);
	}
	return params;
}
function pickText(value) {
	return typeof value === "string" ? value : "";
}
/**
* 拼出「请假去向」的完整文本。
*
* 学校把去向拆成四个字段存：
*   `gxqt_qingjia_sheng` / `gxqt_qingjia_shi` / `gxqt_qingjia_quxian` / `gxqt_qingjia_qjqx`
* 详情页就是把它们用空格连起来显示的（实测：
* 「新疆维吾尔自治区 乌鲁木齐市 沙依巴克区 红庙子路天海小区一号楼四单元403号」）。
*
* 之前只取 `qjqx` 当去向，于是省市县全丢了 —— 列表里只剩门牌号，
* 一眼看不出人在哪个省市。这里按详情页的顺序拼回去。
*
* 空段要跳过：市内请假的省市县三个字段都是空串，只剩详细地址。
* 不去重：有的学生把「新疆维吾尔自治区乌鲁木齐市…」整个写进详细地址，
* 拼出来会和详情页一样有重复，但**与学校页面保持一致**比自作聪明去重更可预期。
*/
function composeDestination(province, city, county, address) {
	return [
		province,
		city,
		county,
		address
	].map((part) => part.trim()).filter((part) => part !== "").join(" ");
}
/** 把接口返回的一行转成界面用的结构。 */
function toLeaveRow(raw) {
	if (raw === null || typeof raw !== "object") return void 0;
	const record = raw;
	const id = pickText(record.gxqt_qingjia_id);
	if (id === "") return void 0;
	const uploads = record.frameGxqtUploads;
	const province = pickText(record.gxqt_qingjia_sheng);
	const city = pickText(record.gxqt_qingjia_shi);
	const county = pickText(record.gxqt_qingjia_quxian);
	const address = pickText(record.gxqt_qingjia_qjqx);
	return {
		id,
		studentNo: pickText(record.gxqt_qingjia_xh),
		name: pickText(record.gxqt_qingjia_xm),
		college: pickText(record.gxqt_qingjia_xy),
		major: pickText(record.gxqt_qingjia_zy),
		className: pickText(record.deptid),
		type: pickText(record.gxqt_qingjia_leixing),
		reason: pickText(record.gxqt_qingjia_yuanyin),
		province,
		city,
		county,
		address,
		destination: composeDestination(province, city, county, address),
		startTime: pickText(record.gxqt_qingjia_starttime),
		endTime: pickText(record.gxqt_qingjia_endtime),
		days: pickText(record.gxqt_qingjia_days),
		travelType: pickText(record.gxqt_qingjia_chuxingtype),
		phone: pickText(record.gxqt_qingjia_lxdh),
		familyName: pickText(record.gxqt_qingjia_jtcy_xm),
		familyRelation: pickText(record.gxqt_qingjia_jtcy_cw),
		familyPhone: pickText(record.gxqt_qingjia_jtcy_lxdh),
		createdAt: pickText(record.addtime),
		status: pickText(record.status),
		statusStyle: pickText(record.samplewfstyle),
		statusKey: "",
		hasUploads: Array.isArray(uploads) && uploads.length > 0,
		attachments: [],
		rowAction: parseRowAction(record.samplewfcode),
		outOfCampus: ""
	};
}
/**
* 并发上限。
*
* 学校接口对并发敏感，实测并发 3 时 20 条详情约 0.8s，并发 5 约 0.5s，
* 但再往上容易触发限流。取 3 是稳妥的折中：翻页等待可以接受，
* 又不会给对方造成瞬时压力。
*/
const ATTACHMENT_CONCURRENCY = 3;
/**
* 批量取附件：为每个 id 读详情页并解析附件。
*
* 为什么必须这样：列表接口的 `frameGxqtUploads` 恒为 null（实测 525 条全 null），
* 附件只存在于详情页 HTML 里。要让列表显示附件数量，只能逐条读。
*
* 单条失败不影响其它条目 —— 结果里没有那个 id 即可，界面当作「未知」。
*/
async function fetchAttachmentsByIds(ids) {
	const result = /* @__PURE__ */ new Map();
	if (ids.length === 0) return result;
	const cookie = await sessionCookie$1();
	let cursor = 0;
	const worker = async () => {
		while (cursor < ids.length) {
			const id = ids[cursor];
			cursor += 1;
			try {
				const url = `${BASE$1}/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=${encodeURIComponent(id)}`;
				const response = await fetch(url, { headers: {
					Accept: "text/html,application/xhtml+xml",
					Referer: `${BASE$1}/rcsw/listGxqtQingJia.do`,
					Cookie: cookie
				} });
				if (!response.ok) continue;
				const html = await response.text();
				if (looksExpiredHtml(html)) continue;
				result.set(id, parseAttachments(html));
			} catch {}
		}
	};
	await Promise.all(Array.from({ length: Math.min(ATTACHMENT_CONCURRENCY, ids.length) }, () => worker()));
	return result;
}
/** 内部用：给列表行补附件（列表接口本身不带附件）。 */
async function fetchAttachmentsForRows(rows, _cookie) {
	return fetchAttachmentsByIds(rows.map((row) => row.id));
}
/**
* 审核状态字典的**兜底值**。
*
* 正常情况下用 `fetchStatusOptions()` 从上游实时取（见该函数说明），
* 这份常量只在接口临时不可用时顶上，避免下拉框整个空掉。
*
* 实测这 10 项与上游一致，但**不要把它当成唯一事实来源** ——
* 学校以后加状态（比如「已延期」）时，实时取的那条路会自动跟上。
*/
const LEAVE_STATUS_OPTIONS = Object.freeze([
	{
		value: "0",
		label: "首次提交"
	},
	{
		value: "1",
		label: "重新提交"
	},
	{
		value: "2",
		label: "班主任/辅导员通过，系部分管领导待审核"
	},
	{
		value: "3",
		label: "系部分管领导已审核，学生处待审核"
	},
	{
		value: "4",
		label: "学生处已审核，校领导待审核"
	},
	{
		value: "5",
		label: "终审通过"
	},
	{
		value: "6",
		label: "已销假"
	},
	{
		value: "8",
		label: "学生撤销"
	},
	{
		value: "9",
		label: "已拒绝"
	},
	{
		value: "99",
		label: "老师通过后撤销"
	}
]);
Object.freeze([
	{
		value: "1",
		label: "市内"
	},
	{
		value: "2",
		label: "省内（出市）"
	},
	{
		value: "3",
		label: "省外（出省）"
	}
]);
/**
* 「全部状态」的筛选值 = 把字典里所有 key 用逗号连起来。
*
* 为什么不能「不传 status」：实测上游**不传 status 等价于只查 status=5**
* （终审通过）——不传时返回 37 条全是终审通过，传 `status=5` 也是 37 条，
* 而显式列出全部 10 个 key 能拿到 524 条。所以「全部」必须显式列全，
* 否则界面上写「全部」、实际只有终审通过一类。
*/
function allStatusValue(options = LEAVE_STATUS_OPTIONS) {
	return options.map((option) => option.value).join(",");
}
/** 状态字典缓存：10 分钟。状态是低频变动数据，不值得每次列表都取一遍。 */
const STATUS_CACHE_TTL_MS = 6e5;
let statusCache;
/**
* 实时取审核状态字典。
*
* 走上游 `getGxqtSampleWfStatus.do?menuobject=GxqtQingJia`（**必须 POST**，
* 用 GET 会 405）。这样学校以后新增状态，筛选下拉和「全部」都会自动跟上，
* 不需要改代码。
*
* 取不到时回落到 `LEAVE_STATUS_OPTIONS`：宁可选项旧一点，也不能让
* 「全部」变成空串 —— 空串会被上游当成「只查终审通过」，正是要修的那个 bug。
*/
async function fetchStatusOptions() {
	const now = Date.now();
	if (statusCache !== void 0 && now - statusCache.at < STATUS_CACHE_TTL_MS) return statusCache.options;
	try {
		const cookie = await sessionCookie$1();
		const response = await fetch(`${BASE$1}/gxqtsmplwf/getGxqtSampleWfStatus.do?menuobject=GxqtQingJia`, {
			method: "POST",
			headers: {
				...BASE_HEADERS,
				"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
				Cookie: cookie
			},
			body: ""
		});
		if (!response.ok) throw new Error(`状态字典接口返回 ${response.status}。`);
		const text = await response.text();
		const payload = JSON.parse(text);
		if (String(payload.code) !== "0") throw new Error("状态字典返回非成功状态。");
		const list = Array.isArray(payload.data) ? payload.data : [];
		const options = [];
		for (const item of list) {
			if (item === null || typeof item !== "object") continue;
			const entry = item;
			const value = pickText(entry.key);
			const label = pickText(entry.value);
			if (value === "" || label === "") continue;
			options.push({
				value,
				label
			});
		}
		if (options.length === 0) throw new Error("状态字典为空。");
		statusCache = {
			options,
			at: now
		};
		return options;
	} catch {
		return [...LEAVE_STATUS_OPTIONS];
	}
}
/** 拉一页请假列表。 */
async function fetchLeaveList(input) {
	const cookie = await sessionCookie$1();
	const params = new URLSearchParams();
	params.set("pageNum", String(Math.max(1, Math.trunc(input.pageNum))));
	params.set("pageSize", String(Math.max(1, Math.trunc(input.pageSize))));
	if (input.filter !== void 0) for (const [key, value] of leaveFilterParams(input.filter)) params.set(key, value);
	const response = await fetch(`${BASE$1}/rcsw/listjsonGxqtQingJia.do`, {
		method: "POST",
		headers: {
			...BASE_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
			Cookie: cookie
		},
		body: params.toString()
	});
	if (!response.ok) throw new Error(`请假列表接口返回 ${response.status}。`);
	const text = await response.text();
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		if (looksExpiredHtml(text)) throw new YibanSessionExpiredError();
		throw new Error("请假列表返回格式异常。");
	}
	if (looksExpiredJson(payload)) throw new YibanSessionExpiredError();
	const record = payload;
	if (String(record.code) === "9999") throw new YibanEmptyResultError();
	if (String(record.code) !== "0") throw new Error(typeof record.msg === "string" && record.msg !== "" ? record.msg : "请假列表查询失败。");
	const data = record.data ?? {};
	const list = Array.isArray(data.datalist) ? data.datalist : [];
	const statusOptions = await fetchStatusOptions();
	const keyByLabel = new Map(statusOptions.map((item) => [item.label, item.value]));
	const rows = list.map(toLeaveRow).filter((row) => row !== void 0).map((row) => ({
		...row,
		statusKey: keyByLabel.get(row.status) ?? ""
	}));
	if (input.withAttachments === true) {
		const attachmentsByRow = await fetchAttachmentsForRows(rows, cookie);
		for (const row of rows) row.attachments = attachmentsByRow.get(row.id) ?? [];
	}
	return {
		rows,
		total: Number(data.totalCount) || 0,
		pageNum: Number(data.pageNum) || input.pageNum,
		pageSize: Number(data.pageSize) || input.pageSize,
		totalPage: Number(data.totalPage) || 0
	};
}
/**
* 取院系字典。
*
* 不传 parent 得到学院列表；传 `fuid=<上级 key>` 得到其下的专业，
* 再往下得到班级。学校前端就是这么级联的。
*/
async function fetchDeptOptions(parent) {
	const cookie = await sessionCookie$1();
	const body = parent === void 0 || parent === "" ? new URLSearchParams() : new URLSearchParams({ fuid: parent });
	const response = await fetch(`${BASE$1}/framegxqt/getGxqtDeptAllForStu.do`, {
		method: "POST",
		headers: {
			...BASE_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
			Cookie: cookie
		},
		body: body.toString()
	});
	if (!response.ok) throw new Error(`院系字典接口返回 ${response.status}。`);
	const text = await response.text();
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		if (looksExpiredHtml(text)) throw new YibanSessionExpiredError();
		throw new Error("院系字典返回格式异常。");
	}
	if (looksExpiredJson(payload)) throw new YibanSessionExpiredError();
	const record = payload;
	if (String(record.code) !== "0") return [];
	const list = Array.isArray(record.data) ? record.data : [];
	const options = [];
	for (const item of list) {
		if (item === null || typeof item !== "object") continue;
		const entry = item;
		const value = pickText(entry.key);
		const label = pickText(entry.value);
		if (value === "" || label === "") continue;
		options.push({
			value,
			label
		});
	}
	return options;
}
/**
* 解码 HTML 实体。
*
* 详情页把附件 JSON 塞在 `gxqt-value` 属性里，里面的引号被编码成
* `&#034;`（十进制实体），不能只处理 `&quot;`。实测学校用的是
* `&#034;`，所以这里以数字实体为主，同时兼容命名实体。
*/
function decodeHtmlEntities(text) {
	return text.replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16))).replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec))).replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
/**
* 从详情页 HTML 里解析附件列表。
*
* 结构：`<div id="gxqtupload" gxqt-value="[{&quot;id&quot;:...}]"></div>`
* 没有附件时该属性是 `[]`。
*
* 注意：列表接口的 `frameGxqtUploads` 恒为 null（实测 525 条全是 null），
* 附件只存在于详情页，所以只能在详情里取。
*/
function parseAttachments(html) {
	const match = /id="gxqtupload"[^>]*gxqt-value="([^"]*)"/.exec(html);
	if (match === null) return [];
	const decoded = decodeHtmlEntities(match[1]);
	if (decoded.trim() === "" || decoded.trim() === "[]") return [];
	let list;
	try {
		list = JSON.parse(decoded);
	} catch {
		return [];
	}
	if (!Array.isArray(list)) return [];
	const attachments = [];
	for (const item of list) {
		if (item === null || typeof item !== "object") continue;
		const entry = item;
		const url = pickText(entry.filehttpurl);
		if (url === "") continue;
		const mime = pickText(entry.filetype);
		attachments.push({
			id: pickText(entry.id),
			name: pickText(entry.filename) || "未命名文件",
			mime,
			ext: pickText(entry.fileext),
			url,
			isImage: mime.startsWith("image/") || /\.(jpe?g|png|gif|bmp|webp)$/i.test(pickText(entry.fileext)),
			uploadedAt: pickText(entry.addtime)
		});
	}
	return attachments;
}
/**
* 解析详情页 HTML。
*
* 页面结构非常规整：每个字段是
*   <label class="layui-form-label">标签:</label>
*   <div class="layui-form-mid">值</div>
* 「审核历史」那一项的值是整张表格，单独解析成 history。
*/
function parseLeaveDetail(html, id) {
	const fields = [];
	const history = [];
	const items = html.split("<div class=\"layui-form-item\"");
	for (const item of items) {
		const labelMatch = /<label class="layui-form-label"[^>]*>([\s\S]*?)<\/label>/.exec(item);
		if (labelMatch === null) continue;
		const label = textOf(labelMatch[1]).replace(/[:：]$/, "").trim();
		if (label === "") continue;
		if (label === "审核历史") {
			for (const row of item.matchAll(/<tr>([\s\S]*?)<\/tr>/g)) {
				const cells = [...row[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((match) => textOf(match[1]));
				if (cells.length < 5) continue;
				history.push({
					step: cells[0],
					handler: cells[1],
					memo: cells[2],
					status: cells[3],
					time: cells[4]
				});
			}
			continue;
		}
		const valueMatch = /<div class="layui-form-mid"[^>]*>([\s\S]*?)<\/div>/.exec(item);
		if (valueMatch === null) continue;
		fields.push({
			label,
			value: textOf(valueMatch[1])
		});
	}
	return {
		id,
		fields,
		history,
		attachments: parseAttachments(html)
	};
}
/**
* 取一条请假详情。
*
* 用**不带 approveFlag** 的地址，拿到的是纯只读页：
* 页脚只有「关闭」，没有「审核通过 / 退回」按钮。
* 审核弹窗另走 {@link fetchLeaveDetailForReview}，两者刻意分开。
*/
async function fetchLeaveDetail(id) {
	const cookie = await sessionCookie$1();
	const url = `${BASE$1}/rcsw/viewGxqtQingJia.do?gxqt_qingjia_id=${encodeURIComponent(id)}`;
	const response = await fetch(url, { headers: {
		Accept: "text/html,application/xhtml+xml",
		Referer: `${BASE$1}/rcsw/listGxqtQingJia.do`,
		Cookie: cookie
	} });
	if (!response.ok) throw new Error(`请假详情接口返回 ${response.status}。`);
	const html = await response.text();
	if (looksExpiredHtml(html)) throw new YibanSessionExpiredError();
	return parseLeaveDetail(html, id);
}
Object.freeze([
	"首次提交",
	"重新提交",
	"班主任/辅导员通过，系部分管领导待审核",
	"系部分管领导已审核，学生处待审核",
	"学生处已审核，校领导待审核"
]);
/**
* 提交审核结论（**单条或批量**）。
*
* 这是本插件唯一的写操作。不碰删除 / 修改 / 附件上传。
*
* ## 批量是怎么实现的
*
* 易班的 `saveapproveGxqtQingJia.do` **本身就支持多条** —— `dataids`
* 用英文逗号连接即可。实测（用户抓的 HAR）：
*
*     POST /rcsw/saveapproveGxqtQingJia.do?approvestatus=Y
*     body: dataids=<id1>%2C<id2>&approvememo=
*     → {"code":0,"msg":"成功操作:2条。","data":null}
*
* 所以不需要另调 `batchApproveGxqtQingJia.do`（那个是打开弹窗页的 GET），
* 单条和批量走同一个接口。
*
* 参数与服务端页面完全一致：
*   - `dataids`    记录 id（服务端表单里是隐藏域，单条就是一个 id）
*   - `approvememo` 审核备注
*
* 备注规则（需求明确，且服务端也是这么做的）：
*   - 审核通过（Y）→ 备注**可以**为空
*   - 退回（N）    → 备注**必须**有内容
* 前端会先拦一道，这里再兜一次 —— 少发一次注定失败的请求，
* 也避免把「退回」误记成「无理由退回」。
*
* 「教师撤销」也走这里、也传 Y：依据是撤销后审核历史里多出的那条记录，
* 状态列写的是「通过」而不是「退回」。这是实测推断，未做写操作验证。
*/
async function submitLeaveApproval(input) {
	const ids = input.ids.map((item) => item.trim()).filter((item) => item !== "");
	if (ids.length === 0) throw new Error("缺少请假记录标识。");
	const memo = input.memo.trim();
	if (input.verdict === "N" && memo === "") throw new Error("退回必须填写审核备注。");
	const cookie = await sessionCookie$1();
	const params = new URLSearchParams();
	params.set("dataids", ids.join(","));
	params.set("approvememo", memo);
	const response = await fetch(`${BASE$1}/rcsw/saveapproveGxqtQingJia.do?approvestatus=${input.verdict}`, {
		method: "POST",
		headers: {
			...BASE_HEADERS,
			"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
			Cookie: cookie
		},
		body: params.toString()
	});
	if (!response.ok) throw new Error(`审核提交接口返回 ${response.status}。`);
	const text = await response.text();
	let payload;
	try {
		payload = JSON.parse(text);
	} catch {
		if (looksExpiredHtml(text)) throw new YibanSessionExpiredError();
		throw new Error("审核提交返回格式异常。");
	}
	if (looksExpiredJson(payload)) throw new YibanSessionExpiredError();
	const record = payload;
	const message = typeof record.msg === "string" ? record.msg : "";
	if (String(record.code) !== "0") throw new Error(message !== "" ? message : "审核提交失败。");
	return {
		ok: true,
		message: message === "" ? "操作成功！" : message
	};
}
/**
* 报表行的匹配键。
*
* 主列表和报表是两套应用、两套接口，没有共同主键（报表里根本没有记录 id）。
* 实测可用的组合是「学号 + 开始时间 + 结束时间」：529 条全部命中，零遗漏。
* 用 `|` 分隔并保留原样格式（时间不做归一化，两边格式本来就一致）。
*/
function outOfCampusKey(studentNo, startTime, endTime) {
	return `${studentNo.trim()}|${startTime.trim()}|${endTime.trim()}`;
}
/** 把报表 HTML 里的表格解析成「表头数组 + 二维数据」。 */
function parseReportTable(html) {
	const headers = [];
	for (const match of html.matchAll(/<td id="0_(\d+)"[^>]*>([\s\S]*?)<\/td>/g)) headers[Number(match[1])] = match[2].replace(/<[^>]+>/g, "").trim();
	const cells = /* @__PURE__ */ new Map();
	for (const match of html.matchAll(/<td id="(\d+)_(\d+)"([^>]*)>([\s\S]*?)<\/td>/g)) {
		const row = Number(match[1]);
		const col = Number(match[2]);
		if (row === 0) continue;
		if (!cells.has(row)) cells.set(row, []);
		cells.get(row)[col] = match[4].replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").trim();
	}
	return {
		headers,
		rows: [...cells.keys()].sort((a, b) => a - b).map((row) => cells.get(row))
	};
}
/**
* 报表分页大小。
*
* 实测 `_pageSize=100` 能正常返回 100 行，529 条总共 6 次请求、约 1 秒。
* 不取更大值是因为报表页本身默认 20，一次要太多容易被当成异常请求。
*/
const REPORT_PAGE_SIZE = 100;
/** 报表最多拉多少页，防止服务端分页异常时死循环。 */
const REPORT_MAX_PAGES = 20;
/**
* 拉全量「请假列表」报表，返回 `匹配键 → 是否出校` 的映射。
*
* 为什么要走报表：列表接口 `listjsonGxqtQingJia.do` 的 38 个字段里
* 完全没有「是否出校」，而学校的「请假列表」报表有这一列。
* 报表是独立应用（GBI），要三步：
*   1. GET  gbireportinfo.do?publicid=…      → 拿到一个单次有效的 token 和报表页地址
*   2. POST <报表页>.ghtml                   → 报表页（里面才是最终的 t 令牌）
*   3. POST /gbi/report/list.htm             → 真正的表格数据（HTML）
*
* 注意 token 是**单次有效**的，所以每次都要重新走一遍前两步，
* 不能缓存下来复用。
*
* 失败一律返回空 Map：这是锦上添花的字段，拿不到不该拖垮整个列表。
*/
async function fetchOutOfCampus() {
	const result = /* @__PURE__ */ new Map();
	let cookie;
	try {
		cookie = await sessionCookie$1();
	} catch {
		return result;
	}
	try {
		const entryResponse = await fetch(`${BASE$1}/gbireportinfo.do?publicid=${LEAVE_REPORT_PUBLIC_ID}`, { headers: {
			Accept: "text/html",
			Referer: `${BASE$1}/MainApplication.do`,
			Cookie: cookie
		} });
		if (!entryResponse.ok) return result;
		const entryHtml = await entryResponse.text();
		const action = /action="([^"]+)"/.exec(entryHtml)?.[1];
		if (action === void 0 || action === "") return result;
		const entryParams = new URLSearchParams();
		for (const match of entryHtml.matchAll(/<INPUT[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi)) entryParams.set(match[1], match[2]);
		const reportResponse = await fetch(action, {
			method: "POST",
			headers: {
				Accept: "text/html",
				"Content-Type": "application/x-www-form-urlencoded",
				Referer: `${BASE$1}/MainApplication.do`,
				Cookie: cookie
			},
			body: entryParams.toString()
		});
		if (!reportResponse.ok) return result;
		const reportHtml = await reportResponse.text();
		const reportParams = new URLSearchParams();
		for (const match of reportHtml.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/gi)) reportParams.set(match[1], match[2]);
		if (!reportParams.has("t")) return result;
		for (let page = 1; page <= REPORT_MAX_PAGES; page += 1) {
			const params = new URLSearchParams(reportParams);
			params.set("_curPage", String(page));
			params.set("_pageSize", String(REPORT_PAGE_SIZE));
			const pageResponse = await fetch(`${GBI_BASE}/gbi/report/list.htm`, {
				method: "POST",
				headers: {
					Accept: "text/html",
					"X-Requested-With": "XMLHttpRequest",
					"Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
					Referer: action,
					Cookie: cookie
				},
				body: params.toString()
			});
			if (!pageResponse.ok) break;
			const pageHtml = await pageResponse.text();
			const { headers, rows } = parseReportTable(pageHtml);
			const colNo = headers.indexOf("学号");
			const colStart = headers.indexOf("开始时间");
			const colEnd = headers.indexOf("结束时间");
			const colOut = headers.indexOf("是否出校");
			if (colNo < 0 || colStart < 0 || colEnd < 0 || colOut < 0) break;
			for (const row of rows) {
				const key = outOfCampusKey(row[colNo] ?? "", row[colStart] ?? "", row[colEnd] ?? "");
				const value = row[colOut] ?? "";
				if (!result.has(key) || result.get(key) === "" && value !== "") result.set(key, value);
			}
			const total = Number(/总记录数:(\d+)/.exec(pageHtml)?.[1] ?? "0");
			if (rows.length === 0 || result.size >= total) break;
		}
	} catch {
		return result;
	}
	return result;
}
//#endregion
//#region src/yiban-student.ts
/**
* 学生资料 —— 易班采集数据（Host 端）。
*
* 数据来源是学校的易班学工系统（`yiban.shzvce.cn`），老师查学生信息那一套：
*
*   列表（四级级联，都是 GET + JSONP 包裹）
*     /xj/teacherfindstu/listTeacherFindStudentForYX.do            学院
*     /xj/teacherfindstu/listTeacherFindStudentForZY.do?deptfid=   专业
*     /xj/teacherfindstu/listTeacherFindStudentForBJ.do?deptfid=   班级
*     /xj/teacherfindstu/listTeacherFindStudent.do?xy=&zy=&bj=     学生
*
*   详情（POST，`clienttype=srapp&id=<学生 id>`）
*     findStudentByIdDetails.do     主档 + 上级 + 社区
*     findStudentFamilyDetails.do   家庭情况 + 家庭成员
*     findStudentBorrowBookList.do  借阅（要额外 jyType=zjxx）
*     findStudentKaoshiList.do      考试（要额外 ksType=rcks）
*     findStudentZizhiList.do       资助
*     findStudentChengFaList.do     惩处
*     findStudentXiaoFeiList.do     消费
*
* 鉴权：只要带登录后的 Cookie。`srappverify.do` 只是前端用来确认会话是否
* 还活着（回一个 srvt），列表和详情接口本身都不接收这个参数，所以这里
* 直接复用请假模块那份会话（同一个易班账号，同一个 Cookie）。
*
* 返回体一律是 `jQuery1234_5678({...})` 这种 JSONP 包裹，要剥壳再解析。
*/
/** 学工系统基址（`/xj/` 这一套挂在根路径下，不在 gxqtxiaoyingyong 里）。 */
const BASE = "https://yiban.shzvce.cn";
/**
* 「学生信息管理」这个应用在门户上的 appid。
*
* 从主门户 `/gaut/Mainportalpage.do` 点进去时会跳到
* `/gaut/loginssotoken?appid=<这个>&oxgapptype=pc`，完成一次 SSO 换票
* 之后才有权访问 `/xj/` 那一套接口。**跳过换票直接调 `/xj/` 会被弹到
* 统一身份认证登录页** —— 这就是「明明登录了却读不到学生数据」的原因。
*/
const STUDENT_APP_ID = "edeb23f988c644f99c1eaf55ab2832f0";
/** 浏览器 UA：服务端会看这个，UA 不像浏览器时直接 403。 */
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";
/** 列表页与详情页的 Referer，服务端会看。 */
const LIST_REFERER = `${BASE}/sraswap/teacher/findstudent.html`;
const DETAIL_REFERER = `${BASE}/sraswap/teacher/findstudentdetail.html`;
/**
* 与学校前端一致的请求头。
*
* **不要加 `X-Requested-With: XMLHttpRequest`**：实测带上它学生接口
* 一律返回 403（空 body），去掉就 200。HAR 里浏览器确实发了这个头，
* 但浏览器同时带着一整套完整的 fetch 上下文，我们的 Node 端复现不了，
* 服务端就把它当成非法 AJAX 请求拒掉了。既然不带能通，就不带。
*/
const LIST_HEADERS = {
	Accept: "text/javascript, application/javascript, */*; q=0.01",
	"Accept-Language": "zh-CN,zh;q=0.9",
	Referer: LIST_REFERER,
	"User-Agent": UA
};
/** 把 Set-Cookie 合并进现有 Cookie 串（同名覆盖）。 */
function mergeSetCookie(cookie, headers) {
	const list = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") ?? ""].filter((text) => text !== "");
	const map = /* @__PURE__ */ new Map();
	for (const part of cookie.split(";")) {
		const index = part.indexOf("=");
		if (index <= 0) continue;
		map.set(part.slice(0, index).trim(), part.slice(index + 1).trim());
	}
	for (const raw of list) {
		const first = raw.split(";")[0] ?? "";
		const index = first.indexOf("=");
		if (index <= 0) continue;
		map.set(first.slice(0, index).trim(), first.slice(index + 1).trim());
	}
	return [...map].map(([key, value]) => `${key}=${value}`).join("; ");
}
/**
* SSO 换票：用门户会话换出 `/xj/` 子系统的会话。
*
* 完整链路（实测）：
*   GET /gaut/loginssotoken?appid=…  → 302 /sras/logingxqtsso?ssoinfo=…
*   GET /sras/logingxqtsso?ssoinfo=… → 302 /xj           （发 gaut_sras_login）
*   GET /xj                          → 302 /xj/
*   GET /xj/                         → 302 /xj/MianApplication.do （发 xj）
*
* 走完之后 Cookie 里多了 `gaut_sras_login` 和 `xj` 两个关键项，
* 此后 `/xj/teacherfindstu/*` 才会正常返回 JSONP。
*
* 手动跟着 302 走（`redirect: 'manual'`），因为每跳一次都会 Set-Cookie，
* 交给 fetch 自动跳会把中间那些 cookie 丢掉。
*
* 已经有 `xj` 就直接跳过，不重复换票。
*/
async function ensureStudentXjSession(cookie) {
	if (/(^|;\s*)xj=/.test(cookie)) return cookie;
	let current = cookie;
	let url = `${BASE}/gaut/loginssotoken?appid=${STUDENT_APP_ID}&oxgapptype=pc`;
	for (let hop = 0; hop < 8; hop += 1) {
		const response = await fetch(url, {
			redirect: "manual",
			headers: {
				"User-Agent": UA,
				Referer: `${BASE}/gaut/Mainportalpage.do`,
				Cookie: current
			}
		});
		current = mergeSetCookie(current, response.headers);
		await response.text().catch(() => "");
		const location = response.headers.get("location");
		if (location === null || location === "") break;
		url = location.startsWith("http") ? location : new URL(location, BASE).toString();
	}
	return current;
}
/** 缓存最近一次换票结果，避免每次请求都走一遍 4 次 302。 */
let xjSessionCache;
/** 换票结果缓存 10 分钟；期间同一个 cookie 直接复用。 */
const XJ_SESSION_TTL_MS = 6e5;
/** 会话失效时抛这个，让界面提示「重新登录」而不是当成空列表。 */
var YibanFindStudentSessionExpiredError = class extends Error {
	constructor(message = "易班会话已过期，请先到「请假审批」里登录易班。") {
		super(message);
		this.name = "YibanFindStudentSessionExpiredError";
	}
};
/**
* 拿到「能访问 `/xj/`」的 Cookie。
*
* 分两步：
*   1. 读请假系统那份会话（同一个易班账号）
*   2. 如果里面还没有 `xj`，走一次 SSO 换票补上，并把结果**写回会话文件**
*      —— 这样下次进来不用再换，也保证重启后仍然有效
*
* 换票结果在进程内再缓存 10 分钟，避免每次点下拉都跳 4 次 302。
*/
async function sessionCookie() {
	const session = await readYibanSession();
	if (session === void 0) throw new YibanFindStudentSessionExpiredError();
	const base = session.cookie;
	const now = Date.now();
	if (xjSessionCache !== void 0 && xjSessionCache.cookie.startsWith(base.split(";")[0] ?? "") && now - xjSessionCache.at < XJ_SESSION_TTL_MS) return xjSessionCache.cookie;
	const upgraded = await ensureStudentXjSession(base);
	xjSessionCache = {
		at: now,
		cookie: upgraded
	};
	if (upgraded !== base) try {
		await writeYibanSession({
			cookie: upgraded,
			username: session.username,
			loggedInAt: session.loggedInAt
		});
	} catch {}
	return upgraded;
}
/**
* 剥掉 JSONP 外壳。
*
* 上游回的是 `jQuery21406683755577349887_1793349302445([...])`，
* 有时也会直接回裸 JSON（服务端判断失误时），两种都要能解析。
*/
function unwrapJsonp(body) {
	const text = body.trim();
	if (text === "") return void 0;
	const match = /^[A-Za-z_$][\w$]*\d*_?\d*\s*\(([\s\S]*)\)\s*;?\s*$/.exec(text);
	const payload = match === null ? text : match[1];
	return JSON.parse(payload);
}
/** 上游说「登录已超时」时回的是 301 + SSO 地址。 */
function looksExpired(payload) {
	if (payload === null || typeof payload !== "object") return false;
	return String(payload.code) === "301";
}
/** 发一个 GET，返回剥壳后的 JSON。 */
async function getJsonp(path, params) {
	const cookie = await sessionCookie();
	const query = new URLSearchParams({
		clienttype: "srapp",
		...params,
		_: String(Date.now())
	});
	const response = await fetch(`${BASE}/xj/${path}?${query.toString()}`, { headers: {
		...LIST_HEADERS,
		Cookie: cookie
	} });
	if (!response.ok) throw new Error(`易班学生列表接口返回 ${response.status}。`);
	const body = await response.text();
	if (/统一身份认证|loginssopage/i.test(body)) throw new YibanFindStudentSessionExpiredError();
	const payload = unwrapJsonp(body);
	if (looksExpired(payload)) throw new YibanFindStudentSessionExpiredError();
	return payload;
}
/** 发一个 POST（参数走 query，和学校前端一致），返回剥壳后的 JSON。 */
async function postJsonp(path, params, referer) {
	const cookie = await sessionCookie();
	const query = new URLSearchParams({
		clienttype: "srapp",
		...params
	});
	const response = await fetch(`${BASE}/xj/${path}?${query.toString()}`, {
		method: "POST",
		headers: {
			...LIST_HEADERS,
			Referer: referer,
			"Content-Type": "application/x-www-form-urlencoded;charset=UTF-8",
			Cookie: cookie
		},
		body: ""
	});
	if (!response.ok) throw new Error(`易班学生详情接口返回 ${response.status}。`);
	const body = await response.text();
	if (/统一身份认证|loginssopage/i.test(body)) throw new YibanFindStudentSessionExpiredError();
	const payload = unwrapJsonp(body);
	if (looksExpired(payload)) throw new YibanFindStudentSessionExpiredError();
	return payload;
}
/** 把上游的 `[{id,title}]` 转成 `{value,label}`。 */
function toOptions(payload) {
	if (!Array.isArray(payload)) return [];
	const result = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of payload) {
		if (item === null || typeof item !== "object") continue;
		const record = item;
		const value = typeof record.id === "string" ? record.id : "";
		const label = typeof record.title === "string" ? record.title.trim() : "";
		if (value === "" || label === "" || seen.has(value)) continue;
		seen.add(value);
		result.push({
			value,
			label
		});
	}
	return result;
}
/** 取学院列表。老师能看到的范围由账号权限决定。 */
async function fetchStudentColleges() {
	return toOptions(await getJsonp("teacherfindstu/listTeacherFindStudentForYX.do", {}));
}
/** 取某学院下的专业。 */
async function fetchStudentMajors(collegeId) {
	if (collegeId === "") return [];
	return toOptions(await getJsonp("teacherfindstu/listTeacherFindStudentForZY.do", { deptfid: collegeId }));
}
/** 取某专业下的班级。 */
async function fetchStudentClasses(majorId) {
	if (majorId === "") return [];
	return toOptions(await getJsonp("teacherfindstu/listTeacherFindStudentForBJ.do", { deptfid: majorId }));
}
/**
* 取学生名单。
*
* **必须把上游前端那七个参数一次传全**（`xy/zy/bj/xnj/xm/xh/sfzh`）。
* 实测：只传 `xy/zy/bj` 三项会返回 **200 + 0 字节**（看起来像「这个班没人」），
* 把四个空参数也带上就正常返回 37 人。学校前端 `yz()` 就是这么发的，
* 服务端大概是用参数存在与否来判断请求是否合法。
*
* 另外三类筛选也是这个接口，直接传对应参数即可（实测都只回 1 条）：
*   学号 `xh`、姓名 `xm`（**双重 encodeURI**）、身份证 `sfzh`
*
* 需求：一次拉完整个班，前端不再分页（一个班几十人，上游一次全给）。
*/
async function fetchStudentList(input) {
	const name = input.name === void 0 || input.name === "" ? "" : encodeURI(encodeURI(input.name));
	const payload = await getJsonp("teacherfindstu/listTeacherFindStudent.do", {
		xy: input.college,
		zy: input.major,
		bj: input.className,
		xnj: "",
		xm: name,
		xh: input.studentNo ?? "",
		sfzh: input.idCard ?? ""
	});
	if (!Array.isArray(payload)) return [];
	const result = [];
	const seen = /* @__PURE__ */ new Set();
	for (const item of payload) {
		if (item === null || typeof item !== "object") continue;
		const record = item;
		const id = typeof record.id === "string" ? record.id : "";
		const name = typeof record.title === "string" ? record.title.trim() : "";
		if (id === "" || name === "" || seen.has(id)) continue;
		seen.add(id);
		result.push({
			id,
			name
		});
	}
	return result;
}
/**
* 学生主档的字段白名单，**顺序与标签以手机端详情页为准**。
*
* 上游 `dzxjStudentInfo` 有 57 个字段，一大半是空的或内部 id。
* 这里挑出老师真会看的那些，并严格对齐学校手机端
* `/sraswap/teacher/findstudentdetail.html` 的中文标签 ——
* 之前漏了 `zzmm`（政治面貌）、`xymc`（学院名称）、`zymc`（专业名称）、
* `yzbm`（邮政编码）、`jg`（籍贯）、`xq/ssl/ssdy/ssh`（宿舍），
* 都是从那个页面的 HTML 里逐个核对补上的。
*
* 顺序即界面顺序：身份 → 学籍归属 → 联系方式 → 籍贯。
*/
const MAIN_FIELDS = [
	["dzxj_studentinfo_xm", "姓名"],
	["dzxj_studentinfo_xh", "学号"],
	["dzxj_studentinfo_xb", "性别"],
	["dzxj_studentinfo_mz", "民族"],
	["dzxj_studentinfo_zzmm", "政治面貌"],
	["dzxj_studentinfo_sfzh", "身份证号"],
	["dzxj_studentinfo_xymc", "学院名称"],
	["dzxj_studentinfo_zymc", "专业名称"],
	["dzxj_studentinfo_bj", "班级"],
	["dzxj_studentinfo_jg", "籍贯"],
	["dzxj_studentinfo_jtdz", "家庭地址"],
	["dzxj_studentinfo_yzbm", "邮政编码"],
	["dzxj_studentinfo_brlxdh", "本人联系电话"],
	["dzxj_studentinfo_wx", "微信"],
	["dzxj_studentinfo_rxnf", "入学年份"],
	["dzxj_studentinfo_xlcc", "学历层次"],
	["dzxj_studentinfo_bkybysj", "预计毕业"],
	["dzxj_studentinfo_hkxz", "户口性质"],
	["dzxj_studentinfo_sg", "身高(cm)"],
	["dzxj_studentinfo_tz", "体重(kg)"],
	["dzxj_studentinfo_xuexing", "血型"],
	["dzxj_studentinfo_csri", "出生日期"],
	["dzxj_studentinfo_cym", "曾用名"]
];
/**
* 宿舍。
*
* 手机端把 `xq`（校区）、`ssl`（宿舍楼）、`ssdy`（单元）、`ssh`（宿舍号）
* 四个字段拼在一起显示，标题就叫「宿舍」。这里照做：任意一个非空就拼成一行。
*/
const DORM_FIELDS = [
	["dzxj_studentinfo_xq", "校区"],
	["dzxj_studentinfo_ssl", "宿舍楼"],
	["dzxj_studentinfo_ssdy", "单元"],
	["dzxj_studentinfo_ssh", "宿舍号"]
];
/**
* 社区字段（`dzxjStudentInfoSsqx`）。
*
* 标签严格对齐手机端：
*   `shequganbu` → **干部姓名**（不是「社区干部」）
*   `ganbuphone` → **干部联系电话**（不是「干部电话」或「民警电话」）
*
* 之前把 `minjingphone` 标成「民警电话」而把 `ganbuphone` 标成「干部电话」，
* 用户实际看到的错位就是这里。按学校口径改过来了。
*/
const EXTRA_FIELDS = [
	["dzxj_studentinfo_diyu", "地域"],
	["dzxj_studentinfo_hkszd", "户口所在地"],
	["dzxj_studentinfo_jgsheng", "籍贯(省)"],
	["dzxj_studentinfo_jgshi", "籍贯(市)"],
	["dzxj_studentinfo_jgquxian", "籍贯(县)"],
	["dzxj_studentinfo_qq", "QQ"],
	["dzxj_studentinfo_huochezhan", "就近火车站"],
	["dzxj_studentinfo_shequ", "所属社区"],
	["dzxj_studentinfo_shequganbu", "干部姓名"],
	["dzxj_studentinfo_ganbuphone", "干部联系电话"]
];
/** 家庭情况字段（`dzxjStudentInfoJt`）。 */
const FAMILY_FIELDS = [
	["dzxj_studentinfo_jt_jtlb", "家庭类别"],
	["dzxj_studentinfo_jt_srly", "收入来源"],
	["dzxj_studentinfo_jt_nsr", "家庭年收入"],
	["dzxj_studentinfo_jt_rjnsr", "人均年收入"],
	["dzxj_studentinfo_jt_sfpk", "是否贫困"],
	["dzxj_studentinfo_jt_pkyy", "贫困原因"]
];
/** 家庭成员字段（`dzxjStudentInfoJtcy` 的每一项）。 */
const FAMILY_MEMBER_FIELDS = [
	["dzxj_studentinfo_jtcy_xm", "姓名"],
	["dzxj_studentinfo_jtcy_cw", "关系"],
	["dzxj_studentinfo_jtcy_nl", "年龄"],
	["dzxj_studentinfo_jtcy_zw", "职务"],
	["dzxj_studentinfo_jtcy_gzdwjdz", "工作单位"],
	["dzxj_studentinfo_jtcy_lxdh", "联系电话"]
];
function str(value) {
	if (value === null || value === void 0) return "";
	if (typeof value === "string") return value.trim();
	if (typeof value === "number" || typeof value === "boolean") return String(value);
	return "";
}
/** 按白名单把一组原始字段转成「标签 = 值」，空值直接丢掉。 */
function pickFields$1(raw, whitelist) {
	if (raw === null || typeof raw !== "object") return [];
	const record = raw;
	const fields = [];
	for (const [key, label] of whitelist) {
		const value = str(record[key]);
		if (value === "") continue;
		fields.push({
			label,
			value
		});
	}
	return fields;
}
/**
* 主档 JSON → 详情分组。
*
* 列表和详情共用这一份，保证两边字段、标签、顺序完全一致，
* 也避免「列表里有的字段详情里没有」这种错位。
*/
/**
* 家庭情况 JSON → 分组 + 成员行。
*
* 列表和详情共用同一份，保证「列表里补好的家庭情况和详情里的一模一样」。
*/
function familyToParts(payload) {
	const raw = payload !== null && typeof payload === "object" ? payload : {};
	const family = [];
	const familyFields = pickFields$1(raw.dzxjStudentInfoJt, FAMILY_FIELDS);
	if (familyFields.length > 0) family.push({
		title: "家庭情况",
		fields: familyFields
	});
	const members = [];
	const memberRaw = raw.dzxjStudentInfoJtcy;
	if (Array.isArray(memberRaw)) for (const item of memberRaw) {
		const fields = pickFields$1(item, FAMILY_MEMBER_FIELDS);
		if (fields.length === 0) continue;
		const get = (label) => fields.find((f) => f.label === label)?.value ?? "";
		const parts = [
			get("姓名") + (get("关系") === "" ? "" : `（${get("关系")}）`),
			get("年龄") === "" ? "" : `${get("年龄")} 岁`,
			get("工作单位"),
			get("联系电话")
		].filter((part) => part !== "");
		if (parts.length > 0) members.push({
			label: "成员",
			value: parts.join(" · ")
		});
	}
	return {
		family,
		members
	};
}
function mainToGroups(main) {
	const base = main.dzxjStudentInfo;
	const extra = main.dzxjStudentInfoSsqx;
	const groups = [];
	const basic = pickFields$1(base, MAIN_FIELDS);
	const dorm = pickFields$1(base, DORM_FIELDS);
	if (dorm.length > 0) basic.push({
		label: "宿舍",
		value: dorm.map((field) => field.value).join(" ")
	});
	if (basic.length > 0) groups.push({
		title: "基本信息",
		fields: basic
	});
	const extraFields = pickFields$1(extra, EXTRA_FIELDS);
	if (extraFields.length > 0) groups.push({
		title: "籍贯与联系方式",
		fields: extraFields
	});
	return groups;
}
/** 从主档原始 JSON 里抽列表行需要的字段。 */
function toListRow(id, main) {
	const base = main.dzxjStudentInfo !== null && typeof main.dzxjStudentInfo === "object" ? main.dzxjStudentInfo : {};
	const photoPath = str(main.xjimg);
	const photoUrl = photoPath === "" ? "" : /^https?:\/\//i.test(photoPath) ? photoPath : `${BASE}/xj/${photoPath.replace(/^\/+/, "")}`;
	return {
		id,
		name: str(base.dzxj_studentinfo_xm),
		photoUrl,
		className: str(base.dzxj_studentinfo_bj),
		studentNo: str(base.dzxj_studentinfo_xh),
		gender: str(base.dzxj_studentinfo_xb),
		nation: str(base.dzxj_studentinfo_mz),
		politicalStatus: str(base.dzxj_studentinfo_zzmm),
		idCard: str(base.dzxj_studentinfo_sfzh),
		major: str(base.dzxj_studentinfo_zymc),
		phone: str(base.dzxj_studentinfo_brlxdh),
		groups: mainToGroups(main),
		family: [],
		familyMembers: []
	};
}
/**
* 批量取列表行：逐人拉主档，**受限并发**。
*
* 实测单个主档约 550~1200ms，串行拉 46 人要 28 秒。并发 6 路约 24 秒 ——
* 上游本身慢，并发收益有限，但也不会因为并发被限流（试过 6 路稳定）。
*
* 所以界面那边**先显示名单（姓名即时可见），字段随每人的详情陆续填上**，
* 而不是让用户干等 20 多秒看着空表格。
*/
async function fetchStudentListRows(students, options = {}) {
	const rows = [];
	const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, 10));
	let cursor = 0;
	const worker = async () => {
		while (cursor < students.length) {
			const index = cursor;
			cursor += 1;
			const student = students[index];
			try {
				const [payload, familyPayload] = await Promise.all([postJsonp("teacherfindstu/findStudentByIdDetails.do", { id: student.id }, DETAIL_REFERER), postJsonp("teacherfindstu/findStudentFamilyDetails.do", { id: student.id }, DETAIL_REFERER).catch(() => void 0)]);
				const main = payload !== null && typeof payload === "object" ? payload : {};
				const row = toListRow(student.id, main);
				if (row.name === "") row.name = student.name;
				const parts = familyToParts(familyPayload);
				row.family = parts.family;
				row.familyMembers = parts.members;
				rows.push(row);
				options.onRow?.(row);
			} catch {
				const fallback = {
					...student,
					photoUrl: "",
					className: "",
					studentNo: "",
					gender: "",
					nation: "",
					politicalStatus: "",
					idCard: "",
					major: "",
					phone: "",
					groups: [],
					family: [],
					familyMembers: []
				};
				rows.push(fallback);
				options.onRow?.(fallback);
			}
		}
	};
	await Promise.all(Array.from({ length: concurrency }, worker));
	return rows;
}
/**
* 取一名学生的完整资料。
*
* 主档和家庭情况是两个接口，一起发（互不依赖）；其余四个列表接口
* （借阅/考试/资助/惩处/消费）在实测数据里经常是空数组，
* 而且每个都要多一次往返，所以**不默认调用** —— 需要时再单独取。
*
* `knownGroups`：列表补主档时已经拿到的分组。传了就不再去请求主档，
* 只补家庭情况那一个接口 —— 点「详情」因此不用二次拉一遍主档。
*/
async function fetchStudentDetail(id, knownGroups, knownPhotoUrl) {
	if (id === "") throw new Error("缺少学生 id。");
	const reuse = knownGroups !== void 0 && knownGroups.length > 0;
	const [mainPayload, familyPayload] = await Promise.all([reuse ? Promise.resolve(void 0) : postJsonp("teacherfindstu/findStudentByIdDetails.do", { id }, DETAIL_REFERER), postJsonp("teacherfindstu/findStudentFamilyDetails.do", { id }, DETAIL_REFERER).catch(() => void 0)]);
	const main = mainPayload !== null && typeof mainPayload === "object" ? mainPayload : {};
	const groups = reuse ? [...knownGroups] : mainToGroups(main);
	const { family: familyGroups, members } = familyToParts(familyPayload);
	groups.push(...familyGroups);
	const baseRecord = main.dzxjStudentInfo !== null && typeof main.dzxjStudentInfo === "object" ? main.dzxjStudentInfo : {};
	const name = groups.flatMap((group) => group.fields).find((field) => field.label === "姓名")?.value ?? str(baseRecord.dzxj_studentinfo_xm);
	const photoPath = str(main.xjimg);
	return {
		id,
		name,
		groups,
		familyMembers: members,
		photoUrl: knownPhotoUrl !== void 0 && knownPhotoUrl !== "" ? knownPhotoUrl : photoPath === "" ? "" : /^https?:\/\//i.test(photoPath) ? photoPath : `${BASE}/xj/${photoPath.replace(/^\/+/, "")}`
	};
}
//#endregion
//#region src/local-student-schema.ts
/** 政治面貌。 */
const POLITICAL = [
	"中共党员",
	"中共预备党员",
	"共青团员",
	"无党派人士",
	"其他民主党派",
	"群众"
];
/** 生源类型。 */
const SOURCE_KIND = [
	"普通高中生",
	"三校生",
	"其他"
];
/** 高考录取方式。 */
const ADMIT_KIND = [
	"基于高考直接招生",
	"单独考试招生",
	"其他"
];
/** 学制。 */
const SCHOOL_LENGTH = [
	"2年",
	"3年",
	"4年",
	"5年"
];
/** 学历层次。 */
const EDU_LEVEL = [
	"高职专科",
	"职业本科",
	"五年一贯制专科",
	"三二分段专科",
	"3+2联合培养本科"
];
/** 学籍状态。 */
const ENROLL_STATUS = [
	"在校",
	"退学",
	"开除",
	"休学",
	"毕业",
	"结业",
	"保留学籍",
	"保留入学资格",
	"肄业",
	"暂缓注册",
	"未报到"
];
/** 班级职务。 */
const CLASS_DUTY = [
	"无",
	"班长",
	"团支书",
	"学委",
	"二级班委",
	"宿舍长"
];
/** 户口性质。 */
const HUKOU_KIND = [
	"农户",
	"城镇",
	"非农户"
];
/** 家庭类别。 */
const FAMILY_KIND = [
	"正常家庭",
	"离异家庭",
	"单亲（丧偶）",
	"孤儿",
	"重组家庭（继父/继母）",
	"事实无人抚养",
	"寄养/隔代监护",
	"未婚单亲家庭",
	"其他"
];
/** 是/否 通用。 */
const YES_NO = ["是", "否"];
/**
* 71 项字段，顺序即界面顺序（与学校给的序号 0~70 一致）。
*
* 序号 0「个人照片」也在列表里，但它的编辑走单独的上传控件。
*/
const STUDENT_FIELDS = [
	{
		key: "photo",
		label: "个人照片",
		kind: "photo",
		hint: "可留空"
	},
	{
		key: "studentNo",
		label: "学号",
		kind: "text",
		required: true,
		unique: true,
		pattern: /^[A-Za-z0-9]+$/,
		patternHint: "只能输入字母、数字"
	},
	{
		key: "name",
		label: "姓名",
		kind: "name",
		required: true,
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "formerName",
		label: "曾用名",
		kind: "name",
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "idCard",
		label: "身份证号",
		kind: "idCard",
		required: true,
		unique: true,
		pattern: /^\d{17}[\dXx]$/,
		patternHint: "应为 18 位，最后一位可为字母 X"
	},
	{
		key: "gender",
		label: "性别",
		kind: "computed",
		required: true,
		hint: "由身份证号计算"
	},
	{
		key: "nation",
		label: "民族",
		kind: "dict",
		dictCategory: "nation",
		required: true
	},
	{
		key: "birthday",
		label: "出生日期",
		kind: "computed",
		hint: "由身份证号计算"
	},
	{
		key: "political",
		label: "政治面貌",
		kind: "select",
		options: POLITICAL
	},
	{
		key: "leagueAt",
		label: "入团时间",
		kind: "date"
	},
	{
		key: "partyAt",
		label: "入党时间",
		kind: "date"
	},
	{
		key: "birthplace",
		label: "籍贯",
		kind: "regionOnly"
	},
	{
		key: "examProvince",
		label: "高考报名省市区",
		kind: "regionOnly"
	},
	{
		key: "sourceKind",
		label: "生源类型",
		kind: "select",
		options: SOURCE_KIND
	},
	{
		key: "admitKind",
		label: "高考录取方式",
		kind: "select",
		options: ADMIT_KIND
	},
	{
		key: "middleSchool",
		label: "中学校名",
		kind: "text",
		pattern: /^[\u4e00-\u9fa5]{4,}$/,
		patternHint: "不少于 4 个中文字符"
	},
	{
		key: "enrollScore",
		label: "入学分数",
		kind: "decimal",
		pattern: /^\d+(\.\d+)?$/,
		patternHint: "只能是整数或浮点数"
	},
	{
		key: "examNo",
		label: "考生号",
		kind: "text",
		unique: true,
		pattern: /^[A-Za-z0-9]+$/,
		patternHint: "只能输入字母、数字"
	},
	{
		key: "noticeNo",
		label: "通知书编号",
		kind: "text",
		unique: true,
		pattern: /^[A-Za-z0-9]+$/,
		patternHint: "只能输入字母、数字"
	},
	{
		key: "enrollMonth",
		label: "入学年月",
		kind: "yearMonth",
		required: true
	},
	{
		key: "enrollYear",
		label: "入学年级",
		kind: "dict",
		dictCategory: "enrollYear",
		required: true,
		hint: "新年级到「字典管理」里加"
	},
	{
		key: "currentGrade",
		label: "当前年级",
		kind: "dict",
		dictCategory: "enrollYear",
		required: true,
		hint: "默认跟随入学年级，可手动更正"
	},
	{
		key: "schoolLength",
		label: "学制",
		kind: "select",
		options: SCHOOL_LENGTH,
		required: true
	},
	{
		key: "eduLevel",
		label: "学历层次",
		kind: "select",
		options: EDU_LEVEL,
		required: true
	},
	{
		key: "enrollStatus",
		label: "学籍状态",
		kind: "select",
		options: ENROLL_STATUS,
		required: true
	},
	{
		key: "college",
		label: "学院",
		kind: "dict",
		nodeKind: "college",
		required: true
	},
	{
		key: "major",
		label: "专业",
		kind: "dict",
		nodeKind: "major",
		dependsOn: "college",
		required: true
	},
	{
		key: "majorCode",
		label: "专业代码",
		kind: "dict",
		nodeKind: "majorCode",
		required: true,
		hint: "选专业后自动带出，可手动更正"
	},
	{
		key: "className",
		label: "班级",
		kind: "dict",
		nodeKind: "class",
		dependsOn: "major",
		required: true
	},
	{
		key: "counselor",
		label: "辅导员姓名",
		kind: "name",
		required: true,
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "headTeacher",
		label: "班主任姓名",
		kind: "name",
		required: true,
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "classDuty",
		label: "班级职务",
		kind: "select",
		options: CLASS_DUTY,
		hint: "默认「无」"
	},
	{
		key: "campus",
		label: "校区",
		kind: "dict",
		nodeKind: "campus",
		required: true,
		hint: "默认「本校区」"
	},
	{
		key: "dormBuilding",
		label: "宿舍楼",
		kind: "dict",
		nodeKind: "dormBuilding",
		required: true
	},
	{
		key: "dormRoom",
		label: "宿舍号",
		kind: "dict",
		nodeKind: "dormRoom",
		dependsOn: "dormBuilding",
		required: true
	},
	{
		key: "idCardAddress",
		label: "身份证地址",
		kind: "region",
		hint: "身份证印刷地址"
	},
	{
		key: "hukouAddress",
		label: "户口本地址",
		kind: "region",
		hint: "下面三个户籍判断的依据"
	},
	{
		key: "homeAddress",
		label: "现居住家庭地址",
		kind: "region",
		hint: "走访地址"
	},
	{
		key: "hukouKind",
		label: "户口性质",
		kind: "select",
		options: HUKOU_KIND
	},
	{
		key: "familyKind",
		label: "家庭类别",
		kind: "select",
		options: FAMILY_KIND
	},
	{
		key: "fatherName",
		label: "父亲姓名",
		kind: "name",
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "fatherPhone",
		label: "父亲电话",
		kind: "phone",
		pattern: /^1\d{10}$/,
		patternHint: "应为 11 位手机号"
	},
	{
		key: "fatherWork",
		label: "父亲工作单位",
		kind: "text"
	},
	{
		key: "motherName",
		label: "母亲姓名",
		kind: "name",
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "motherPhone",
		label: "母亲电话",
		kind: "phone",
		pattern: /^1\d{10}$/,
		patternHint: "应为 11 位手机号"
	},
	{
		key: "motherWork",
		label: "母亲工作单位",
		kind: "text"
	},
	{
		key: "guardianName",
		label: "监护人姓名",
		kind: "name",
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "guardianPhone",
		label: "监护人电话",
		kind: "phone",
		pattern: /^1\d{10}$/,
		patternHint: "应为 11 位手机号"
	},
	{
		key: "villageName",
		label: "村干部（社区）姓名",
		kind: "name",
		pattern: /^(?=(?:.*[\u4e00-\u9fa5]){2})[\u4e00-\u9fa5]+(?:·[\u4e00-\u9fa5]+)*$/,
		patternHint: "至少 2 个汉字，中间可用「·」分隔（如 阿卜杜外力·麦麦提敏）"
	},
	{
		key: "villagePhone",
		label: "村干部（社区）联系电话",
		kind: "phone",
		pattern: /^1\d{10}$/,
		patternHint: "应为 11 位手机号"
	},
	{
		key: "xinjiangHukou",
		label: "是否新疆户籍",
		kind: "computed",
		hint: "户口本地址在新疆则为「是」"
	},
	{
		key: "southXinjiang",
		label: "是否南疆四地州户籍",
		kind: "computed",
		hint: "喀什/和田/阿克苏/克孜勒苏 → 是"
	},
	{
		key: "bingtuanHukou",
		label: "是否兵团户籍",
		kind: "computed",
		hint: "自治区直辖县级行政区划下的13个兵团市 → 是"
	},
	{
		key: "disabled",
		label: "是否残疾学生",
		kind: "select",
		options: YES_NO
	},
	{
		key: "dibao",
		label: "是否低保学生",
		kind: "select",
		options: YES_NO
	},
	{
		key: "povertyMonitor",
		label: "本人是否原建档立卡户",
		kind: "select",
		options: YES_NO,
		hint: "原「防止返贫监测对象」，改名不改含义"
	},
	{
		key: "veteran",
		label: "是否退役士兵",
		kind: "select",
		options: YES_NO
	},
	{
		key: "difficultyLevel",
		label: "困难生等级",
		kind: "select",
		options: [
			"特别困难",
			"困难",
			"一般困难",
			"不困难"
		]
	},
	{
		key: "grantLevel",
		label: "助学金等级",
		kind: "select",
		options: [
			"一等助学金",
			"二等助学金",
			"三等助学金",
			"退役士兵国家助学金",
			"不享受"
		]
	},
	{
		key: "tuitionFee",
		label: "学费缴纳情况",
		kind: "select",
		options: [
			"未缴纳",
			"已缴清",
			"助学贷款",
			"学费减免",
			"其他"
		]
	},
	{
		key: "dormFee",
		label: "住宿费缴纳情况",
		kind: "select",
		options: [
			"未缴纳",
			"已缴清",
			"助学贷款",
			"住宿费减免",
			"其他"
		]
	},
	{
		key: "bookFee",
		label: "书本费缴纳情况",
		kind: "select",
		options: [
			"未缴纳",
			"已缴清",
			"书费减免",
			"其他"
		]
	},
	{
		key: "bankCard",
		label: "本人社保卡/银行卡号",
		kind: "digits",
		unique: true,
		pattern: /^\d{16,19}$/,
		patternHint: "应为 16~19 位数字"
	},
	{
		key: "bankNo",
		label: "开户行行号",
		kind: "digits",
		pattern: /^\d{12}$/,
		patternHint: "应为 12 位数字"
	},
	{
		key: "bankName",
		label: "开户行名称",
		kind: "text",
		pattern: /^[\u4e00-\u9fa5]{6,}$/,
		patternHint: "不少于 6 个中文字符"
	},
	{
		key: "phone",
		label: "本人联系电话",
		kind: "phone",
		required: true,
		unique: true,
		pattern: /^1[3-9]\d{9}$/,
		patternHint: "应为 11 位手机号（1 开头，第二位 3~9）"
	},
	{
		key: "wechat",
		label: "微信号",
		kind: "text",
		unique: true,
		pattern: /^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/,
		patternHint: "以字母开头，6~20 位字母/数字/下划线/减号"
	},
	{
		key: "qq",
		label: "QQ号",
		kind: "text",
		unique: true,
		pattern: /^[1-9]\d{4,10}$/,
		patternHint: "5~11 位数字，且不以 0 开头"
	},
	{
		key: "douyin",
		label: "抖音号",
		kind: "text",
		unique: true,
		pattern: /^[a-z0-9_]{4,20}$/,
		patternHint: "4~20 位小写字母/数字/下划线"
	},
	{
		key: "xiaohongshu",
		label: "小红书账号",
		kind: "text",
		unique: true,
		pattern: /^[a-zA-Z0-9_]{6,15}$/,
		patternHint: "6~15 位字母/数字/下划线"
	},
	{
		key: "policeStation",
		label: "户口所在地派出所名称",
		kind: "text",
		extraCheck: (value) => /公安局|派出所|分局/.test(value) ? void 0 : "名称需包含「公安局」「派出所」或「分局」"
	},
	{
		key: "note",
		label: "备注",
		kind: "textarea"
	}
];
/**
* 按**导入模板的列顺序**排好的字段（不含个人照片）。
*
* ## 为什么不直接用 STUDENT_FIELDS 的顺序
*
* 前端录入表单沿用历史顺序（联系电话、社媒都靠后），
* 而教务处要求的 Excel 列顺序不一样（联系电话紧跟政治面貌、
* 6 个自动算字段放最后，见后端 \COLUMN_ORDER\ / \AUTO_TAIL\）。
*
* 下载的模板和「导入失败明细」**必须是同一个顺序**，
* 否则老师拿着两份表对不上，没法照着改。
*
* 顺序来源：\ackend/data/field-schema.json\ 里的 \	emplateOrder\。
*/
const TEMPLATE_COLUMN_ORDER = [
	"studentNo",
	"name",
	"formerName",
	"idCard",
	"nation",
	"political",
	"phone",
	"enrollMonth",
	"enrollYear",
	"currentGrade",
	"college",
	"major",
	"className",
	"campus",
	"dormBuilding",
	"dormRoom",
	"counselor",
	"headTeacher",
	"classDuty",
	"schoolLength",
	"eduLevel",
	"enrollStatus",
	"leagueAt",
	"partyAt",
	"wechat",
	"qq",
	"douyin",
	"xiaohongshu",
	"examProvince",
	"sourceKind",
	"admitKind",
	"middleSchool",
	"enrollScore",
	"examNo",
	"noticeNo",
	"idCardAddress",
	"hukouAddress",
	"homeAddress",
	"birthplace",
	"hukouKind",
	"policeStation",
	"familyKind",
	"fatherName",
	"fatherPhone",
	"fatherWork",
	"motherName",
	"motherPhone",
	"motherWork",
	"guardianName",
	"guardianPhone",
	"villageName",
	"villagePhone",
	"bankCard",
	"bankNo",
	"bankName",
	"tuitionFee",
	"dormFee",
	"bookFee",
	"disabled",
	"dibao",
	"povertyMonitor",
	"veteran",
	"difficultyLevel",
	"grantLevel",
	"note",
	"gender",
	"birthday",
	"majorCode",
	"xinjiangHukou",
	"southXinjiang",
	"bingtuanHukou"
];
new Map(STUDENT_FIELDS.map((field) => [field.label, field]));
/** 按英文键查字段定义。 */
const STUDENT_FIELD_BY_KEY = new Map(STUDENT_FIELDS.map((field) => [field.key, field]));
TEMPLATE_COLUMN_ORDER.map((key) => STUDENT_FIELD_BY_KEY.get(key)).filter((field) => field !== void 0);
/**
* 可维护字典的初始值。
*
* 这些是「学校说可以自由增删」的码表。首次建库时写入，
* 之后用户在界面上增删都落库，不再回看这里。
* 给了初始值是为了让界面一打开就有东西可选，而不是空下拉框。
*/
const SEED_DICTS = {
	nation: [
		"汉族",
		"维吾尔族",
		"回族",
		"哈萨克族",
		"蒙古族",
		"柯尔克孜族",
		"塔吉克族",
		"藏族",
		"苗族",
		"彝族",
		"壮族",
		"布依族",
		"朝鲜族",
		"满族",
		"侗族",
		"瑶族",
		"白族",
		"土家族",
		"哈尼族",
		"傣族",
		"黎族",
		"傈僳族",
		"佤族",
		"畲族",
		"高山族",
		"拉祜族",
		"水族",
		"东乡族",
		"纳西族",
		"景颇族",
		"土族",
		"达斡尔族",
		"仫佬族",
		"羌族",
		"布朗族",
		"撒拉族",
		"毛南族",
		"仡佬族",
		"锡伯族",
		"阿昌族",
		"普米族",
		"怒族",
		"乌孜别克族",
		"俄罗斯族",
		"鄂温克族",
		"德昂族",
		"保安族",
		"裕固族",
		"京族",
		"塔塔尔族",
		"独龙族",
		"鄂伦春族",
		"赫哲族",
		"门巴族",
		"珞巴族",
		"基诺族"
	],
	enrollYear: [
		"2022级",
		"2023级",
		"2024级",
		"2025级",
		"2026级",
		"2027级",
		"2028级",
		"2029级",
		"2030级",
		"2031级",
		"2032级",
		"2033级"
	],
	college: [],
	major: [],
	majorCode: [],
	class: [],
	campus: [],
	dormBuilding: [],
	dormRoom: []
};
new RegExp(`[\\s　​‌‍⁠﻿]+`, "g");
/**
* 插件目录。
*
* Host 侧是 ESM（`format: ['esm']`），所以 `import.meta.dirname` 可用。
* 产物在 `lib/` 下，插件根目录是它的上一级。
*/
function pluginRoot() {
	try {
		const here = import.meta.dirname;
		if (typeof here === "string" && here !== "") return resolve(here, "..");
	} catch {}
	return "";
}
/** 插件目录里的字典文件路径（空串表示定位不到插件目录）。 */
function pluginDictFile() {
	const root = pluginRoot();
	return root === "" ? "" : join(root, "data", "dict.json");
}
/** 降级位置：C 盘的工具目录。 */
function fallbackDictFile() {
	return join(toolHome(), "dict.json");
}
/** 探测某个目录能不能写（真写一个临时文件试，比查权限位可靠）。 */
function canWriteIn(dir) {
	try {
		mkdirSync(dir, { recursive: true });
		const probe = join(dir, `.write-probe-${process.pid}`);
		writeFileSync(probe, "ok", "utf8");
		unlinkSync(probe);
		return true;
	} catch {
		return false;
	}
}
/**
* 决定当前用哪个位置。
*
* 规则：
*   1. 插件目录能写 → 用它（数据跟插件走）
*   2. 插件目录已经有 dict.json（即使现在不可写）→ 仍然读它，
*      但写入会失败 → 这里返回 fallback 并标 writable:false
*   3. 插件目录不可写且没文件 → 用降级位置
*/
function resolveDictLocation() {
	const pluginFile = pluginDictFile();
	if (pluginFile !== "") {
		if (canWriteIn(dirname(pluginFile))) return {
			file: pluginFile,
			where: "plugin",
			writable: true
		};
	}
	const fallback = fallbackDictFile();
	return {
		file: fallback,
		where: "fallback",
		writable: canWriteIn(dirname(fallback))
	};
}
/** 读字典文件；不存在返回 undefined。 */
function readDictFile(file) {
	if (!existsSync(file)) return void 0;
	try {
		const raw = readFileSync(file, "utf8");
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed.nodes)) return void 0;
		return {
			version: typeof parsed.version === "number" ? parsed.version : 1,
			updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
			seededAt: typeof parsed.seededAt === "string" ? parsed.seededAt : void 0,
			nodes: parsed.nodes,
			dicts: parsed.dicts ?? {}
		};
	} catch {
		return;
	}
}
/**
* 原子写入字典文件。
*
* 先写 `.tmp` 再 rename：中途崩掉不会留下半个坏文件。
* rename 在 Windows 上可能因文件被占用失败，那时降级为直接覆盖。
*/
function writeDictFile(file, data) {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.tmp`;
	const text = JSON.stringify(data, null, 1);
	writeFileSync(tmp, text, "utf8");
	try {
		renameSync(tmp, file);
	} catch {
		writeFileSync(file, text, "utf8");
		try {
			unlinkSync(tmp);
		} catch {}
	}
}
/** 当前字典文件的路径（给界面显示用）。 */
function dictFilePath() {
	return resolveDictLocation();
}
//#endregion
//#region src/local-db.ts
/**
* 「本地自建数据」的 SQLite 存储层。
*
* ## 位置
*
* 数据库与照片都在 **`C:\shzgczyjsxy_tool\`**（需求指定，固定路径）：
*
* ```
* C:\shzgczyjsxy_tool\
*   students.db            SQLite 数据库
*   photos\                学生照片（文件名 = 学号.扩展名）
* ```
*
* 为什么放固定路径而不是 profile 目录：这是**学校的业务数据**，
* 重装 DSH、换 profile 都不该丢；备份时直接拷这个文件夹就行。
* 路径可用环境变量 `SHZGC_TOOL_HOME` 覆盖（测试用）。
*
* ## 为什么用 node:sqlite
*
* Node 24 内置 `node:sqlite`（`DatabaseSync`），**不需要任何原生依赖**。
* better-sqlite3 要编译、要匹配 ABI，在 DSH 这种宿主里很容易装坏。
*
* ## 同步 API
*
* `DatabaseSync` 是同步的。这里所有操作都是小数据量（一个班几十条），
* 同步反而简单可靠 —— 不会出现并发写同一行的竞态。
*/
/** 数据根目录：需求指定 C:\shzgczyjsxy_tool\；测试可用环境变量覆盖。 */
function toolHome() {
	const override = process.env.SHZGC_TOOL_HOME;
	if (override !== void 0 && override.trim() !== "") return resolve(override.trim());
	if (process.platform === "win32") return "C:\\shzgczyjsxy_tool";
	return join(homedir(), "shzgczyjsxy_tool");
}
/** 数据库文件路径。 */
function dbPath() {
	return join(toolHome(), "students.db");
}
/** 照片目录。 */
function photoDir() {
	return join(toolHome(), "photos");
}
/**
* 建库并建表（幂等）。
*
* 用 `CREATE TABLE IF NOT EXISTS` + 逐列 `ALTER TABLE ADD COLUMN` 兜底：
* 以后加字段时，老库能自动补列，不用写迁移脚本。
*/
function openDatabase() {
	const home = toolHome();
	mkdirSync(home, { recursive: true });
	mkdirSync(photoDir(), { recursive: true });
	const db = new DatabaseSync(dbPath());
	db.exec("PRAGMA journal_mode = WAL");
	db.exec("PRAGMA foreign_keys = ON");
	db.exec(`
    CREATE TABLE IF NOT EXISTS student (
      id TEXT PRIMARY KEY,
      createdAt TEXT NOT NULL,
      updatedAt TEXT NOT NULL
    )
  `);
	for (const field of STUDENT_FIELDS) try {
		db.exec(`ALTER TABLE student ADD COLUMN ${field.key} TEXT NOT NULL DEFAULT ''`);
	} catch {}
	for (const field of STUDENT_FIELDS) {
		if (field.unique !== true) continue;
		try {
			db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS uniq_${field.key} ON student (${field.key}) WHERE ${field.key} <> ''`);
		} catch {}
	}
	db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
	purgeLegacyDictTables(db);
	return db;
}
/**
* 清掉旧版本留在数据库里的字典表。
*
* ## 为什么删
*
* 字典已经搬到 `data/dict.json`（跟插件走）。数据库里那份是历史遗留：
*
*   - 两份并存 → 用户不知道哪份是真的
*   - `loadDictStore` 有「文件没了就从数据库迁移」的兜底 →
*     用户删了 dict.json 它又从数据库长回来，像变魔术
*
* ## 为什么先检查 dict.json
*
* 万一 dict.json 还没生成（首次装新版但还没启动过），
* 这时候删数据库就等于**把唯一的字典删了**。所以：
*
*   dict.json 有数据 → 删数据库里的字典表
*   dict.json 没数据 → 留着，让迁移逻辑先把数据搬过去
*/
function purgeLegacyDictTables(db) {
	if (db.prepare("SELECT value FROM meta WHERE key = 'dict-moved-to-file'").get() !== void 0) return;
	const fileHasData = () => {
		try {
			const data = readDictFile(resolveDictLocation().file);
			return data !== void 0 && data.nodes.length > 0;
		} catch {
			return false;
		}
	};
	const hasNodeTable = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='node'").get();
	const hasDictTable = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='dict'").get();
	if (hasNodeTable.n === 0 && hasDictTable.n === 0) {
		db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dict-moved-to-file', ?)").run((/* @__PURE__ */ new Date()).toISOString());
		return;
	}
	if (!fileHasData()) return;
	if (hasNodeTable.n > 0) db.exec("DROP TABLE IF EXISTS node");
	if (hasDictTable.n > 0) db.exec("DROP TABLE IF EXISTS dict");
	db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('dict-moved-to-file', ?)").run((/* @__PURE__ */ new Date()).toISOString());
}
//#endregion
//#region src/local-student.ts
const LOCAL_STUDENT_FILE = ".dsh-student-local.json";
/** 本地学生数据文件路径：跟随当前运行的 Profile。 */
function localStudentPath(profileDir) {
	return resolve(profileDir ?? resolveProfileDir$2(), LOCAL_STUDENT_FILE);
}
Promise.resolve();
//#endregion
//#region src/local-nodes.ts
/**
* 字典的当前数据源（**JSON 文件**，不是数据库）。
*
* ## 为什么改成模块级单例
*
* 需求：字典数据要跟插件走（重装、换机都能带过去），所以从数据库
* 搬到了插件目录的 `data/dict.json`。
*
* 原来的函数都带 `db: DatabaseSync` 参数。为了不改几十个调用点，
* 这里保留签名但**忽略 db 参数**，统一从 `dictStore` 读 ——
* 这样 `index.ts` 里那 5 个调用点一行都不用动。
*
* 代价是「隐式依赖全局状态」，对这个规模的插件可以接受；
* 真正的写入（采集）仍由显式传参的 `applyCollect` 负责。
*/
let dictStore;
/** 设置/替换当前字典数据（启动时调一次；采集后也要更新）。 */
function setDictStore(store) {
	dictStore = store;
}
/** 内部用：从 store 里取全部节点行，转成 Node。 */
function storeNodes() {
	const data = dictStore?.data;
	if (data === void 0) return [];
	return data.nodes.map((row) => ({
		id: row.id,
		kind: row.kind,
		name: row.name,
		parentId: row.parentId,
		externalId: row.externalId,
		sortOrder: row.sortOrder,
		source: row.source
	}));
}
/**
* 教务专业名 → 目录专业名的**受控同义词表**。
*
* 只放经确认的、一对一的差异，**不做任何模糊猜测**。
*
* 为什么不搞「自动补『技术』」这类规则：
*   补字很容易补错 ——「机电一体化」补「技术」对了，
*   但「电子商务」补「技术」就成了「电子商务技术」，那是另一个专业。
*   宁可漏，不可错：匹配不上就让用户手动选，一眼能看出来。
*
* 目前只有一条（实测 51 个采集专业里唯一对不上的）：
*   教务「机电一体化(五)」 → 目录「机电一体化技术」
*   五年制的机电一体化，目录里对应的就是「机电一体化技术」。
*/
const MAJOR_ALIASES = { 机电一体化: "机电一体化技术" };
/**
* 按专业名查专业代码（A+B 混合里的「B：自动匹配」）。
*
* ## 匹配顺序
*
* 1. 在**高职专科**里找完全同名的
* 2. 高职专科里找**去掉括号后缀**后同名的
* 3. 都没中 → 查**同义词表**，把教务的叫法换成目录的叫法再试一遍
* 4. 仍然没有 → 到**职业本科**里按同样的步骤再找一遍
*
* ## 为什么是这个顺序
*
* 学校是高职，高职专科的代码最准，所以优先。
* 但有些专业只在职业本科目录里（实测「学前教育」就是 ——
* 高职专科有 570102K，职业本科有 370101，2021 版目录两者都有；
* 若某一版只收了本科，也能兜住），不兜底会白白匹配不上。
*
* **不去中职找**：中职是另一个学制，把中职代码填给高职学生是错的。
*
* 返回「610101 种子生产技术」这种串（与下拉选项的显示一致），
* 匹配不上返回空串，让用户手动选。
*/
function matchMajorCode(_db, majorName) {
	const target = majorName.trim();
	if (target === "") return "";
	/**
	* 取某个区块下所有专业节点名。
	*
	* 四层的父子关系现在在内存里（`dictStore`），不用递归 SQL ——
	* 直接按 parentId 往下走一层，比查库快也更简单。
	*/
	const codesIn = (sectionName) => {
		const all = storeNodes();
		const section = all.find((node) => node.kind === "majorSection" && node.name === sectionName);
		if (section === void 0) return [];
		const categoryIds = new Set(all.filter((n) => n.kind === "majorCategory" && n.parentId === section.id).map((n) => n.id));
		const classIds = new Set(all.filter((n) => n.kind === "majorClass" && categoryIds.has(n.parentId)).map((n) => n.id));
		return all.filter((n) => n.kind === "majorCode" && classIds.has(n.parentId)).map((n) => n.name);
	};
	const strip = (text) => text.replace(/[（(][^）)]*[）)]/g, "").trim();
	const nameOf = (nodeName) => nodeName.replace(/^\d{6}[A-Z]*\s+/, "");
	const stripped = strip(target);
	const candidates = [
		target,
		stripped,
		MAJOR_ALIASES[stripped] ?? MAJOR_ALIASES[target]
	].filter((v) => v !== void 0 && v !== "");
	for (const scope of ["高职专科", "职业本科"]) {
		const pool = codesIn(scope);
		for (const candidate of candidates) {
			const hit = pool.find((name) => nameOf(name) === candidate);
			if (hit !== void 0) return hit;
		}
	}
	return "";
}
//#endregion
//#region src/data/dorm.json
var buildings = [
	{
		"name": "1号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"102室（已改浴室）",
			"202室",
			"302室",
			"402室",
			"103室",
			"203室",
			"303室",
			"403室",
			"104室",
			"204室",
			"304室",
			"404室",
			"105室",
			"205室",
			"305室",
			"405室",
			"106室",
			"206室",
			"306室",
			"406室",
			"107室",
			"207室",
			"307室",
			"407室",
			"108室",
			"208室",
			"308室",
			"408室",
			"109室",
			"209室",
			"309室",
			"409室",
			"110室",
			"210室",
			"310室",
			"410室",
			"111室",
			"211室",
			"311室",
			"411室",
			"112室",
			"212室",
			"312室",
			"412室",
			"113室",
			"213室",
			"313室",
			"413室",
			"114室",
			"214室",
			"314室",
			"414室",
			"115室",
			"215室",
			"315室",
			"415室",
			"116室",
			"216室",
			"316室",
			"416室",
			"117室（辅导员老师值班室）",
			"217室",
			"317室",
			"417室",
			"118室",
			"218室",
			"318室",
			"418室",
			"119室（生活老师值班室）",
			"219室",
			"319室",
			"419室",
			"120室",
			"220室",
			"320室",
			"420室",
			"121室",
			"221室",
			"321室",
			"421室",
			"122室",
			"222室",
			"322室",
			"422室",
			"123室",
			"223室",
			"323室",
			"423室",
			"124室",
			"224室",
			"324室",
			"424室",
			"125室",
			"225室",
			"325室",
			"425室",
			"126室",
			"226室",
			"326室",
			"426室",
			"127室",
			"227室",
			"327室",
			"427室",
			"128室",
			"228室",
			"328室",
			"428室",
			"129室",
			"229室",
			"329室",
			"429室",
			"1楼设备间",
			"230室",
			"330室",
			"430室",
			"1楼空气能",
			"231室",
			"331室",
			"431室",
			"232室",
			"332室",
			"432室",
			"233室",
			"333室",
			"433室"
		]
	},
	{
		"name": "2号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"501室",
			"102室",
			"202室",
			"302室",
			"402室",
			"502室",
			"103室",
			"203室",
			"303室",
			"403室",
			"503室",
			"104室",
			"204室",
			"304室",
			"404室",
			"504室",
			"105室",
			"205室",
			"305室",
			"405室",
			"505室",
			"106室",
			"206室",
			"306室",
			"406室",
			"506室",
			"107室",
			"207室",
			"307室",
			"407室",
			"507室",
			"108室",
			"208室",
			"308室",
			"408室",
			"508室",
			"109室（套间8人）",
			"209室（套间8人）",
			"309室（套间8人）",
			"409室（套间8人）",
			"509室（套间8人）",
			"110室",
			"210室",
			"310室",
			"410室",
			"510室",
			"111室",
			"211室",
			"311室",
			"411室",
			"511室",
			"112室",
			"212室",
			"312室",
			"412室",
			"512室",
			"113室",
			"213室",
			"313室",
			"413室",
			"513室",
			"114室",
			"214室",
			"314室",
			"414室",
			"514室",
			"115室(辅导员值班室)",
			"215室",
			"315室",
			"415室",
			"515室",
			"116室",
			"216室",
			"316室",
			"416室",
			"516室",
			"117室",
			"217室",
			"317室",
			"417室",
			"517室",
			"118室",
			"218室",
			"318室",
			"418室",
			"518室",
			"119室（套间8人）",
			"219室（套间8人）",
			"319室（套间8人）",
			"419室（套间8人）",
			"519室（套间8人）",
			"120室",
			"220室",
			"320室",
			"420室",
			"520室",
			"121室",
			"221室",
			"321室",
			"421室",
			"521室",
			"122室",
			"222室",
			"322室",
			"422室",
			"522室",
			"123室",
			"223室",
			"323室",
			"423室",
			"523室",
			"1楼值班室（监控）",
			"224室",
			"324室",
			"424室",
			"524室",
			"225室",
			"325室",
			"425室",
			"525室"
		]
	},
	{
		"name": "3号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"501室",
			"102室",
			"202室",
			"302室",
			"402室",
			"502室",
			"103室",
			"203室",
			"303室",
			"403室",
			"503室",
			"104室",
			"204室",
			"304室",
			"404室",
			"504室",
			"105室（辅导员值班室）",
			"205室",
			"305室",
			"405室",
			"505室",
			"106室",
			"206室",
			"306室",
			"406室",
			"506室",
			"107室",
			"207室",
			"307室",
			"407室",
			"507室",
			"108室",
			"208室",
			"308室",
			"408室",
			"508室",
			"109室",
			"209室",
			"309室",
			"409室",
			"509室",
			"110室",
			"210室",
			"310室",
			"410室",
			"510室",
			"111室",
			"211室",
			"311室",
			"411室",
			"511室",
			"112室",
			"212室",
			"312室",
			"412室",
			"512室",
			"113室",
			"213室",
			"313室",
			"413室",
			"513室",
			"114室",
			"214室",
			"314室",
			"414室",
			"514室",
			"115室",
			"215室",
			"315室",
			"415室",
			"515室",
			"116室",
			"216室",
			"316室",
			"416室",
			"516室",
			"117室",
			"217室",
			"317室",
			"417室",
			"517室",
			"118室",
			"218室",
			"318室",
			"418室",
			"518室",
			"119室",
			"219室",
			"319室",
			"419室",
			"519室",
			"120室",
			"220室",
			"320室",
			"420室",
			"520室",
			"121室",
			"221室",
			"321室",
			"421室",
			"521室",
			"122室",
			"222室",
			"322室",
			"422室",
			"522室",
			"123室（已改浴室）",
			"223室",
			"323室",
			"423室",
			"523室",
			"124室",
			"224室",
			"324室",
			"424室",
			"524室",
			"125室",
			"225室",
			"325室",
			"425室",
			"525室",
			"126室",
			"226室",
			"326室",
			"426室",
			"526室",
			"127室",
			"227室",
			"327室",
			"427室",
			"527室",
			"128室",
			"228室",
			"328室",
			"428室",
			"528室",
			"129室",
			"229室",
			"329室",
			"429室",
			"529室",
			"130室",
			"230室",
			"330室",
			"430室",
			"530室",
			"131室",
			"231室",
			"331室",
			"431室",
			"531室",
			"132室",
			"232室",
			"332室",
			"432室",
			"532室",
			"133室",
			"233室",
			"333室",
			"433室",
			"533室",
			"134室",
			"234室",
			"334室",
			"434室",
			"534室",
			"135室",
			"235室",
			"335室",
			"435室",
			"535室",
			"1楼值班室（监控）",
			"236室",
			"336室",
			"436室",
			"536室",
			"237室",
			"337室",
			"437室",
			"537室"
		]
	},
	{
		"name": "4号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"501室",
			"102室",
			"202室",
			"302室",
			"402室",
			"502室",
			"103室",
			"203室",
			"303室",
			"403室",
			"503室",
			"104室",
			"204室",
			"304室",
			"404室",
			"504室",
			"105室",
			"205室",
			"305室",
			"405室",
			"505室",
			"106室",
			"206室",
			"306室",
			"406室",
			"506室",
			"107室",
			"207室",
			"307室",
			"407室",
			"507室",
			"108室",
			"208室",
			"308室",
			"408室",
			"508室",
			"109室",
			"209室",
			"309室",
			"409室",
			"509室",
			"110室",
			"210室",
			"310室",
			"410室",
			"510室",
			"111室",
			"211室",
			"311室",
			"411室",
			"511室",
			"112室",
			"212室",
			"312室",
			"412室",
			"512室",
			"113室",
			"213室",
			"313室",
			"413室",
			"513室",
			"114室",
			"214室",
			"314室",
			"414室",
			"514室",
			"115室",
			"215室",
			"315室",
			"415室",
			"515室",
			"116室",
			"216室",
			"316室",
			"416室",
			"516室",
			"117室",
			"217室",
			"317室",
			"417室",
			"517室",
			"118室",
			"218室",
			"318室",
			"418室",
			"518室",
			"119室",
			"219室",
			"319室",
			"419室",
			"519室",
			"120室",
			"220室",
			"320室",
			"420室",
			"520室",
			"121室",
			"221室",
			"321室",
			"421室",
			"521室",
			"122室",
			"222室",
			"322室",
			"422室",
			"522室",
			"123室",
			"223室",
			"323室",
			"423室",
			"523室",
			"124室",
			"224室",
			"324室",
			"424室",
			"524室",
			"125室",
			"225室",
			"325室",
			"425室",
			"525室",
			"126室",
			"226室",
			"326室",
			"426室",
			"526室",
			"127室",
			"227室",
			"327室",
			"427室",
			"527室",
			"128室",
			"228室",
			"328室",
			"428室",
			"528室",
			"129室",
			"229室",
			"329室",
			"429室",
			"529室",
			"130室",
			"230室",
			"330室",
			"430室",
			"530室",
			"131室",
			"231室",
			"331室",
			"431室",
			"531室",
			"1楼阅览室",
			"232室",
			"332室",
			"432室",
			"532室",
			"1楼值班室（辅导员）",
			"233室",
			"333室",
			"433室",
			"533室",
			"1楼值班室（监控）",
			"234室",
			"334室",
			"434室",
			"534室",
			"235室",
			"335室",
			"435室",
			"535室",
			"2楼阅览室",
			"3楼阅览室",
			"4楼阅览室",
			"5楼阅览室"
		]
	},
	{
		"name": "5号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"501室",
			"102室",
			"202室",
			"302室",
			"402室",
			"502室",
			"103室",
			"203室",
			"303室",
			"403室",
			"503室",
			"104室",
			"204室",
			"304室",
			"404室",
			"504室",
			"105室",
			"205室",
			"305室",
			"405室",
			"505室",
			"106室",
			"206室",
			"306室",
			"406室",
			"506室",
			"107室",
			"207室",
			"307室",
			"407室",
			"507室",
			"108室",
			"208室",
			"308室",
			"408室",
			"508室",
			"109室",
			"209室",
			"309室",
			"409室",
			"509室",
			"110室",
			"210室",
			"310室",
			"410室",
			"510室",
			"111室",
			"211室",
			"311室",
			"411室",
			"511室",
			"112室",
			"212室",
			"312室",
			"412室",
			"512室",
			"113室",
			"213室",
			"313室",
			"413室",
			"513室",
			"114室",
			"214室",
			"314室",
			"414室",
			"514室",
			"115室",
			"215室",
			"315室",
			"415室",
			"515室",
			"116室",
			"216室",
			"316室",
			"416室",
			"516室",
			"117室（3人间）",
			"217室",
			"317室",
			"417室",
			"517室",
			"118室",
			"218室",
			"318室",
			"418室",
			"518室",
			"119室",
			"219室",
			"319室",
			"419室",
			"519室",
			"120室（辅导员值班室）",
			"220室",
			"320室",
			"420室",
			"520室",
			"121室",
			"221室（特殊）",
			"321室（特殊）",
			"421室（特殊）",
			"521室（特殊）",
			"122室（无障碍间库房）",
			"222室",
			"322室",
			"422室",
			"522室",
			"123室",
			"223室",
			"323室",
			"423室",
			"523室",
			"124室",
			"224室",
			"324室",
			"424室",
			"524室",
			"125室",
			"225室",
			"325室",
			"425室",
			"525室",
			"126室",
			"226室",
			"326室",
			"426室",
			"526室",
			"127室",
			"227室",
			"327室",
			"427室",
			"527室",
			"128室",
			"228室",
			"328室",
			"428室",
			"528室",
			"129室",
			"229室",
			"329室",
			"429室",
			"529室",
			"130室",
			"230室",
			"330室",
			"430室",
			"530室",
			"131室",
			"231室",
			"331室",
			"431室",
			"531室",
			"132室",
			"232室",
			"332室",
			"432室",
			"532室",
			"133室",
			"233室",
			"333室",
			"433室",
			"533室",
			"1楼自习室（东）",
			"234室",
			"334室",
			"4楼自习室（东）",
			"5楼自习室（东）",
			"1楼自习室（西）",
			"235室",
			"335室",
			"4楼自习室（西）",
			"5楼自习室（西）",
			"1楼值班室（监控）",
			"236室",
			"336室",
			"4楼活动室",
			"1楼电配室",
			"2楼自习室（东）",
			"3楼自习室（东）",
			"1楼工具间",
			"2楼自习室（西）",
			"3楼自习室（西）"
		]
	},
	{
		"name": "6号公寓",
		"rooms": [
			"101室",
			"201室",
			"301室",
			"401室",
			"501室",
			"102室",
			"202室",
			"302室",
			"402室",
			"502室",
			"103室",
			"203室",
			"303室",
			"403室",
			"503室",
			"104室",
			"204室",
			"304室",
			"404室",
			"504室",
			"105室",
			"205室",
			"305室",
			"405室",
			"505室",
			"106室",
			"206室",
			"306室",
			"406室",
			"506室",
			"107室",
			"207室",
			"307室",
			"407室",
			"507室",
			"108室（辅导员值班室）",
			"208室",
			"308室",
			"408室",
			"508室",
			"109室",
			"209室",
			"309室",
			"409室",
			"509室",
			"110室",
			"210室",
			"310室",
			"410室",
			"510室",
			"111室",
			"211室",
			"311室",
			"411室",
			"511室",
			"112室",
			"212室",
			"312室",
			"412室",
			"512室",
			"1楼自习室",
			"213室",
			"313室",
			"413室",
			"513室",
			"1楼值班室",
			"214室",
			"314室",
			"414室",
			"514室",
			"1楼工具间",
			"215室",
			"315室",
			"4楼自习室",
			"5楼自习室",
			"216室",
			"316室",
			"4楼活动室",
			"2楼自习室",
			"3楼自习室"
		]
	},
	{
		"name": "教师发展中心",
		"rooms": [
			"101（浴室）",
			"201",
			"301",
			"102",
			"202",
			"302",
			"103",
			"203",
			"303",
			"104",
			"204",
			"304",
			"105",
			"205",
			"305",
			"106",
			"206",
			"306",
			"107",
			"207",
			"307",
			"108",
			"208",
			"308",
			"109",
			"209",
			"309",
			"110",
			"210",
			"310"
		]
	}
];
//#endregion
//#region src/data/major-codes.json
var major_codes_default = { sections: [
	{
		"name": "中职",
		"categories": [
			{
				"name": "61 农林牧渔大类",
				"classes": [
					{
						"name": "6101 农业类",
						"majors": [
							{
								"code": "610101",
								"name": "种子生产技术"
							},
							{
								"code": "610102",
								"name": "作物生产技术"
							},
							{
								"code": "610103",
								"name": "循环农业与再生资源利用"
							},
							{
								"code": "610104",
								"name": "家庭农场生产经营"
							},
							{
								"code": "610105",
								"name": "园艺技术"
							},
							{
								"code": "610106",
								"name": "植物保护"
							},
							{
								"code": "610107",
								"name": "茶叶生产与加工"
							},
							{
								"code": "610108",
								"name": "中草药栽培"
							},
							{
								"code": "610109",
								"name": "烟草栽培与加工"
							},
							{
								"code": "610110",
								"name": "饲草栽培与加工"
							},
							{
								"code": "610111",
								"name": "农村电气技术"
							},
							{
								"code": "610112",
								"name": "设施农业生产技术"
							},
							{
								"code": "610113",
								"name": "农机设备应用与维修"
							},
							{
								"code": "610114",
								"name": "农产品加工与质量检测"
							},
							{
								"code": "610115",
								"name": "农产品贮藏与加工"
							},
							{
								"code": "610116",
								"name": "农产品营销与储运"
							},
							{
								"code": "610117",
								"name": "棉花加工与检验"
							},
							{
								"code": "610118",
								"name": "休闲农业生产与经营"
							},
							{
								"code": "610119",
								"name": "农资营销与服务"
							},
							{
								"code": "610120",
								"name": "咖啡生产与工艺"
							}
						]
					},
					{
						"name": "6102 林业类",
						"majors": [
							{
								"code": "610201",
								"name": "林业生产技术"
							},
							{
								"code": "610202",
								"name": "园林技术"
							},
							{
								"code": "610203",
								"name": "园林绿化"
							},
							{
								"code": "610204",
								"name": "森林资源保护与管理"
							},
							{
								"code": "610205",
								"name": "木业产品加工技术"
							},
							{
								"code": "610206",
								"name": "草原保护与修复技术"
							}
						]
					},
					{
						"name": "6103 畜牧业类",
						"majors": [
							{
								"code": "610301",
								"name": "畜禽生产技术"
							},
							{
								"code": "610302",
								"name": "特种动物养殖"
							},
							{
								"code": "610303",
								"name": "宠物养护与经营"
							},
							{
								"code": "610304",
								"name": "蚕桑生产与经营"
							}
						]
					},
					{
						"name": "6104 渔业类",
						"majors": [
							{
								"code": "610401",
								"name": "淡水养殖"
							},
							{
								"code": "610402",
								"name": "海水养殖"
							},
							{
								"code": "610403",
								"name": "航海捕捞"
							}
						]
					}
				]
			},
			{
				"name": "62 资源环境与安全大类",
				"classes": [
					{
						"name": "6201 资源勘查类",
						"majors": [
							{
								"code": "620101",
								"name": "国土资源调查"
							},
							{
								"code": "620102",
								"name": "地质调查与找矿"
							},
							{
								"code": "620103",
								"name": "宝玉石加工与检测"
							}
						]
					},
					{
						"name": "6202 地质类",
						"majors": [
							{
								"code": "620201",
								"name": "水文地质与工程地质勘查"
							},
							{
								"code": "620202",
								"name": "钻探技术"
							},
							{
								"code": "620203",
								"name": "掘进技术"
							},
							{
								"code": "620204",
								"name": "岩土工程勘察与施工"
							},
							{
								"code": "620205",
								"name": "地球物理勘探技术"
							},
							{
								"code": "620206",
								"name": "地质灾害调查与治理施工"
							}
						]
					},
					{
						"name": "6203 测绘地理信息类",
						"majors": [
							{
								"code": "620301",
								"name": "工程测量技术"
							},
							{
								"code": "620302",
								"name": "地图绘制与地理信息系统"
							},
							{
								"code": "620303",
								"name": "地质与测量"
							},
							{
								"code": "620304",
								"name": "航空摄影测量"
							}
						]
					},
					{
						"name": "6204 石油与天然气类",
						"majors": [
							{
								"code": "620401",
								"name": "油气储运"
							},
							{
								"code": "620402",
								"name": "石油地质录井与测井"
							},
							{
								"code": "620403",
								"name": "石油钻井"
							},
							{
								"code": "620404",
								"name": "油气开采"
							}
						]
					},
					{
						"name": "6205 煤炭类",
						"majors": [
							{
								"code": "620501",
								"name": "采矿技术"
							},
							{
								"code": "620502",
								"name": "矿井建设技术"
							},
							{
								"code": "620503",
								"name": "矿井通风与安全"
							},
							{
								"code": "620504",
								"name": "矿山机电"
							},
							{
								"code": "620505",
								"name": "煤炭综合利用技术"
							}
						]
					},
					{
						"name": "6206 金属与非金属矿类",
						"majors": [{
							"code": "620601",
							"name": "选矿技术"
						}]
					},
					{
						"name": "6207 气象类",
						"majors": [{
							"code": "620701",
							"name": "气象服务"
						}]
					},
					{
						"name": "6208 环境保护类",
						"majors": [
							{
								"code": "620801",
								"name": "环境监测技术"
							},
							{
								"code": "620802",
								"name": "环境治理技术"
							},
							{
								"code": "620803",
								"name": "生态环境保护"
							}
						]
					},
					{
						"name": "6209 安全类",
						"majors": [
							{
								"code": "620901",
								"name": "安全技术与管理"
							},
							{
								"code": "620902",
								"name": "应急救援技术"
							},
							{
								"code": "620903",
								"name": "防灾减灾技术"
							},
							{
								"code": "620904",
								"name": "森林消防"
							}
						]
					}
				]
			},
			{
				"name": "63 能源动力与材料大类",
				"classes": [
					{
						"name": "6301 电力技术类",
						"majors": [
							{
								"code": "630101",
								"name": "发电厂及变电站运行与维护"
							},
							{
								"code": "630102",
								"name": "水电厂机电设备安装与运行"
							},
							{
								"code": "630103",
								"name": "电力系统自动化装置调试与维护"
							},
							{
								"code": "630104",
								"name": "输配电线路施工与运行"
							},
							{
								"code": "630105",
								"name": "供用电技术"
							}
						]
					},
					{
						"name": "6302 热能与发电工程类",
						"majors": [
							{
								"code": "630201",
								"name": "火电厂热力设备安装"
							},
							{
								"code": "630202",
								"name": "火电厂热工仪表安装与检修"
							},
							{
								"code": "630203",
								"name": "火电厂热力设备运行与检修"
							},
							{
								"code": "630204",
								"name": "火电厂集控运行"
							},
							{
								"code": "630205",
								"name": "火电厂水处理及化学监督"
							}
						]
					},
					{
						"name": "6303 新能源发电工程类",
						"majors": [
							{
								"code": "630301",
								"name": "光伏工程技术与应用"
							},
							{
								"code": "630302",
								"name": "风力发电设备运行与维护"
							},
							{
								"code": "630303",
								"name": "太阳能与沼气技术利用"
							}
						]
					},
					{
						"name": "6304 黑色金属材料类",
						"majors": [{
							"code": "630401",
							"name": "钢铁冶炼技术"
						}, {
							"code": "630402",
							"name": "钢铁装备运行与维护"
						}]
					},
					{
						"name": "6305 有色金属材料类",
						"majors": [{
							"code": "630501",
							"name": "有色金属冶炼技术"
						}, {
							"code": "630502",
							"name": "金属压力加工"
						}]
					},
					{
						"name": "6307 建筑材料类",
						"majors": [
							{
								"code": "630701",
								"name": "建筑材料智能生产技术"
							},
							{
								"code": "630702",
								"name": "新型建筑材料生产技术"
							},
							{
								"code": "630703",
								"name": "建筑材料检测技术"
							},
							{
								"code": "630704",
								"name": "装配式建筑构件制作技术"
							}
						]
					}
				]
			},
			{
				"name": "64 土木建筑大类",
				"classes": [
					{
						"name": "6401 建筑设计类",
						"majors": [
							{
								"code": "640101",
								"name": "建筑表现"
							},
							{
								"code": "640102",
								"name": "建筑装饰技术"
							},
							{
								"code": "640103",
								"name": "古建筑修缮"
							},
							{
								"code": "640104",
								"name": "园林景观施工与维护"
							}
						]
					},
					{
						"name": "6402 城乡规划与管理类",
						"majors": [{
							"code": "640201",
							"name": "城镇建设"
						}]
					},
					{
						"name": "6403 土建施工类",
						"majors": [
							{
								"code": "640301",
								"name": "建筑工程施工"
							},
							{
								"code": "640302",
								"name": "装配式建筑施工"
							},
							{
								"code": "640303",
								"name": "建筑工程检测"
							}
						]
					},
					{
						"name": "6404 建筑设备类",
						"majors": [
							{
								"code": "640401",
								"name": "建筑智能化设备安装与运维"
							},
							{
								"code": "640402",
								"name": "建筑水电设备安装与运维"
							},
							{
								"code": "640403",
								"name": "供热通风与空调施工运行"
							}
						]
					},
					{
						"name": "6405 建设工程管理类",
						"majors": [{
							"code": "640501",
							"name": "建筑工程造价"
						}, {
							"code": "640502",
							"name": "建设项目材料管理"
						}]
					},
					{
						"name": "6406 市政工程类",
						"majors": [
							{
								"code": "640601",
								"name": "市政工程施工"
							},
							{
								"code": "640602",
								"name": "给排水工程施工与运行"
							},
							{
								"code": "640603",
								"name": "城市燃气智能输配与应用"
							}
						]
					},
					{
						"name": "6407 房地产类",
						"majors": [{
							"code": "640701",
							"name": "房地产营销"
						}, {
							"code": "640702",
							"name": "物业服务"
						}]
					}
				]
			},
			{
				"name": "65 水利大类",
				"classes": [
					{
						"name": "6501 水文水资源类",
						"majors": [{
							"code": "650101",
							"name": "水文与水资源勘测"
						}]
					},
					{
						"name": "6502 水利工程与管理类",
						"majors": [
							{
								"code": "650201",
								"name": "水利工程运行与管理"
							},
							{
								"code": "650202",
								"name": "水利水电工程施工"
							},
							{
								"code": "650203",
								"name": "机电排灌工程技术"
							},
							{
								"code": "650204",
								"name": "现代灌溉技术"
							},
							{
								"code": "650205",
								"name": "农村饮水供水工程技术"
							}
						]
					},
					{
						"name": "6503 水利水电设备类",
						"majors": [{
							"code": "650301",
							"name": "水泵站机电设备安装与运行"
						}, {
							"code": "650302",
							"name": "水电站运行与管理"
						}]
					},
					{
						"name": "6504 水土保持与水环境类",
						"majors": [{
							"code": "650401",
							"name": "水土保持技术"
						}, {
							"code": "650402",
							"name": "水环境智能监测与保护"
						}]
					}
				]
			},
			{
				"name": "66 装备制造大类",
				"classes": [
					{
						"name": "6601 机械设计制造类",
						"majors": [
							{
								"code": "660101",
								"name": "机械制造技术"
							},
							{
								"code": "660102",
								"name": "机械加工技术"
							},
							{
								"code": "660103",
								"name": "数控技术应用"
							},
							{
								"code": "660104",
								"name": "金属热加工"
							},
							{
								"code": "660105",
								"name": "焊接技术应用"
							},
							{
								"code": "660106",
								"name": "金属表面处理技术应用"
							},
							{
								"code": "660107",
								"name": "增材制造技术应用"
							},
							{
								"code": "660108",
								"name": "模具制造技术"
							},
							{
								"code": "660109",
								"name": "工业产品质量检测技术"
							}
						]
					},
					{
						"name": "6602 机电设备类",
						"majors": [
							{
								"code": "660201",
								"name": "智能设备运行与维护"
							},
							{
								"code": "660202",
								"name": "光电仪器制造与维修"
							},
							{
								"code": "660203",
								"name": "电机电器制造与维修"
							},
							{
								"code": "660204",
								"name": "新能源装备运行与维护"
							},
							{
								"code": "660205",
								"name": "制冷和空调设备运行与维护"
							},
							{
								"code": "660206",
								"name": "电梯安装与维修保养"
							}
						]
					},
					{
						"name": "6603 自动化类",
						"majors": [
							{
								"code": "660301",
								"name": "机电技术应用"
							},
							{
								"code": "660302",
								"name": "电气设备运行与控制"
							},
							{
								"code": "660303",
								"name": "工业机器人技术应用"
							},
							{
								"code": "660304",
								"name": "工业自动化仪表及应用"
							},
							{
								"code": "660305",
								"name": "液压与气动技术应用"
							},
							{
								"code": "660306",
								"name": "智能化生产线安装与运维"
							},
							{
								"code": "660307",
								"name": "计量测试与应用技术"
							}
						]
					},
					{
						"name": "6605 船舶与海洋工程装备类",
						"majors": [
							{
								"code": "660501",
								"name": "船体修造技术"
							},
							{
								"code": "660502",
								"name": "船舶机械装置安装与维修"
							},
							{
								"code": "660503",
								"name": "船舶电气装置安装与调试"
							},
							{
								"code": "660504",
								"name": "船舶内装"
							}
						]
					},
					{
						"name": "6606 航空装备类",
						"majors": [{
							"code": "660601",
							"name": "无人机操控与维护"
						}]
					},
					{
						"name": "6607 汽车制造类",
						"majors": [
							{
								"code": "660701",
								"name": "汽车制造与检测"
							},
							{
								"code": "660702",
								"name": "新能源汽车制造与检测"
							},
							{
								"code": "660703",
								"name": "汽车电子技术应用"
							},
							{
								"code": "660704",
								"name": "智能网联汽车技术"
							}
						]
					}
				]
			},
			{
				"name": "67 生物与化工大类",
				"classes": [{
					"name": "6701 生物技术类",
					"majors": [{
						"code": "670101",
						"name": "生物产品检验检测"
					}, {
						"code": "670102",
						"name": "生物化工技术应用"
					}]
				}, {
					"name": "6702 化工技术类",
					"majors": [
						{
							"code": "670201",
							"name": "化学工艺"
						},
						{
							"code": "670202",
							"name": "石油炼制技术"
						},
						{
							"code": "670203",
							"name": "精细化工技术"
						},
						{
							"code": "670204",
							"name": "高分子材料加工工艺"
						},
						{
							"code": "670205",
							"name": "橡胶工艺"
						},
						{
							"code": "670206",
							"name": "林产化工技术"
						},
						{
							"code": "670207",
							"name": "分析检验技术"
						},
						{
							"code": "670208",
							"name": "化工机械与设备"
						},
						{
							"code": "670209",
							"name": "化工仪表及自动化"
						},
						{
							"code": "670210",
							"name": "火炸药技术"
						},
						{
							"code": "670211",
							"name": "烟花爆竹生产与管理"
						}
					]
				}]
			},
			{
				"name": "68 轻工纺织大类",
				"classes": [
					{
						"name": "6801 轻化工类",
						"majors": [
							{
								"code": "680101",
								"name": "化妆品制造技术"
							},
							{
								"code": "680102",
								"name": "现代造纸工艺"
							},
							{
								"code": "680103",
								"name": "家具设计与制作"
							},
							{
								"code": "680104",
								"name": "塑料成型"
							},
							{
								"code": "680105",
								"name": "皮革工艺"
							},
							{
								"code": "680106",
								"name": "钟表维修"
							}
						]
					},
					{
						"name": "6802 包装类",
						"majors": [{
							"code": "680201",
							"name": "包装设计与制作"
						}]
					},
					{
						"name": "6803 印刷类",
						"majors": [{
							"code": "680301",
							"name": "印刷媒体技术"
						}]
					},
					{
						"name": "6804 纺织服装类",
						"majors": [
							{
								"code": "680401",
								"name": "纺织技术与服务"
							},
							{
								"code": "680402",
								"name": "服装设计与工艺"
							},
							{
								"code": "680403",
								"name": "丝绸工艺"
							},
							{
								"code": "680404",
								"name": "针织工艺"
							},
							{
								"code": "680405",
								"name": "数字化染整工艺"
							},
							{
								"code": "680406",
								"name": "服装制作与生产管理"
							}
						]
					}
				]
			},
			{
				"name": "69 食品药品与粮食大类",
				"classes": [
					{
						"name": "6901 食品类",
						"majors": [
							{
								"code": "690101",
								"name": "食品加工工艺"
							},
							{
								"code": "690102",
								"name": "酿酒工艺与技术"
							},
							{
								"code": "690103",
								"name": "民族食品加工技术"
							},
							{
								"code": "690104",
								"name": "食品安全与检测技术"
							}
						]
					},
					{
						"name": "6902 药品与医疗器械类",
						"majors": [
							{
								"code": "690201",
								"name": "制药技术应用"
							},
							{
								"code": "690202",
								"name": "生物制药工艺"
							},
							{
								"code": "690203",
								"name": "生物药物检验"
							},
							{
								"code": "690204",
								"name": "药品食品检验"
							},
							{
								"code": "690205",
								"name": "制药设备维修"
							},
							{
								"code": "690206",
								"name": "医疗设备安装与维护"
							},
							{
								"code": "690207",
								"name": "医疗器械维修与营销"
							}
						]
					},
					{
						"name": "6903 粮食类",
						"majors": [{
							"code": "690301",
							"name": "粮油和饲料加工技术"
						}, {
							"code": "690302",
							"name": "粮油储运与检验技术"
						}]
					}
				]
			},
			{
				"name": "70 交通运输大类",
				"classes": [
					{
						"name": "7001 铁道运输类",
						"majors": [
							{
								"code": "700101",
								"name": "铁道工程施工与维护"
							},
							{
								"code": "700102",
								"name": "电力机车运用与检修"
							},
							{
								"code": "700103",
								"name": "内燃机车运用与检修"
							},
							{
								"code": "700104",
								"name": "铁道车辆运用与检修"
							},
							{
								"code": "700105",
								"name": "电气化铁道供电"
							},
							{
								"code": "700106",
								"name": "铁道信号施工与维护"
							},
							{
								"code": "700107",
								"name": "铁道运输服务"
							},
							{
								"code": "700108",
								"name": "高速铁路乘务"
							},
							{
								"code": "700109",
								"name": "铁道桥梁隧道施工与维护"
							}
						]
					},
					{
						"name": "7002 道路运输类",
						"majors": [
							{
								"code": "700201",
								"name": "道路与桥梁工程施工"
							},
							{
								"code": "700202",
								"name": "公路养护与管理"
							},
							{
								"code": "700203",
								"name": "交通运营服务"
							},
							{
								"code": "700204",
								"name": "交通工程机械运用与维修"
							},
							{
								"code": "700205",
								"name": "汽车服务与营销"
							},
							{
								"code": "700206",
								"name": "汽车运用与维修"
							},
							{
								"code": "700207",
								"name": "汽车车身修复"
							},
							{
								"code": "700208",
								"name": "汽车美容与装潢"
							},
							{
								"code": "700209",
								"name": "新能源汽车运用与维修"
							},
							{
								"code": "700210",
								"name": "智能交通技术应用"
							}
						]
					},
					{
						"name": "7003 水上运输类",
						"majors": [
							{
								"code": "700301",
								"name": "船舶驾驶"
							},
							{
								"code": "700302",
								"name": "船舶机工与水手"
							},
							{
								"code": "700303",
								"name": "轮机维护与管理"
							},
							{
								"code": "700304",
								"name": "邮轮乘务"
							},
							{
								"code": "700305",
								"name": "水路运输服务"
							},
							{
								"code": "700306",
								"name": "港口机械运用与维修"
							},
							{
								"code": "700307",
								"name": "外轮理货"
							},
							{
								"code": "700308",
								"name": "工程潜水"
							}
						]
					},
					{
						"name": "7004 航空运输类",
						"majors": [
							{
								"code": "700401",
								"name": "民航运输服务"
							},
							{
								"code": "700402",
								"name": "航空服务"
							},
							{
								"code": "700403",
								"name": "飞机设备维修"
							},
							{
								"code": "700404",
								"name": "机场场务技术与管理"
							}
						]
					},
					{
						"name": "7006 城市轨道交通类",
						"majors": [
							{
								"code": "700601",
								"name": "城市轨道交通车辆运用与检修"
							},
							{
								"code": "700602",
								"name": "城市轨道交通信号维护"
							},
							{
								"code": "700603",
								"name": "城市轨道交通供电"
							},
							{
								"code": "700604",
								"name": "城市轨道交通运营服务"
							}
						]
					},
					{
						"name": "7007 邮政类",
						"majors": [
							{
								"code": "700701",
								"name": "邮政快递运营"
							},
							{
								"code": "700702",
								"name": "邮政快递安全技术"
							},
							{
								"code": "700703",
								"name": "邮政通信服务"
							}
						]
					}
				]
			},
			{
				"name": "71 电子与信息大类",
				"classes": [
					{
						"name": "7101 电子信息类",
						"majors": [
							{
								"code": "710101",
								"name": "电子信息技术"
							},
							{
								"code": "710102",
								"name": "物联网技术应用"
							},
							{
								"code": "710103",
								"name": "电子技术应用"
							},
							{
								"code": "710104",
								"name": "电子材料与元器件制造"
							},
							{
								"code": "710105",
								"name": "电子电器应用与维修"
							},
							{
								"code": "710106",
								"name": "服务机器人装配与维护"
							}
						]
					},
					{
						"name": "7102 计算机类",
						"majors": [
							{
								"code": "710201",
								"name": "计算机应用"
							},
							{
								"code": "710202",
								"name": "计算机网络技术"
							},
							{
								"code": "710203",
								"name": "软件与信息服务"
							},
							{
								"code": "710204",
								"name": "数字媒体技术应用"
							},
							{
								"code": "710205",
								"name": "大数据技术应用"
							},
							{
								"code": "710206",
								"name": "移动应用技术与服务"
							},
							{
								"code": "710207",
								"name": "网络信息安全"
							},
							{
								"code": "710208",
								"name": "网络安防系统安装与维护"
							},
							{
								"code": "710209",
								"name": "网站建设与管理"
							},
							{
								"code": "710210",
								"name": "计算机平面设计"
							},
							{
								"code": "710211",
								"name": "计算机与数码设备维修"
							},
							{
								"code": "710212",
								"name": "人工智能技术与应用"
							},
							{
								"code": "710213",
								"name": "虚拟现实技术与应用"
							},
							{
								"code": "710214",
								"name": "工业互联网技术与应用"
							}
						]
					},
					{
						"name": "7103 通信类",
						"majors": [
							{
								"code": "710301",
								"name": "现代通信技术应用"
							},
							{
								"code": "710302",
								"name": "通信系统工程安装与维护"
							},
							{
								"code": "710303",
								"name": "通信运营服务"
							}
						]
					},
					{
						"name": "7104 集成电路类",
						"majors": [{
							"code": "710401",
							"name": "微电子技术与器件制造"
						}]
					}
				]
			},
			{
				"name": "72 医药卫生大类",
				"classes": [
					{
						"name": "7202 护理类",
						"majors": [{
							"code": "720201",
							"name": "护理"
						}]
					},
					{
						"name": "7203 药学类",
						"majors": [{
							"code": "720301",
							"name": "药剂"
						}]
					},
					{
						"name": "7204 中医药类",
						"majors": [
							{
								"code": "720401",
								"name": "中医"
							},
							{
								"code": "720402",
								"name": "中医护理"
							},
							{
								"code": "720403",
								"name": "中药"
							},
							{
								"code": "720404",
								"name": "藏医医疗与藏药"
							},
							{
								"code": "720405",
								"name": "维医医疗与维药"
							},
							{
								"code": "720406",
								"name": "蒙医医疗与蒙药"
							},
							{
								"code": "720407",
								"name": "中药制药"
							},
							{
								"code": "720408",
								"name": "中医康复技术"
							},
							{
								"code": "720409",
								"name": "中医养生保健"
							},
							{
								"code": "720410",
								"name": "哈医医疗与哈药"
							}
						]
					},
					{
						"name": "7205 医学技术类",
						"majors": [
							{
								"code": "720501",
								"name": "医学检验技术"
							},
							{
								"code": "720502",
								"name": "医学影像技术"
							},
							{
								"code": "720503",
								"name": "医学生物技术"
							},
							{
								"code": "720504",
								"name": "口腔修复工艺"
							}
						]
					},
					{
						"name": "7206 康复治疗类",
						"majors": [{
							"code": "720601",
							"name": "康复技术"
						}, {
							"code": "720602",
							"name": "康复辅助器具技术及应用"
						}]
					},
					{
						"name": "7207 公共卫生与卫生管理类",
						"majors": [{
							"code": "720701",
							"name": "卫生信息管理"
						}]
					},
					{
						"name": "7208 健康管理与促进类",
						"majors": [
							{
								"code": "720801",
								"name": "营养与保健"
							},
							{
								"code": "720802",
								"name": "生殖健康管理"
							},
							{
								"code": "720803",
								"name": "婴幼儿托育"
							}
						]
					},
					{
						"name": "7209 眼视光类",
						"majors": [{
							"code": "720901",
							"name": "眼视光与配镜"
						}]
					}
				]
			},
			{
				"name": "73 财经商贸大类",
				"classes": [
					{
						"name": "7301 财政税务类",
						"majors": [{
							"code": "730101",
							"name": "纳税事务"
						}]
					},
					{
						"name": "7302 金融类",
						"majors": [{
							"code": "730201",
							"name": "金融事务"
						}]
					},
					{
						"name": "7303 财务会计类",
						"majors": [{
							"code": "730301",
							"name": "会计事务"
						}]
					},
					{
						"name": "7304 统计类",
						"majors": [{
							"code": "730401",
							"name": "统计事务"
						}]
					},
					{
						"name": "7305 经济贸易类",
						"majors": [{
							"code": "730501",
							"name": "国际商务"
						}, {
							"code": "730502",
							"name": "服务外包"
						}]
					},
					{
						"name": "7306 工商管理类",
						"majors": [
							{
								"code": "730601",
								"name": "连锁经营与管理"
							},
							{
								"code": "730602",
								"name": "市场营销"
							},
							{
								"code": "730603",
								"name": "客户信息服务"
							}
						]
					},
					{
						"name": "7307 电子商务类",
						"majors": [
							{
								"code": "730701",
								"name": "电子商务"
							},
							{
								"code": "730702",
								"name": "跨境电子商务"
							},
							{
								"code": "730703",
								"name": "移动商务"
							},
							{
								"code": "730704",
								"name": "网络营销"
							},
							{
								"code": "730705",
								"name": "直播电商服务"
							}
						]
					},
					{
						"name": "7308 物流类",
						"majors": [
							{
								"code": "730801",
								"name": "物流服务与管理"
							},
							{
								"code": "730802",
								"name": "冷链物流服务与管理"
							},
							{
								"code": "730803",
								"name": "国际货运代理"
							},
							{
								"code": "730804",
								"name": "物流设施运行与维护"
							}
						]
					}
				]
			},
			{
				"name": "74 旅游大类",
				"classes": [{
					"name": "7401 旅游类",
					"majors": [
						{
							"code": "740101",
							"name": "旅游服务与管理"
						},
						{
							"code": "740102",
							"name": "导游服务"
						},
						{
							"code": "740103",
							"name": "康养休闲旅游服务"
						},
						{
							"code": "740104",
							"name": "高星级饭店运营与管理"
						},
						{
							"code": "740105",
							"name": "茶艺与茶营销"
						},
						{
							"code": "740106",
							"name": "会展服务与管理"
						}
					]
				}, {
					"name": "7402 餐饮类",
					"majors": [
						{
							"code": "740201",
							"name": "中餐烹饪"
						},
						{
							"code": "740202",
							"name": "西餐烹饪"
						},
						{
							"code": "740203",
							"name": "中西面点"
						},
						{
							"code": "740204",
							"name": "营养配餐服务"
						}
					]
				}]
			},
			{
				"name": "75 文化艺术大类",
				"classes": [
					{
						"name": "7501 艺术设计类",
						"majors": [
							{
								"code": "750101",
								"name": "艺术设计与制作"
							},
							{
								"code": "750102",
								"name": "界面设计与制作"
							},
							{
								"code": "750103",
								"name": "数字影像技术"
							},
							{
								"code": "750104",
								"name": "皮革制品设计与制作"
							},
							{
								"code": "750105",
								"name": "服装陈列与展示设计"
							},
							{
								"code": "750106",
								"name": "工艺美术"
							},
							{
								"code": "750107",
								"name": "绘画"
							},
							{
								"code": "750108",
								"name": "首饰设计与制作"
							},
							{
								"code": "750109",
								"name": "动漫与游戏设计"
							},
							{
								"code": "750110",
								"name": "美发与形象设计"
							},
							{
								"code": "750111",
								"name": "美容美体艺术"
							},
							{
								"code": "750112",
								"name": "工艺品设计与制作"
							},
							{
								"code": "750113",
								"name": "数字非遗设计与制作"
							}
						]
					},
					{
						"name": "7502 表演艺术类",
						"majors": [
							{
								"code": "750201",
								"name": "音乐表演"
							},
							{
								"code": "750202",
								"name": "舞蹈表演"
							},
							{
								"code": "750203",
								"name": "戏曲表演"
							},
							{
								"code": "750204",
								"name": "戏剧表演"
							},
							{
								"code": "750205",
								"name": "曲艺表演"
							},
							{
								"code": "750206",
								"name": "服装表演"
							},
							{
								"code": "750207",
								"name": "杂技与魔术表演"
							},
							{
								"code": "750208",
								"name": "木偶与皮影表演及制作"
							},
							{
								"code": "750209",
								"name": "戏曲音乐"
							},
							{
								"code": "750210",
								"name": "舞台艺术设计与制作"
							},
							{
								"code": "750211",
								"name": "数字音乐制作"
							},
							{
								"code": "750212",
								"name": "乐器维修与制作"
							}
						]
					},
					{
						"name": "7503 民族文化艺术类",
						"majors": [
							{
								"code": "750301",
								"name": "民族音乐与舞蹈"
							},
							{
								"code": "750302",
								"name": "民族美术"
							},
							{
								"code": "750303",
								"name": "民族服装与饰品"
							},
							{
								"code": "750304",
								"name": "民族纺染织绣技艺"
							},
							{
								"code": "750305",
								"name": "民间传统工艺"
							},
							{
								"code": "750306",
								"name": "民族工艺品设计与制作"
							}
						]
					},
					{
						"name": "7504 文化服务类",
						"majors": [
							{
								"code": "750401",
								"name": "社会文化艺术"
							},
							{
								"code": "750402",
								"name": "文物保护技术"
							},
							{
								"code": "750403",
								"name": "图书档案数字化管理"
							}
						]
					}
				]
			},
			{
				"name": "76 新闻传播大类",
				"classes": [{
					"name": "7601 新闻出版类",
					"majors": [{
						"code": "760101",
						"name": "出版商务"
					}]
				}, {
					"name": "7602 广播影视类",
					"majors": [
						{
							"code": "760201",
							"name": "播音与主持"
						},
						{
							"code": "760202",
							"name": "广播影视节目制作"
						},
						{
							"code": "760203",
							"name": "影像与影视技术"
						},
						{
							"code": "760204",
							"name": "动漫与游戏制作"
						}
					]
				}]
			},
			{
				"name": "77 教育与体育大类",
				"classes": [
					{
						"name": "7701 教育类",
						"majors": [{
							"code": "770101",
							"name": "幼儿保育"
						}]
					},
					{
						"name": "7702 语言类",
						"majors": [
							{
								"code": "770201",
								"name": "商务英语"
							},
							{
								"code": "770202",
								"name": "商务日语"
							},
							{
								"code": "770203",
								"name": "商务德语"
							},
							{
								"code": "770204",
								"name": "商务韩语"
							},
							{
								"code": "770205",
								"name": "商务俄语"
							},
							{
								"code": "770206",
								"name": "商务法语"
							},
							{
								"code": "770207",
								"name": "商务泰语"
							},
							{
								"code": "770208",
								"name": "商务阿拉伯语"
							},
							{
								"code": "770209",
								"name": "旅游外语"
							}
						]
					},
					{
						"name": "7703 体育类",
						"majors": [
							{
								"code": "770301",
								"name": "体育设施管理与经营"
							},
							{
								"code": "770302",
								"name": "休闲体育服务与管理"
							},
							{
								"code": "770303",
								"name": "运动训练"
							},
							{
								"code": "770304",
								"name": "足球运动"
							}
						]
					}
				]
			},
			{
				"name": "78 公安与司法大类",
				"classes": [{
					"name": "7804 法律实务类",
					"majors": [{
						"code": "780401",
						"name": "法律事务"
					}]
				}, {
					"name": "7807 安全防范类",
					"majors": [{
						"code": "780701",
						"name": "安全保卫服务"
					}]
				}]
			},
			{
				"name": "79 公共管理与服务大类",
				"classes": [
					{
						"name": "7901 公共事业类",
						"majors": [
							{
								"code": "790101",
								"name": "社会工作事务"
							},
							{
								"code": "790102",
								"name": "社区公共事务管理"
							},
							{
								"code": "790103",
								"name": "社会福利事业管理"
							}
						]
					},
					{
						"name": "7902 公共管理类",
						"majors": [
							{
								"code": "790201",
								"name": "民政服务"
							},
							{
								"code": "790202",
								"name": "人力资源管理事务"
							},
							{
								"code": "790203",
								"name": "社会保障事务"
							},
							{
								"code": "790204",
								"name": "工商行政管理事务"
							},
							{
								"code": "790205",
								"name": "产品质量监督检验"
							}
						]
					},
					{
						"name": "7903 公共服务类",
						"majors": [
							{
								"code": "790301",
								"name": "现代家政服务与管理"
							},
							{
								"code": "790302",
								"name": "智慧健康养老服务"
							},
							{
								"code": "790303",
								"name": "老年人服务与管理"
							},
							{
								"code": "790304",
								"name": "殡葬服务与管理"
							},
							{
								"code": "790305",
								"name": "母婴照护"
							}
						]
					},
					{
						"name": "7904 文秘类",
						"majors": [
							{
								"code": "790401",
								"name": "文秘"
							},
							{
								"code": "790402",
								"name": "行政事务助理"
							},
							{
								"code": "790403",
								"name": "商务助理"
							}
						]
					}
				]
			}
		]
	},
	{
		"name": "高职专科",
		"categories": [
			{
				"name": "41 农林牧渔大类",
				"classes": [
					{
						"name": "4101 农业类",
						"majors": [
							{
								"code": "410101",
								"name": "种子生产与经营"
							},
							{
								"code": "410102",
								"name": "作物生产与经营管理"
							},
							{
								"code": "410103",
								"name": "现代农业技术"
							},
							{
								"code": "410104",
								"name": "生态农业技术"
							},
							{
								"code": "410105",
								"name": "园艺技术"
							},
							{
								"code": "410106",
								"name": "植物保护与检疫技术"
							},
							{
								"code": "410107",
								"name": "茶叶生产与加工技术"
							},
							{
								"code": "410108",
								"name": "中草药栽培与加工技术"
							},
							{
								"code": "410109",
								"name": "烟草栽培与加工技术"
							},
							{
								"code": "410110",
								"name": "饲草生产技术"
							},
							{
								"code": "410111",
								"name": "食用菌生产与加工技术"
							},
							{
								"code": "410112",
								"name": "设施农业与装备"
							},
							{
								"code": "410113",
								"name": "现代农业装备应用技术"
							},
							{
								"code": "410114",
								"name": "农产品加工与质量检测"
							},
							{
								"code": "410115",
								"name": "绿色食品生产技术"
							},
							{
								"code": "410116",
								"name": "农产品流通与管理"
							},
							{
								"code": "410117",
								"name": "棉花加工与经营管理"
							},
							{
								"code": "410118",
								"name": "休闲农业经营与管理"
							},
							{
								"code": "410119",
								"name": "现代农业经济管理"
							},
							{
								"code": "410120",
								"name": "农村新型经济组织管理"
							},
							{
								"code": "410121",
								"name": "高标准农田建设与应用技术"
							},
							{
								"code": "410122",
								"name": "乡村治理技术"
							},
							{
								"code": "410123",
								"name": "热带作物生产与加工技术"
							},
							{
								"code": "410124",
								"name": "智慧农业技术与装备"
							}
						]
					},
					{
						"name": "4102 林业类",
						"majors": [
							{
								"code": "410201",
								"name": "林业技术"
							},
							{
								"code": "410202",
								"name": "园林技术"
							},
							{
								"code": "410203",
								"name": "草业技术"
							},
							{
								"code": "410204",
								"name": "花卉生产与花艺"
							},
							{
								"code": "410205",
								"name": "经济林培育与利用"
							},
							{
								"code": "410206",
								"name": "森林和草原资源保护"
							},
							{
								"code": "410207",
								"name": "林草生态保护与修复"
							},
							{
								"code": "410208",
								"name": "野生动植物资源保护与利用"
							},
							{
								"code": "410209",
								"name": "自然保护地建设与管理"
							},
							{
								"code": "410210",
								"name": "森林生态旅游与康养"
							},
							{
								"code": "410211",
								"name": "林业信息技术应用"
							},
							{
								"code": "410212",
								"name": "木业智能装备应用技术"
							},
							{
								"code": "410213",
								"name": "木业产品设计与制造"
							},
							{
								"code": "410214",
								"name": "现代竹木产品设计与制造"
							},
							{
								"code": "410215",
								"name": "林草碳汇技术"
							}
						]
					},
					{
						"name": "4103 畜牧业类",
						"majors": [
							{
								"code": "410301",
								"name": "动物医学"
							},
							{
								"code": "410302",
								"name": "动物药学"
							},
							{
								"code": "410303",
								"name": "畜牧兽医"
							},
							{
								"code": "410304",
								"name": "中兽医"
							},
							{
								"code": "410305",
								"name": "宠物医疗技术"
							},
							{
								"code": "410306",
								"name": "动物防疫与检疫"
							},
							{
								"code": "410307",
								"name": "畜禽智能化养殖"
							},
							{
								"code": "410308",
								"name": "特种动物养殖技术"
							},
							{
								"code": "410309",
								"name": "宠物养护与驯导"
							},
							{
								"code": "410310",
								"name": "动物营养与饲料"
							},
							{
								"code": "410311",
								"name": "蚕桑技术"
							}
						]
					},
					{
						"name": "4104 渔业类",
						"majors": [
							{
								"code": "410401",
								"name": "水产养殖技术"
							},
							{
								"code": "410402",
								"name": "海洋渔业技术"
							},
							{
								"code": "410403",
								"name": "水族科学与技术"
							},
							{
								"code": "410404",
								"name": "水生动物医学"
							},
							{
								"code": "410405",
								"name": "休闲渔业经营与管理"
							}
						]
					}
				]
			},
			{
				"name": "42 资源环境与安全大类",
				"classes": [
					{
						"name": "4201 资源勘查类",
						"majors": [
							{
								"code": "420101",
								"name": "国土资源调查与管理"
							},
							{
								"code": "420102",
								"name": "地质调查与矿产普查"
							},
							{
								"code": "420103",
								"name": "生态地质调查"
							},
							{
								"code": "420104",
								"name": "矿产地质勘查"
							},
							{
								"code": "420105",
								"name": "煤田地质勘查"
							},
							{
								"code": "420106",
								"name": "岩矿分析与鉴定"
							},
							{
								"code": "420107",
								"name": "宝玉石鉴定与加工"
							}
						]
					},
					{
						"name": "4202 地质类",
						"majors": [
							{
								"code": "420201",
								"name": "工程地质勘查"
							},
							{
								"code": "420202",
								"name": "水文与工程地质"
							},
							{
								"code": "420203",
								"name": "矿山地质"
							},
							{
								"code": "420204",
								"name": "钻探工程技术"
							},
							{
								"code": "420205",
								"name": "岩土工程技术"
							},
							{
								"code": "420206",
								"name": "地球物理勘探技术"
							},
							{
								"code": "420207",
								"name": "地质灾害调查与防治"
							},
							{
								"code": "420208",
								"name": "环境地质工程"
							},
							{
								"code": "420209",
								"name": "城市地质勘查"
							}
						]
					},
					{
						"name": "4203 测绘地理信息类",
						"majors": [
							{
								"code": "420301",
								"name": "工程测量技术"
							},
							{
								"code": "420302",
								"name": "测绘工程技术"
							},
							{
								"code": "420303",
								"name": "测绘地理信息技术"
							},
							{
								"code": "420304",
								"name": "摄影测量与遥感技术"
							},
							{
								"code": "420305",
								"name": "地籍测绘与土地管理"
							},
							{
								"code": "420306",
								"name": "国土空间规划与测绘"
							},
							{
								"code": "420307",
								"name": "无人机测绘技术"
							},
							{
								"code": "420308",
								"name": "矿山测量"
							},
							{
								"code": "420309",
								"name": "导航与位置服务"
							},
							{
								"code": "420310",
								"name": "空间数字建模与应用技术"
							}
						]
					},
					{
						"name": "4204 石油与天然气类",
						"majors": [
							{
								"code": "420401",
								"name": "油气储运技术"
							},
							{
								"code": "420402",
								"name": "油气地质勘探技术"
							},
							{
								"code": "420403",
								"name": "钻井技术"
							},
							{
								"code": "420404",
								"name": "油气智能开采技术"
							},
							{
								"code": "420405",
								"name": "油田化学应用技术"
							},
							{
								"code": "420406",
								"name": "石油工程技术"
							}
						]
					},
					{
						"name": "4205 煤炭类",
						"majors": [
							{
								"code": "420501",
								"name": "煤矿智能开采技术"
							},
							{
								"code": "420502",
								"name": "矿井建设工程技术"
							},
							{
								"code": "420503",
								"name": "通风技术与安全管理"
							},
							{
								"code": "420504",
								"name": "矿山机电与智能装备"
							},
							{
								"code": "420505",
								"name": "煤炭清洁利用技术"
							},
							{
								"code": "420506",
								"name": "煤层气采输技术"
							}
						]
					},
					{
						"name": "4206 金属与非金属矿类",
						"majors": [{
							"code": "420601",
							"name": "矿山智能开采技术"
						}, {
							"code": "420602",
							"name": "矿物加工技术"
						}]
					},
					{
						"name": "4207 气象类",
						"majors": [
							{
								"code": "420701",
								"name": "大气科学技术"
							},
							{
								"code": "420702",
								"name": "大气探测技术"
							},
							{
								"code": "420703",
								"name": "应用气象技术"
							},
							{
								"code": "420704",
								"name": "雷电防护技术"
							}
						]
					},
					{
						"name": "4208 环境保护类",
						"majors": [
							{
								"code": "420801",
								"name": "环境监测技术"
							},
							{
								"code": "420802",
								"name": "环境工程技术"
							},
							{
								"code": "420803",
								"name": "生态保护技术"
							},
							{
								"code": "420804",
								"name": "生态环境大数据技术"
							},
							{
								"code": "420805",
								"name": "环境管理与评价"
							},
							{
								"code": "420806",
								"name": "生态环境修复技术"
							},
							{
								"code": "420807",
								"name": "绿色低碳技术"
							},
							{
								"code": "420808",
								"name": "资源综合利用技术"
							},
							{
								"code": "420809",
								"name": "水净化与安全技术"
							},
							{
								"code": "420810",
								"name": "核与辐射检测防护技术"
							},
							{
								"code": "420811",
								"name": "智能环保装备技术"
							}
						]
					},
					{
						"name": "4209 安全类",
						"majors": [
							{
								"code": "420901",
								"name": "安全技术与管理"
							},
							{
								"code": "420902",
								"name": "化工安全技术"
							},
							{
								"code": "420903",
								"name": "工程安全评价与监理"
							},
							{
								"code": "420904",
								"name": "安全智能监测技术"
							},
							{
								"code": "420905",
								"name": "应急救援技术"
							},
							{
								"code": "420906",
								"name": "消防救援技术"
							},
							{
								"code": "420907",
								"name": "森林草原防火技术"
							},
							{
								"code": "420908",
								"name": "职业健康安全技术"
							},
							{
								"code": "420909",
								"name": "防灾减灾救灾技术"
							}
						]
					}
				]
			},
			{
				"name": "43 能源动力与材料大类",
				"classes": [
					{
						"name": "4301 电力技术类",
						"majors": [
							{
								"code": "430101",
								"name": "发电厂及电力系统"
							},
							{
								"code": "430102",
								"name": "水电站机电设备与自动化"
							},
							{
								"code": "430103",
								"name": "水电站与电力网技术"
							},
							{
								"code": "430104",
								"name": "分布式发电与智能微电网技术"
							},
							{
								"code": "430105",
								"name": "电力系统自动化技术"
							},
							{
								"code": "430106",
								"name": "电力系统继电保护技术"
							},
							{
								"code": "430107",
								"name": "输配电工程技术"
							},
							{
								"code": "430108",
								"name": "供用电技术"
							},
							{
								"code": "430109",
								"name": "农业电气化技术"
							},
							{
								"code": "430110",
								"name": "机场电工技术"
							},
							{
								"code": "430111",
								"name": "电力客户服务与管理"
							},
							{
								"code": "430112",
								"name": "电力储能应用技术"
							}
						]
					},
					{
						"name": "4302 热能与发电工程类",
						"majors": [
							{
								"code": "430201",
								"name": "热能动力工程技术"
							},
							{
								"code": "430202",
								"name": "城市热能应用技术"
							},
							{
								"code": "430203",
								"name": "地热开发技术"
							},
							{
								"code": "430204",
								"name": "太阳能光热技术与应用"
							},
							{
								"code": "430205",
								"name": "发电运行技术"
							},
							{
								"code": "430206",
								"name": "热工自动化技术"
							},
							{
								"code": "430207",
								"name": "核电站动力设备运行与维护"
							},
							{
								"code": "430208",
								"name": "电厂化学与环保技术"
							}
						]
					},
					{
						"name": "4303 新能源发电工程类",
						"majors": [
							{
								"code": "430301",
								"name": "光伏工程技术"
							},
							{
								"code": "430302",
								"name": "风力发电工程技术"
							},
							{
								"code": "430303",
								"name": "生物质能应用技术"
							},
							{
								"code": "430304",
								"name": "氢能技术应用"
							},
							{
								"code": "430305",
								"name": "工业节能技术"
							},
							{
								"code": "430306",
								"name": "节电技术与管理"
							},
							{
								"code": "430307",
								"name": "新能源材料应用技术"
							}
						]
					},
					{
						"name": "4304 黑色金属材料类",
						"majors": [
							{
								"code": "430401",
								"name": "钢铁智能冶金技术"
							},
							{
								"code": "430402",
								"name": "智能轧钢技术"
							},
							{
								"code": "430403",
								"name": "钢铁冶金设备维护"
							},
							{
								"code": "430404",
								"name": "金属材料检测技术"
							}
						]
					},
					{
						"name": "4305 有色金属材料类",
						"majors": [
							{
								"code": "430501",
								"name": "有色金属智能冶金技术"
							},
							{
								"code": "430502",
								"name": "金属智能加工技术"
							},
							{
								"code": "430503",
								"name": "金属精密成型技术"
							},
							{
								"code": "430504",
								"name": "储能材料技术"
							},
							{
								"code": "430505",
								"name": "稀土材料技术"
							},
							{
								"code": "430506",
								"name": "材料循环应用技术"
							},
							{
								"code": "430507",
								"name": "储能材料装备智能运维技术"
							}
						]
					},
					{
						"name": "4306 非金属材料类",
						"majors": [
							{
								"code": "430601",
								"name": "材料工程技术"
							},
							{
								"code": "430602",
								"name": "高分子材料智能制造技术"
							},
							{
								"code": "430603",
								"name": "复合材料智能制造技术"
							},
							{
								"code": "430604",
								"name": "航空复合材料成型与加工技术"
							},
							{
								"code": "430605",
								"name": "非金属矿物材料技术"
							},
							{
								"code": "430606",
								"name": "光伏材料制备技术"
							},
							{
								"code": "430607",
								"name": "硅材料制备技术"
							},
							{
								"code": "430608",
								"name": "炭材料工程技术"
							},
							{
								"code": "430609",
								"name": "橡胶智能制造技术"
							},
							{
								"code": "430610",
								"name": "电子信息材料应用技术"
							}
						]
					},
					{
						"name": "4307 建筑材料类",
						"majors": [
							{
								"code": "430701",
								"name": "建筑材料工程技术"
							},
							{
								"code": "430702",
								"name": "新型建筑材料技术"
							},
							{
								"code": "430703",
								"name": "建筑装饰材料技术"
							},
							{
								"code": "430704",
								"name": "建筑材料检测技术"
							},
							{
								"code": "430705",
								"name": "装配式建筑构件智能制造技术"
							}
						]
					}
				]
			},
			{
				"name": "44 土木建筑大类",
				"classes": [
					{
						"name": "4401 建筑设计类",
						"majors": [
							{
								"code": "440101",
								"name": "建筑设计"
							},
							{
								"code": "440102",
								"name": "建筑装饰工程技术"
							},
							{
								"code": "440103",
								"name": "古建筑工程技术"
							},
							{
								"code": "440104",
								"name": "园林工程技术"
							},
							{
								"code": "440105",
								"name": "风景园林设计"
							},
							{
								"code": "440106",
								"name": "建筑室内设计"
							},
							{
								"code": "440107",
								"name": "建筑动画技术"
							},
							{
								"code": "440108",
								"name": "装配化装修技术"
							}
						]
					},
					{
						"name": "4402 城乡规划与管理类",
						"majors": [
							{
								"code": "440201",
								"name": "城乡规划"
							},
							{
								"code": "440202",
								"name": "智慧城市管理技术"
							},
							{
								"code": "440203",
								"name": "村镇建设与管理"
							}
						]
					},
					{
						"name": "4403 土建施工类",
						"majors": [
							{
								"code": "440301",
								"name": "建筑工程技术"
							},
							{
								"code": "440302",
								"name": "装配式建筑工程技术"
							},
							{
								"code": "440303",
								"name": "建筑钢结构工程技术"
							},
							{
								"code": "440304",
								"name": "智能建造技术"
							},
							{
								"code": "440305",
								"name": "地下与隧道工程技术"
							},
							{
								"code": "440306",
								"name": "土木工程检测技术"
							},
							{
								"code": "440307",
								"name": "建筑加固与修复技术"
							}
						]
					},
					{
						"name": "4404 建筑设备类",
						"majors": [
							{
								"code": "440401",
								"name": "建筑设备工程技术"
							},
							{
								"code": "440402",
								"name": "建筑电气工程技术"
							},
							{
								"code": "440403",
								"name": "供热通风与空调工程技术"
							},
							{
								"code": "440404",
								"name": "建筑智能化工程技术"
							},
							{
								"code": "440405",
								"name": "工业设备安装工程技术"
							},
							{
								"code": "440406",
								"name": "建筑消防技术"
							}
						]
					},
					{
						"name": "4405 建设工程管理类",
						"majors": [
							{
								"code": "440501",
								"name": "工程造价"
							},
							{
								"code": "440502",
								"name": "建设工程管理"
							},
							{
								"code": "440503",
								"name": "建筑经济信息化管理"
							},
							{
								"code": "440504",
								"name": "建设工程监理"
							},
							{
								"code": "440505",
								"name": "智慧建筑运维管理"
							}
						]
					},
					{
						"name": "4406 市政工程类",
						"majors": [
							{
								"code": "440601",
								"name": "市政工程技术"
							},
							{
								"code": "440602",
								"name": "给排水工程技术"
							},
							{
								"code": "440603",
								"name": "城市燃气工程技术"
							},
							{
								"code": "440604",
								"name": "市政管网智能检测与维护"
							},
							{
								"code": "440605",
								"name": "城市环境工程技术"
							}
						]
					},
					{
						"name": "4407 房地产类",
						"majors": [
							{
								"code": "440701",
								"name": "房地产经营与管理"
							},
							{
								"code": "440702",
								"name": "房地产智能检测与估价"
							},
							{
								"code": "440703",
								"name": "现代物业管理"
							}
						]
					}
				]
			},
			{
				"name": "45 水利大类",
				"classes": [
					{
						"name": "4501 水文水资源类",
						"majors": [{
							"code": "450101",
							"name": "水文与水资源技术"
						}, {
							"code": "450102",
							"name": "水政水资源管理"
						}]
					},
					{
						"name": "4502 水利工程与管理类",
						"majors": [
							{
								"code": "450201",
								"name": "水利工程"
							},
							{
								"code": "450202",
								"name": "智慧水利技术"
							},
							{
								"code": "450203",
								"name": "水利水电工程技术"
							},
							{
								"code": "450204",
								"name": "水利水电工程智能管理"
							},
							{
								"code": "450205",
								"name": "水利水电建筑工程"
							},
							{
								"code": "450206",
								"name": "机电排灌工程技术"
							},
							{
								"code": "450207",
								"name": "治河与航道工程技术"
							},
							{
								"code": "450208",
								"name": "智能水务管理"
							}
						]
					},
					{
						"name": "4503 水利水电设备类",
						"majors": [
							{
								"code": "450301",
								"name": "水电站设备安装与管理"
							},
							{
								"code": "450302",
								"name": "水电站运行与智能管理"
							},
							{
								"code": "450303",
								"name": "水利机电设备智能管理"
							}
						]
					},
					{
						"name": "4504 水土保持与水环境类",
						"majors": [
							{
								"code": "450401",
								"name": "水土保持技术"
							},
							{
								"code": "450402",
								"name": "水环境智能监测与治理"
							},
							{
								"code": "450403",
								"name": "水生态修复技术"
							}
						]
					}
				]
			},
			{
				"name": "46 装备制造大类",
				"classes": [
					{
						"name": "4601 机械设计制造类",
						"majors": [
							{
								"code": "460101",
								"name": "机械设计与制造"
							},
							{
								"code": "460102",
								"name": "数字化设计与制造技术"
							},
							{
								"code": "460103",
								"name": "数控技术"
							},
							{
								"code": "460104",
								"name": "机械制造及自动化"
							},
							{
								"code": "460105",
								"name": "工业设计"
							},
							{
								"code": "460106",
								"name": "工业工程技术"
							},
							{
								"code": "460107",
								"name": "材料成型及控制技术"
							},
							{
								"code": "460108",
								"name": "现代铸造技术"
							},
							{
								"code": "460109",
								"name": "现代锻压技术"
							},
							{
								"code": "460110",
								"name": "智能焊接技术"
							},
							{
								"code": "460111",
								"name": "工业材料表面处理技术"
							},
							{
								"code": "460112",
								"name": "增材制造技术"
							},
							{
								"code": "460113",
								"name": "模具设计与制造"
							},
							{
								"code": "460114",
								"name": "特种加工技术"
							},
							{
								"code": "460115",
								"name": "智能光电制造技术"
							},
							{
								"code": "460116",
								"name": "电线电缆制造技术"
							},
							{
								"code": "460117",
								"name": "内燃机制造与应用技术"
							},
							{
								"code": "460118",
								"name": "机械装备制造技术"
							},
							{
								"code": "460119",
								"name": "工业产品质量检测技术"
							},
							{
								"code": "460120",
								"name": "理化测试与质检技术"
							},
							{
								"code": "460121",
								"name": "电力装备智造与维护技术"
							},
							{
								"code": "460122",
								"name": "轴承设计与制造技术"
							}
						]
					},
					{
						"name": "4602 机电设备类",
						"majors": [
							{
								"code": "460201",
								"name": "智能制造装备技术"
							},
							{
								"code": "460202",
								"name": "机电设备技术"
							},
							{
								"code": "460203",
								"name": "电机与电器技术"
							},
							{
								"code": "460204",
								"name": "新能源装备技术"
							},
							{
								"code": "460205",
								"name": "制冷与空调技术"
							},
							{
								"code": "460206",
								"name": "电梯工程技术"
							},
							{
								"code": "460207",
								"name": "低空飞行器装备技术"
							},
							{
								"code": "460208",
								"name": "机床智能化应用技术"
							}
						]
					},
					{
						"name": "4603 自动化类",
						"majors": [
							{
								"code": "460301",
								"name": "机电一体化技术"
							},
							{
								"code": "460302",
								"name": "智能机电技术"
							},
							{
								"code": "460303",
								"name": "智能控制技术"
							},
							{
								"code": "460304",
								"name": "智能机器人技术"
							},
							{
								"code": "460305",
								"name": "工业机器人技术"
							},
							{
								"code": "460306",
								"name": "电气自动化技术"
							},
							{
								"code": "460307",
								"name": "工业过程自动化技术"
							},
							{
								"code": "460308",
								"name": "工业自动化仪表技术"
							},
							{
								"code": "460309",
								"name": "液压与气动技术"
							},
							{
								"code": "460310",
								"name": "工业互联网应用"
							},
							{
								"code": "460311",
								"name": "计量测试与应用技术"
							},
							{
								"code": "460312",
								"name": "具身智能机器人技术"
							}
						]
					},
					{
						"name": "4604 轨道装备类",
						"majors": [
							{
								"code": "460401",
								"name": "铁道机车车辆制造与维护"
							},
							{
								"code": "460402",
								"name": "高速铁路动车组制造与维护"
							},
							{
								"code": "460403",
								"name": "城市轨道交通车辆制造与维护"
							},
							{
								"code": "460404",
								"name": "轨道交通通信信号设备制造与维护"
							},
							{
								"code": "460405",
								"name": "轨道交通工程机械制造与维护"
							}
						]
					},
					{
						"name": "4605 船舶与海洋工程装备类",
						"majors": [
							{
								"code": "460501",
								"name": "船舶工程技术"
							},
							{
								"code": "460502",
								"name": "船舶动力工程技术"
							},
							{
								"code": "460503",
								"name": "船舶电气工程技术"
							},
							{
								"code": "460504",
								"name": "船舶智能焊接技术"
							},
							{
								"code": "460505",
								"name": "船舶舾装工程技术"
							},
							{
								"code": "460506",
								"name": "船舶涂装工程技术"
							},
							{
								"code": "460507",
								"name": "船舶通信装备技术"
							},
							{
								"code": "460508",
								"name": "游艇设计与制造"
							},
							{
								"code": "460509",
								"name": "邮轮内装技术"
							},
							{
								"code": "460510",
								"name": "海洋工程装备技术"
							},
							{
								"code": "460511",
								"name": "海洋电力工程技术"
							},
							{
								"code": "460512",
								"name": "无人艇应用技术"
							},
							{
								"code": "460513",
								"name": "新能源船舶技术"
							},
							{
								"code": "460514",
								"name": "海洋智能机器人应用技术"
							}
						]
					},
					{
						"name": "4606 航空装备类",
						"majors": [
							{
								"code": "460601",
								"name": "飞行器数字化制造技术"
							},
							{
								"code": "460602",
								"name": "飞行器数字化装配技术"
							},
							{
								"code": "460603",
								"name": "航空发动机制造技术"
							},
							{
								"code": "460604",
								"name": "航空发动机装配调试技术"
							},
							{
								"code": "460605",
								"name": "飞机机载设备装配调试技术"
							},
							{
								"code": "460606",
								"name": "航空装备表面处理技术"
							},
							{
								"code": "460607",
								"name": "飞行器维修技术"
							},
							{
								"code": "460608",
								"name": "航空发动机维修技术"
							},
							{
								"code": "460609",
								"name": "无人机应用技术"
							},
							{
								"code": "460610",
								"name": "航空材料精密成型技术"
							},
							{
								"code": "460611",
								"name": "导弹维修技术"
							},
							{
								"code": "460612",
								"name": "航天装备精密制造技术"
							},
							{
								"code": "460613",
								"name": "航天装备智能装配技术"
							}
						]
					},
					{
						"name": "4607 汽车制造类",
						"majors": [
							{
								"code": "460701",
								"name": "汽车制造与试验技术"
							},
							{
								"code": "460702",
								"name": "新能源汽车技术"
							},
							{
								"code": "460703",
								"name": "汽车电子技术"
							},
							{
								"code": "460704",
								"name": "智能网联汽车技术"
							},
							{
								"code": "460705",
								"name": "汽车造型与改装技术"
							}
						]
					}
				]
			},
			{
				"name": "47 生物与化工大类",
				"classes": [{
					"name": "4701 生物技术类",
					"majors": [
						{
							"code": "470101",
							"name": "食品生物技术"
						},
						{
							"code": "470102",
							"name": "药品生物技术"
						},
						{
							"code": "470103",
							"name": "农业生物技术"
						},
						{
							"code": "470104",
							"name": "化工生物技术"
						},
						{
							"code": "470105",
							"name": "生物产品检验检疫"
						},
						{
							"code": "470106",
							"name": "绿色生物制造技术"
						},
						{
							"code": "470107",
							"name": "生物信息技术"
						}
					]
				}, {
					"name": "4702 化工技术类",
					"majors": [
						{
							"code": "470201",
							"name": "应用化工技术"
						},
						{
							"code": "470202",
							"name": "石油炼制技术"
						},
						{
							"code": "470203",
							"name": "精细化工技术"
						},
						{
							"code": "470204",
							"name": "石油化工技术"
						},
						{
							"code": "470205",
							"name": "煤化工技术"
						},
						{
							"code": "470206",
							"name": "高分子合成技术"
						},
						{
							"code": "470207",
							"name": "海洋化工技术"
						},
						{
							"code": "470208",
							"name": "分析检验技术"
						},
						{
							"code": "470209",
							"name": "化工智能制造技术"
						},
						{
							"code": "470210",
							"name": "化工装备技术"
						},
						{
							"code": "470211",
							"name": "化工自动化技术"
						},
						{
							"code": "470212",
							"name": "涂装防护技术"
						},
						{
							"code": "470213",
							"name": "烟花爆竹技术与管理"
						},
						{
							"code": "470214",
							"name": "现代工业清洗技术"
						}
					]
				}]
			},
			{
				"name": "48 轻工纺织大类",
				"classes": [
					{
						"name": "4801 轻化工类",
						"majors": [
							{
								"code": "480101",
								"name": "化妆品技术"
							},
							{
								"code": "480102",
								"name": "现代造纸技术"
							},
							{
								"code": "480103",
								"name": "家具设计与制造"
							},
							{
								"code": "480104",
								"name": "鞋类设计与工艺"
							},
							{
								"code": "480105",
								"name": "陶瓷制造技术与工艺"
							},
							{
								"code": "480106",
								"name": "珠宝首饰技术与管理"
							},
							{
								"code": "480107",
								"name": "皮革加工技术"
							},
							{
								"code": "480108",
								"name": "皮具制作与工艺"
							},
							{
								"code": "480109",
								"name": "乐器制造与维护"
							},
							{
								"code": "480110",
								"name": "香料香精技术与工艺"
							},
							{
								"code": "480111",
								"name": "表面精饰工艺"
							}
						]
					},
					{
						"name": "4802 包装类",
						"majors": [{
							"code": "480201",
							"name": "包装工程技术"
						}, {
							"code": "480202",
							"name": "包装策划与设计"
						}]
					},
					{
						"name": "4803 印刷类",
						"majors": [
							{
								"code": "480301",
								"name": "数字印刷技术"
							},
							{
								"code": "480302",
								"name": "印刷媒体技术"
							},
							{
								"code": "480303",
								"name": "印刷数字图文技术"
							},
							{
								"code": "480304",
								"name": "印刷设备应用技术"
							}
						]
					},
					{
						"name": "4804 纺织服装类",
						"majors": [
							{
								"code": "480401",
								"name": "现代纺织技术"
							},
							{
								"code": "480402",
								"name": "服装设计与工艺"
							},
							{
								"code": "480403",
								"name": "丝绸技术"
							},
							{
								"code": "480404",
								"name": "针织技术与针织服装"
							},
							{
								"code": "480405",
								"name": "数字化染整技术"
							},
							{
								"code": "480406",
								"name": "纺织品设计"
							},
							{
								"code": "480407",
								"name": "现代家用纺织品设计"
							},
							{
								"code": "480408",
								"name": "纺织材料与应用"
							},
							{
								"code": "480409",
								"name": "现代非织造技术"
							},
							{
								"code": "480410",
								"name": "纺织机电技术"
							},
							{
								"code": "480411",
								"name": "纺织品检验与贸易"
							},
							{
								"code": "480412",
								"name": "皮革服装制作与工艺"
							}
						]
					}
				]
			},
			{
				"name": "49 食品药品与粮食大类",
				"classes": [
					{
						"name": "4901 食品类",
						"majors": [
							{
								"code": "490101",
								"name": "食品智能加工技术"
							},
							{
								"code": "490102",
								"name": "食品质量与安全"
							},
							{
								"code": "490103",
								"name": "食品营养与健康"
							},
							{
								"code": "490104",
								"name": "食品检验检测技术"
							},
							{
								"code": "490105",
								"name": "酿酒技术"
							},
							{
								"code": "490106",
								"name": "食品贮运与营销"
							},
							{
								"code": "490107",
								"name": "咖啡加工与应用技术"
							}
						]
					},
					{
						"name": "4902 药品与医疗器械类",
						"majors": [
							{
								"code": "490201",
								"name": "药品生产技术"
							},
							{
								"code": "490202",
								"name": "生物制药技术"
							},
							{
								"code": "490203",
								"name": "药物制剂技术"
							},
							{
								"code": "490204",
								"name": "化学制药技术"
							},
							{
								"code": "490205",
								"name": "兽药制药技术"
							},
							{
								"code": "490206",
								"name": "药品质量与安全"
							},
							{
								"code": "490207",
								"name": "制药设备应用技术"
							},
							{
								"code": "490208",
								"name": "药品经营与管理"
							},
							{
								"code": "490209",
								"name": "食品药品监督管理"
							},
							{
								"code": "490210",
								"name": "智能医疗装备技术"
							},
							{
								"code": "490211",
								"name": "医用电子仪器技术"
							},
							{
								"code": "490212",
								"name": "医用材料与应用"
							},
							{
								"code": "490213",
								"name": "医疗器械维护与管理"
							},
							{
								"code": "490214",
								"name": "医疗器械经营与服务"
							},
							{
								"code": "490215",
								"name": "康复工程技术"
							},
							{
								"code": "490216",
								"name": "保健食品质量与管理"
							},
							{
								"code": "490217",
								"name": "化妆品经营与管理"
							},
							{
								"code": "490218",
								"name": "化妆品质量与安全"
							}
						]
					},
					{
						"name": "4903 粮食类",
						"majors": [{
							"code": "490301",
							"name": "粮食工程技术与管理"
						}, {
							"code": "490302",
							"name": "粮食储运与质量安全"
						}]
					}
				]
			},
			{
				"name": "50 交通运输大类",
				"classes": [
					{
						"name": "5001 铁道运输类",
						"majors": [
							{
								"code": "500101",
								"name": "铁道工程技术"
							},
							{
								"code": "500102",
								"name": "高速铁路施工与维护"
							},
							{
								"code": "500103",
								"name": "铁道桥梁隧道工程技术"
							},
							{
								"code": "500104",
								"name": "铁道养路机械应用技术"
							},
							{
								"code": "500105",
								"name": "铁道机车运用与维护"
							},
							{
								"code": "500106",
								"name": "铁道车辆技术"
							},
							{
								"code": "500107",
								"name": "铁道供电技术"
							},
							{
								"code": "500108",
								"name": "动车组检修技术"
							},
							{
								"code": "500109",
								"name": "高速铁路综合维修技术"
							},
							{
								"code": "500110",
								"name": "铁道信号自动控制"
							},
							{
								"code": "500111",
								"name": "铁道通信与信息化技术"
							},
							{
								"code": "500112",
								"name": "铁道交通运营管理"
							},
							{
								"code": "500113",
								"name": "高速铁路客运服务"
							},
							{
								"code": "500114",
								"name": "轨道车辆智能运维技术"
							},
							{
								"code": "500115",
								"name": "高原铁路智能建造与运维"
							}
						]
					},
					{
						"name": "5002 道路运输类",
						"majors": [
							{
								"code": "500201",
								"name": "道路与桥梁工程技术"
							},
							{
								"code": "500202",
								"name": "道路机械化施工技术"
							},
							{
								"code": "500203",
								"name": "智能工程机械运用技术"
							},
							{
								"code": "500204",
								"name": "道路工程检测技术"
							},
							{
								"code": "500205",
								"name": "道路工程造价"
							},
							{
								"code": "500206",
								"name": "道路养护与管理"
							},
							{
								"code": "500207",
								"name": "智能交通技术"
							},
							{
								"code": "500208",
								"name": "道路运输管理"
							},
							{
								"code": "500209",
								"name": "交通运营管理"
							},
							{
								"code": "500210",
								"name": "汽车技术服务与营销"
							},
							{
								"code": "500211",
								"name": "汽车检测与维修技术"
							},
							{
								"code": "500212",
								"name": "新能源汽车检测与维修技术"
							}
						]
					},
					{
						"name": "5003 水上运输类",
						"majors": [
							{
								"code": "500301",
								"name": "航海技术"
							},
							{
								"code": "500302",
								"name": "港口与航道工程技术"
							},
							{
								"code": "500303",
								"name": "轮机工程技术"
							},
							{
								"code": "500304",
								"name": "国际邮轮乘务管理"
							},
							{
								"code": "500305",
								"name": "水路运输安全管理"
							},
							{
								"code": "500306",
								"name": "港口机械与智能控制"
							},
							{
								"code": "500307",
								"name": "港口与航运管理"
							},
							{
								"code": "500308",
								"name": "船舶电子电气技术"
							},
							{
								"code": "500309",
								"name": "船舶检验"
							},
							{
								"code": "500310",
								"name": "集装箱运输管理"
							}
						]
					},
					{
						"name": "5004 航空运输类",
						"majors": [
							{
								"code": "500401",
								"name": "民航运输服务"
							},
							{
								"code": "500402",
								"name": "民航通信技术"
							},
							{
								"code": "500403",
								"name": "定翼机驾驶技术"
							},
							{
								"code": "500404",
								"name": "直升机驾驶技术"
							},
							{
								"code": "500405",
								"name": "空中乘务"
							},
							{
								"code": "500406",
								"name": "民航安全技术管理"
							},
							{
								"code": "500407",
								"name": "民航空中安全保卫"
							},
							{
								"code": "500408",
								"name": "机场运行服务与管理"
							},
							{
								"code": "500409",
								"name": "飞机机电设备维修"
							},
							{
								"code": "500410",
								"name": "飞机电子设备维修"
							},
							{
								"code": "500411",
								"name": "飞机部件修理"
							},
							{
								"code": "500412",
								"name": "通用航空器维修"
							},
							{
								"code": "500413",
								"name": "飞机结构修理"
							},
							{
								"code": "500414",
								"name": "航空地面设备维修"
							},
							{
								"code": "500415",
								"name": "机场场务技术与管理"
							},
							{
								"code": "500416",
								"name": "通用航空航务技术"
							},
							{
								"code": "500417",
								"name": "航空油料"
							},
							{
								"code": "500418",
								"name": "航空复合材料结构修理技术"
							}
						]
					},
					{
						"name": "5005 管道运输类",
						"majors": [{
							"code": "500501",
							"name": "管道工程技术"
						}, {
							"code": "500502",
							"name": "管道运输管理"
						}]
					},
					{
						"name": "5006 城市轨道交通类",
						"majors": [
							{
								"code": "500601",
								"name": "城市轨道交通工程技术"
							},
							{
								"code": "500602",
								"name": "城市轨道车辆应用技术"
							},
							{
								"code": "500603",
								"name": "城市轨道交通机电技术"
							},
							{
								"code": "500604",
								"name": "城市轨道交通通信信号技术"
							},
							{
								"code": "500605",
								"name": "城市轨道交通供配电技术"
							},
							{
								"code": "500606",
								"name": "城市轨道交通运营管理"
							}
						]
					},
					{
						"name": "5007 邮政类",
						"majors": [
							{
								"code": "500701",
								"name": "邮政快递运营管理"
							},
							{
								"code": "500702",
								"name": "邮政快递智能技术"
							},
							{
								"code": "500703",
								"name": "邮政通信管理"
							}
						]
					}
				]
			},
			{
				"name": "51 电子与信息大类",
				"classes": [
					{
						"name": "5101 电子信息类",
						"majors": [
							{
								"code": "510101",
								"name": "电子信息工程技术"
							},
							{
								"code": "510102",
								"name": "物联网应用技术"
							},
							{
								"code": "510103",
								"name": "应用电子技术"
							},
							{
								"code": "510104",
								"name": "电子产品制造技术"
							},
							{
								"code": "510105",
								"name": "电子产品检测技术"
							},
							{
								"code": "510106",
								"name": "移动互联应用技术"
							},
							{
								"code": "510107",
								"name": "汽车智能技术"
							},
							{
								"code": "510108",
								"name": "智能产品开发与应用"
							},
							{
								"code": "510109",
								"name": "智能光电技术应用"
							},
							{
								"code": "510110",
								"name": "光电显示技术"
							},
							{
								"code": "510111",
								"name": "低空安全与技术"
							}
						]
					},
					{
						"name": "5102 计算机类",
						"majors": [
							{
								"code": "510201",
								"name": "计算机应用技术"
							},
							{
								"code": "510202",
								"name": "计算机网络技术"
							},
							{
								"code": "510203",
								"name": "软件技术"
							},
							{
								"code": "510204",
								"name": "数字媒体技术"
							},
							{
								"code": "510205",
								"name": "大数据技术"
							},
							{
								"code": "510206",
								"name": "云计算技术应用"
							},
							{
								"code": "510207",
								"name": "信息安全技术应用"
							},
							{
								"code": "510208",
								"name": "虚拟现实技术应用"
							},
							{
								"code": "510209",
								"name": "人工智能技术应用"
							},
							{
								"code": "510210",
								"name": "嵌入式技术应用"
							},
							{
								"code": "510211",
								"name": "工业互联网技术"
							},
							{
								"code": "510212",
								"name": "区块链技术应用"
							},
							{
								"code": "510213",
								"name": "移动应用开发"
							},
							{
								"code": "510214",
								"name": "工业软件开发技术"
							},
							{
								"code": "510215",
								"name": "动漫制作技术"
							},
							{
								"code": "510216",
								"name": "密码技术应用"
							},
							{
								"code": "510217",
								"name": "人工智能数据工程技术"
							},
							{
								"code": "510218",
								"name": "数字孪生应用技术"
							},
							{
								"code": "510219",
								"name": "智能体技术应用"
							},
							{
								"code": "510220",
								"name": "开源技术应用"
							},
							{
								"code": "510221",
								"name": "信创系统技术应用"
							}
						]
					},
					{
						"name": "5103 通信类",
						"majors": [
							{
								"code": "510301",
								"name": "现代通信技术"
							},
							{
								"code": "510302",
								"name": "现代移动通信技术"
							},
							{
								"code": "510303",
								"name": "通信软件技术"
							},
							{
								"code": "510304",
								"name": "卫星通信与导航技术"
							},
							{
								"code": "510305",
								"name": "通信工程设计与监理"
							},
							{
								"code": "510306",
								"name": "通信系统运行管理"
							},
							{
								"code": "510307",
								"name": "智能互联网络技术"
							},
							{
								"code": "510308",
								"name": "网络规划与优化技术"
							},
							{
								"code": "510309",
								"name": "电信服务与管理"
							},
							{
								"code": "510310",
								"name": "数据中心运行与管理"
							},
							{
								"code": "510311",
								"name": "低空智联网技术"
							},
							{
								"code": "510312",
								"name": "量子通信技术应用"
							},
							{
								"code": "510313",
								"name": "智能体通信技术"
							},
							{
								"code": "510314",
								"name": "车联网通信技术"
							}
						]
					},
					{
						"name": "5104 集成电路类",
						"majors": [{
							"code": "510401",
							"name": "集成电路技术"
						}, {
							"code": "510402",
							"name": "微电子技术"
						}]
					}
				]
			},
			{
				"name": "52 医药卫生大类",
				"classes": [
					{
						"name": "5201 临床医学类",
						"majors": [{
							"code": "520101K",
							"name": "临床医学"
						}, {
							"code": "520102K",
							"name": "口腔医学"
						}]
					},
					{
						"name": "5202 护理类",
						"majors": [{
							"code": "520201",
							"name": "护理"
						}, {
							"code": "520202",
							"name": "助产"
						}]
					},
					{
						"name": "5203 药学类",
						"majors": [{
							"code": "520301",
							"name": "药学"
						}]
					},
					{
						"name": "5204 中医药类",
						"majors": [
							{
								"code": "520401K",
								"name": "中医学"
							},
							{
								"code": "520402K",
								"name": "中医骨伤"
							},
							{
								"code": "520403K",
								"name": "针灸推拿"
							},
							{
								"code": "520404K",
								"name": "蒙医学"
							},
							{
								"code": "520405K",
								"name": "藏医学"
							},
							{
								"code": "520406K",
								"name": "维医学"
							},
							{
								"code": "520407K",
								"name": "傣医学"
							},
							{
								"code": "520408K",
								"name": "哈医学"
							},
							{
								"code": "520409K",
								"name": "朝医学"
							},
							{
								"code": "520410",
								"name": "中药学"
							},
							{
								"code": "520411",
								"name": "蒙药学"
							},
							{
								"code": "520412",
								"name": "维药学"
							},
							{
								"code": "520413",
								"name": "藏药学"
							},
							{
								"code": "520414",
								"name": "中药材生产与加工"
							},
							{
								"code": "520415",
								"name": "中药制药"
							},
							{
								"code": "520416",
								"name": "中医康复技术"
							},
							{
								"code": "520417",
								"name": "中医养生保健"
							},
							{
								"code": "520418",
								"name": "药膳与食疗"
							}
						]
					},
					{
						"name": "5205 医学技术类",
						"majors": [
							{
								"code": "520501",
								"name": "医学检验技术"
							},
							{
								"code": "520502",
								"name": "医学影像技术"
							},
							{
								"code": "520503",
								"name": "医学生物技术"
							},
							{
								"code": "520504",
								"name": "口腔医学技术"
							},
							{
								"code": "520505",
								"name": "放射治疗技术"
							},
							{
								"code": "520506",
								"name": "呼吸治疗技术"
							},
							{
								"code": "520507",
								"name": "医学美容技术"
							},
							{
								"code": "520508",
								"name": "卫生检验与检疫技术"
							}
						]
					},
					{
						"name": "5206 康复治疗类",
						"majors": [
							{
								"code": "520601",
								"name": "康复治疗技术"
							},
							{
								"code": "520602",
								"name": "康复辅助器具技术"
							},
							{
								"code": "520603",
								"name": "言语听觉康复技术"
							}
						]
					},
					{
						"name": "5207 公共卫生与卫生管理类",
						"majors": [
							{
								"code": "520701",
								"name": "公共卫生管理"
							},
							{
								"code": "520702",
								"name": "卫生信息管理"
							},
							{
								"code": "520703K",
								"name": "预防医学"
							},
							{
								"code": "520704",
								"name": "健康大数据管理与服务"
							}
						]
					},
					{
						"name": "5208 健康管理与促进类",
						"majors": [
							{
								"code": "520801",
								"name": "健康管理"
							},
							{
								"code": "520802",
								"name": "婴幼儿托育服务与管理"
							},
							{
								"code": "520803",
								"name": "老年保健与管理"
							},
							{
								"code": "520804",
								"name": "心理咨询"
							},
							{
								"code": "520805",
								"name": "医学营养"
							},
							{
								"code": "520806",
								"name": "生殖健康管理"
							},
							{
								"code": "520807",
								"name": "口腔卫生保健"
							},
							{
								"code": "520808",
								"name": "医养照护服务"
							}
						]
					},
					{
						"name": "5209 眼视光类",
						"majors": [
							{
								"code": "520901",
								"name": "眼视光技术"
							},
							{
								"code": "520902",
								"name": "眼视光仪器技术"
							},
							{
								"code": "520903",
								"name": "视觉训练与康复"
							}
						]
					}
				]
			},
			{
				"name": "53 财经商贸大类",
				"classes": [
					{
						"name": "5301 财政税务类",
						"majors": [
							{
								"code": "530101",
								"name": "财税大数据应用"
							},
							{
								"code": "530102",
								"name": "资产评估与管理"
							},
							{
								"code": "530103",
								"name": "政府采购管理"
							},
							{
								"code": "530104",
								"name": "财政支出绩效管理"
							}
						]
					},
					{
						"name": "5302 金融类",
						"majors": [
							{
								"code": "530201",
								"name": "金融服务与管理"
							},
							{
								"code": "530202",
								"name": "金融科技应用"
							},
							{
								"code": "530203",
								"name": "保险实务"
							},
							{
								"code": "530204",
								"name": "信用管理"
							},
							{
								"code": "530205",
								"name": "财富管理"
							},
							{
								"code": "530206",
								"name": "证券实务"
							},
							{
								"code": "530207",
								"name": "国际金融"
							},
							{
								"code": "530208",
								"name": "农村金融"
							}
						]
					},
					{
						"name": "5303 财务会计类",
						"majors": [
							{
								"code": "530301",
								"name": "大数据与财务管理"
							},
							{
								"code": "530302",
								"name": "大数据与会计"
							},
							{
								"code": "530303",
								"name": "大数据与审计"
							},
							{
								"code": "530304",
								"name": "会计信息管理"
							},
							{
								"code": "530305",
								"name": "业财数据应用与管理"
							},
							{
								"code": "530306",
								"name": "智能财务系统应用与运维"
							}
						]
					},
					{
						"name": "5304 统计类",
						"majors": [
							{
								"code": "530401",
								"name": "统计与大数据分析"
							},
							{
								"code": "530402",
								"name": "统计与会计核算"
							},
							{
								"code": "530403",
								"name": "市场调查与统计分析"
							}
						]
					},
					{
						"name": "5305 经济贸易类",
						"majors": [
							{
								"code": "530501",
								"name": "国际经济与贸易"
							},
							{
								"code": "530502",
								"name": "国际商务"
							},
							{
								"code": "530503",
								"name": "关务与外贸服务"
							},
							{
								"code": "530504",
								"name": "服务外包"
							},
							{
								"code": "530505",
								"name": "国际文化贸易"
							},
							{
								"code": "530506",
								"name": "国际服务贸易"
							}
						]
					},
					{
						"name": "5306 工商管理类",
						"majors": [
							{
								"code": "530601",
								"name": "工商企业管理"
							},
							{
								"code": "530602",
								"name": "连锁经营与管理"
							},
							{
								"code": "530603",
								"name": "商务管理"
							},
							{
								"code": "530604",
								"name": "中小企业创业与经营"
							},
							{
								"code": "530605",
								"name": "市场营销"
							},
							{
								"code": "530606",
								"name": "数智营销"
							}
						]
					},
					{
						"name": "5307 电子商务类",
						"majors": [
							{
								"code": "530701",
								"name": "电子商务"
							},
							{
								"code": "530702",
								"name": "跨境电子商务"
							},
							{
								"code": "530703",
								"name": "移动商务"
							},
							{
								"code": "530704",
								"name": "网络营销与直播电商"
							},
							{
								"code": "530705",
								"name": "农村电子商务"
							},
							{
								"code": "530706",
								"name": "商务数据分析与应用"
							}
						]
					},
					{
						"name": "5308 物流类",
						"majors": [
							{
								"code": "530801",
								"name": "物流工程技术"
							},
							{
								"code": "530802",
								"name": "现代物流管理"
							},
							{
								"code": "530803",
								"name": "航空物流管理"
							},
							{
								"code": "530804",
								"name": "铁路物流管理"
							},
							{
								"code": "530805",
								"name": "冷链物流技术与管理"
							},
							{
								"code": "530806",
								"name": "港口物流管理"
							},
							{
								"code": "530807",
								"name": "工程物流管理"
							},
							{
								"code": "530808",
								"name": "采购与供应管理"
							},
							{
								"code": "530809",
								"name": "智能物流技术"
							},
							{
								"code": "530810",
								"name": "供应链运营"
							},
							{
								"code": "530811",
								"name": "低空物流技术与运营"
							}
						]
					}
				]
			},
			{
				"name": "54 旅游大类",
				"classes": [{
					"name": "5401 旅游类",
					"majors": [
						{
							"code": "540101",
							"name": "旅游管理"
						},
						{
							"code": "540102",
							"name": "导游"
						},
						{
							"code": "540103",
							"name": "旅行社经营与管理"
						},
						{
							"code": "540104",
							"name": "定制旅行管理与服务"
						},
						{
							"code": "540105",
							"name": "研学旅行管理与服务"
						},
						{
							"code": "540106",
							"name": "酒店管理与数字化运营"
						},
						{
							"code": "540107",
							"name": "民宿管理与运营"
						},
						{
							"code": "540108",
							"name": "葡萄酒文化与营销"
						},
						{
							"code": "540109",
							"name": "茶艺与茶文化"
						},
						{
							"code": "540110",
							"name": "智慧景区开发与管理"
						},
						{
							"code": "540111",
							"name": "智慧旅游技术应用"
						},
						{
							"code": "540112",
							"name": "会展策划与管理"
						},
						{
							"code": "540113",
							"name": "休闲服务与管理"
						},
						{
							"code": "540114",
							"name": "旅居康养运营与管理"
						}
					]
				}, {
					"name": "5402 餐饮类",
					"majors": [
						{
							"code": "540201",
							"name": "餐饮智能管理"
						},
						{
							"code": "540202",
							"name": "烹饪工艺与营养"
						},
						{
							"code": "540203",
							"name": "中西面点工艺"
						},
						{
							"code": "540204",
							"name": "西式烹饪工艺"
						},
						{
							"code": "540205",
							"name": "营养配餐"
						}
					]
				}]
			},
			{
				"name": "55 文化艺术大类",
				"classes": [
					{
						"name": "5501 艺术设计类",
						"majors": [
							{
								"code": "550101",
								"name": "艺术设计"
							},
							{
								"code": "550102",
								"name": "视觉传达设计"
							},
							{
								"code": "550103",
								"name": "数字媒体艺术设计"
							},
							{
								"code": "550104",
								"name": "产品艺术设计"
							},
							{
								"code": "550105",
								"name": "服装与服饰设计"
							},
							{
								"code": "550106",
								"name": "环境艺术设计"
							},
							{
								"code": "550107",
								"name": "书画艺术"
							},
							{
								"code": "550108",
								"name": "公共艺术设计"
							},
							{
								"code": "550109",
								"name": "游戏艺术设计"
							},
							{
								"code": "550110",
								"name": "展示艺术设计"
							},
							{
								"code": "550111",
								"name": "美容美体艺术"
							},
							{
								"code": "550112",
								"name": "工艺美术品设计"
							},
							{
								"code": "550113",
								"name": "广告艺术设计"
							},
							{
								"code": "550114",
								"name": "室内艺术设计"
							},
							{
								"code": "550115",
								"name": "家具艺术设计"
							},
							{
								"code": "550116",
								"name": "动漫设计"
							},
							{
								"code": "550117",
								"name": "人物形象设计"
							},
							{
								"code": "550118",
								"name": "摄影与摄像艺术"
							},
							{
								"code": "550119",
								"name": "雕刻艺术设计"
							},
							{
								"code": "550120",
								"name": "皮具艺术设计"
							},
							{
								"code": "550121",
								"name": "包装艺术设计"
							},
							{
								"code": "550122",
								"name": "陶瓷设计与工艺"
							},
							{
								"code": "550123",
								"name": "首饰设计与工艺"
							},
							{
								"code": "550124",
								"name": "玉器设计与工艺"
							},
							{
								"code": "550125",
								"name": "刺绣设计与工艺"
							},
							{
								"code": "550126",
								"name": "雕塑设计"
							},
							{
								"code": "550127",
								"name": "服装陈列与展示设计"
							},
							{
								"code": "550128",
								"name": "数字时尚设计"
							},
							{
								"code": "550129",
								"name": "玩具设计与制作"
							},
							{
								"code": "550130",
								"name": "眼镜造型设计与工艺"
							},
							{
								"code": "550131",
								"name": "数字非遗设计与制作"
							}
						]
					},
					{
						"name": "5502 表演艺术类",
						"majors": [
							{
								"code": "550201",
								"name": "音乐表演"
							},
							{
								"code": "550202",
								"name": "舞蹈表演"
							},
							{
								"code": "550203",
								"name": "戏曲表演"
							},
							{
								"code": "550204",
								"name": "表演艺术"
							},
							{
								"code": "550205",
								"name": "戏剧影视表演"
							},
							{
								"code": "550206",
								"name": "歌舞表演"
							},
							{
								"code": "550207",
								"name": "曲艺表演"
							},
							{
								"code": "550208",
								"name": "音乐剧表演"
							},
							{
								"code": "550209",
								"name": "国际标准舞"
							},
							{
								"code": "550210",
								"name": "现代流行音乐"
							},
							{
								"code": "550211",
								"name": "戏曲音乐"
							},
							{
								"code": "550212",
								"name": "音乐制作"
							},
							{
								"code": "550213",
								"name": "钢琴伴奏"
							},
							{
								"code": "550214",
								"name": "钢琴调律"
							},
							{
								"code": "550215",
								"name": "舞蹈编导"
							},
							{
								"code": "550216",
								"name": "音乐传播"
							},
							{
								"code": "550217",
								"name": "时尚表演与传播"
							},
							{
								"code": "550218",
								"name": "舞台艺术设计与制作"
							},
							{
								"code": "550219",
								"name": "作曲技术"
							},
							{
								"code": "550220",
								"name": "现代魔术设计与表演"
							},
							{
								"code": "550221",
								"name": "现代杂技表演艺术"
							}
						]
					},
					{
						"name": "5503 民族文化艺术类",
						"majors": [
							{
								"code": "550301",
								"name": "民族表演艺术"
							},
							{
								"code": "550302",
								"name": "民族美术"
							},
							{
								"code": "550303",
								"name": "民族服装与饰品"
							},
							{
								"code": "550304",
								"name": "民族传统技艺"
							},
							{
								"code": "550305",
								"name": "中国少数民族语言文化"
							},
							{
								"code": "550306",
								"name": "剧装戏具设计与制作"
							}
						]
					},
					{
						"name": "5504 文化服务类",
						"majors": [
							{
								"code": "550401",
								"name": "文化创意与策划"
							},
							{
								"code": "550402",
								"name": "文化产业经营与管理"
							},
							{
								"code": "550403",
								"name": "公共文化服务与管理"
							},
							{
								"code": "550404",
								"name": "文物修复与保护"
							},
							{
								"code": "550405",
								"name": "文物考古技术"
							},
							{
								"code": "550406",
								"name": "文物展示利用技术"
							},
							{
								"code": "550407",
								"name": "图书档案管理"
							},
							{
								"code": "550408",
								"name": "石窟寺保护技术"
							},
							{
								"code": "550409",
								"name": "文物数字技术"
							}
						]
					}
				]
			},
			{
				"name": "56 新闻传播大类",
				"classes": [{
					"name": "5601 新闻出版类",
					"majors": [
						{
							"code": "560101",
							"name": "数字图文信息处理技术"
						},
						{
							"code": "560102",
							"name": "网络新闻与传播"
						},
						{
							"code": "560103",
							"name": "出版策划与编辑"
						},
						{
							"code": "560104",
							"name": "出版商务"
						},
						{
							"code": "560105",
							"name": "数字出版"
						},
						{
							"code": "560106",
							"name": "数字媒体设备应用与管理"
						}
					]
				}, {
					"name": "5602 广播影视类",
					"majors": [
						{
							"code": "560201",
							"name": "播音与主持"
						},
						{
							"code": "560202",
							"name": "广播影视节目制作"
						},
						{
							"code": "560203",
							"name": "数字广播电视技术"
						},
						{
							"code": "560204",
							"name": "影视编导"
						},
						{
							"code": "560205",
							"name": "新闻采编与制作"
						},
						{
							"code": "560206",
							"name": "影视动画"
						},
						{
							"code": "560207",
							"name": "影视制片管理"
						},
						{
							"code": "560208",
							"name": "影视多媒体技术"
						},
						{
							"code": "560209",
							"name": "影视照明技术与艺术"
						},
						{
							"code": "560210",
							"name": "音像技术"
						},
						{
							"code": "560211",
							"name": "录音技术与艺术"
						},
						{
							"code": "560212",
							"name": "摄影摄像技术"
						},
						{
							"code": "560213",
							"name": "融媒体技术与运营"
						},
						{
							"code": "560214",
							"name": "网络直播与运营"
						},
						{
							"code": "560215",
							"name": "传播与策划"
						},
						{
							"code": "560216",
							"name": "全媒体广告策划与营销"
						},
						{
							"code": "560217",
							"name": "数字影像档案技术"
						}
					]
				}]
			},
			{
				"name": "57 教育与体育大类",
				"classes": [
					{
						"name": "5701 教育类",
						"majors": [
							{
								"code": "570101K",
								"name": "早期教育"
							},
							{
								"code": "570102K",
								"name": "学前教育"
							},
							{
								"code": "570103K",
								"name": "小学教育"
							},
							{
								"code": "570104K",
								"name": "小学语文教育"
							},
							{
								"code": "570105K",
								"name": "小学数学教育"
							},
							{
								"code": "570106K",
								"name": "小学英语教育"
							},
							{
								"code": "570107K",
								"name": "小学科学教育"
							},
							{
								"code": "570108K",
								"name": "音乐教育"
							},
							{
								"code": "570109K",
								"name": "美术教育"
							},
							{
								"code": "570110K",
								"name": "体育教育"
							},
							{
								"code": "570111K",
								"name": "小学道德与法治教育"
							},
							{
								"code": "570112K",
								"name": "舞蹈教育"
							},
							{
								"code": "570113K",
								"name": "艺术教育"
							},
							{
								"code": "570114K",
								"name": "特殊教育"
							},
							{
								"code": "570115K",
								"name": "现代教育技术"
							},
							{
								"code": "570116K",
								"name": "心理健康教育"
							},
							{
								"code": "570117K",
								"name": "婴幼儿家庭养育与指导"
							}
						]
					},
					{
						"name": "5702 语言类",
						"majors": [
							{
								"code": "570201",
								"name": "商务英语"
							},
							{
								"code": "570202",
								"name": "应用英语"
							},
							{
								"code": "570203",
								"name": "旅游英语"
							},
							{
								"code": "570204",
								"name": "应用韩语"
							},
							{
								"code": "570205",
								"name": "商务日语"
							},
							{
								"code": "570206",
								"name": "应用日语"
							},
							{
								"code": "570207",
								"name": "旅游日语"
							},
							{
								"code": "570208",
								"name": "应用外语"
							},
							{
								"code": "570209",
								"name": "中文"
							},
							{
								"code": "570210",
								"name": "应用俄语"
							},
							{
								"code": "570211",
								"name": "应用法语"
							},
							{
								"code": "570212",
								"name": "应用西班牙语"
							},
							{
								"code": "570213",
								"name": "应用德语"
							},
							{
								"code": "570214",
								"name": "应用泰语"
							},
							{
								"code": "570215",
								"name": "应用越南语"
							},
							{
								"code": "570216",
								"name": "应用阿拉伯语"
							}
						]
					},
					{
						"name": "5703 体育类",
						"majors": [
							{
								"code": "570301",
								"name": "社会体育"
							},
							{
								"code": "570302",
								"name": "休闲体育"
							},
							{
								"code": "570303",
								"name": "运动训练"
							},
							{
								"code": "570304",
								"name": "民族传统体育"
							},
							{
								"code": "570305",
								"name": "运动防护"
							},
							{
								"code": "570306",
								"name": "体育保健与康复"
							},
							{
								"code": "570307",
								"name": "健身指导与管理"
							},
							{
								"code": "570308",
								"name": "运动健康指导"
							},
							{
								"code": "570309",
								"name": "运动数据分析"
							},
							{
								"code": "570310",
								"name": "体能训练"
							},
							{
								"code": "570311",
								"name": "体育运营与管理"
							},
							{
								"code": "570312",
								"name": "电子竞技运动与管理"
							},
							{
								"code": "570313",
								"name": "高尔夫球运动与管理"
							},
							{
								"code": "570314",
								"name": "冰雪运动与管理"
							},
							{
								"code": "570315",
								"name": "冰雪设施运维与管理"
							},
							{
								"code": "570316",
								"name": "体育艺术表演"
							},
							{
								"code": "570317",
								"name": "足球运动与管理"
							}
						]
					}
				]
			},
			{
				"name": "58 公安与司法大类",
				"classes": [
					{
						"name": "5801 公安管理类",
						"majors": [
							{
								"code": "580101K",
								"name": "治安管理"
							},
							{
								"code": "580102K",
								"name": "道路交通管理"
							},
							{
								"code": "580103K",
								"name": "特警"
							},
							{
								"code": "580104K",
								"name": "警务指挥与战术"
							}
						]
					},
					{
						"name": "5802 公安技术类",
						"majors": [
							{
								"code": "580201K",
								"name": "刑事科学技术"
							},
							{
								"code": "580202K",
								"name": "网络安全与执法"
							},
							{
								"code": "580203K",
								"name": "警犬技术"
							}
						]
					},
					{
						"name": "5803 侦查类",
						"majors": [
							{
								"code": "580301K",
								"name": "刑事侦查"
							},
							{
								"code": "580302K",
								"name": "政治安全保卫"
							},
							{
								"code": "580303K",
								"name": "经济犯罪侦查"
							},
							{
								"code": "580304K",
								"name": "禁毒"
							}
						]
					},
					{
						"name": "5804 法律实务类",
						"majors": [
							{
								"code": "580401",
								"name": "法律事务"
							},
							{
								"code": "580402",
								"name": "法律文秘"
							},
							{
								"code": "580403",
								"name": "检察事务"
							}
						]
					},
					{
						"name": "5805 法律执行类",
						"majors": [
							{
								"code": "580501K",
								"name": "刑事执行"
							},
							{
								"code": "580502",
								"name": "民事执行"
							},
							{
								"code": "580503K",
								"name": "行政执行"
							},
							{
								"code": "580504K",
								"name": "司法警务"
							},
							{
								"code": "580505",
								"name": "社区矫正"
							},
							{
								"code": "580506K",
								"name": "专门矫治教育"
							}
						]
					},
					{
						"name": "5806 司法技术类",
						"majors": [
							{
								"code": "580601K",
								"name": "刑事侦查技术"
							},
							{
								"code": "580602K",
								"name": "司法信息技术"
							},
							{
								"code": "580603",
								"name": "司法鉴定技术"
							},
							{
								"code": "580604K",
								"name": "司法信息安全"
							},
							{
								"code": "580605K",
								"name": "罪犯心理测量与矫正技术"
							},
							{
								"code": "580606K",
								"name": "戒毒矫治技术"
							}
						]
					},
					{
						"name": "5807 安全防范类",
						"majors": [
							{
								"code": "580701",
								"name": "安全防范技术"
							},
							{
								"code": "580702",
								"name": "安全保卫管理"
							},
							{
								"code": "580703",
								"name": "智能安防运营管理"
							}
						]
					}
				]
			},
			{
				"name": "59 公共管理与服务大类",
				"classes": [
					{
						"name": "5901 公共事业类",
						"majors": [
							{
								"code": "590101",
								"name": "社会工作"
							},
							{
								"code": "590102",
								"name": "党务工作"
							},
							{
								"code": "590103",
								"name": "青少年工作与管理"
							},
							{
								"code": "590104",
								"name": "社区管理与服务"
							},
							{
								"code": "590105",
								"name": "公共关系"
							},
							{
								"code": "590106",
								"name": "公益慈善事业管理"
							},
							{
								"code": "590107",
								"name": "政务服务"
							}
						]
					},
					{
						"name": "5902 公共管理类",
						"majors": [
							{
								"code": "590201",
								"name": "民政服务与管理"
							},
							{
								"code": "590202",
								"name": "人力资源管理"
							},
							{
								"code": "590203",
								"name": "劳动与社会保障"
							},
							{
								"code": "590204",
								"name": "网络舆情监测"
							},
							{
								"code": "590205",
								"name": "公共事务管理"
							},
							{
								"code": "590206",
								"name": "行政管理"
							},
							{
								"code": "590207",
								"name": "质量管理与认证"
							},
							{
								"code": "590208",
								"name": "知识产权管理"
							},
							{
								"code": "590209",
								"name": "职业指导与服务"
							},
							{
								"code": "590210",
								"name": "标准化技术"
							},
							{
								"code": "590211",
								"name": "检验检测技术与管理"
							},
							{
								"code": "590212",
								"name": "储备物资储藏与管理"
							},
							{
								"code": "590213",
								"name": "劳动关系管理与服务"
							}
						]
					},
					{
						"name": "5903 公共服务类",
						"majors": [
							{
								"code": "590301",
								"name": "现代家政服务与管理"
							},
							{
								"code": "590302",
								"name": "智慧健康养老服务与管理"
							},
							{
								"code": "590303",
								"name": "社区康复"
							},
							{
								"code": "590304",
								"name": "婚庆服务与管理"
							},
							{
								"code": "590305",
								"name": "现代殡葬技术与管理"
							},
							{
								"code": "590306",
								"name": "殡葬设备维护技术"
							},
							{
								"code": "590307",
								"name": "陵园服务与管理"
							},
							{
								"code": "590308",
								"name": "老年教育服务与管理"
							}
						]
					},
					{
						"name": "5904 文秘类",
						"majors": [{
							"code": "590401",
							"name": "现代文秘"
						}]
					}
				]
			}
		]
	},
	{
		"name": "职业本科",
		"categories": [
			{
				"name": "21 农林牧渔大类",
				"classes": [
					{
						"name": "2101 农业类",
						"majors": [
							{
								"code": "210101",
								"name": "现代种业技术"
							},
							{
								"code": "210102",
								"name": "作物生产与品质改良"
							},
							{
								"code": "210103",
								"name": "智慧农业技术"
							},
							{
								"code": "210104",
								"name": "设施园艺"
							},
							{
								"code": "210105",
								"name": "现代农业经营与管理"
							},
							{
								"code": "210106",
								"name": "智能化农业装备技术"
							},
							{
								"code": "210107",
								"name": "现代植保技术"
							},
							{
								"code": "210108",
								"name": "茶叶生产与应用技术"
							}
						]
					},
					{
						"name": "2102 林业类",
						"majors": [
							{
								"code": "210201",
								"name": "智慧林业技术"
							},
							{
								"code": "210202",
								"name": "园林工程"
							},
							{
								"code": "210203",
								"name": "木业产品智能制造"
							},
							{
								"code": "210204",
								"name": "林草保护工程"
							},
							{
								"code": "210205",
								"name": "林业碳汇工程"
							}
						]
					},
					{
						"name": "2103 畜牧业类",
						"majors": [
							{
								"code": "210301",
								"name": "动物医学"
							},
							{
								"code": "210302",
								"name": "动物药学"
							},
							{
								"code": "210303",
								"name": "宠物医疗"
							},
							{
								"code": "210304",
								"name": "现代畜牧"
							}
						]
					},
					{
						"name": "2104 渔业类",
						"majors": [{
							"code": "210401",
							"name": "现代水产养殖技术"
						}, {
							"code": "210402",
							"name": "远洋渔业"
						}]
					}
				]
			},
			{
				"name": "22 资源环境与安全大类",
				"classes": [
					{
						"name": "2201 资源勘查类",
						"majors": [{
							"code": "220101",
							"name": "资源勘查工程技术"
						}]
					},
					{
						"name": "2202 地质类",
						"majors": [{
							"code": "220201",
							"name": "环境地质工程"
						}, {
							"code": "220202",
							"name": "地球物理勘探技术"
						}]
					},
					{
						"name": "2203 测绘地理信息类",
						"majors": [
							{
								"code": "220301",
								"name": "导航工程技术"
							},
							{
								"code": "220302",
								"name": "测绘工程技术"
							},
							{
								"code": "220303",
								"name": "地理信息技术"
							},
							{
								"code": "220304",
								"name": "无人机测绘技术"
							},
							{
								"code": "220305",
								"name": "智能遥感技术"
							}
						]
					},
					{
						"name": "2204 石油与天然气类",
						"majors": [{
							"code": "220401",
							"name": "油气储运工程"
						}, {
							"code": "220402",
							"name": "石油工程技术"
						}]
					},
					{
						"name": "2205 煤炭类",
						"majors": [{
							"code": "220501",
							"name": "智能采矿技术"
						}, {
							"code": "220502",
							"name": "煤炭清洁利用工程"
						}]
					},
					{
						"name": "2207 气象类",
						"majors": [{
							"code": "220701",
							"name": "智慧气象技术"
						}]
					},
					{
						"name": "2208 环境保护类",
						"majors": [
							{
								"code": "220801",
								"name": "生态环境工程技术"
							},
							{
								"code": "220802",
								"name": "生态环境数智化监测技术"
							},
							{
								"code": "220803",
								"name": "资源循环工程"
							}
						]
					},
					{
						"name": "2209 安全类",
						"majors": [
							{
								"code": "220901",
								"name": "安全工程技术"
							},
							{
								"code": "220902",
								"name": "应急管理"
							},
							{
								"code": "220903",
								"name": "消防工程技术"
							}
						]
					}
				]
			},
			{
				"name": "23 能源动力与材料大类",
				"classes": [
					{
						"name": "2301 电力技术类",
						"majors": [
							{
								"code": "230101",
								"name": "电力工程及自动化"
							},
							{
								"code": "230102",
								"name": "智能电网工程技术"
							},
							{
								"code": "230103",
								"name": "智慧综合能源工程"
							}
						]
					},
					{
						"name": "2302 热能与发电工程类",
						"majors": [{
							"code": "230201",
							"name": "热能动力工程"
						}, {
							"code": "230202",
							"name": "核工程与核技术应用"
						}]
					},
					{
						"name": "2303 新能源发电工程类",
						"majors": [{
							"code": "230301",
							"name": "新能源发电工程技术"
						}, {
							"code": "230302",
							"name": "氢能工程技术"
						}]
					},
					{
						"name": "2304 黑色金属材料类",
						"majors": [{
							"code": "230401",
							"name": "钢铁智能冶金技术"
						}, {
							"code": "230402",
							"name": "钢铁智能轧制技术"
						}]
					},
					{
						"name": "2305 有色金属材料类",
						"majors": [
							{
								"code": "230501",
								"name": "材料化冶金应用技术"
							},
							{
								"code": "230502",
								"name": "金属智能成型技术"
							},
							{
								"code": "230503",
								"name": "储能材料工程技术"
							}
						]
					},
					{
						"name": "2306 非金属材料类",
						"majors": [{
							"code": "230601",
							"name": "高分子材料工程技术"
						}, {
							"code": "230602",
							"name": "新材料与应用技术"
						}]
					},
					{
						"name": "2307 建筑材料类",
						"majors": [{
							"code": "230701",
							"name": "建筑材料智能制造"
						}]
					}
				]
			},
			{
				"name": "24 土木建筑大类",
				"classes": [
					{
						"name": "2401 建筑设计类",
						"majors": [
							{
								"code": "240101",
								"name": "建筑设计"
							},
							{
								"code": "240102",
								"name": "建筑装饰工程"
							},
							{
								"code": "240103",
								"name": "古建筑工程"
							},
							{
								"code": "240104",
								"name": "园林景观工程"
							},
							{
								"code": "240105",
								"name": "城市设计数字技术"
							},
							{
								"code": "240106",
								"name": "城市更新设计技术"
							}
						]
					},
					{
						"name": "2402 城乡规划与管理类",
						"majors": [{
							"code": "240201",
							"name": "城乡规划"
						}]
					},
					{
						"name": "2403 土建施工类",
						"majors": [
							{
								"code": "240301",
								"name": "建筑工程"
							},
							{
								"code": "240302",
								"name": "智能建造工程"
							},
							{
								"code": "240303",
								"name": "城市地下工程"
							},
							{
								"code": "240304",
								"name": "建筑智能检测与修复"
							}
						]
					},
					{
						"name": "2404 建筑设备类",
						"majors": [{
							"code": "240401",
							"name": "建筑环境与能源工程"
						}, {
							"code": "240402",
							"name": "建筑电气与智能化工程"
						}]
					},
					{
						"name": "2405 建设工程管理类",
						"majors": [{
							"code": "240501",
							"name": "工程造价"
						}, {
							"code": "240502",
							"name": "建设工程管理"
						}]
					},
					{
						"name": "2406 市政工程类",
						"majors": [
							{
								"code": "240601",
								"name": "市政工程"
							},
							{
								"code": "240602",
								"name": "城市设施智慧管理"
							},
							{
								"code": "240603",
								"name": "给排水工程"
							}
						]
					},
					{
						"name": "2407 房地产类",
						"majors": [{
							"code": "240701",
							"name": "房地产投资与策划"
						}, {
							"code": "240702",
							"name": "现代物业管理"
						}]
					}
				]
			},
			{
				"name": "25 水利大类",
				"classes": [
					{
						"name": "2501 水文水资源类",
						"majors": [{
							"code": "250101",
							"name": "水文与水资源工程技术"
						}]
					},
					{
						"name": "2502 水利工程与管理类",
						"majors": [
							{
								"code": "250201",
								"name": "智慧水利工程"
							},
							{
								"code": "250202",
								"name": "农业水利工程"
							},
							{
								"code": "250203",
								"name": "水利水电工程"
							},
							{
								"code": "250204",
								"name": "治河与港航工程"
							},
							{
								"code": "250205",
								"name": "智能水务工程"
							}
						]
					},
					{
						"name": "2503 水利水电设备类",
						"majors": [{
							"code": "250301",
							"name": "水利水电设备及自动化"
						}]
					},
					{
						"name": "2504 水土保持与水环境类",
						"majors": [
							{
								"code": "250401",
								"name": "生态水利工程"
							},
							{
								"code": "250402",
								"name": "水环境工程"
							},
							{
								"code": "250403",
								"name": "水土保持与荒漠化防治技术"
							}
						]
					}
				]
			},
			{
				"name": "26 装备制造大类",
				"classes": [
					{
						"name": "2601 机械设计制造类",
						"majors": [
							{
								"code": "260101",
								"name": "机械设计制造及自动化"
							},
							{
								"code": "260102",
								"name": "智能制造工程技术"
							},
							{
								"code": "260103",
								"name": "数控技术"
							},
							{
								"code": "260104",
								"name": "工业设计"
							},
							{
								"code": "260105",
								"name": "工业工程技术"
							},
							{
								"code": "260106",
								"name": "材料成型及控制工程"
							},
							{
								"code": "260107",
								"name": "增材制造工程技术"
							},
							{
								"code": "260108",
								"name": "智能光电制造工程"
							},
							{
								"code": "260109",
								"name": "智能无损检测技术"
							}
						]
					},
					{
						"name": "2602 机电设备类",
						"majors": [
							{
								"code": "260201",
								"name": "装备智能化技术"
							},
							{
								"code": "260202",
								"name": "制冷与空调工程"
							},
							{
								"code": "260203",
								"name": "电梯工程技术"
							},
							{
								"code": "260204",
								"name": "低空飞行器工程技术"
							}
						]
					},
					{
						"name": "2603 自动化类",
						"majors": [
							{
								"code": "260301",
								"name": "机械电子工程技术"
							},
							{
								"code": "260302",
								"name": "电气工程及自动化"
							},
							{
								"code": "260303",
								"name": "智能控制技术"
							},
							{
								"code": "260304",
								"name": "机器人技术"
							},
							{
								"code": "260305",
								"name": "自动化技术与应用"
							},
							{
								"code": "260306",
								"name": "现代测控工程技术"
							},
							{
								"code": "260307",
								"name": "工业互联网工程"
							},
							{
								"code": "260308",
								"name": "具身智能工程技术"
							},
							{
								"code": "260309",
								"name": "人形机器人工程技术"
							}
						]
					},
					{
						"name": "2604 轨道装备类",
						"majors": [{
							"code": "260401",
							"name": "轨道交通车辆工程技术"
						}, {
							"code": "260402",
							"name": "轨道交通智能控制装备技术"
						}]
					},
					{
						"name": "2605 船舶与海洋工程装备类",
						"majors": [
							{
								"code": "260501",
								"name": "船舶智能制造技术"
							},
							{
								"code": "260502",
								"name": "船舶动力工程技术"
							},
							{
								"code": "260503",
								"name": "船舶电气工程技术"
							},
							{
								"code": "260504",
								"name": "邮轮内装工程"
							}
						]
					},
					{
						"name": "2606 航空装备类",
						"majors": [
							{
								"code": "260601",
								"name": "航空智能制造技术"
							},
							{
								"code": "260602",
								"name": "飞行器维修工程技术"
							},
							{
								"code": "260603",
								"name": "航空动力装置维修技术"
							},
							{
								"code": "260604",
								"name": "无人机系统应用技术"
							},
							{
								"code": "260605",
								"name": "航空复合材料智造工程技术"
							},
							{
								"code": "260606",
								"name": "电动飞行器应用技术"
							},
							{
								"code": "260607",
								"name": "航空复合材料修理工程技术"
							}
						]
					},
					{
						"name": "2607 汽车制造类",
						"majors": [
							{
								"code": "260701",
								"name": "汽车工程技术"
							},
							{
								"code": "260702",
								"name": "新能源汽车工程技术"
							},
							{
								"code": "260703",
								"name": "智能网联汽车工程技术"
							},
							{
								"code": "260704",
								"name": "汽车芯片与软件工程技术"
							}
						]
					}
				]
			},
			{
				"name": "27 生物与化工大类",
				"classes": [{
					"name": "2701 生物技术类",
					"majors": [
						{
							"code": "270101",
							"name": "生物检验检测技术"
						},
						{
							"code": "270102",
							"name": "合成生物技术"
						},
						{
							"code": "270103",
							"name": "农业生物技术"
						}
					]
				}, {
					"name": "2702 化工技术类",
					"majors": [
						{
							"code": "270201",
							"name": "应用化工技术"
						},
						{
							"code": "270202",
							"name": "化工智能制造工程技术"
						},
						{
							"code": "270203",
							"name": "现代精细化工技术"
						},
						{
							"code": "270204",
							"name": "现代分析测试技术"
						},
						{
							"code": "270205",
							"name": "化工装备工程技术"
						}
					]
				}]
			},
			{
				"name": "28 轻工纺织大类",
				"classes": [
					{
						"name": "2801 轻化工类",
						"majors": [
							{
								"code": "280101",
								"name": "化妆品工程技术"
							},
							{
								"code": "280102",
								"name": "现代造纸工程技术"
							},
							{
								"code": "280103",
								"name": "珠宝首饰工程技术"
							}
						]
					},
					{
						"name": "2802 包装类",
						"majors": [{
							"code": "280201",
							"name": "包装工程技术"
						}, {
							"code": "280202",
							"name": "包装策划与设计"
						}]
					},
					{
						"name": "2803 印刷类",
						"majors": [{
							"code": "280301",
							"name": "数字印刷工程"
						}]
					},
					{
						"name": "2804 纺织服装类",
						"majors": [
							{
								"code": "280401",
								"name": "现代纺织工程技术"
							},
							{
								"code": "280402",
								"name": "服装工程技术"
							},
							{
								"code": "280403",
								"name": "数字化染整技术"
							},
							{
								"code": "280404",
								"name": "鞋类工程技术"
							}
						]
					}
				]
			},
			{
				"name": "29 食品药品与粮食大类",
				"classes": [
					{
						"name": "2901 食品类",
						"majors": [
							{
								"code": "290101",
								"name": "食品工程技术"
							},
							{
								"code": "290102",
								"name": "食品质量与安全"
							},
							{
								"code": "290103",
								"name": "食品营养与健康"
							},
							{
								"code": "290104",
								"name": "酿酒工程技术"
							}
						]
					},
					{
						"name": "2902 药品与医疗器械类",
						"majors": [
							{
								"code": "290201",
								"name": "制药工程技术"
							},
							{
								"code": "290202",
								"name": "药品质量管理"
							},
							{
								"code": "290203",
								"name": "医疗器械工程技术"
							},
							{
								"code": "290204",
								"name": "药事服务与管理"
							},
							{
								"code": "290205",
								"name": "药物分析"
							},
							{
								"code": "290206",
								"name": "药物制剂"
							},
							{
								"code": "290207",
								"name": "康复工程技术"
							},
							{
								"code": "290208",
								"name": "生物制药技术"
							}
						]
					},
					{
						"name": "2903 粮食类",
						"majors": [{
							"code": "290301",
							"name": "现代粮食工程技术"
						}]
					}
				]
			},
			{
				"name": "30 交通运输大类",
				"classes": [
					{
						"name": "3001 铁道运输类",
						"majors": [
							{
								"code": "300101",
								"name": "高速铁路工程"
							},
							{
								"code": "300102",
								"name": "高速铁路动车组技术"
							},
							{
								"code": "300103",
								"name": "高速铁路信号控制技术"
							},
							{
								"code": "300104",
								"name": "铁道机车智能运用技术"
							},
							{
								"code": "300105",
								"name": "高速铁路运营管理"
							},
							{
								"code": "300106",
								"name": "高速铁路通信技术"
							},
							{
								"code": "300107",
								"name": "高速铁路智能供电技术"
							}
						]
					},
					{
						"name": "3002 道路运输类",
						"majors": [
							{
								"code": "300201",
								"name": "道路与桥梁工程"
							},
							{
								"code": "300202",
								"name": "智能交通管理"
							},
							{
								"code": "300203",
								"name": "汽车服务工程技术"
							},
							{
								"code": "300204",
								"name": "道路工程智能检测"
							}
						]
					},
					{
						"name": "3003 水上运输类",
						"majors": [
							{
								"code": "300301",
								"name": "航海技术"
							},
							{
								"code": "300302",
								"name": "港口智能工程技术"
							},
							{
								"code": "300303",
								"name": "轮机工程技术"
							},
							{
								"code": "300304",
								"name": "国际邮轮运营管理"
							},
							{
								"code": "300305",
								"name": "水路运输与海事管理"
							}
						]
					},
					{
						"name": "3004 航空运输类",
						"majors": [
							{
								"code": "300401",
								"name": "民航运输服务与管理"
							},
							{
								"code": "300402",
								"name": "航空机电设备维修技术"
							},
							{
								"code": "300403",
								"name": "智慧机场运行与管理"
							},
							{
								"code": "300404",
								"name": "通用航空航务技术"
							},
							{
								"code": "300405",
								"name": "低空运输工程技术"
							}
						]
					},
					{
						"name": "3006 城市轨道交通类",
						"majors": [
							{
								"code": "300601",
								"name": "城市轨道交通信号与控制技术"
							},
							{
								"code": "300602",
								"name": "城市轨道交通设备与控制技术"
							},
							{
								"code": "300603",
								"name": "城市轨道交通智能运营"
							}
						]
					},
					{
						"name": "3007 邮政类",
						"majors": [{
							"code": "300701",
							"name": "邮政快递管理"
						}]
					}
				]
			},
			{
				"name": "31 电子与信息大类",
				"classes": [
					{
						"name": "3101 电子信息类",
						"majors": [
							{
								"code": "310101",
								"name": "电子信息工程技术"
							},
							{
								"code": "310102",
								"name": "物联网工程技术"
							},
							{
								"code": "310103",
								"name": "柔性电子技术"
							},
							{
								"code": "310104",
								"name": "光电信息工程技术"
							},
							{
								"code": "310105",
								"name": "智能体工程技术"
							}
						]
					},
					{
						"name": "3102 计算机类",
						"majors": [
							{
								"code": "310201",
								"name": "计算机应用工程"
							},
							{
								"code": "310202",
								"name": "网络工程技术"
							},
							{
								"code": "310203",
								"name": "软件工程技术"
							},
							{
								"code": "310204",
								"name": "数字媒体技术"
							},
							{
								"code": "310205",
								"name": "大数据工程技术"
							},
							{
								"code": "310206",
								"name": "云计算技术"
							},
							{
								"code": "310207",
								"name": "信息安全与管理"
							},
							{
								"code": "310208",
								"name": "虚拟现实技术"
							},
							{
								"code": "310209",
								"name": "人工智能工程技术"
							},
							{
								"code": "310210",
								"name": "嵌入式技术"
							},
							{
								"code": "310211",
								"name": "工业互联网技术"
							},
							{
								"code": "310212",
								"name": "区块链技术"
							},
							{
								"code": "310213",
								"name": "数据安全技术与管理"
							},
							{
								"code": "310214",
								"name": "密码工程技术"
							},
							{
								"code": "310215",
								"name": "工业智能工程技术"
							},
							{
								"code": "310216",
								"name": "开源技术开发与应用"
							},
							{
								"code": "310217",
								"name": "具身智能计算技术"
							},
							{
								"code": "310218",
								"name": "工业软件工程技术"
							},
							{
								"code": "310219",
								"name": "数字孪生工程技术"
							}
						]
					},
					{
						"name": "3103 通信类",
						"majors": [
							{
								"code": "310301",
								"name": "现代通信工程"
							},
							{
								"code": "310302",
								"name": "通信软件工程"
							},
							{
								"code": "310303",
								"name": "卫星通信工程"
							},
							{
								"code": "310304",
								"name": "车联网通信工程"
							},
							{
								"code": "310305",
								"name": "低空智联网工程"
							},
							{
								"code": "310306",
								"name": "数据中心工程技术"
							},
							{
								"code": "310307",
								"name": "算网融合工程技术"
							}
						]
					},
					{
						"name": "3104 集成电路类",
						"majors": [{
							"code": "310401",
							"name": "集成电路工程技术"
						}, {
							"code": "310402",
							"name": "半导体装备工程技术"
						}]
					}
				]
			},
			{
				"name": "32 医药卫生大类",
				"classes": [
					{
						"name": "3202 护理类",
						"majors": [{
							"code": "320201",
							"name": "护理"
						}]
					},
					{
						"name": "3203 药学类",
						"majors": [{
							"code": "320301",
							"name": "药学"
						}]
					},
					{
						"name": "3204 中医药类",
						"majors": [
							{
								"code": "320401",
								"name": "中药制药"
							},
							{
								"code": "320402",
								"name": "中药学"
							},
							{
								"code": "320403",
								"name": "中药材生产与加工"
							}
						]
					},
					{
						"name": "3205 医学技术类",
						"majors": [
							{
								"code": "320501",
								"name": "医学检验技术"
							},
							{
								"code": "320502",
								"name": "医学影像技术"
							},
							{
								"code": "320503",
								"name": "医学生物技术"
							},
							{
								"code": "320504",
								"name": "口腔医学技术"
							},
							{
								"code": "320505",
								"name": "放射治疗技术"
							},
							{
								"code": "320506",
								"name": "呼吸治疗技术"
							}
						]
					},
					{
						"name": "3206 康复治疗类",
						"majors": [
							{
								"code": "320601",
								"name": "康复治疗"
							},
							{
								"code": "320602",
								"name": "康复辅助器具技术"
							},
							{
								"code": "320603",
								"name": "言语听觉治疗技术"
							},
							{
								"code": "320604",
								"name": "儿童康复治疗"
							}
						]
					},
					{
						"name": "3207 公共卫生与卫生管理类",
						"majors": [
							{
								"code": "320701",
								"name": "公共卫生管理"
							},
							{
								"code": "320702",
								"name": "职业卫生工程技术"
							},
							{
								"code": "320703",
								"name": "职业病危害检测评价技术"
							}
						]
					},
					{
						"name": "3208 健康管理与促进类",
						"majors": [
							{
								"code": "320801",
								"name": "健康管理"
							},
							{
								"code": "320802",
								"name": "婴幼儿发展与健康管理"
							},
							{
								"code": "320803",
								"name": "医养照护与管理"
							}
						]
					},
					{
						"name": "3209 眼视光类",
						"majors": [{
							"code": "320901",
							"name": "眼视光技术"
						}, {
							"code": "320902",
							"name": "眼视光仪器工程技术"
						}]
					}
				]
			},
			{
				"name": "33 财经商贸大类",
				"classes": [
					{
						"name": "3301 财政税务类",
						"majors": [
							{
								"code": "330101",
								"name": "财税大数据应用"
							},
							{
								"code": "330102",
								"name": "政府采购管理"
							},
							{
								"code": "330103",
								"name": "资产评估与管理"
							}
						]
					},
					{
						"name": "3302 金融类",
						"majors": [
							{
								"code": "330201",
								"name": "金融管理"
							},
							{
								"code": "330202",
								"name": "金融科技应用"
							},
							{
								"code": "330203",
								"name": "保险"
							},
							{
								"code": "330204",
								"name": "信用管理"
							},
							{
								"code": "330205",
								"name": "财富管理"
							}
						]
					},
					{
						"name": "3303 财务会计类",
						"majors": [
							{
								"code": "330301",
								"name": "大数据与财务管理"
							},
							{
								"code": "330302",
								"name": "大数据与会计"
							},
							{
								"code": "330303",
								"name": "大数据与审计"
							},
							{
								"code": "330304",
								"name": "业财融合管理"
							}
						]
					},
					{
						"name": "3304 统计类",
						"majors": [{
							"code": "330401",
							"name": "统计与大数据分析"
						}]
					},
					{
						"name": "3305 经济贸易类",
						"majors": [{
							"code": "330501",
							"name": "国际经济与贸易"
						}, {
							"code": "330502",
							"name": "国际商务"
						}]
					},
					{
						"name": "3306 工商管理类",
						"majors": [
							{
								"code": "330601",
								"name": "企业数字化管理"
							},
							{
								"code": "330602",
								"name": "市场营销"
							},
							{
								"code": "330603",
								"name": "品牌策划与运营"
							},
							{
								"code": "330604",
								"name": "商业人工智能应用"
							},
							{
								"code": "330605",
								"name": "技术经纪服务"
							}
						]
					},
					{
						"name": "3307 电子商务类",
						"majors": [
							{
								"code": "330701",
								"name": "电子商务"
							},
							{
								"code": "330702",
								"name": "跨境电子商务"
							},
							{
								"code": "330703",
								"name": "全媒体电商运营"
							},
							{
								"code": "330704",
								"name": "商务数据分析与管理"
							},
							{
								"code": "330705",
								"name": "智慧零售运营管理"
							}
						]
					},
					{
						"name": "3308 物流类",
						"majors": [
							{
								"code": "330801",
								"name": "物流工程技术"
							},
							{
								"code": "330802",
								"name": "现代物流管理"
							},
							{
								"code": "330803",
								"name": "供应链管理"
							}
						]
					}
				]
			},
			{
				"name": "34 旅游大类",
				"classes": [{
					"name": "3401 旅游类",
					"majors": [
						{
							"code": "340101",
							"name": "旅游管理"
						},
						{
							"code": "340102",
							"name": "酒店管理"
						},
						{
							"code": "340103",
							"name": "旅游规划与设计"
						},
						{
							"code": "340104",
							"name": "研学旅行策划与管理"
						},
						{
							"code": "340105",
							"name": "会展策划与管理"
						},
						{
							"code": "340106",
							"name": "数字文旅技术与应用"
						}
					]
				}, {
					"name": "3402 餐饮类",
					"majors": [{
						"code": "340201",
						"name": "烹饪与餐饮管理"
					}]
				}]
			},
			{
				"name": "35 文化艺术大类",
				"classes": [
					{
						"name": "3501 艺术设计类",
						"majors": [
							{
								"code": "350101",
								"name": "工艺美术"
							},
							{
								"code": "350102",
								"name": "视觉传达设计"
							},
							{
								"code": "350103",
								"name": "数字媒体艺术"
							},
							{
								"code": "350104",
								"name": "产品设计"
							},
							{
								"code": "350105",
								"name": "服装与服饰设计"
							},
							{
								"code": "350106",
								"name": "环境艺术设计"
							},
							{
								"code": "350107",
								"name": "美术"
							},
							{
								"code": "350108",
								"name": "公共艺术设计"
							},
							{
								"code": "350109",
								"name": "游戏创意设计"
							},
							{
								"code": "350110",
								"name": "展示艺术设计"
							},
							{
								"code": "350111",
								"name": "数字影像设计"
							},
							{
								"code": "350112",
								"name": "时尚品设计"
							},
							{
								"code": "350113",
								"name": "陶瓷艺术设计"
							},
							{
								"code": "350114",
								"name": "刺绣设计与工艺"
							},
							{
								"code": "350115",
								"name": "智能人居设计"
							}
						]
					},
					{
						"name": "3502 表演艺术类",
						"majors": [
							{
								"code": "350201",
								"name": "音乐表演"
							},
							{
								"code": "350202",
								"name": "舞蹈表演与编导"
							},
							{
								"code": "350203",
								"name": "戏曲表演"
							},
							{
								"code": "350204",
								"name": "舞台艺术设计"
							},
							{
								"code": "350205",
								"name": "戏剧影视表演"
							}
						]
					},
					{
						"name": "3504 文化服务类",
						"majors": [
							{
								"code": "350401",
								"name": "文物修复与保护"
							},
							{
								"code": "350402",
								"name": "公共文化管理"
							},
							{
								"code": "350403",
								"name": "文化创意产业管理"
							}
						]
					}
				]
			},
			{
				"name": "36 新闻传播大类",
				"classes": [{
					"name": "3601 新闻出版类",
					"majors": [{
						"code": "360101",
						"name": "网络与新媒体"
					}]
				}, {
					"name": "3602 广播影视类",
					"majors": [
						{
							"code": "360201",
							"name": "播音与主持"
						},
						{
							"code": "360202",
							"name": "影视摄影与制作"
						},
						{
							"code": "360203",
							"name": "数字广播电视技术"
						},
						{
							"code": "360204",
							"name": "影视编导"
						},
						{
							"code": "360205",
							"name": "全媒体新闻采编与制作"
						},
						{
							"code": "360206",
							"name": "数字动画"
						}
					]
				}]
			},
			{
				"name": "37 教育与体育大类",
				"classes": [
					{
						"name": "3701 教育类",
						"majors": [{
							"code": "370101",
							"name": "学前教育"
						}]
					},
					{
						"name": "3702 语言类",
						"majors": [
							{
								"code": "370201",
								"name": "应用英语"
							},
							{
								"code": "370202",
								"name": "应用日语"
							},
							{
								"code": "370203",
								"name": "应用韩语"
							},
							{
								"code": "370204",
								"name": "应用俄语"
							},
							{
								"code": "370205",
								"name": "应用泰语"
							},
							{
								"code": "370206",
								"name": "应用外语"
							},
							{
								"code": "370207",
								"name": "应用西班牙语"
							},
							{
								"code": "370208",
								"name": "中文国际教育"
							},
							{
								"code": "370209",
								"name": "应用法语"
							}
						]
					},
					{
						"name": "3703 体育类",
						"majors": [
							{
								"code": "370301",
								"name": "社会体育指导与管理"
							},
							{
								"code": "370302",
								"name": "休闲体育"
							},
							{
								"code": "370303",
								"name": "体能训练"
							},
							{
								"code": "370304",
								"name": "电子竞技技术与管理"
							}
						]
					}
				]
			},
			{
				"name": "38 公安与司法大类",
				"classes": [
					{
						"name": "3802 公安技术类",
						"majors": [{
							"code": "380201",
							"name": "刑事科学技术"
						}, {
							"code": "380202",
							"name": "网络安全与执法"
						}]
					},
					{
						"name": "3803 侦查类",
						"majors": [{
							"code": "380301",
							"name": "刑事侦查"
						}]
					},
					{
						"name": "3804 法律实务类",
						"majors": [{
							"code": "380401",
							"name": "法律"
						}, {
							"code": "380402",
							"name": "数字法务"
						}]
					},
					{
						"name": "3805 法律执行类",
						"majors": [
							{
								"code": "380501",
								"name": "刑事矫正与管理"
							},
							{
								"code": "380502",
								"name": "司法警务管理"
							},
							{
								"code": "380503",
								"name": "综合行政执法"
							}
						]
					},
					{
						"name": "3806 司法技术类",
						"majors": [{
							"code": "380601",
							"name": "智慧司法技术与应用"
						}]
					},
					{
						"name": "3807 安全防范类",
						"majors": [{
							"code": "380701",
							"name": "数字安防技术"
						}, {
							"code": "380702",
							"name": "国际安保服务与管理"
						}]
					}
				]
			},
			{
				"name": "39 公共管理与服务大类",
				"classes": [
					{
						"name": "3901 公共事业类",
						"majors": [
							{
								"code": "390101",
								"name": "社会工作"
							},
							{
								"code": "390102",
								"name": "党务工作"
							},
							{
								"code": "390103",
								"name": "智慧社区管理"
							},
							{
								"code": "390104",
								"name": "慈善管理"
							}
						]
					},
					{
						"name": "3902 公共管理类",
						"majors": [
							{
								"code": "390201",
								"name": "民政管理"
							},
							{
								"code": "390202",
								"name": "人力资源管理"
							},
							{
								"code": "390203",
								"name": "行政管理"
							},
							{
								"code": "390204",
								"name": "外事实务"
							},
							{
								"code": "390205",
								"name": "婚姻服务与管理"
							},
							{
								"code": "390206",
								"name": "标准化技术"
							}
						]
					},
					{
						"name": "3903 公共服务类",
						"majors": [
							{
								"code": "390301",
								"name": "现代家政管理"
							},
							{
								"code": "390302",
								"name": "智慧健康养老管理"
							},
							{
								"code": "390303",
								"name": "现代殡葬管理"
							},
							{
								"code": "390304",
								"name": "安宁照护服务与管理"
							}
						]
					},
					{
						"name": "3904 文秘类",
						"majors": [{
							"code": "390401",
							"name": "现代文秘"
						}]
					}
				]
			}
		]
	}
] };
//#endregion
//#region src/data/school-tree.json
var school_tree_default = {
	campuses: ["本校区"],
	colleges: [
		{
			"name": "交通工程学院",
			"majors": [
				{
					"name": "汽车造型与改装技术",
					"classes": [
						"汽车改装高23班",
						"汽车改装高24班",
						"汽车改装高25班"
					]
				},
				{
					"name": "汽车制造与试验技术",
					"classes": [
						"汽车制造高23-1班",
						"汽车制造高23-2班",
						"汽车制造高24-2班",
						"汽车制造高25班"
					]
				},
				{
					"name": "汽车制造与试验技术(五)",
					"classes": [
						"汽车制造高24-1班（五）",
						"汽车制造五24班",
						"汽运23班"
					]
				},
				{
					"name": "汽车智能技术",
					"classes": ["汽智高23班", "汽智高25班"]
				},
				{
					"name": "新能源汽车技术",
					"classes": [
						"新能源高23班",
						"新能源高24班",
						"新能源高25班"
					]
				},
				{
					"name": "新能源汽车技术(五年)",
					"classes": [
						"新能源五23-1班",
						"新能源五23-2班",
						"新能源五24-1班",
						"新能源五24-2班",
						"新能源五25-1班",
						"新能源五25-2班"
					]
				},
				{
					"name": "新能源汽车检测与维修技术",
					"classes": [
						"新能源汽检高24-1班",
						"新能源汽检高24-2班",
						"新能源汽检高25-1班",
						"新能源汽检高25-2班",
						"新能源汽检高26班"
					]
				},
				{
					"name": "智能网联汽车技术",
					"classes": ["智能网联汽车高25班", "智能网联汽车高26班"]
				}
			]
		},
		{
			"name": "能源与化工学院",
			"majors": [
				{
					"name": "材料工程技术",
					"classes": [
						"材料高24班",
						"材料高25班",
						"材料高26-1班",
						"材料高26-2班"
					]
				},
				{
					"name": "分析检验技术",
					"classes": ["检验高25班", "检验高26班"]
				},
				{
					"name": "酒店管理与数字化运营",
					"classes": [
						"酒店高23班",
						"酒店高24-1班",
						"酒店高24-2班",
						"酒店高25班"
					]
				},
				{
					"name": "绿色食品生产技术",
					"classes": [
						"食品高23班",
						"食品高24班",
						"食品高25班"
					]
				},
				{
					"name": "绿色食品生产技术(五)",
					"classes": ["食品五25班"]
				},
				{
					"name": "烹饪工艺与营养",
					"classes": [
						"烹饪高23班",
						"烹饪高24班",
						"烹饪高25班"
					]
				},
				{
					"name": "烹饪工艺与营养(五)",
					"classes": [
						"烹饪五22班",
						"烹饪五23班",
						"烹饪五24班",
						"烹饪五25班"
					]
				},
				{
					"name": "应用化工技术",
					"classes": [
						"应化高23班",
						"应化高24-1班",
						"应化高24-2班",
						"应化高25-1班",
						"应化高25-2班",
						"应化高25-3班",
						"应化高26-1班",
						"应化高26-2班",
						"应化高26-3班"
					]
				}
			]
		},
		{
			"name": "人工智能学院、经济管理学院",
			"majors": [
				{
					"name": "大数据技术",
					"classes": [
						"大数据高23-1班",
						"大数据高23-2班",
						"大数据高23-3班",
						"大数据高24-1班",
						"大数据高24-2班",
						"大数据高24-3班",
						"大数据高25-1班",
						"大数据高25-2班",
						"大数据高26-1班",
						"大数据高26-2班"
					]
				},
				{
					"name": "大数据技术(黄冈教育)",
					"classes": ["大数据高25（黄冈教育）班"]
				},
				{
					"name": "电子商务",
					"classes": [
						"电商高23班",
						"电商高24班",
						"电商高25-1班",
						"电商高25-2班",
						"电商高26-1班",
						"电商高26-2班"
					]
				},
				{
					"name": "计算机网络技术",
					"classes": [
						"网络23班",
						"网络高23-1班",
						"网络高23-2班",
						"网络高23-3班",
						"网络高24-1班",
						"网络高24-2班",
						"网络高24-3班",
						"网络高25-1班",
						"网络高25-2班",
						"网络高25-3班",
						"网络高26-1班",
						"网络高26-2班"
					]
				},
				{
					"name": "计算机网络技术(黄冈教育)",
					"classes": ["网络高25-1（黄冈教育）班", "网络高25-2（黄冈教育）班"]
				},
				{
					"name": "计算机网络技术(五)",
					"classes": [
						"网络五22-1班",
						"网络五22-2班",
						"网络五23-1班",
						"网络五23-2班",
						"网络五24-1班",
						"网络五24-2班"
					]
				},
				{
					"name": "人工智能技术应用",
					"classes": ["智能高26班"]
				},
				{
					"name": "物联网应用技术",
					"classes": [
						"物联网高23-1班",
						"物联网高23-2班",
						"物联网高23中兴班",
						"物联网高24-1班",
						"物联网高24-2班",
						"物联网高25-1班",
						"物联网高25-2班",
						"物联网高26班"
					]
				},
				{
					"name": "现代物流管理",
					"classes": [
						"物流高23班",
						"物流高24班",
						"物流高25班"
					]
				},
				{
					"name": "现代移动通信技术",
					"classes": [
						"移动高23班",
						"移动高23中兴班",
						"移动高24班",
						"移动高25班",
						"移动高26班"
					]
				}
			]
		},
		{
			"name": "食药康养学院",
			"majors": [
				{
					"name": "护理",
					"classes": [
						"护理高24-1班",
						"护理高24-2班",
						"护理高25-1班",
						"护理高25-2班",
						"护理高25-3班",
						"护理高26-1班",
						"护理高26-2班"
					]
				},
				{
					"name": "老年保健与管理",
					"classes": ["康养高25班", "康养高26班"]
				},
				{
					"name": "学前教育",
					"classes": [
						"学前高24-1班",
						"学前高24-2班",
						"学前高24-3班",
						"学前高25-1班",
						"学前高25-2班",
						"学前高26班"
					]
				},
				{
					"name": "婴幼儿托育服务与管理",
					"classes": ["幼儿高25班", "幼儿高26班"]
				},
				{
					"name": "婴幼儿托育服务与管理(五)",
					"classes": [
						"幼儿五22-1班",
						"幼儿五22-2班",
						"幼儿五23班",
						"幼儿五24班"
					]
				}
			]
		},
		{
			"name": "通识学院",
			"majors": [{
				"name": "足球运动与管理",
				"classes": ["足球高26班"]
			}]
		},
		{
			"name": "水利学院（建筑工程学院）",
			"majors": [
				{
					"name": "测绘工程技术",
					"classes": [
						"测绘高23班",
						"测绘高24班",
						"测绘高25班",
						"测绘高26班"
					]
				},
				{
					"name": "工程造价",
					"classes": ["造价高25班"]
				},
				{
					"name": "建设工程管理",
					"classes": [
						"建管高23-1班",
						"建管高23-2班",
						"建管高24-1班",
						"建管高24-2班",
						"建管高25-1班",
						"建管高25-2班",
						"建管高26班"
					]
				},
				{
					"name": "建设工程管理(五)",
					"classes": [
						"建管五21-1班",
						"建管五21-2班",
						"建管五22-1班",
						"建管五22-2班",
						"建管五23-1班",
						"建管五23-2班",
						"建管五24-1班",
						"建管五24-2班",
						"建管五25班"
					]
				},
				{
					"name": "建筑室内设计",
					"classes": [
						"室内高23-1班",
						"室内高23-2班",
						"室内高24-1班",
						"室内高24-2班",
						"室内高25-1班",
						"室内高25-2班"
					]
				},
				{
					"name": "建筑室内设计(五)",
					"classes": [
						"室内五21-1班",
						"室内五21-2班",
						"室内五22班",
						"室内五23班",
						"室内五24班"
					]
				},
				{
					"name": "水利水电建筑工程",
					"classes": [
						"水利高24班",
						"水利高25班",
						"水利高26班"
					]
				},
				{
					"name": "水利水电建筑工程(五)",
					"classes": ["水利高26班（联合）"]
				}
			]
		},
		{
			"name": "装备制造学院",
			"majors": [
				{
					"name": "电气自动化技术",
					"classes": [
						"电气高23班",
						"电气高24班",
						"电气高25-1班",
						"电气高25-2班"
					]
				},
				{
					"name": "电气自动化技术(五)",
					"classes": [
						"电气五21-1班",
						"电气五21-2班",
						"电气五22-1班",
						"电气五22-2班",
						"电气五23-1班",
						"电气五23-2班",
						"电气五24班",
						"电气五25班"
					]
				},
				{
					"name": "飞机机载设备装配调试技术",
					"classes": ["机载高26班"]
				},
				{
					"name": "工业机器人技术",
					"classes": [
						"机器人高23班",
						"机器人高24班",
						"机器人高25班",
						"机器人高26班"
					]
				},
				{
					"name": "光伏工程技术",
					"classes": [
						"光伏高23班",
						"光伏高24班",
						"光伏高25班",
						"光伏高26班"
					]
				},
				{
					"name": "机电一体化(五)",
					"classes": [
						"机电高25-3班",
						"机电五21-1班",
						"机电五21-2班",
						"机电五21-3班",
						"机电五22-1班",
						"机电五22-2班",
						"机电五22-3班",
						"机电五23-1班",
						"机电五23-2班",
						"机电五23-3班",
						"机电五23-4班",
						"机电五24-1班",
						"机电五24-2班",
						"机电五25班"
					]
				},
				{
					"name": "机电一体化技术",
					"classes": [
						"机电高23-1班",
						"机电高23-2班",
						"机电高24班",
						"机电高25-1班",
						"机电高25-2班",
						"机电高26班"
					]
				},
				{
					"name": "机械制造及自动化",
					"classes": [
						"机械高23班",
						"机械高24班",
						"机械高25班"
					]
				},
				{
					"name": "无人机应用技术",
					"classes": ["无人机高26班"]
				},
				{
					"name": "智能机电技术",
					"classes": ["智机高23班", "智机高24班"]
				},
				{
					"name": "智能控制技术",
					"classes": ["智控高23班", "智控高24班"]
				}
			]
		}
	]
};
//#endregion
//#region src/local-dict-store.ts
/**
* 字典仓库：**JSON 文件是唯一真相**，数据库不再存字典。
*
* ## 为什么从数据库改成文件
*
* 需求：字典要跟插件走（重装插件、换电脑都能带过去）。
* 数据库在 `C:\shzgczyjsxy_tool\`，换机器就丢了；文件在插件目录里，
* 拷走插件就带走了字典。
*
* 学生数据仍在数据库（会不断增长、还带照片，不适合塞进插件包）。
*
* ## 数据从哪来
*
* 首次启动（没有 dict.json）时用**内置数据**生成：
*   - 专业代码四层（`src/data/major-codes.json`）
*   - 宿舍楼/宿舍号（`src/data/dorm.json`）
*   - 民族/入学年级（`SEED_DICTS`）
*
* 学院/专业/班级/校区**一开始是空的** —— 那要靠「从教务采集」。
*
* ## 老库迁移
*
* 之前字典存在 `node`/`dict` 表里。首次启动时如果文件不存在、
* 而数据库里有字典，就把数据库那份搬过来（不丢用户已经采集的数据）。
*/
function newNode(kind, name, parentId, externalId, sortOrder, source) {
	return {
		id: randomUUID(),
		kind,
		name,
		parentId,
		externalId,
		sortOrder,
		source
	};
}
/**
* 用内置数据生成初始字典。
*
* ## 内置了什么
*
* | 数据 | 来源 | 为什么内置 |
* |---|---|---|
* | 校区/学院/专业/班级 | `school-tree.json` | 别人装插件后**直接就有**，不用自己采集 |
* | 专业代码四层 | `major-codes.json` | 国标目录，全体一样 |
* | 宿舍楼/宿舍号 | `dorm.json` | 学校实际宿舍，全体一样 |
* | 民族/入学年级 | `SEED_DICTS` | 固定清单 |
*
* ## 为什么学院/专业/班级也内置
*
* 原来这几项要靠「从教务采集」才有，别人装了插件一片空白。
* 同一学校的基础数据是相同的，做成「出厂快照」更合理 ——
* 之后教务有变化，用户再点采集更新。
*/
function buildSeed() {
	const nodes = [];
	const tree = school_tree_default;
	for (const [ci, campusName] of tree.campuses.entries()) nodes.push(newNode("campus", campusName, "", campusName, ci, "manual"));
	for (const [gi, college] of tree.colleges.entries()) {
		const collegeId = randomUUID();
		nodes.push({
			id: collegeId,
			kind: "college",
			name: college.name,
			parentId: "",
			externalId: college.name,
			sortOrder: gi,
			source: "jw"
		});
		for (const [mi, major] of college.majors.entries()) {
			const majorId = randomUUID();
			const majorKey = `${college.name}/${major.name}`;
			nodes.push({
				id: majorId,
				kind: "major",
				name: major.name,
				parentId: collegeId,
				externalId: majorKey,
				sortOrder: mi,
				source: "jw"
			});
			for (const [ki, className] of major.classes.entries()) nodes.push({
				id: randomUUID(),
				kind: "class",
				name: className,
				parentId: majorId,
				externalId: `${majorKey}/${className}`,
				sortOrder: ki,
				source: "jw"
			});
		}
	}
	const catalog = major_codes_default;
	for (const [si, section] of catalog.sections.entries()) {
		const sectionId = newNode("majorSection", section.name, "", section.name, si, "catalog").id;
		nodes.push({
			id: sectionId,
			kind: "majorSection",
			name: section.name,
			parentId: "",
			externalId: section.name,
			sortOrder: si,
			source: "catalog"
		});
		for (const [ci, category] of section.categories.entries()) {
			const categoryId = newNode("majorCategory", category.name, sectionId, `${section.name}/${category.name}`, ci, "catalog").id;
			nodes.push({
				id: categoryId,
				kind: "majorCategory",
				name: category.name,
				parentId: sectionId,
				externalId: `${section.name}/${category.name}`,
				sortOrder: ci,
				source: "catalog"
			});
			for (const [ki, subClass] of category.classes.entries()) {
				const classId = newNode("majorClass", subClass.name, categoryId, `${category.name}/${subClass.name}`, ki, "catalog").id;
				nodes.push({
					id: classId,
					kind: "majorClass",
					name: subClass.name,
					parentId: categoryId,
					externalId: `${category.name}/${subClass.name}`,
					sortOrder: ki,
					source: "catalog"
				});
				for (const [mi, major] of subClass.majors.entries()) nodes.push({
					id: randomUUID(),
					kind: "majorCode",
					name: `${major.code} ${major.name}`,
					parentId: classId,
					externalId: major.code,
					sortOrder: mi,
					source: "catalog"
				});
			}
		}
	}
	for (const [bi, building] of buildings.entries()) {
		const buildingId = randomUUID();
		nodes.push({
			id: buildingId,
			kind: "dormBuilding",
			name: building.name,
			parentId: "",
			externalId: building.name,
			sortOrder: bi,
			source: "excel"
		});
		for (const [ri, room] of sortRooms(building.rooms).entries()) nodes.push({
			id: randomUUID(),
			kind: "dormRoom",
			name: room,
			parentId: buildingId,
			externalId: `${building.name}/${room}`,
			sortOrder: ri,
			source: "excel"
		});
	}
	const dicts = {};
	for (const [category, values] of Object.entries(SEED_DICTS)) {
		if (values.length === 0) continue;
		dicts[category] = [...values];
	}
	const now = (/* @__PURE__ */ new Date()).toISOString();
	return {
		version: 1,
		updatedAt: now,
		seededAt: now,
		nodes,
		dicts
	};
}
/**
* 房间号排序（与 local-nodes.ts 的规则一致）。
*
* 编号+说明的（`102室（已改浴室）`）提取编号排在原位；
* 没有编号的（`1楼设备间`）放该楼最后。
*/
function sortRooms(rooms) {
	const key = (name) => {
		const matched = /^(\d+)(?:室)?\s*[（(]/.exec(name);
		let numberText;
		if (matched !== null) numberText = matched[1];
		if (numberText === void 0) {
			const plain = /^(\d+)(?:室)?$/.exec(name);
			if (plain !== null) numberText = plain[1];
		}
		if (numberText !== void 0 && numberText !== "") return [
			0,
			Number.parseInt(numberText, 10),
			0,
			name
		];
		const floor = /^(\d+)楼/.exec(name);
		return [
			1,
			0,
			floor === null ? 0 : Number.parseInt(floor[1], 10),
			name
		];
	};
	return [...rooms].sort((a, b) => {
		const ka = key(a);
		const kb = key(b);
		if (ka[0] !== kb[0]) return ka[0] - kb[0];
		if (ka[1] !== kb[1]) return ka[1] - kb[1];
		if (ka[2] !== kb[2]) return ka[2] - kb[2];
		return ka[3].localeCompare(kb[3], "zh-CN");
	});
}
/**
* 从旧数据库搬迁字典（一次性）。
*
* 之前字典在 `node`/`dict` 表里。如果文件还没有、库里却有数据，
* 说明是老版本升级上来的 —— 把库里那份搬过来，
* 用户已经采集的学院/专业/班级不会白采。
*/
function migrateFromDb(db) {
	if (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='node'").get().n === 0) return void 0;
	const row = db.prepare("SELECT COUNT(*) AS n FROM node").get();
	if (row === void 0 || row.n === 0) return void 0;
	const rows = db.prepare("SELECT id, kind, name, parentId, externalId, sortOrder, source FROM node ORDER BY kind, sortOrder").all();
	if (rows.length === 0) return void 0;
	const dicts = {};
	const dictRows = db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name='dict'").get().n === 0 ? [] : db.prepare("SELECT category, value FROM dict ORDER BY category, sortOrder").all();
	for (const item of dictRows) (dicts[item.category] ??= []).push(item.value);
	for (const [category, values] of Object.entries(SEED_DICTS)) if ((dicts[category] ?? []).length === 0 && values.length > 0) dicts[category] = [...values];
	return {
		version: 1,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
		nodes: rows,
		dicts
	};
}
/**
* 加载字典。优先级：
*   1. 已有的 dict.json（跟插件走的那份）
*   2. 从旧数据库迁移（老版本升级）
*   3. 用内置数据生成
*
* 2 和 3 都会立刻落盘，下次直接读文件。
*/
function loadDictStore(db) {
	const location = dictFilePath();
	const existing = readDictFile(location.file);
	if (existing !== void 0) return {
		location,
		data: existing,
		origin: "file"
	};
	const migrated = migrateFromDb(db);
	if (migrated !== void 0) {
		writeDictFile(location.file, migrated);
		return {
			location,
			data: migrated,
			origin: "migrated"
		};
	}
	const seeded = buildSeed();
	writeDictFile(location.file, seeded);
	return {
		location,
		data: seeded,
		origin: "seeded"
	};
}
//#endregion
//#region src/local-store.ts
/**
* 「本地自建数据」的读写操作。
*
* 建立在 `local-db.ts` 之上：所有字段都在 `student` 表里（TEXT），
* 可维护字典在 `dict` 表里。这里只做数据操作，不碰 HTTP。
*
* ## 校验放在这一层
*
* 需求给了不少校验规则（学号仅字母数字、身份证 18/15 位、手机号…）。
* 放在数据层而不是界面层，是因为**导入 Excel 也要走同一套规则** ——
* 界面拦住了但导进来的脏数据照样入库，那校验就形同虚设。
*/
/** 单字段最大长度，避免异常输入把库撑爆。 */
const MAX_FIELD_LENGTH = 2e3;
/**
* 校验一个字段（不判必填，只看「填了的话格式对不对」）。
*
* 规则优先级：
*   1. schema 里显式写的 `pattern`（需求逐条给定）
*   2. schema 里显式写的 `extraCheck`（正则表达不了的，如「必须含某个词」）
*   3. 按 `kind` 的默认规则（没写 pattern 的字段用）
*
* 空值一律放行 —— 是否允许为空由 `required` 决定，由 requiredError 负责。
*/
function validateField(key, raw) {
	const value = raw.trim();
	if (value === "") return { ok: true };
	const field = STUDENT_FIELD_BY_KEY.get(key);
	if (field === void 0) return { ok: true };
	if (value.length > MAX_FIELD_LENGTH) return {
		ok: false,
		error: `${field.label}过长（上限 ${MAX_FIELD_LENGTH} 字）`
	};
	if (field.pattern !== void 0) {
		if (!field.pattern.test(value)) return {
			ok: false,
			error: field.patternHint ?? `${field.label}格式不正确`
		};
		const extra = field.extraCheck?.(value);
		return extra === void 0 ? { ok: true } : {
			ok: false,
			error: extra
		};
	}
	if (field.extraCheck !== void 0) {
		const extra = field.extraCheck(value);
		if (extra !== void 0) return {
			ok: false,
			error: extra
		};
		return { ok: true };
	}
	switch (field.kind) {
		case "idCard":
			if (!/^\d{17}[\dXx]$/.test(value)) return {
				ok: false,
				error: "身份证号应为 18 位（末位可为 X）"
			};
			return { ok: true };
		case "date":
			if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return {
				ok: false,
				error: `${field.label}格式应为 yyyy-MM-dd`
			};
			return { ok: true };
		case "yearMonth":
			if (!/^\d{4}年\d{1,2}月$/.test(value) && !/^\d{4}-\d{1,2}$/.test(value)) return {
				ok: false,
				error: `${field.label}格式应为 yyyy年MM月`
			};
			return { ok: true };
		case "decimal":
			if (!/^\d+(\.\d+)?$/.test(value)) return {
				ok: false,
				error: `${field.label}应为整数或浮点数`
			};
			return { ok: true };
		case "digits":
			if (!/^\d+$/.test(value)) return {
				ok: false,
				error: `${field.label}只能是数字`
			};
			return { ok: true };
		case "phone":
			if (!/^1[3-9]\d{9}$/.test(value) && !/^0\d{2,3}-?\d{7,8}$/.test(value)) return {
				ok: false,
				error: `${field.label}应为 11 位手机号或座机号`
			};
			return { ok: true };
		case "select": {
			const options = field.options ?? [];
			if (options.length > 0 && !options.includes(value)) return {
				ok: false,
				error: `${field.label}只能是：${options.join("、")}`
			};
			return { ok: true };
		}
		default: return { ok: true };
	}
}
/** 必填但为空时的提示。 */
function requiredError(key) {
	const field = STUDENT_FIELD_BY_KEY.get(key);
	if (field === void 0 || field.required !== true) return void 0;
	return `${field.label}未填写`;
}
/**
* 逐字段校验，返回**所有**错误（不只第一个）。
*
* 返回值：字段键 → 错误文案。空对象表示全部通过。
*/
function validateFields(input) {
	const errors = {};
	for (const field of STUDENT_FIELDS) {
		const missing = requiredError(field.key);
		if (missing !== void 0 && (input[field.key] ?? "").trim() === "") errors[field.key] = missing;
	}
	for (const [key, raw] of Object.entries(input)) {
		if (errors[key] !== void 0) continue;
		const result = validateField(key, raw);
		if (!result.ok) errors[key] = result.error;
	}
	return errors;
}
/** 只保留已知字段，其余丢弃（防止前端多传导致 SQL 拼错）。 */
function pickFields(input) {
	const out = {};
	for (const field of STUDENT_FIELDS) {
		const value = input[field.key];
		if (typeof value === "string") out[field.key] = value.trim();
	}
	return out;
}
/**
* 新增。返回新 id。
*
* 学号**不强制唯一**：学校的学号在历史数据里偶有重复（转专业、留级），
* 强制唯一会让用户无法录入。真要查重交给界面提示。
*/
/**
* 唯一性检查（需求）：某字段的值是否已被**其它记录**占用。
*
* 为什么不能只靠数据库唯一索引：
*   索引报的是「UNIQUE constraint failed: student.studentNo」这种底层错误，
*   用户看不懂是哪一列、跟谁重复了。这里先查一次，给出
*    「学号「2025001」已被「张三」使用」这种可读提示。
*
* 数据库索引仍然保留 —— 它是最后一道防线（防并发、防绕过应用的写入）。
*
* @param excludeId 编辑时要排除自己，否则「什么都没改」也会报重复
*/
function checkUnique(db, fieldKey, value, excludeId) {
	const field = STUDENT_FIELD_BY_KEY.get(fieldKey);
	if (field?.unique !== true) return void 0;
	if (value.trim() === "") return void 0;
	const row = db.prepare(`SELECT name, studentNo FROM student WHERE ${fieldKey} = ? AND id <> ? LIMIT 1`).get(value.trim(), excludeId);
	if (row === void 0) return void 0;
	const who = row.name !== "" ? row.name : "（未填姓名）";
	const no = row.studentNo !== "" ? `（学号 ${row.studentNo}）` : "";
	return `${field.label}「${value.trim()}」已被 ${who}${no} 使用`;
}
/** 检查所有唯一字段，返回「字段 → 错误」。 */
function checkUniqueFields(db, fields, excludeId = "") {
	const errors = {};
	for (const field of STUDENT_FIELDS) {
		if (field.unique !== true) continue;
		const problem = checkUnique(db, field.key, fields[field.key] ?? "", excludeId);
		if (problem !== void 0) errors[field.key] = problem;
	}
	return errors;
}
function addStudent$1(db, input) {
	const fields = pickFields(input);
	const fieldErrors = validateFields(fields);
	const firstError = Object.values(fieldErrors)[0];
	if (firstError !== void 0) return {
		error: `${firstError}。`,
		fieldErrors
	};
	const uniqueErrors = checkUniqueFields(db, fields);
	const firstUnique = Object.values(uniqueErrors)[0];
	if (firstUnique !== void 0) return {
		error: `${firstUnique}。`,
		fieldErrors: uniqueErrors
	};
	const id = randomUUID();
	const now = (/* @__PURE__ */ new Date()).toISOString();
	const keys = Object.keys(fields);
	const columns = [
		"id",
		"createdAt",
		"updatedAt",
		...keys
	].join(", ");
	const placeholders = [
		"?",
		"?",
		"?",
		...keys.map(() => "?")
	].join(", ");
	db.prepare(`INSERT INTO student (${columns}) VALUES (${placeholders})`).run(id, now, now, ...keys.map((key) => fields[key] ?? ""));
	return { id };
}
/** 读照片文件内容；没有就返回 undefined。 */
function readPhoto(relative) {
	if (relative.trim() === "") return void 0;
	const name = relative.replace(/^photos[\\/]/, "");
	const full = join(photoDir(), name);
	try {
		if (!existsSync(full)) return void 0;
		return readFileSync(full);
	} catch {
		return;
	}
}
//#endregion
//#region src/local-migrate.ts
/**
* 旧数据迁移：`.dsh-student-local.json`（7 字段）→ SQLite（71 字段）。
*
* ## 为什么单独一个文件
*
* 迁移是**一次性**动作，写进主流程会让 local-store 多背一层历史包袱。
* 这里只做三件事：读旧文件 → 字段改名 → 逐条入库，做完就打个标记，
* 以后启动不再重复迁移。
*
* ## 字段名怎么对
*
* 旧版是 7 个字段，多数同名；只有几处要映射：
*   `address`  → `hukouAddress`（旧版这一个字段既存户籍也存现住址，
*                 迁移时按户籍处理，用户可再改）
*   `parentPhone` → 不直接对应，写进 `note` 保留原文，避免丢信息
*
* ## 幂等
*
* 迁移完在库里写标记表 `meta`。重复调用直接返回「已迁移」，
* 不会产生重复记录；旧 JSON 文件**保留不删**（用户可能还要看）。
*/
/** 旧字段 → 新字段的映射；未列出的同名直接用。 */
const FIELD_MAP = {
	name: "name",
	studentNo: "studentNo",
	gender: "gender",
	idCard: "idCard",
	className: "className",
	major: "major",
	phone: "phone",
	address: "hukouAddress"
};
/** 建标记表（幂等）。 */
function ensureMetaTable(db) {
	db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
}
/** 读标记。 */
function readMeta(db, key) {
	return db.prepare("SELECT value FROM meta WHERE key = ?").get(key)?.value;
}
/** 写标记。 */
function writeMeta(db, key, value) {
	db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, value);
}
/** 解析旧 JSON，损坏就当空。 */
function parseLegacy(raw) {
	try {
		const parsed = JSON.parse(raw);
		if (parsed === null || typeof parsed !== "object") return [];
		const record = parsed;
		if (!Array.isArray(record.students)) return [];
		return record.students.filter((item) => item !== null && typeof item === "object");
	} catch {
		return [];
	}
}
/**
* 执行迁移。
*
* @param db 目标数据库
* @param path 旧 JSON 路径（测试用；默认按 profile 解析）
*/
function migrateLegacyStudents(db, path = localStudentPath()) {
	ensureMetaTable(db);
	if (readMeta(db, "legacy-migrated-at") !== void 0) return {
		status: "skipped",
		imported: 0,
		skipped: 0
	};
	if (!existsSync(path)) {
		writeMeta(db, "legacy-migrated-at", (/* @__PURE__ */ new Date()).toISOString());
		writeMeta(db, "legacy-migrated-count", "0");
		return {
			status: "skipped",
			imported: 0,
			skipped: 0
		};
	}
	let raw;
	try {
		raw = readFileSync(path, "utf8");
	} catch (error) {
		return {
			status: "failed",
			imported: 0,
			skipped: 0,
			error: `读取旧数据失败：${error instanceof Error ? error.message : String(error)}`
		};
	}
	const legacy = parseLegacy(raw);
	let imported = 0;
	let skipped = 0;
	const problems = [];
	for (const item of legacy) {
		const studentNo = (item.studentNo ?? "").trim();
		const name = (item.name ?? "").trim();
		if (studentNo === "" || name === "") {
			skipped += 1;
			continue;
		}
		const target = {};
		for (const [oldKey, newKey] of Object.entries(FIELD_MAP)) {
			const value = item[oldKey];
			if (typeof value === "string" && value.trim() !== "") target[newKey] = value.trim();
		}
		const parentPhone = (item.parentPhone ?? "").trim();
		const oldNote = (item.note ?? "").trim();
		const noteParts = [];
		if (oldNote !== "") noteParts.push(oldNote);
		if (parentPhone !== "") noteParts.push(`（迁移）家长电话：${parentPhone}`);
		if (noteParts.length > 0) target.note = noteParts.join(" ");
		const result = addStudent$1(db, target);
		if ("error" in result) {
			skipped += 1;
			problems.push(`${studentNo} ${name}：${result.error}`);
		} else imported += 1;
	}
	writeMeta(db, "legacy-migrated-at", (/* @__PURE__ */ new Date()).toISOString());
	writeMeta(db, "legacy-migrated-count", String(imported));
	try {
		writeFileSync(`${path}.migrate-report.json`, JSON.stringify({
			at: (/* @__PURE__ */ new Date()).toISOString(),
			total: legacy.length,
			imported,
			skipped,
			problems
		}, null, 2), "utf8");
	} catch {}
	return {
		status: "migrated",
		imported,
		skipped
	};
}
//#endregion
//#region src/cloud-api.ts
/**
* 云端 API 客户端（Host 端用）。
*
* ## 职责
*
* 封装对 `https://shzgczyjsxy-dsh.nobody.icu/api` 的所有请求。
* 上层（cloud-store.ts）只调这里的函数，不关心 HTTP 细节。
*
* ## 为什么放在 Host 端
*
* 前端（浏览器）直接调云端有两个问题：
*   ① 跨域 —— 需要云端配 CORS
*   ② 令牌暴露 —— 认证信息会出现在浏览器里
*
* 由 Host 中转：Node 进程没有跨域限制，密钥也只存在服务器/本机，不进浏览器。
* 代价是多一跳，但都在本机/内网，可忽略。
*
* ## 错误处理
*
* 统一抛 `CloudError`，带 HTTP 状态码和后端返回的 `detail`。
* 上层据此决定提示什么。
*/
/** 云端请求失败。 */
var CloudError = class extends Error {
	status;
	constructor(message, status) {
		super(message);
		this.status = status;
		this.name = "CloudError";
	}
};
/**
* 默认地址 —— **本地开发后端**。
*
* 开发阶段所有读写都打本机 `start-api.bat` 起的服务，数据库是本地的
* `shzgczyjsxy_dev`，不碰线上那台。这样改代码→构建→重开 DSH 就能看到效果，
* 不用每次都打包上传、重启服务器。
*
* 要连线上时**不用改这里**，在界面上改地址即可
* （学生资料 → 小石工云端数据 → 顶部连接条「查看」→「改地址」），
* 配置写在 `<Profile>/cloud-config.json`，比代码优先。
*
* 上线发行时把这一行换回线上地址即可 —— 这是全项目唯一写死地址的地方。
*/
const DEFAULT_CLOUD_BASE_URL = "http://127.0.0.1:8000";
const CONFIG_FILE = "cloud-config.json";
/** 请求超时：云端在国内，正常几十毫秒；超过 15 秒肯定有问题。 */
const TIMEOUT_MS = 15e3;
/** 配置文件路径（跟随当前 Profile）。 */
function cloudConfigPath(profileDir) {
	return join(profileDir ?? resolveProfileDir$2(), CONFIG_FILE);
}
/**
* 读云端配置。
*
* 文件不存在或读不出来就用默认值 —— 让插件开箱即用，
* 用户不用先去设置里填地址。
*
* ## token 从哪来
*
* 这个函数的 `token` 字段**不再从配置文件读**（那是早期占位）。
* 真正的 token 由小石工账号登录产生，存在 `.dsh-xiaoshigong-session.json`
* （见 `xsg-session.ts`），由 `request()` 在读配置之后叠加进来。
*
* 为什么不在这里合并？因为 `readCloudConfig` 是**同步**的，
* 而读会话文件是异步的。保持它同步（很多调用方依赖同步语义），
* 把异步的 token 叠加放在真正发请求的地方。
*/
function readCloudConfig(path = cloudConfigPath()) {
	try {
		const raw = readFileSync(path, "utf8");
		const parsed = JSON.parse(raw);
		if (parsed !== null && typeof parsed === "object") {
			const record = parsed;
			const baseUrl = typeof record.baseUrl === "string" ? record.baseUrl.trim() : "";
			const token = typeof record.token === "string" ? record.token : "";
			return {
				baseUrl: baseUrl === "" ? DEFAULT_CLOUD_BASE_URL : baseUrl.replace(/\/+$/, ""),
				token
			};
		}
	} catch {}
	return {
		baseUrl: DEFAULT_CLOUD_BASE_URL,
		token: ""
	};
}
/** 写云端配置。 */
function writeCloudConfig(config, path = cloudConfigPath()) {
	const current = readCloudConfig(path);
	const next = {
		baseUrl: (config.baseUrl ?? current.baseUrl).trim().replace(/\/+$/, "") || "http://127.0.0.1:8000",
		token: config.token ?? current.token
	};
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, JSON.stringify({
		...next,
		updatedAt: (/* @__PURE__ */ new Date()).toISOString()
	}, null, 1), "utf8");
	return next;
}
/**
* 取这次请求该用的 token。
*
* 顺序：小石工会话文件 → 配置里的 token（早期占位，现在恒空）。
*
* 为什么要异步读文件而不是缓存：token 在登录/退出时会变，
* 缓存住就会出现「刚退出还能读数据」。会话文件几百字节，读一次可忽略。
*/
async function resolveAuthToken(config) {
	const session = await readXsgSession().catch(() => void 0);
	if (session !== void 0 && session.token !== "") return session.token;
	return config.token;
}
/** 拼完整 URL。 */
function url(base, path, query) {
	const full = `${base}/api${path}`;
	if (query === void 0) return full;
	const params = new URLSearchParams();
	for (const [key, value] of Object.entries(query)) if (value !== "" && value !== void 0) params.set(key, String(value));
	const qs = params.toString();
	return qs === "" ? full : `${full}?${qs}`;
}
/**
* 发一个请求并解析 JSON。
*
* 统一处理：
*   • 超时（AbortController）
*   • 非 2xx → 抛 CloudError，带上后端的 detail
*   • 网络失败 → 抛 CloudError，status 为 0
*/
async function request(config, method, path, options = {}) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		const headers = { accept: "application/json" };
		if (options.body !== void 0) headers["content-type"] = "application/json";
		const authToken = await resolveAuthToken(config);
		if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
		const response = await fetch(url(config.baseUrl, path, options.query), {
			method,
			headers,
			body: options.body === void 0 ? void 0 : JSON.stringify(options.body),
			signal: controller.signal
		});
		if (!response.ok) {
			let message = `云端返回 ${response.status}`;
			try {
				const detail = (await response.json()).detail;
				if (typeof detail === "string") message = detail;
				else if (Array.isArray(detail) && detail.length > 0) {
					const first = detail[0];
					const field = Array.isArray(first.loc) ? first.loc.slice(1).join(".") : "";
					const text = typeof first.msg === "string" ? first.msg : "校验失败";
					message = field === "" ? text : `${field}: ${text}`;
				}
			} catch {}
			throw new CloudError(message, response.status);
		}
		if (response.status === 204) return void 0;
		return await response.json();
	} catch (cause) {
		if (cause instanceof CloudError) throw cause;
		if (cause.name === "AbortError") throw new CloudError("云端请求超时（15 秒），请检查网络", 0);
		throw new CloudError(`连不上云端：${cause.message}`, 0);
	} finally {
		clearTimeout(timer);
	}
}
/** 健康检查。 */
async function health(config) {
	return await request(config, "GET", "/health");
}
async function listStudents$1(config = readCloudConfig(), query = {}) {
	const q = {};
	for (const [key, value] of Object.entries(query)) if (value !== void 0 && value !== "") q[key] = value;
	return await request(config, "GET", "/students", { query: q });
}
async function createStudent(config, input) {
	return await request(config, "POST", "/students", { body: input });
}
async function patchStudent(config, id, patch) {
	return await request(config, "PATCH", `/students/${id}`, { body: patch });
}
async function deleteStudent(config, id) {
	return await request(config, "DELETE", `/students/${id}`);
}
async function getDictTree(config) {
	return await request(config, "GET", "/dict/nodes");
}
/**
* 取扁平字典（民族 / 入学年级 / 当前年级）。
*
* 返回形如 `{"nation": ["汉族", ...], "enrollYear": ["2024级", ...]}`。
* 一次拿全部 —— 数据量很小（几十条）。
*/
async function getDictValues(config) {
	return await request(config, "GET", "/dict/values");
}
/**
* 上传照片（multipart）。
*
* 不走 request() —— 那个发 JSON，照片要发二进制。
*/
async function uploadPhoto(config, studentId, data, filename, mime) {
	const form = new FormData();
	const bytes = new Uint8Array(data.length);
	bytes.set(data);
	form.append("file", new Blob([bytes.buffer], { type: mime }), filename);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), 6e4);
	try {
		const headers = {};
		const photoToken = await resolveAuthToken(config);
		if (photoToken !== "") headers.authorization = `Bearer ${photoToken}`;
		const response = await fetch(url(config.baseUrl, `/students/${studentId}/photo`), {
			method: "POST",
			headers,
			body: form,
			signal: controller.signal
		});
		if (!response.ok) {
			let message = `上传失败（${response.status}）`;
			try {
				const payload = await response.json();
				if (typeof payload.detail === "string") message = payload.detail;
			} catch {}
			throw new CloudError(message, response.status);
		}
		return await response.json();
	} catch (cause) {
		if (cause instanceof CloudError) throw cause;
		throw new CloudError(`照片上传失败：${cause.message}`, 0);
	} finally {
		clearTimeout(timer);
	}
}
/** 拼照片的公网地址（Nginx 直接发，不走 Python）。 */
function photoUrl$1(config, key) {
	return `${config.baseUrl}/photos/${encodeURIComponent(key)}`;
}
//#endregion
//#region src/cloud-store.ts
/** 取当前云端配置。每次调用都读一次 —— 配置可能在运行中改了。 */
function config() {
	return readCloudConfig();
}
/**
* 云端返回的学生对象 → 本机 LocalStudentRecord 的形状。
*
* 主要差别：云端多了 `id`/`createdAt`/`updatedAt` 之外的字段（如 `updatedBy`），
* 以及可能返回数字/空值。这里统一转成字符串，避免前端类型错乱。
*/
function toRecord(raw) {
	const out = {};
	for (const [key, value] of Object.entries(raw)) if (value === null || value === void 0) out[key] = "";
	else if (typeof value === "string") out[key] = value;
	else if (typeof value === "number" || typeof value === "boolean") out[key] = String(value);
	else out[key] = "";
	return out;
}
/**
* 云端错误 → StoreError。
*
* 后端已经把「哪个字段重复」这类信息写进 detail，直接用。
* 但**字段级错误**（422 的 detail 数组）要拆成 fieldErrors，
* 前端才能在对应输入框下逐个标红。
*/
function toStoreError(cause) {
	if (cause instanceof CloudError) return { error: cause.message };
	return { error: cause instanceof Error ? cause.message : "云端操作失败" };
}
/**
* 列出学生。
*
* `keyword` 是**模糊搜索**（学号/姓名/班级任一命中）。
* 云端 API 的支持是按字段筛选，所以这里把 keyword 同时传给三个字段 ——
* 后端是 OR 关系（任一命中即返回）。
*/
/**
* 拉学生列表。
*
* ## 参数从「一个关键词」改成「筛选条件对象」
*
* 旧签名是 `listStudents(keyword = '')`，而且**无关键词时会把全部学生
* 一页页拉完**（几千条）。这在全校规模下是很实在的服务器压力，
* 也正是用户反馈"进页面就加载全部学生"的根源。
*
* 另外旧实现的"有词就三个字段各查一次再合并"是绕法 ——
* 后端本来就有 className / name / studentNo / idCard 四个参数，
* 直接透传即可，还省掉两次多余请求。
*
* ## 现在的约定
*
* 调用方**必须**带至少一个条件（界面上已经拦住）。
* 这里不再提供"无条件 = 拉全部"的分支 —— 那是要避免的负载。
*/
async function listStudents(filter = {}) {
	const cfg = config();
	const query = {};
	for (const [key, value] of Object.entries(filter)) if (typeof value === "string") {
		if (value.trim() !== "") query[key] = value.trim();
	} else if (typeof value === "number") query[key] = value;
	if (query.pageSize === void 0) query.pageSize = 200;
	return (await listStudents$1(cfg, query)).items.map(toRecord);
}
/**
* 新增学生。
*
* 返回形状和 local-store 的 addStudent 一致：
*   { id } 或 { error }
* 这样 index.ts 的路由不用改。
*/
async function addStudent(input) {
	try {
		const raw = await createStudent(config(), input);
		const id = typeof raw.id === "string" ? raw.id : "";
		if (id === "") return { error: "云端没有返回学生 ID" };
		return { id };
	} catch (cause) {
		return toStoreError(cause);
	}
}
/**
* 修改学生。
*
* 云端用 PATCH（只传改动字段），但本机版传的是完整表单 ——
* 这里原样传，后端 `exclude_unset` 会忽略没变的字段（虽然都传了也不算错）。
*/
async function updateStudent(id, input) {
	try {
		await patchStudent(config(), id, input);
		return { ok: true };
	} catch (cause) {
		return toStoreError(cause);
	}
}
/** 删除学生。返回是否真的删掉了。 */
async function removeStudent(id) {
	try {
		return (await deleteStudent(config(), id)).ok === true;
	} catch (cause) {
		if (cause instanceof CloudError && cause.status === 404) return false;
		throw cause;
	}
}
/**
* 字典缓存。
*
* 字典不常变（一个学期几次），但每次打开界面都要读 ——
* 缓存在内存里，进程重启才失效。加一个短 TTL 兜底，
* 采集后能较快看到新数据。
*
* ## ⚠️ **缓存必须按用户区分**
*
* 字典是**按人裁剪过的**：管理员的树里有全校 200+ 个班，
* 老师的树里只有他自己管的几个班。
*
* 原来缓存不区分用户，进程里只存一份 —— 管理员登录一次之后，
* 老师再登录就直接命中管理员那份缓存，**班级下拉里出现全校所有班**
* （用户实测发现：「登录普通老师账号，依旧能显示筛选所有班级」）。
*
* 这不只是显示问题：界面上能选到别人的班，虽然最终查询会被后端的
* 班级条件拦下，但老师会以为系统坏了。
*
* 现在把「登录 token 的指纹」作为缓存键 —— 换个人就是另一份缓存。
*/
let dictCache;
const DICT_CACHE_MS = 6e4;
/**
* 缓存键：用当前登录 token 的指纹。
*
* 不直接存 token（那是凭据，不该散落在缓存键里），
* 只取它的哈希前缀 —— 不同用户/不同登录一定是不同的串。
* 没登录时返回空串，等于不缓存（匿名请求本来就该现查）。
*/
async function cacheKey() {
	const token = (await readXsgSession().catch(() => void 0))?.token ?? "";
	if (token === "") return "";
	return createHash("sha256").update(token).digest("hex").slice(0, 16);
}
/** 取整棵字典树（带缓存，**按用户区分**）。 */
async function listAllNodes() {
	const now = Date.now();
	const key = await cacheKey();
	if (key !== "" && dictCache !== void 0 && dictCache.key === key && now - dictCache.at < DICT_CACHE_MS) return dictCache.nodes;
	const tree = await getDictTree(config());
	const nodes = tree.nodes.map((node) => ({
		id: node.id,
		kind: node.kind,
		name: node.name,
		parentId: node.parentId ?? "",
		externalId: "",
		sortOrder: node.sortOrder,
		capacity: node.capacity ?? void 0,
		genderLimit: node.genderLimit ?? void 0
	}));
	dictCache = key === "" ? void 0 : {
		key,
		nodes,
		versionId: tree.versionId,
		at: now
	};
	return nodes;
}
/**
* 清掉字典缓存。
*
* 登录 / 退出时调 —— 换个人必须重新拉树，否则还是上一个人的班级。
*/
function clearDictCache() {
	dictCache = void 0;
}
/**
* 扁平字典（民族 / 入学年级 / 当前年级）。
*
* 和层级节点一样带缓存 —— 这几项几乎不变，但每次打开表单都要读。
*/
let valueCache;
const VALUE_CACHE_MS = 6e4;
async function listDictValues() {
	const now = Date.now();
	if (valueCache !== void 0 && now - valueCache.at < VALUE_CACHE_MS) return valueCache.values;
	const values = await getDictValues(config());
	valueCache = {
		values,
		at: now
	};
	return values;
}
/**
* 上传照片。
*
* 按需求：**照片要先选、保存时才落盘**（那个逻辑在前端）。
* 所以这个函数由「保存学生」时调用，传的是 base64。
*/
async function savePhoto(studentId, base64, ext) {
	try {
		const data = Buffer.from(base64, "base64");
		const mime = ext === "png" ? "image/png" : "image/jpeg";
		return (await uploadPhoto(config(), studentId, data, `photo.${ext}`, mime)).photo;
	} catch (cause) {
		return toStoreError(cause);
	}
}
/**
* 照片的完整 URL（给前端 `<img src>` 用）。
*
* 走 Nginx 直接发文件，不经过 Python —— 快很多。
*/
function photoUrl(relative) {
	return photoUrl$1(config(), relative);
}
/** 云端健康检查（设置界面用「测试连接」）。 */
async function checkHealth() {
	try {
		const res = await health(config());
		if (res.database !== "connected") return {
			ok: false,
			message: `数据库未连接（${res.database}）`
		};
		if (res.dictVersion === null) return {
			ok: true,
			message: "连接正常，但字典还没导入"
		};
		return {
			ok: true,
			message: `连接正常（字典版本 ${res.dictVersion}）`
		};
	} catch (cause) {
		return {
			ok: false,
			message: cause instanceof Error ? cause.message : "连接失败"
		};
	}
}
//#endregion
//#region src/cvae-tls.ts
/**
* 让 cvae.com.cn 的请求能通过 TLS 校验。
*
* ## 问题
*
* `www.cvae.com.cn` 的服务器**证书链不完整**（缺中间证书）。
* 浏览器会自动补链，所以网页能开；但 Node 的严格校验直接失败：
*
*     unable to verify the first certificate
*
* ## 解法（两步，先好后坏）
*
* ### ① 用系统证书库（推荐）
*
* Node 22.15+ 提供 `tls.getCACertificates('system')` /
* `setDefaultCACertificates()`。把系统证书合并进默认信任列表 ——
* 这是最干净的方案：证书校验照样做，只是信任根多了一批。
*
* ### ② 兜底：只对这个域名宽松
*
* 拿不到系统证书时（老 Node、或平台不支持），退化成
* 「只对 cvae.com.cn 跳过校验」。用 undici 的独立 Agent，
* **不影响其它请求** —— 别处的 fetch 还走默认 dispatcher，该严还严。
*
* 为什么可以接受这个兜底：
*   · 只作用于这一个域名
*   · 该站是教育部/出版集团的公开信息站，不涉及账号密码
*   · 用户的浏览器本来也是这样容错的
*/
/** 目标域名。 */
const CVAE_HOST = "www.cvae.com.cn";
/** 是否已经尝试过启用系统证书。 */
let systemCertTried = false;
/** 系统证书是否可用。 */
let systemCertOk = false;
/**
* 尝试把系统证书合进 Node 的默认信任列表。
*
* @returns 是否成功（true = 后续请求正常校验也能过）
*/
function enableSystemCertificates() {
	if (systemCertTried) return systemCertOk;
	systemCertTried = true;
	const extended = tls;
	if (typeof extended.getCACertificates !== "function" || typeof extended.setDefaultCACertificates !== "function") {
		systemCertOk = false;
		return false;
	}
	try {
		const bundled = extended.getCACertificates("bundled");
		const system = extended.getCACertificates("system");
		const extra = extended.getCACertificates("extra");
		const merged = [.../* @__PURE__ */ new Set([
			...bundled,
			...system,
			...extra
		])];
		if (merged.length <= bundled.length) {
			systemCertOk = false;
			return false;
		}
		extended.setDefaultCACertificates(merged);
		systemCertOk = true;
		return true;
	} catch {
		systemCertOk = false;
		return false;
	}
}
/**
* 一个跳过证书校验的 https.Agent。
*
* ## 只在系统证书方案失败时用
*
* 返回的 Agent 要传给 `https.request({ agent })`。只对那一次请求生效，
* 改不了全局行为。
*
* ## 为什么不用 fetch 的 dispatcher
*
* `fetch` 的 dispatcher 参数是 undici 的，项目里没装 undici 包。
* 而 Node 内置的 `https` 模块原生支持自定义 Agent —— 用它更简单。
*
* @returns Agent；不可用时返回 `undefined`
*/
function cvaeAgent() {
	if (enableSystemCertificates()) return void 0;
	return new https.Agent({ rejectUnauthorized: false });
}
//#endregion
//#region src/cvae-client.ts
/**
* cvae.com.cn（职业院校专业人才培养方案修(制)订智能支持平台）的接口封装。
*
* ## 接口在哪发现的
*
* 用户给了两个 HAR 抓包文件。分析后：
*
*   · 所有业务接口都是 `POST /rcpy/inco/ht/*`，body 是 `{ param: 密文 }`
*   · 密文是 AES-128-CBC（参数见 `cvae-aes.ts`）
*   · 解出来是 `{ sqlid: '1758...', ...其它参数 }`
*
* `sqlid` 是服务端 SQL 的标识符 —— 每个「查询」对应一个固定值。
* 从 HAR 里把所有 sqlid 都解出来、按响应内容推断出用途（见下）。
*
* ## 为什么这些 sqlid 要写死
*
* 它们是服务端约定的常量，不会变。写死比每次探测快得多。
* 万一哪天变了，从 `listByPage` 报「content: null」能看出来。
*/
/** 服务端地址。 */
const CVAE_BASE = `https://${CVAE_HOST}`;
/** 密钥：从 app.js 里挖出来的（`b54b` 模块）。 */
const KEY = Buffer.from("inco12345678ocni", "utf8");
/** 初始向量：同上。 */
const IV = Buffer.from("ocni12345678inco", "utf8");
/**
* 加密请求体。
*
* ## 三个要点（照抄前端的 `aesEncrypt`）
*
*   ① AES-128-CBC
*   ② **ZeroPadding**（补 `\x00` 到 16 的倍数）—— 不是 PKCS7
*   ③ 只要密文，用 Base64 输出 —— 前端用的是
*      `CryptoJS.enc.Base64.stringify(cipher.ciphertext)`，
*      丢掉了 OpenSSL 头（`Salted__…`）
*
* 跟 PKCS7 的差别在**末尾补什么**：PKCS7 补 `n` 个字节值 `n`，
* ZeroPadding 补 0。解出来的时候要去掉尾部 0。
*/
function encryptParam(payload) {
	const data = Buffer.from(JSON.stringify(payload), "utf8");
	const padLength = (16 - data.length % 16) % 16;
	const padded = Buffer.concat([data, Buffer.alloc(padLength, 0)]);
	const cipher = createCipheriv("aes-128-cbc", KEY, IV);
	cipher.setAutoPadding(false);
	return Buffer.concat([cipher.update(padded), cipher.final()]).toString("base64");
}
/**
* 各查询的 sqlid（从 HAR 里解出来的）。
*
* 用途是按响应内容推断的：
*
*   category    → 8 项 `{ mc, dm }`：职业教育专业目录 / 专业简介 /
*                 专业教学标准 / 学位对应表 / 公共基础课程标准…
*   level       → 4 项：中职 / 高职专科 / 职业本科 / 普通本科
*   majorCategory → 19 项：农林牧渔大类 / 资源环境与安全大类…（要带 jycc）
*   list        → 分页列表（total 1299），同一个 sqlid 配 `id` 就是详情
*/
const SQLID = {
	category: "17585065729478825cf638b2d51a7a4ab85e37d5aaf8964f",
	level: "17585066268572adb5dd6f9167e8753647431393b2ef5451",
	majorCategory: "17585066594473a2ac365a52a87b6b5b671d66166678dff",
	list: "175850421846798713bafee2cfb88d13f9cc7bcd8cfbdc67"
};
/**
* 发一个 POST 到 `/rcpy/inco/ht/<action>`。
*
* @throws 网络失败、HTTP 非 200、`code !== 200` 时抛错
*/
/**
* 发一个 POST 到 `/rcpy/inco/ht/<action>`。
*
* ## 为什么用 `https.request` 而不是 `fetch`
*
* 这个站的证书链不完整，Node 的严格校验会失败。`fetch` 想跳过校验
* 要传 undici 的 dispatcher（项目里没装 undici），而 `https` 模块
* 原生支持自定义 Agent —— 用它最直接。
*
* `cvaeAgent()` 会先试「系统证书」方案，不行才退化成「只对这个域名宽松」。
*
* @throws 网络失败、HTTP 非 200、`code !== 200` 时抛错
*/
function post(action, payload) {
	const body = JSON.stringify({ param: encryptParam(payload) });
	const agent = cvaeAgent();
	return new Promise((resolve, reject) => {
		const request = https.request({
			hostname: CVAE_HOST,
			path: `/rcpy/inco/ht/${action}`,
			method: "POST",
			agent,
			headers: {
				"content-type": "application/json;charset=UTF-8",
				accept: "application/json, text/plain, */*",
				origin: CVAE_BASE,
				referer: `${CVAE_BASE}/VEPPAgent/common/bzzxlb`,
				"content-length": Buffer.byteLength(body),
				"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"
			},
			timeout: 2e4
		}, (response) => {
			const chunks = [];
			response.on("data", (chunk) => {
				chunks.push(chunk);
			});
			response.on("end", () => {
				const text = Buffer.concat(chunks).toString("utf8");
				if (response.statusCode !== 200) {
					reject(/* @__PURE__ */ new Error(`接口返回 HTTP ${String(response.statusCode)}`));
					return;
				}
				let data;
				try {
					data = JSON.parse(text);
				} catch {
					reject(/* @__PURE__ */ new Error(`接口返回的不是 JSON：${text.slice(0, 120)}`));
					return;
				}
				if (data.code !== 200) {
					reject(new Error(data.msg ?? `接口返回 code=${String(data.code)}`));
					return;
				}
				if (data.content === null || data.content === void 0) {
					reject(/* @__PURE__ */ new Error("接口没有返回内容（sqlid 可能已失效）"));
					return;
				}
				resolve(data.content);
			});
		});
		request.on("timeout", () => {
			request.destroy(/* @__PURE__ */ new Error("请求超时（20 秒）"));
		});
		request.on("error", reject);
		request.write(body);
		request.end();
	});
}
async function fetchCategories() {
	return post("queryList", { sqlid: SQLID.category });
}
/** 教育层次（中职 / 高职专科 / 职业本科 / 普通本科）。 */
async function fetchLevels() {
	return post("queryList", { sqlid: SQLID.level });
}
/** 专业大类（按教育层次过滤）。 */
async function fetchMajorCategories(level) {
	/**
	* `jycc` 是教育层次编码。
	* 不传也能查（返回全部），但结果里混着各层次的编码，前端不好用。
	*/
	return post("queryList", {
		sqlid: SQLID.majorCategory,
		...level === "" ? {} : { jycc: level }
	});
}
/**
* 分页查列表。
*
* @param page 从 1 开始
*/
async function fetchStandards(page, pageSize, filter = {}) {
	const payload = {
		sqlid: SQLID.list,
		pageNum: Math.max(1, Math.trunc(page)),
		pageSize: Math.max(1, Math.min(100, Math.trunc(pageSize)))
	};
	if (filter.category !== void 0 && filter.category !== "") payload["bzlb"] = filter.category;
	if (filter.level !== void 0 && filter.level !== "") payload["jycc"] = filter.level;
	if (filter.majorCategory !== void 0 && filter.majorCategory !== "") payload["zydl"] = filter.majorCategory;
	if (filter.majorClass !== void 0 && filter.majorClass !== "") payload["zyl"] = filter.majorClass;
	if (filter.keyword !== void 0 && filter.keyword.trim() !== "") payload["bzmc"] = filter.keyword.trim();
	const content = await post("queryListByPage", payload);
	return {
		total: typeof content.total === "number" ? content.total : 0,
		list: Array.isArray(content.list) ? content.list : []
	};
}
/** 查一条的详情（同一个 sqlid，带 `id`）。 */
async function fetchStandardDetail(id) {
	return post("queryOne", {
		sqlid: SQLID.list,
		id
	});
}
/**
* 下载附件。
*
* ## 接口
*
*     GET /rcpy/fileManagerSystem/getFileStream?scjlid=<附件 id>
*
* 不需要 AES —— 就是个普通的 GET。
*
* ## 文件名
*
* `content-disposition` 里可能带 `filename*=UTF-8''xxx.pdf`
* 或 `filename="xxx.pdf"`，两种都解析一下。拿不到就用附件 id 兜底。
*
* @returns 字节 + MIME + 文件名
*/
async function fetchFile(attachmentId) {
	const agent = cvaeAgent();
	return new Promise((resolve, reject) => {
		const request = https.request({
			hostname: CVAE_HOST,
			path: `/rcpy/fileManagerSystem/getFileStream?scjlid=${encodeURIComponent(attachmentId)}`,
			method: "GET",
			agent,
			headers: {
				accept: "*/*",
				referer: `${CVAE_BASE}/VEPPAgent/common/bzzxlb`,
				"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"
			},
			timeout: 6e4
		}, (response) => {
			if (response.statusCode !== void 0 && response.statusCode >= 300 && response.statusCode < 400 && typeof response.headers.location === "string") {
				const location = response.headers.location;
				response.resume();
				httpsGet(location, agent).then(resolve).catch(reject);
				return;
			}
			if (response.statusCode !== 200) {
				response.resume();
				reject(/* @__PURE__ */ new Error(`下载返回 HTTP ${String(response.statusCode)}`));
				return;
			}
			const chunks = [];
			response.on("data", (chunk) => {
				chunks.push(chunk);
			});
			response.on("end", () => {
				resolve({
					data: new Uint8Array(Buffer.concat(chunks)),
					contentType: typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : "application/octet-stream",
					filename: parseFilename(response.headers["content-disposition"], attachmentId)
				});
			});
		});
		request.on("timeout", () => {
			request.destroy(/* @__PURE__ */ new Error("下载超时（60 秒）"));
		});
		request.on("error", reject);
		request.end();
	});
}
/** 跟一次重定向。 */
function httpsGet(location, agent) {
	return new Promise((resolve, reject) => {
		const target = new URL(location);
		const request = https.request({
			hostname: target.hostname,
			path: `${target.pathname}${target.search}`,
			method: "GET",
			agent,
			headers: {
				accept: "*/*",
				referer: CVAE_BASE,
				"user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"
			},
			timeout: 6e4
		}, (response) => {
			if (response.statusCode !== 200) {
				response.resume();
				reject(/* @__PURE__ */ new Error(`重定向后返回 HTTP ${String(response.statusCode)}`));
				return;
			}
			const chunks = [];
			response.on("data", (chunk) => {
				chunks.push(chunk);
			});
			response.on("end", () => {
				resolve({
					data: new Uint8Array(Buffer.concat(chunks)),
					contentType: typeof response.headers["content-type"] === "string" ? response.headers["content-type"] : "application/octet-stream",
					filename: parseFilename(response.headers["content-disposition"], "")
				});
			});
		});
		request.on("error", reject);
		request.end();
	});
}
/**
* 从 `content-disposition` 里抠文件名。
*
* 两种常见写法：
*
*     attachment; filename="报告.pdf"                    ← 简单形式
*     attachment; filename*=UTF-8''%E6%8A%A5%E5%91%8A.pdf ← RFC 5987
*/
function parseFilename(header, fallback) {
	const value = Array.isArray(header) ? header[0] : header;
	if (typeof value !== "string") return fallback;
	const extended = /filename\*=([^']*)'[^']*'([^;]+)/i.exec(value);
	if (extended !== null && extended[2] !== void 0) try {
		return decodeURIComponent(extended[2].trim().replace(/^"|"$/g, ""));
	} catch {}
	const simple = /filename="?([^";]+)"?/i.exec(value);
	if (simple !== null && simple[1] !== void 0) return simple[1].trim();
	return fallback;
}
/**
* 提取 PDF 里每一页的文字。
*
* ## 为什么不在前端渲染 PDF
*
* 渲染要 `<canvas>`：
*   · Host（Node）没有 canvas
*   · 前端有 canvas，但 client bundle 只允许 require 4 个模块，
*     引不进 pdfjs
*
* 而 `getTextContent()` 是纯 JS，Host 侧直接能跑（已实测）。
*
* ## 好处
*
*   · 文字可选中、可复制 —— 老师引用标准条文时很方便
*   · 能全文搜索
*   · 体积小得多（9 页 PDF 334 KB → 文字约 6 KB）
*   · 直接能喂给 AI（「帮我分析这份标准」）
*
* ## 缺点
*
* 看不到排版 —— 表格、图会丢。所以保留「下载 PDF」按钮给需要
* 原样阅读的场景。
*
* @returns 每页的文字 + 页数
*/
async function fetchPdfText(attachmentId) {
	const file = await fetchFile(attachmentId);
	const doc = await (await import("pdfjs-dist/legacy/build/pdf.mjs")).getDocument({
		data: new Uint8Array(file.data),
		useSystemFonts: false,
		disableWorker: true,
		isEvalSupported: false
	}).promise;
	const pageCount = doc.numPages;
	const pages = [];
	for (let index = 1; index <= pageCount; index += 1) {
		const content = await (await doc.getPage(index)).getTextContent();
		const parts = [];
		for (const item of content.items) {
			if (!("str" in item)) continue;
			parts.push(String(item.str));
			if (item.hasEOL === true) parts.push("\n");
		}
		const text = parts.join("").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
		pages.push({
			page: index,
			text
		});
	}
	return {
		pages,
		pageCount
	};
}
/**
* 按字节判断附件真实格式。
*
* ## 为什么不能信服务器给的 MIME
*
* cvae 的文件接口 `content-type` 一律返回 `text/plain; charset=utf-8`，
* 但实际内容是 PDF —— 浏览器会把 PDF 当纯文本打开，一片乱码。
*
* `content-disposition` 也给的是附件 id（没有扩展名）。
*
* 所以只能看文件头（魔数）自己判断：
*
*     %PDF        → PDF
*     PK\x03\x04 → ZIP 容器（docx / xlsx / pptx 都是 zip）
*     \xD0\xCF    → 老式 Office（.doc / .xls / .ppt）
*     \xFF\xD8    → JPEG
*     \x89PNG     → PNG
*/
function detectFileKind(data) {
	const at = (index) => data[index] ?? -1;
	if (at(0) === 37 && at(1) === 80 && at(2) === 68 && at(3) === 70) return {
		contentType: "application/pdf",
		extension: "pdf",
		label: "PDF"
	};
	if (at(0) === 80 && at(1) === 75 && at(2) === 3 && at(3) === 4) return {
		contentType: "application/zip",
		extension: "zip",
		label: "ZIP"
	};
	if (at(0) === 208 && at(1) === 207 && at(2) === 17 && at(3) === 224) return {
		contentType: "application/vnd.ms-office",
		extension: "doc",
		label: "Office"
	};
	if (at(0) === 255 && at(1) === 216 && at(2) === 255) return {
		contentType: "image/jpeg",
		extension: "jpg",
		label: "JPEG"
	};
	if (at(0) === 137 && at(1) === 80 && at(2) === 78 && at(3) === 71) return {
		contentType: "image/png",
		extension: "png",
		label: "PNG"
	};
	return {
		contentType: "application/octet-stream",
		extension: "",
		label: "未知"
	};
}
/**
* 把字符串变成安全的文件名。
*
* 去掉 Windows / macOS / Linux 都不接受或会出问题的字符：
*
*     / \ : * ? " < > |        路径分隔符和通配符
*     \x00-\x1f                控制字符
*
* 再去掉首尾的空格和点（Windows 不允许文件名以点结尾）。
*/
function safeFileName(input) {
	return input.replace(/[\\/:*?"<>|\x00-\x1f]/g, " ").replace(/\s+/g, " ").replace(/^[\s.]+/, "").replace(/[\s.]+$/, "").slice(0, 120);
}
/**
* 给附件生成一个好认的文件名。
*
* @param title    标准名称（如「460102-数字化设计与制造技术专业教学标准」）
* @param data     文件字节（用来判断扩展名）
* @param fallback 标题为空时的兜底名
*/
function buildDownloadName(title, data, fallback = "附件") {
	const kind = detectFileKind(data);
	const base = safeFileName(title) === "" ? fallback : safeFileName(title);
	return {
		fileName: kind.extension === "" ? base : `${base}.${kind.extension}`,
		contentType: kind.contentType
	};
}
/**
* 政策文件（通知公告）的 sqlid。
*
* 和列表是同一个 —— `queryOne` 带上 `id` 就是详情。
*/
const POLICY_SQLID = "1758504120320d97d8a39a8ac5bdf358e9e547d614fe7";
/** 「通知公告」的栏目编码。 */
const POLICY_COLUMN = "02";
/** 分页查询政策文件。 */
async function fetchPolicies(page, pageSize) {
	const content = await post("queryListByPage", {
		sqlid: POLICY_SQLID,
		sslm: POLICY_COLUMN,
		pageNum: Math.max(1, Math.trunc(page)),
		pageSize: Math.max(1, Math.min(50, Math.trunc(pageSize)))
	});
	return {
		total: typeof content.total === "number" ? content.total : 0,
		list: Array.isArray(content.list) ? content.list : []
	};
}
/** 查一条政策文件的详情（`xwnr` 是全文 HTML）。 */
async function fetchPolicyDetail(id) {
	return post("queryOne", {
		sqlid: POLICY_SQLID,
		id
	});
}
/**
* 净化政策正文的 HTML。
*
* ## 为什么要净化
*
* `xwnr` 里的每个标签都带着行内样式：
*
*     <p style="margin: 0px; padding: 16px 0px; border: 0px;
*                overflow: hidden; color: #4b4b4b;
*                font-family: 微软雅黑, Arial, 宋体;
*                font-size: 16px; background-color: #ffffff;">
*
* 直接塞进弹窗会：
*   · 白底黑字覆盖插件的深色主题
*   · 16px 字号和插件其它地方不一致
*   · `overflow: hidden` 可能把长行截断
*
* ## 保留什么
*
*   · `<p>` / `<br>`     段落和换行
*   · `<strong>` / `<b>` 加粗
*   · `<ul>` / `<ol>` / `<li>` 列表
*   · `<h1>`~`<h6>`      标题（转成 `<h4>`，避免太大）
*   · `<table>` 结构     表格（政策里常有）
*
* ## 去掉什么
*
*   · 所有 `style` / `class` / `id` / `width` 等表现属性
*   · `<script>` / `<style>` / `<iframe>` / `<object>` / `<embed>`
*   · `on*` 事件属性（XSS）
*   · `javascript:` 链接
*
* ## 实现
*
* 用正则做白名单过滤。不引入 HTML 解析库 —— 正文结构简单
* （p / br / strong / table），正则够用，而且没有依赖。
*/
function sanitizePolicyHtml(html) {
	let output = html;
	output = output.replace(/<script\b[\s\S]*?<\/script>/gi, "");
	output = output.replace(/<style\b[\s\S]*?<\/style>/gi, "");
	output = output.replace(/<iframe\b[\s\S]*?<\/iframe>/gi, "");
	output = output.replace(/<object\b[\s\S]*?<\/object>/gi, "");
	output = output.replace(/<embed\b[^>]*>/gi, "");
	output = output.replace(/<!--[\s\S]*?-->/g, "");
	const ALLOWED = /* @__PURE__ */ new Set([
		"p",
		"br",
		"strong",
		"b",
		"em",
		"i",
		"u",
		"ul",
		"ol",
		"li",
		"h1",
		"h2",
		"h3",
		"h4",
		"h5",
		"h6",
		"table",
		"thead",
		"tbody",
		"tr",
		"td",
		"th",
		"blockquote",
		"a",
		"span",
		"div"
	]);
	output = output.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g, (match, closing, name, attrs) => {
		const tag = name.toLowerCase();
		if (!ALLOWED.has(tag)) return "";
		if (/^h[1-6]$/.test(tag)) return `<${closing}h4>`;
		if (tag === "a") {
			if (closing === "/") return "</a>";
			const hrefMatch = /href\s*=\s*"([^"]*)"|href\s*=\s*'([^']*)'/i.exec(attrs);
			const href = (hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim();
			if (!/^https?:\/\//i.test(href)) return "";
			return `<a href="${href.replace(/"/g, "&quot;")}" target="_blank" rel="noopener noreferrer">`;
		}
		return `<${closing}${tag}>`;
	});
	output = output.replace(/<p>\s*<\/p>/gi, "");
	output = output.replace(/(<br\s*\/?>\s*){3,}/gi, "<br><br>");
	return output.trim();
}
//#endregion
//#region src/index.ts
/**
* 继续教育会话（内存里，进程重启就清）。
*
* 重启后访问接口时用本机存的账号密码自动重登 —— 见 overview 路由。
*/
let jxjySession = null;
/** gxk（公需课）站点的 OAuth 会话缓存。 */
let gxkSession = null;
/** 继续教育接口用的 UA。 */
const JXJY_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36";
/**
* 确保拿到 gxk（公需课）站点的会话。
*
* ## 为什么缓存
*
* OAuth 走一次要三个 HTTP 往返（authorize → callback），
* 而发票列表、发票下载可能连着点好几次。缓存住，第一次换完就一直用。
*
* ## 什么时候失效
*
* gxk 那边的会话过期后，请求会 302 到 /login —— 调用方看到这个
* 错误就把缓存清掉（见下面的 catch 分支）。
*/
async function ensureGxkSession(ctx) {
	if (gxkSession !== null) return gxkSession;
	gxkSession = await refreshGxkSession();
	ctx.logger.warn("gxk session created");
	return gxkSession;
}
/**
* 「需要先登录继续教育平台」。
*
* ## 为什么要一个专门的类型
*
* 原来用字符串匹配判断是否未登录：
*
*     if (message.includes('过期') || message.includes('失效')) → need-login
*
* 但「没有凭据」抛的是「请先登录继续教育平台。」—— 不含这两个词，
* 于是被当成普通错误，前端显示红框 + 重试按钮，点了还是同样结果，
* **死循环进不到登录表单**（用户实测）。
*
* 用类型判断就不会因为改措辞而失效。
*/
var JxjyLoginRequiredError = class extends Error {
	constructor(message = "请先登录继续教育平台。") {
		super(message);
		this.name = "JxjyLoginRequiredError";
	}
};
/**
* 用本机存的账号密码重新登录 jxjy。
*
* 没有凭据就抛错（前端会退回登录表单）。
*/
async function reloginJxjy() {
	const saved = await readXjbtCredentials(path.join(os.homedir(), ".dsh", "profiles", "desktop"));
	if (saved === void 0) throw new JxjyLoginRequiredError();
	const session = await loginJxjy(saved.account, saved.password);
	jxjySession = session;
	gxkSession = null;
	yxSessions.clear();
	return session;
}
/**
* 用 jxjy 会话做一个请求，**会话过期时自动重登并重试一次**。
*
* ## 为什么
*
* apiToken 有有效期。原来过期就直接让前端退回登录表单，
* 可账号密码明明存在本机 —— 老师还得重新输一遍，莫名其妙。
*
* 现在：过期 → 用存的凭据重登 → 重放请求。
* 只有密码真的改了才需要老师动手。
*/
async function withJxjySession(ctx, run) {
	let session = jxjySession;
	if (session === null) try {
		session = await reloginJxjy();
	} catch (error) {
		if (error instanceof JxjyLoginRequiredError) throw error;
		throw new JxjyLoginRequiredError(error instanceof Error ? error.message : void 0);
	}
	try {
		return await run(session);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		if (!message.includes("过期") && !message.includes("失效")) throw error;
		ctx.logger.warn("jxjy session expired, re-logging in");
		jxjySession = null;
		session = await reloginJxjy();
		return await run(session);
	}
}
/**
* 每个站点的 OAuth 会话缓存。
*
* 公需课（gxk）和专业课（zyk）是**两套会话** —— OAuth 的
* projectId 不同（005 / 002），cookie 不通用。
*/
const yxSessions = /* @__PURE__ */ new Map();
/**
* 拿某个站点的会话（先看缓存，没有就 OAuth 换一个）。
*
* @param host 站点域名
*/
async function ensureYxSession(ctx, host) {
	const cached = yxSessions.get(host);
	if (cached !== void 0) return cached;
	if (jxjySession === null) await reloginJxjy();
	const session = jxjySession;
	if (session === null) throw new Error("请先登录继续教育平台。");
	const created = await authorizeYx(session, await fetchIdCard(session), host);
	yxSessions.set(host, created);
	ctx.logger.warn("yx session created for %s", host);
	return created;
}
/** 丢掉某个站点的会话缓存。 */
function dropYxSession(host) {
	yxSessions.delete(host);
}
/**
* 拉某个站点的考试统计，**会话失效时自动重授权并重试一次**。
*
* @param host 站点域名
*/
async function fetchExamForHost(ctx, host) {
	const makeRequest = async (cookie) => {
		const url = "http://" + host + "/train/cms/paper/find-paper-list.gson?pageNo=1&pageSize=9999&cmsType=9&mathRandom=" + String(Math.random());
		const r = await fetch(url, {
			headers: {
				"user-agent": JXJY_USER_AGENT,
				cookie,
				referer: "http://" + host + "/my/exam",
				"x-requested-with": "XMLHttpRequest",
				accept: "application/json, text/javascript, */*; q=0.01"
			},
			redirect: "manual"
		});
		return {
			status: r.status,
			read: async () => await r.json().then(parseExamStats)
		};
	};
	let response = await makeRequest((await ensureYxSession(ctx, host)).cookie);
	if (response.status === 200) return await response.read();
	if (response.status !== 401 && response.status !== 402 && response.status !== 403) throw new Error("拉考试信息失败（HTTP " + String(response.status) + "）");
	ctx.logger.warn("exam session expired for %s (HTTP %s)", host, response.status);
	dropYxSession(host);
	response = await makeRequest((await ensureYxSession(ctx, host)).cookie);
	if (response.status !== 200) {
		dropYxSession(host);
		throw new Error("拉考试信息失败（HTTP " + String(response.status) + "）");
	}
	return await response.read();
}
/** 重新走一遍 OAuth（不看缓存）。 */
async function refreshGxkSession() {
	if (jxjySession === null) throw new Error("请先登录继续教育平台。");
	const idCard = await fetchIdCard(jxjySession);
	return await authorizeYx(jxjySession, idCard, GXK_HOST);
}
/**
* 用 gxk 会话发一个请求，**会话失效时自动重授权并重试一次**。
*
* ## 为什么需要这个
*
* OAuth 换来的 JSESSIONID 会过期。如果只用缓存，
* 老师隔一会儿再点「下载发票」就会看到
* 「拉发票列表失败（HTTP 402）」—— 而 402 这个码
* 看起来像「没付钱」，根本想不到是会话过期。
*
* ## 哪些状态码算「会话失效」
*
*   401  缺 Referer 或未登录
*   402  这个站点用它表示 JSESSIONID 无效（实测）
*   403  无权限
*
* 拿到这三个就清缓存、重新 OAuth、重放一次请求。
* 第二次还失败就抛出去 —— 那时多半是真出问题了。
*
* @param makeRequest 用 cookie 构造请求的函数
*/
async function withGxkSession(ctx, makeRequest) {
	let session = await ensureGxkSession(ctx);
	let response = await makeRequest(session.cookie);
	if (response.status !== 401 && response.status !== 402 && response.status !== 403) return await response.read();
	ctx.logger.warn("gxk session expired (HTTP %s), refreshing", response.status);
	gxkSession = null;
	session = await refreshGxkSession();
	response = await makeRequest(session.cookie);
	if (response.status === 401 || response.status === 402 || response.status === 403) {
		gxkSession = null;
		throw new Error("继续教育学习平台的登录已过期，请重新登录。");
	}
	return await response.read();
}
const connectorsEndpoint = CODEX_UI_API_ENDPOINTS.connectors;
const navLinksEndpoint = CODEX_UI_API_ENDPOINTS.navLinks;
const dependenciesEndpoint = CODEX_UI_API_ENDPOINTS.dependencies;
const explorerEndpoint = CODEX_UI_API_ENDPOINTS.openInExplorer;
const preferencesEndpoint = CODEX_UI_API_ENDPOINTS.preferences;
const sessionMoveEndpoint = CODEX_UI_API_ENDPOINTS.sessionMove;
const timetableEndpoint = CODEX_UI_API_ENDPOINTS.timetable;
const timetableTermsEndpoint = CODEX_UI_API_ENDPOINTS.timetableTerms;
const jwSessionEndpoint = CODEX_UI_API_ENDPOINTS.jwSession;
const jwCredentialsEndpoint = CODEX_UI_API_ENDPOINTS.jwCredentials;
const gradesEndpoint = CODEX_UI_API_ENDPOINTS.grades;
const studentYibanEndpoint = CODEX_UI_API_ENDPOINTS.studentYiban;
const studentLocalEndpoint = CODEX_UI_API_ENDPOINTS.studentCloud;
const classTimetableEndpoint = CODEX_UI_API_ENDPOINTS.classTimetable;
const classCascadeEndpoint = CODEX_UI_API_ENDPOINTS.classCascade;
const roomTimetableEndpoint = CODEX_UI_API_ENDPOINTS.roomTimetable;
const teacherTimetableEndpoint = CODEX_UI_API_ENDPOINTS.teacherTimetable;
const lessonDesignSessionEndpoint = CODEX_UI_API_ENDPOINTS.lessonDesignSession;
const timetablePdfEndpoint = CODEX_UI_API_ENDPOINTS.timetablePdf;
const yibanLoginEndpoint = CODEX_UI_API_ENDPOINTS.yibanLogin;
const yibanLeaveEndpoint = CODEX_UI_API_ENDPOINTS.yibanLeave;
const xsgAuthEndpoint = CODEX_UI_API_ENDPOINTS.xiaoshigongAuth;
const maxPreferencesBodyBytes = 32768;
/**
* 课表导出请求体上限。
*
* 每张课表的打印 HTML 约 8~22KB（满课时更大），一次批量导出几十张
* 很容易超过偏好接口的 32KB 上限，从而被误报成「课表内容过大」。
* 这里单独给一个更宽的上限：16MB 足够放上百张课表，又不至于让
* 恶意请求撑爆内存。
*/
const maxTimetablePdfBodyBytes = 16777216;
function headerValue(headers, name) {
	const value = headers[name];
	if (typeof value === "string") return value;
	if (Array.isArray(value)) return value[0];
}
/** 把安装错误收成可给浏览器看的文案：我们自己的中文说明保留，带本地路径的底层错误脱敏。 */
function publicDependencyError(error) {
	const message = error instanceof Error ? error.message : "依赖管理暂不可用。";
	if (/[A-Za-z]:[\\/]|\/(?:home|root|Users|var|tmp)\//.test(message)) return "依赖管理暂不可用，请查看服务端日志。";
	return message;
}
var RequestBodyTooLargeError = class extends Error {};
/** 有界读取 Node HTTP body；偏好接口只接受很小的 JSON。 */
async function readRequestBody(request, maxBytes = maxPreferencesBodyBytes) {
	return (await readRawBody(request, maxBytes)).toString("utf8");
}
/**
* 读原始字节（不转 UTF-8）。
*
* 用于转发 multipart 上传（Excel 导入、照片批量上传）——
* 那些请求体是二进制，`toString('utf8')` 会把图片数据毁掉。
*/
async function readRawBody(request, maxBytes = maxPreferencesBodyBytes) {
	const declared = Number(headerValue(request.headers ?? {}, "content-length"));
	if (Number.isFinite(declared) && declared > maxBytes) throw new RequestBodyTooLargeError("请求体过大。");
	if (request[Symbol.asyncIterator] === void 0) return Buffer.alloc(0);
	const chunks = [];
	let length = 0;
	for await (const chunk of request) {
		const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		length += buffer.length;
		if (length > maxBytes) throw new RequestBodyTooLargeError("请求体过大。");
		chunks.push(buffer);
	}
	return Buffer.concat(chunks);
}
/**
* 把 JSON 请求转发给云端，**原样返回二进制响应**。
*
* 和 `forwardJsonUpload` 的区别：那个要把 base64 转成 multipart 再发；
* 这个直接发 JSON（云端的 `/import/export` 就是这么定义的），
* 拿到 zip 字节后原样回给前端。
*
* **必须读 arrayBuffer 不能读 text** —— zip 是二进制，
* 按 UTF-8 解码会把文件毁掉（Excel 报「文件已损坏」，踩过）。
*/
async function forwardCloudJson(path, body) {
	const config = readCloudConfig();
	const headers = { "content-type": "application/json" };
	const authToken = await resolveHostAuthToken(config);
	if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
	try {
		const upstream = await fetch(`${config.baseUrl}/api${path}`, {
			method: "POST",
			headers,
			body: JSON.stringify(body),
			signal: AbortSignal.timeout(18e4)
		});
		const bytes = Buffer.from(await upstream.arrayBuffer());
		const outHeaders = {
			"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
			"content-length": String(bytes.byteLength),
			"cache-control": "no-store"
		};
		const disposition = upstream.headers.get("content-disposition");
		if (disposition !== null) outHeaders["content-disposition"] = disposition;
		for (const name of ["x-photo-count", "x-photo-missing"]) {
			const value = upstream.headers.get(name);
			if (value !== null) outHeaders[name] = value;
		}
		return {
			status: upstream.status,
			headers: outHeaders,
			body: bytes
		};
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		return {
			status: 502,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: Buffer.from(JSON.stringify({ error: `连不上云端：${message}` }))
		};
	}
}
/**
* 把 base64 上传（JSON 体）转成 multipart 发给云端。
*
* ## 为什么是这条路径
*
* 前端 → Host 走 JSON（`{filename, data: base64}`），
* Host → 云端 走 multipart（云端接口就是这么定义的，python-multipart 解析）。
*
* 反过来（前端直接发 multipart）实测在 Host 这层会挂住，
* 所以中间做一次转换。
*
* 照片批量上传时 `files` 是数组，每个元素 `{filename, data}`。
*/
/**
* 取 Host 请求云端时该用的 token。
*
* ## 为什么要有这个函数
*
* 小石工账号的 token 存在**会话文件**（`.dsh-xiaoshigong-session.json`），
* 而 `cloud-config.json` 里那个 `token` 字段是早期占位，**恒为空**。
*
* 只读 `config.token` 的地方，请求发到云端就没有身份，一律 401，
* 界面上表现为用户「明明登录了却说请先登录」。
*
* 这个坑已经出现过三次（`forwardMultipart`、`/status`、`forwardJsonUpload`），
* 所以把取 token 的逻辑收成一个函数 ——
* **凡是 Host 替用户请求云端，都必须经过这里。**
*/
async function resolveHostAuthToken(config) {
	const session = await readXsgSession().catch(() => void 0);
	if (session !== void 0 && session.token !== "") return session.token;
	return config.token;
}
async function forwardJsonUpload(path, body) {
	const config = readCloudConfig();
	const entries = [];
	if (typeof body.data === "string") entries.push({
		filename: typeof body.filename === "string" ? body.filename : "upload.xlsx",
		data: body.data
	});
	if (Array.isArray(body.files)) {
		for (const item of body.files) if (item !== null && typeof item === "object") {
			const record = item;
			if (typeof record.data === "string") entries.push({
				filename: typeof record.filename === "string" ? record.filename : "file",
				data: record.data
			});
		}
	}
	if (entries.length === 0) return {
		status: 400,
		headers: { "content-type": "application/json; charset=utf-8" },
		body: Buffer.from(JSON.stringify({
			ok: false,
			error: "没有收到文件内容。"
		}))
	};
	const fieldName = path === "/import/photos" ? "files" : "file";
	const form = new FormData();
	for (const entry of entries) {
		const buffer = Buffer.from(entry.data, "base64");
		const name = entry.filename;
		const type = name.toLowerCase().endsWith(".png") ? "image/png" : name.toLowerCase().endsWith(".webp") ? "image/webp" : name.toLowerCase().endsWith(".bmp") ? "image/bmp" : name.toLowerCase().endsWith(".jpg") || name.toLowerCase().endsWith(".jpeg") ? "image/jpeg" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
		form.append(fieldName, new Blob([new Uint8Array(buffer)], { type }), name);
	}
	if (Array.isArray(body.failedRows)) form.append("failed_rows", JSON.stringify(body.failedRows));
	if (typeof body.mode === "string" && body.mode !== "") form.append("mode", body.mode);
	if (body.dryRun === true) form.append("dry_run", "1");
	const headers = {};
	const uploadToken = await resolveHostAuthToken(config);
	if (uploadToken !== "") headers.authorization = `Bearer ${uploadToken}`;
	try {
		const upstream = await fetch(`${config.baseUrl}/api${path}`, {
			method: "POST",
			headers,
			body: form,
			signal: AbortSignal.timeout(18e4)
		});
		const bytes = Buffer.from(await upstream.arrayBuffer());
		const outHeaders = {
			"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
			"cache-control": "no-store"
		};
		const disposition = upstream.headers.get("content-disposition");
		if (disposition !== null) outHeaders["content-disposition"] = disposition;
		return {
			status: upstream.status,
			headers: outHeaders,
			body: bytes
		};
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		return {
			status: 502,
			headers: { "content-type": "application/json; charset=utf-8" },
			body: Buffer.from(JSON.stringify({
				ok: false,
				error: `连不上云端：${message}`
			}))
		};
	}
}
/**
* 把 multipart 上传原样转发给云端。
*
* **注意**：这条路径实测在 DSH 的 Host 层会挂住（请求根本到不了这里），
* 现在前端改成 base64 + JSON，走 forwardJsonUpload。
* 这里保留着，万一以后 Host 支持了 multipart 可以直接切回来。
*
* ## 做什么
*
*   1. 读原始字节（上限 200 MB）
*   2. 原样 POST 到云端的对应路径，**带上原来的 content-type**
*      （boundary 在 content-type 里，必须一起转发）
*   3. 把云端的响应（状态码 + 头 + 体）原样回给前端
*
* 转发而不是让前端直连云端，是为了让云端地址只在 Host 一处配置。
*/
async function forwardMultipart(request, response, mode, contentType) {
	const path = {
		"import-apply": "/import/apply",
		"import-error-report": "/import/error-report",
		"import-photos": "/import/photos"
	}[mode];
	if (path === void 0) {
		response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
		response.end(JSON.stringify({
			ok: false,
			error: `未知的上传类型：${mode}`
		}));
		return;
	}
	const config = readCloudConfig();
	let body;
	try {
		body = await readRawBody(request, 209715200);
	} catch {
		response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
		response.end(JSON.stringify({
			ok: false,
			error: "上传内容太大（上限 200 MB）"
		}));
		return;
	}
	const headers = { "content-type": contentType };
	const authToken = await resolveHostAuthToken(config);
	if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
	try {
		const upstream = await fetch(`${config.baseUrl}/api${path}`, {
			method: "POST",
			headers,
			body: new Uint8Array(body).buffer,
			signal: AbortSignal.timeout(18e4)
		});
		const buffer = Buffer.from(await upstream.arrayBuffer());
		const outHeaders = {
			"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
			"content-length": String(buffer.byteLength),
			"cache-control": "no-store"
		};
		const disposition = upstream.headers.get("content-disposition");
		if (disposition !== null) outHeaders["content-disposition"] = disposition;
		response.writeHead(upstream.status, outHeaders);
		response.end(buffer);
	} catch (cause) {
		const message = cause instanceof Error ? cause.message : String(cause);
		response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
		response.end(JSON.stringify({
			ok: false,
			error: `连不上云端：${message}`
		}));
	}
}
/**
* 所有业务 REST 依赖 connection >=0.1.2-rc.1 的 Host/Origin/Fetch Metadata 与登录检查。
* 必须在读取请求体及执行副作用前调用；不得将 undefined 以外的拒绝结果当作放行。
* 发布包信任边界由 tests/business-rest-auth.assert.ts 的真实宿主契约用例验证。
*/
function authenticateBusinessRequest(ctx, request, response, errorBody = (_status, message) => ({ error: message })) {
	const reject = (status, message) => {
		response.writeHead(status, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		});
		response.end(JSON.stringify(errorBody(status, message)));
		return false;
	};
	try {
		const connection = ctx.get("connection");
		if (typeof connection?.requestRejection !== "function") {
			ctx.logger.warn("Codex UI 业务 REST 认证不可用：缺少 connection.requestRejection。");
			return reject(503, "宿主认证服务暂不可用。");
		}
		const rejection = connection.requestRejection(request);
		if (rejection !== void 0) return reject(rejection, rejection === 401 ? "请先登录 DSH。" : "已拒绝不可信或跨站请求。");
		return true;
	} catch (error) {
		const reason = error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
		ctx.logger.warn("Codex UI 业务 REST 认证调用失败：%s", reason);
		return reject(503, "宿主认证服务暂不可用。");
	}
}
const inject = [
	"webServer",
	"agents",
	"tools",
	"workspaceRegistry",
	"sessions",
	"sessionPersistence",
	"llm",
	"agentDefaultModel",
	"attachments"
];
function sessionMoveStatus(error) {
	if (!(error instanceof SessionMoveError)) return 500;
	if (error.code === "session-move/invalid-request") return 400;
	if (error.code === "session-move/session-not-found" || error.code === "session-move/workspace-not-found") return 404;
	if (error.code === "session-move/service-unavailable") return 503;
	if (error.code === "session-move/zstd-unavailable") return 501;
	if (error.code === "session-move/busy" || error.code === "session-move/subagent-unsupported" || error.code === "session-move/accounting-invalid" || error.code === "session-move/destination-occupied") return 409;
	return 500;
}
function publicSessionMoveError(error) {
	const code = error instanceof SessionMoveError ? error.code : "session-move/failed";
	return {
		code,
		error: {
			"session-move/invalid-request": "会话或目标项目标识无效。",
			"session-move/session-not-found": "该会话没有可迁移的持久化记录。",
			"session-move/workspace-not-found": "目标项目不存在。",
			"session-move/service-unavailable": "宿主暂时无法安全移动活跃会话。",
			"session-move/subagent-unsupported": "子代理会话不能移动到其他项目。",
			"session-move/busy": "该会话正在移动，请稍后重试。",
			"session-move/accounting-invalid": "会话当前的项目归属不一致，无法安全移动。",
			"session-move/destination-occupied": "目标项目已经存在同名会话工件。",
			"session-move/zstd-unavailable": "当前运行环境不支持该会话的存储格式。",
			"session-move/rollback-failed": "移动失败，自动恢复未完整完成，请查看服务端日志。"
		}[code] ?? "暂时无法移动该会话，请稍后重试。"
	};
}
function sessionMoveAuthenticationError(status, error) {
	return {
		ok: false,
		code: status === 401 ? "session-move/unauthorized" : status === 403 ? "session-move/forbidden" : "session-move/service-unavailable",
		error
	};
}
/**
* 课表数据缓存：四个课表视图共用。
*
* 进程内、5 分钟 TTL、LRU 上限 400 条。用户点「刷新」时带 bypass=1 绕过。
*/
const timetableCache = new TimetableCache();
/**
* 带缓存地读取课表并写响应。
*
* 抽出来是因为教师/班级/场地三条路由的取数、缓存、错误处理完全同构，
* 复制三遍容易改漏一处。
*
* 只缓存成功结果：失败若也缓存，一次网络抖动会让错误停留 5 分钟。
*/
async function respondWithCachedTimetable(ctx, request, response, scope, url, load, label) {
	const bypass = url.searchParams.get("bypass") === "1";
	const key = cacheKeyFrom(scope, url.searchParams, ["bypass", "t"]);
	if (!bypass) {
		const cached = timetableCache.get(key);
		if (cached !== void 0) {
			response.writeHead(200, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store",
				"x-dcu-cache": "hit"
			});
			response.end(request.method === "HEAD" ? void 0 : JSON.stringify(cached));
			return;
		}
	}
	try {
		const payload = await load();
		timetableCache.set(key, payload);
		response.writeHead(200, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			"x-dcu-cache": bypass ? "bypass" : "miss"
		});
		response.end(request.method === "HEAD" ? void 0 : JSON.stringify(payload));
	} catch (error) {
		const missing = error instanceof JwCredentialsMissingError;
		const message = error instanceof Error ? error.message : `${label}暂不可用。`;
		if (!missing) ctx.logger.warn(`${label} endpoint failed: %s`, message);
		response.writeHead(missing ? 428 : 503, {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		});
		response.end(JSON.stringify({
			ok: false,
			needsCredentials: missing,
			error: message
		}));
	}
}
/**
* 注册一条业务路由，失败时只记日志、不抛错。 *
* 为什么需要：路由注册发生在插件 apply() 阶段，一旦这里抛出，
* 会连带影响宿主启动。曾经出现过一次「启动失败、卸载重装才恢复」，
* 虽然最终判断与插件无关（报错是 Web authentication failed，
* 且同一份代码随后能正常启动），但启动失败的代价太大，
* 因此给新增路由加一层保险：注册失败时插件其余部分照常工作，
* 只是这条接口返回 503，界面上能看到「服务不可用」而不是整个应用起不来。
*/
/**
* 往响应里写 JSON。
*
* 很多路由都要干这件事（算 content-length、设 header、写 body），
* 重复十几遍容易漏 `content-length`（会让浏览器等满才渲染）。
*/
function sendJsonBody(response, status, body) {
	const payload = Buffer.from(JSON.stringify(body), "utf8");
	response.writeHead(status, {
		"content-type": "application/json; charset=utf-8",
		"content-length": String(payload.byteLength),
		"cache-control": "no-store"
	});
	response.end(payload);
}
function registerRouteSafely(ctx, host, label, route) {
	try {
		return host.webServer.register(route);
	} catch (error) {
		ctx.logger.warn(`业务路由注册失败（${label}），该接口将不可用：%s`, error);
		return () => {};
	}
}
/**
* 首页导航接口：读缓存 / 手动刷新。
*
* 抓取放在 Host 而不是浏览器：导航站没有 CORS 头，页面里直接抓会被拦；
* 而且抓 60 条链接要十几秒，放在 Host 才不会卡住界面。
*
* 「刷新」是**老师主动点**才跑（首页默认读内置快照），
* 失败时保留上次数据并返回 503，界面只会把时间戳标红，不会变空白。
*/
function registerNavLinksRoute(ctx, host) {
	ctx.effect(() => registerRouteSafely(ctx, host, "nav-links", {
		kind: "exact",
		path: navLinksEndpoint,
		handler: async (request, response) => {
			if (!authenticateBusinessRequest(ctx, request, response)) return;
			const send = (status, body) => {
				const payload = JSON.stringify(body);
				response.writeHead(status, {
					"content-type": "application/json; charset=utf-8",
					"content-length": String(Buffer.byteLength(payload)),
					"cache-control": "no-store"
				});
				response.end(payload);
			};
			try {
				if (request.method === "GET" || request.method === "HEAD") {
					send(200, { catalog: await readCachedCatalog() });
					return;
				}
				if (request.method === "POST") {
					const previous = await readCachedCatalog();
					const fresh = inheritIcons(await scrapeNavCatalog(), previous);
					await writeCachedCatalog(fresh).catch((error) => {
						ctx.logger.warn("导航缓存写入失败（本次结果仍会返回）：%s", error);
					});
					send(200, { catalog: fresh });
					return;
				}
				response.writeHead(405, { allow: "GET, HEAD, POST" });
				response.end();
			} catch (error) {
				ctx.logger.warn("首页导航刷新失败：%s", error);
				send(503, { error: "导航站点暂时抓不到，已保留上次数据。" });
			}
		}
	}));
}
/** 提供不泄露地址、命令和凭证的连接器目录。 */
function apply(ctx) {
	registerOnboardingSettings(ctx);
	registerTeachingPlanSkill(ctx);
	const host = hostServices(ctx);
	registerNavLinksRoute(ctx, host);
	ctx.effect(() => {
		const foregroundExplorer = new ForegroundExplorer();
		foregroundExplorer.warmup().catch((error) => ctx.logger.warn("foreground explorer warmup failed: %s", error));
		const disposeConnectors = host.webServer.register({
			kind: "exact",
			path: connectorsEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405);
					response.end();
					return;
				}
				try {
					const sessionId = new URL(request.url ?? "/", "http://localhost").searchParams.get("sessionId");
					const scope = sessionId === null ? void 0 : host.agents.get(sessionId);
					const connectors = /* @__PURE__ */ new Map();
					for (const tool of host.tools.schemas(scope)) {
						const match = /^mcp__([A-Za-z0-9_-]+?)__(.+)$/.exec(tool.name);
						if (match === null) continue;
						const [, serverName, toolName] = match;
						const tools = connectors.get(serverName) ?? [];
						tools.push({
							name: toolName,
							description: tool.description ?? ""
						});
						connectors.set(serverName, tools);
					}
					const payload = [...connectors].sort(([a], [b]) => a.localeCompare(b)).map(([name, tools]) => ({
						name,
						tools
					}));
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(request.method === "HEAD" ? void 0 : JSON.stringify({ connectors: payload }));
				} catch {
					response.writeHead(503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: "连接器目录暂不可用。" }));
				}
			}
		});
		const disposeDependencies = host.webServer.register({
			kind: "exact",
			path: dependenciesEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const url = new URL(request.url ?? "/", "http://localhost");
				try {
					if (request.method === "GET") {
						if (url.searchParams.get("action") === "capabilities") {
							const capabilities = { officialTurnNavigator: await runtimeSupportsOfficialTurnNavigator(resolveDependencyRuntime(ctx)) };
							response.writeHead(200, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({ capabilities }));
							return;
						}
						if (url.searchParams.get("action") === "progress") {
							response.writeHead(200, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({ progress: installProgressSnapshot() }));
							return;
						}
						const dependencies = await dependencyStatuses(resolveDependencyRuntime(ctx));
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ dependencies }));
						return;
					}
					if (request.method === "POST") {
						if (url.searchParams.get("action") === "update-all") {
							const runtime = resolveDependencyRuntime(ctx);
							const notifyParent = canRequestParentReload(runtime);
							const autoReload = runtime.environmentKind === "desktop" || notifyParent;
							let restartAfterResponse = false;
							const { dependencies, updatedCount } = await updateAllDependencies(() => {
								restartAfterResponse = notifyParent;
								return restartAfterResponse;
							}, runtime);
							response.writeHead(200, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({
								dependencies,
								restartRequired: updatedCount > 0,
								autoReload
							}));
							if (restartAfterResponse) scheduleParentPluginReload();
							return;
						}
						const runtime = resolveDependencyRuntime(ctx);
						const notifyParent = canRequestParentReload(runtime);
						const autoReload = runtime.environmentKind === "desktop" || notifyParent;
						let restartAfterResponse = false;
						const dependencies = await installDependency(url.searchParams.get("dependency"), () => {
							restartAfterResponse = notifyParent;
							return restartAfterResponse;
						}, runtime);
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							dependencies,
							restartRequired: true,
							autoReload
						}));
						if (restartAfterResponse) scheduleParentPluginReload();
						return;
					}
					response.writeHead(405);
					response.end();
				} catch (error) {
					ctx.logger.warn("dependencies endpoint failed: %s", error);
					response.writeHead(503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: publicDependencyError(error) }));
				}
			}
		});
		const disposePreferences = host.webServer.register({
			kind: "exact",
			path: preferencesEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					if (request.method === "GET" || request.method === "HEAD") {
						const preferences = await readWorkspacePreferences();
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(request.method === "HEAD" ? void 0 : JSON.stringify(preferences));
						return;
					}
					if (request.method === "PUT") {
						const body = JSON.parse(await readRequestBody(request));
						const record = body !== null && typeof body === "object" ? body : void 0;
						const pinnedWorkspaceIds = record === void 0 ? void 0 : parsePinnedWorkspaceIds(record.pinnedWorkspaceIds);
						const existing = await readWorkspacePreferences();
						const workspaceGroups = record === void 0 ? void 0 : "workspaceGroups" in record ? parseStoredWorkspaceGroups(record.workspaceGroups) : existing.workspaceGroups;
						const introducesTitleConflict = workspaceGroups?.some((group) => !existing.workspaceGroups.some((previous) => previous.id === group.id && previous.title === group.title) && workspaceGroups.some((other) => other.id !== group.id && other.title.toLowerCase() === group.title.toLowerCase())) === true;
						if (pinnedWorkspaceIds === void 0 || workspaceGroups === void 0 || introducesTitleConflict) {
							response.writeHead(400, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({ error: "工作区偏好格式无效。" }));
							return;
						}
						await writeWorkspacePreferences(pinnedWorkspaceIds, workspaceGroups);
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							version: 2,
							pinnedWorkspaceIds,
							workspaceGroups,
							exists: true
						}));
						return;
					}
					response.writeHead(405, { allow: "GET, HEAD, PUT" });
					response.end();
				} catch (error) {
					if (error instanceof RequestBodyTooLargeError) {
						response.writeHead(413, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ error: "请求体过大。" }));
						return;
					}
					if (error instanceof SyntaxError) {
						response.writeHead(400, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ error: "置顶偏好格式无效。" }));
						return;
					}
					ctx.logger.warn("preferences endpoint failed: %s", error);
					response.writeHead(503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: "置顶偏好暂不可用。" }));
				}
			}
		});
		const disposeSessionMove = host.webServer.register({
			kind: "exact",
			path: sessionMoveEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response, sessionMoveAuthenticationError)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				try {
					const body = JSON.parse(await readRequestBody(request));
					const record = body !== null && typeof body === "object" ? body : void 0;
					const sessionId = typeof record?.sessionId === "string" ? record.sessionId.trim() : "";
					const targetWorkspaceId = typeof record?.targetWorkspaceId === "string" ? record.targetWorkspaceId.trim() : "";
					const result = await moveSessionToWorkspace(host, sessionId, targetWorkspaceId);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: true,
						result
					}));
				} catch (error) {
					if (error instanceof RequestBodyTooLargeError) {
						response.writeHead(413, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: false,
							code: "session-move/invalid-request",
							error: "请求体过大。"
						}));
						return;
					}
					if (error instanceof SyntaxError) {
						response.writeHead(400, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: false,
							code: "session-move/invalid-request",
							error: "请求格式无效。"
						}));
						return;
					}
					ctx.logger.warn("session move failed: %s", error);
					const payload = publicSessionMoveError(error);
					response.writeHead(sessionMoveStatus(error), {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						...payload
					}));
				}
			}
		});
		const disposeExplorer = host.webServer.register({
			kind: "exact",
			path: explorerEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				if (process.platform !== "win32") {
					response.writeHead(501, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: "当前平台使用系统默认打开方式。" }));
					return;
				}
				try {
					const body = JSON.parse(await readRequestBody(request));
					if (typeof body.path !== "string" || body.path.trim() === "") {
						response.writeHead(400, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ error: "目录路径无效。" }));
						return;
					}
					const authorizedPath = authorizedExplorerWorkspacePath(body.path, host.workspaceRegistry.list().map((workspace) => workspace.path));
					if (authorizedPath === void 0) {
						response.writeHead(403, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({ error: "仅允许打开已注册的工作区目录。" }));
						return;
					}
					await foregroundExplorer.open(authorizedPath);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						opened: true,
						foreground: true
					}));
				} catch (error) {
					ctx.logger.warn("foreground explorer open failed: %s", error);
					response.writeHead(error instanceof SyntaxError ? 400 : 503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ error: error instanceof SyntaxError ? "目录路径格式无效。" : "无法在前台打开资源管理器。" }));
				}
			}
		});
		const disposeTimetable = host.webServer.register({
			kind: "exact",
			path: timetableEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				try {
					const payload = await jwSession.timetable(void 0, url.searchParams.get("xnm") ?? void 0, url.searchParams.get("xqm") ?? void 0);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(request.method === "HEAD" ? void 0 : JSON.stringify(payload));
				} catch (error) {
					const missing = error instanceof JwCredentialsMissingError;
					const message = error instanceof Error ? error.message : "教务系统暂不可用。";
					if (!missing) ctx.logger.warn("timetable endpoint failed: %s", message);
					response.writeHead(missing ? 428 : 503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						needsCredentials: missing,
						error: message
					}));
				}
			}
		});
		const disposeTimetableTerms = host.webServer.register({
			kind: "exact",
			path: timetableTermsEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				try {
					const options = await jwSession.terms(void 0);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(request.method === "HEAD" ? void 0 : JSON.stringify({
						ok: true,
						...options
					}));
				} catch (error) {
					const missing = error instanceof JwCredentialsMissingError;
					const message = error instanceof Error ? error.message : "教务系统暂不可用。";
					if (!missing) ctx.logger.warn("timetable terms endpoint failed: %s", message);
					response.writeHead(missing ? 428 : 503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						needsCredentials: missing,
						error: message
					}));
				}
			}
		});
		const disposeJwSession = host.webServer.register({
			kind: "exact",
			path: jwSessionEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					if (request.method === "GET" || request.method === "HEAD") {
						const status = await jwSession.status();
						response.writeHead(200, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(request.method === "HEAD" ? void 0 : JSON.stringify({
							ok: true,
							...status
						}));
						return;
					}
					if (request.method === "POST") {
						const body = JSON.parse(await readRequestBody(request));
						const record = body !== null && typeof body === "object" ? body : {};
						if (typeof record["password"] !== "string" || record["password"] === "") {
							const saved = await readJwCredentials();
							if (saved !== void 0) {
								record["password"] = saved.password;
								if (typeof record["username"] !== "string" || record["username"].trim() === "") record["username"] = saved.username;
							}
						}
						const credentials = parseJwCredentials(record);
						if (credentials === void 0) {
							response.writeHead(400, {
								"content-type": "application/json; charset=utf-8",
								"cache-control": "no-store"
							});
							response.end(JSON.stringify({
								ok: false,
								error: "账号或密码格式无效。",
								detail: {
									username: String(record["username"] ?? ""),
									passwordLength: String(record["password"] ?? "").length
								}
							}));
							return;
						}
						const result = await jwSession.loginWith(credentials);
						if (result.loggedIn) await writeJwCredentials(credentials);
						response.writeHead(result.loggedIn ? 200 : 401, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: result.loggedIn,
							...result
						}));
						return;
					}
					response.writeHead(405, { allow: "GET, HEAD, POST" });
					response.end();
				} catch (error) {
					const message = error instanceof Error ? error.message : "教务系统暂不可用。";
					ctx.logger.warn("jw-session endpoint failed: %s", message);
					response.writeHead(error instanceof SyntaxError ? 400 : 503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						error: message
					}));
				}
			}
		});
		const disposeGrades = registerRouteSafely(ctx, host, "grades", {
			kind: "exact",
			path: gradesEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const send = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const mode = url.searchParams.get("mode") ?? "page";
				const text = (key) => url.searchParams.get(key) ?? "";
				const filter = {
					termFrom: text("termFrom"),
					termTo: text("termTo"),
					campus: text("campus"),
					college: text("college"),
					grade: text("grade"),
					major: text("major"),
					classNames: text("className").split(",").map((item) => item.trim()).filter((item) => item !== ""),
					statusKind: text("statusKind"),
					atSchool: text("atSchool"),
					studentKind: text("studentKind"),
					studentNo: text("studentNo"),
					name: text("name"),
					course: text("course"),
					teacher: text("teacher"),
					graduated: text("graduated") === "1",
					graduationYear: text("graduationYear"),
					failingOnly: text("failingOnly") === "" ? true : text("failingOnly") === "1"
				};
				try {
					const role = text("role") === "" ? "bzr" : text("role");
					if (mode === "roles") {
						send(200, {
							ok: true,
							roles: await jwSession.roles()
						});
						return;
					}
					if (mode === "meta") {
						send(200, {
							ok: true,
							meta: await jwSession.gradesMeta(void 0, role)
						});
						return;
					}
					if (mode === "cascade") {
						send(200, {
							ok: true,
							...await jwSession.gradesCascade(void 0, {
								campus: filter.campus,
								college: filter.college,
								grade: filter.grade,
								major: filter.major,
								includeGraduated: text("includeGraduated") === "1"
							}, role)
						});
						return;
					}
					if (mode === "all") {
						send(200, {
							ok: true,
							...await jwSession.gradesAll(void 0, filter, 3, role)
						});
						return;
					}
					if (mode !== "page") {
						send(400, {
							ok: false,
							error: "未知的查询类型。"
						});
						return;
					}
					const pageNum = Number(url.searchParams.get("pageNum") ?? "1");
					const pageSize = Number(url.searchParams.get("pageSize") ?? "200");
					send(200, {
						ok: true,
						...await jwSession.grades(void 0, filter, Number.isFinite(pageNum) ? pageNum : 1, Number.isFinite(pageSize) && pageSize > 0 ? pageSize : 200, role)
					});
				} catch (error) {
					const missing = error instanceof JwCredentialsMissingError;
					const message = error instanceof Error ? error.message : "成绩查询失败。";
					const timedOut = /超时/.test(message);
					if (!missing) ctx.logger.warn("grades endpoint failed: %s", message);
					send(missing ? 428 : timedOut ? 504 : 503, {
						ok: false,
						needsCredentials: missing,
						timedOut,
						error: message
					});
				}
			}
		});
		const disposeStudentYiban = registerRouteSafely(ctx, host, "student-yiban", {
			kind: "exact",
			path: studentYibanEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const send = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				if (request.method !== "GET" && request.method !== "HEAD" && request.method !== "POST") {
					response.writeHead(405, { allow: "GET, HEAD, POST" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const mode = url.searchParams.get("mode") ?? "colleges";
				const text = (name) => (url.searchParams.get(name) ?? "").trim();
				if (mode === "image") {
					const target = text("url");
					if (target === "") {
						send(400, {
							ok: false,
							error: "缺少图片地址。"
						});
						return;
					}
					let parsed;
					try {
						parsed = new URL(target);
					} catch {
						send(400, {
							ok: false,
							error: "图片地址无效。"
						});
						return;
					}
					if (parsed.hostname !== "yiban.shzvce.cn") {
						send(400, {
							ok: false,
							error: "只允许取易班站点的图片。"
						});
						return;
					}
					const session = await readYibanSession();
					const imageResponse = await fetch(parsed.toString(), { headers: session === void 0 ? {} : { Cookie: session.cookie } });
					if (!imageResponse.ok) {
						send(imageResponse.status, {
							ok: false,
							error: `图片返回 ${imageResponse.status}。`
						});
						return;
					}
					const body = Buffer.from(await imageResponse.arrayBuffer());
					response.writeHead(200, {
						"content-type": imageResponse.headers.get("content-type") ?? "image/jpeg",
						"content-length": String(body.byteLength),
						"cache-control": "no-store"
					});
					response.end(body);
					return;
				}
				try {
					if (mode === "colleges") {
						send(200, {
							ok: true,
							options: await fetchStudentColleges()
						});
						return;
					}
					if (mode === "majors") {
						send(200, {
							ok: true,
							options: await fetchStudentMajors(text("college"))
						});
						return;
					}
					if (mode === "classes") {
						send(200, {
							ok: true,
							options: await fetchStudentClasses(text("major"))
						});
						return;
					}
					if (mode === "students") {
						send(200, {
							ok: true,
							students: await fetchStudentList({
								college: text("college"),
								major: text("major"),
								className: text("className"),
								studentNo: text("studentNo"),
								name: text("name"),
								idCard: text("idCard")
							})
						});
						return;
					}
					if (mode === "row") {
						const id = text("id");
						if (id === "") {
							send(400, {
								ok: false,
								error: "缺少学生 id。"
							});
							return;
						}
						const [row] = await fetchStudentListRows([{
							id,
							name: ""
						}]);
						send(200, {
							ok: true,
							row
						});
						return;
					}
					if (mode === "rows") {
						send(200, {
							ok: true,
							rows: await fetchStudentListRows(await fetchStudentList({
								college: text("college"),
								major: text("major"),
								className: text("className"),
								studentNo: text("studentNo"),
								name: text("name"),
								idCard: text("idCard")
							}))
						});
						return;
					}
					if (mode === "detail") {
						const id = text("id");
						if (id === "") {
							send(400, {
								ok: false,
								error: "缺少学生 id。"
							});
							return;
						}
						let knownGroups;
						/** 列表里算好的照片地址：复用分支不请求主档，照片只能从这里来。 */
						let knownPhotoUrl = "";
						if (request.method === "POST") {
							const raw = await readRequestBody(request, 262144);
							if (raw.trim() !== "") try {
								const parsed = JSON.parse(raw);
								if (Array.isArray(parsed.groups)) knownGroups = parsed.groups;
								if (typeof parsed.photoUrl === "string") knownPhotoUrl = parsed.photoUrl;
							} catch {}
						}
						send(200, {
							ok: true,
							detail: await fetchStudentDetail(id, knownGroups, knownPhotoUrl)
						});
						return;
					}
					send(400, {
						ok: false,
						error: `未知的 mode：${mode}`
					});
				} catch (error) {
					const expired = error instanceof YibanFindStudentSessionExpiredError;
					const message = error instanceof Error ? error.message : "易班学生数据获取失败。";
					if (!expired) ctx.logger.warn("student-yiban endpoint failed: %s", message);
					send(expired ? 428 : 503, {
						ok: false,
						needsYibanLogin: expired,
						error: message
					});
				}
			}
		});
		const localStoreDb = openDatabase();
		const migrateReport = migrateLegacyStudents(localStoreDb);
		if (migrateReport.status === "migrated") ctx.logger.info("本地学生数据已迁移：导入 %d 条，跳过 %d 条", migrateReport.imported, migrateReport.skipped);
		const dictStore = loadDictStore(localStoreDb);
		setDictStore(dictStore);
		try {
			ctx.logger?.info?.("字典数据：%s（来源 %s，%d 个节点）", dictStore.location.file, dictStore.origin, dictStore.data.nodes.length);
			if (dictStore.location.where === "fallback") ctx.logger?.warn?.("插件目录不可写，字典数据已降级到 %s（不跟插件走）", dictStore.location.file);
		} catch {}
		const disposeStudentLocal = registerRouteSafely(ctx, host, "student-local", {
			kind: "exact",
			path: studentLocalEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const send = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				const url = new URL(request.url ?? "/", "http://localhost");
				const mode = url.searchParams.get("mode") ?? "list";
				const id = (url.searchParams.get("id") ?? "").trim();
				try {
					if (request.method === "GET" || request.method === "HEAD") {
						if (mode === "fields") {
							send(200, {
								ok: true,
								fields: STUDENT_FIELDS
							});
							return;
						}
						if (mode === "cloud-status") {
							const config = readCloudConfig();
							const health = await checkHealth();
							send(200, {
								ok: true,
								baseUrl: config.baseUrl,
								reachable: health.ok,
								message: health.message
							});
							return;
						}
						if (mode === "import-template") {
							const config = readCloudConfig();
							const templateToken = await resolveHostAuthToken(config);
							try {
								const upstream = await fetch(`${config.baseUrl}/api/import/template`, {
									headers: templateToken === "" ? {} : { authorization: `Bearer ${templateToken}` },
									signal: AbortSignal.timeout(6e4)
								});
								if (!upstream.ok) {
									response.writeHead(upstream.status, { "content-type": "application/json; charset=utf-8" });
									response.end(await upstream.text());
									return;
								}
								const buffer = Buffer.from(await upstream.arrayBuffer());
								response.writeHead(200, {
									"content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
									"content-length": String(buffer.byteLength),
									"content-disposition": upstream.headers.get("content-disposition") ?? "attachment; filename=\"template.xlsx\"",
									"cache-control": "no-store"
								});
								response.end(buffer);
							} catch (cause) {
								send(502, {
									ok: false,
									error: `连不上云端：${cause instanceof Error ? cause.message : String(cause)}`
								});
							}
							return;
						}
						if (mode === "dicts") {
							const [nodesResult, valuesResult] = await Promise.allSettled([listAllNodes(), listDictValues()]);
							if (nodesResult.status === "rejected") {
								const reason = nodesResult.reason instanceof Error ? nodesResult.reason.message : String(nodesResult.reason);
								ctx.logger.warn("cloud dict nodes failed: %s", reason);
								send(400, {
									ok: false,
									error: `读取层级字典失败：${reason}`
								});
								return;
							}
							if (valuesResult.status === "rejected") {
								const reason = valuesResult.reason instanceof Error ? valuesResult.reason.message : String(valuesResult.reason);
								ctx.logger.warn("cloud dict values failed: %s", reason);
								send(400, {
									ok: false,
									error: `读取民族/年级失败：${reason}`
								});
								return;
							}
							send(200, {
								ok: true,
								dicts: valuesResult.value,
								nodes: nodesResult.value
							});
							return;
						}
						if (mode === "list") {
							const pick = (name) => (url.searchParams.get(name) ?? "").trim();
							const query = {};
							for (const key of [
								"college",
								"major",
								"className",
								"studentNo",
								"name",
								"idCard"
							]) {
								const value = pick(key);
								if (value !== "") query[key] = value;
							}
							const pageSize = pick("pageSize");
							if (pageSize !== "") query.pageSize = Number(pageSize);
							const page = pick("page");
							if (page !== "") query.page = Number(page);
							try {
								send(200, {
									ok: true,
									students: await listStudents(query),
									home: toolHome()
								});
							} catch (cause) {
								const reason = cause instanceof Error ? cause.message : String(cause);
								ctx.logger.warn("cloud list students failed: %s", reason);
								const code = cause instanceof Error && "status" in cause ? Number(cause.status ?? 0) : 0;
								send(code >= 400 && code < 600 ? code : 502, {
									ok: false,
									error: `读取学生列表失败：${reason}`
								});
							}
							return;
						}
						if (mode === "export") {
							const rawFields = (url.searchParams.get("fields") ?? "").trim();
							const keys = rawFields === "" ? [] : rawFields.split(",").map((item) => item.trim()).filter((item) => item !== "");
							const rawClasses = (url.searchParams.get("classes") ?? "").trim();
							const forwarded = await forwardCloudJson("/import/export", {
								fields: keys,
								classes: rawClasses === "" ? [] : rawClasses.split(",").map((item) => item.trim()).filter((item) => item !== "")
							});
							if (forwarded.status !== 200) {
								response.writeHead(forwarded.status, forwarded.headers);
								response.end(forwarded.body);
								return;
							}
							response.writeHead(200, forwarded.headers);
							response.end(forwarded.body);
							return;
						}
						if (mode === "photo") {
							const relative = url.searchParams.get("path") ?? "";
							if (relative === "") {
								send(400, {
									ok: false,
									error: "缺少 path 参数。"
								});
								return;
							}
							let upstream;
							try {
								upstream = await fetch(photoUrl(relative), { signal: AbortSignal.timeout(5e3) });
							} catch {
								upstream = void 0;
							}
							if (upstream !== void 0 && upstream.ok) {
								const buffer = Buffer.from(await upstream.arrayBuffer());
								response.writeHead(200, {
									"content-type": upstream.headers.get("content-type") ?? "image/jpeg",
									"content-length": String(buffer.byteLength),
									"cache-control": "no-store"
								});
								response.end(buffer);
								return;
							}
							const bytes = readPhoto(relative);
							if (bytes === void 0) {
								send(404, {
									ok: false,
									error: "照片不存在。"
								});
								return;
							}
							const mime = relative.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
							response.writeHead(200, {
								"content-type": mime,
								"content-length": String(bytes.byteLength),
								"cache-control": "no-store"
							});
							response.end(bytes);
							return;
						}
						send(400, {
							ok: false,
							error: `未知的 mode：${mode}`
						});
						return;
					}
					if (request.method !== "POST") {
						response.writeHead(405, { allow: "GET, HEAD, POST" });
						response.end();
						return;
					}
					const contentType = String(request.headers["content-type"] ?? "");
					if (contentType.includes("multipart/form-data")) {
						await forwardMultipart(request, response, mode, contentType);
						return;
					}
					const raw = await readRequestBody(request, 12582912);
					let payload = void 0;
					if (raw.trim() !== "") try {
						payload = JSON.parse(raw);
					} catch {
						send(400, {
							ok: false,
							error: "请求体不是合法 JSON。"
						});
						return;
					}
					const body = payload !== null && typeof payload === "object" ? payload : {};
					if (mode === "add") {
						const result = await addStudent(body);
						if ("error" in result) {
							send(400, {
								ok: false,
								error: result.error,
								fieldErrors: result.fieldErrors
							});
							return;
						}
						let students = [];
						try {
							students = await listStudents();
						} catch (refreshError) {
							ctx.logger.warn("新增成功但刷新列表失败（数据已入库）：%s", refreshError instanceof Error ? refreshError.message : refreshError);
						}
						send(200, {
							ok: true,
							id: result.id,
							students
						});
						return;
					}
					if (mode === "update") {
						if (id === "") {
							send(400, {
								ok: false,
								error: "缺少 id。"
							});
							return;
						}
						const result = await updateStudent(id, body);
						if ("error" in result) {
							send(400, {
								ok: false,
								error: result.error,
								fieldErrors: result.fieldErrors
							});
							return;
						}
						let updated = [];
						try {
							updated = await listStudents();
						} catch (refreshError) {
							ctx.logger.warn("修改成功但刷新列表失败（数据已入库）：%s", refreshError instanceof Error ? refreshError.message : refreshError);
						}
						send(200, {
							ok: true,
							students: updated
						});
						return;
					}
					if (mode === "remove") {
						if (id === "") {
							send(400, {
								ok: false,
								error: "缺少 id。"
							});
							return;
						}
						const removed = await removeStudent(id);
						let remaining = [];
						try {
							remaining = await listStudents();
						} catch (refreshError) {
							ctx.logger.warn("删除成功但刷新列表失败（已删除）：%s", refreshError instanceof Error ? refreshError.message : refreshError);
						}
						send(200, {
							ok: true,
							removed,
							students: remaining
						});
						return;
					}
					if (mode === "photo") {
						const studentId = typeof body.studentId === "string" ? body.studentId.trim() : "";
						const base64 = typeof body.data === "string" ? body.data : "";
						const ext = typeof body.ext === "string" ? body.ext : "jpg";
						if (studentId === "" || base64 === "") {
							send(400, {
								ok: false,
								error: "缺少学生 id 或图片数据。"
							});
							return;
						}
						if (![
							"jpg",
							"jpeg",
							"png"
						].includes(ext.toLowerCase())) {
							send(400, {
								ok: false,
								error: "照片只支持 jpg / png。"
							});
							return;
						}
						if (Buffer.from(base64, "base64").byteLength > 8388608) {
							send(400, {
								ok: false,
								error: "照片过大（上限 8MB）。"
							});
							return;
						}
						const result = await savePhoto(studentId, base64, ext);
						if (typeof result !== "string") {
							send(400, {
								ok: false,
								error: result.error
							});
							return;
						}
						send(200, {
							ok: true,
							photo: result
						});
						return;
					}
					if (mode === "cloud-config") {
						const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim() : "";
						if (baseUrl !== "" && !/^https?:\/\//i.test(baseUrl)) {
							send(400, {
								ok: false,
								error: "地址必须以 http:// 或 https:// 开头"
							});
							return;
						}
						const saved = writeCloudConfig({ baseUrl });
						const health = await checkHealth();
						send(200, {
							ok: true,
							baseUrl: saved.baseUrl,
							reachable: health.ok,
							message: health.message
						});
						return;
					}
					if (mode === "match-major-code") {
						const majorName = typeof body.majorName === "string" ? body.majorName : "";
						send(200, {
							ok: true,
							majorCode: matchMajorCode(localStoreDb, majorName)
						});
						return;
					}
					if (mode === "import-apply" || mode === "import-error-report" || mode === "import-photos") {
						const forwarded = await forwardJsonUpload(mode === "import-apply" ? "/import/apply" : mode === "import-error-report" ? "/import/error-report" : "/import/photos", body);
						response.writeHead(forwarded.status, forwarded.headers);
						response.end(forwarded.body);
						return;
					}
					if (mode === "import") {
						send(400, {
							ok: false,
							error: "CSV 导入已停用，请改用「通过 Excel 批量导入」。"
						});
						return;
					}
					send(400, {
						ok: false,
						error: `未知的 mode：${mode}`
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : "本地学生数据操作失败。";
					ctx.logger.warn("student-local endpoint failed: %s", message);
					send(400, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeStudentImportPreview = registerRouteSafely(ctx, host, "student-import-preview", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-preview`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 33554432));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const base64 = typeof body.data === "string" ? body.data : "";
				if (base64 === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "没有收到文件内容。"
					});
					return;
				}
				try {
					const rows = await readRows(Buffer.from(base64, "base64"));
					const result = validateRows(rows, body.nodes ?? {});
					sendJsonBody(response, 200, {
						ok: true,
						total: rows.length,
						passed: result.rows.length,
						failed: result.errorRows.length,
						errors: result.errors.map((item) => ({
							row: item.row,
							field: item.field,
							message: item.message
						})),
						passedRows: result.rows.map((item) => item.row)
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("student import preview failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `读取失败：${message}`
					});
				}
			}
		});
		const disposeStudentTemplate = registerRouteSafely(ctx, host, "student-import-template", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/import-template-local`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 16777216));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				try {
					const workbook = await buildTemplate({
						nodes: body.nodes ?? {},
						values: body.values ?? {},
						regions: await readRegionTree(pluginRoot$1())
					});
					sendJsonBody(response, 200, {
						ok: true,
						fileName: "学生数据导入模板.xlsx",
						data: Buffer.from(workbook).toString("base64")
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("student template failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `生成失败：${message}`
					});
				}
			}
		});
		const disposeXjbtContinueEdu = registerRouteSafely(ctx, host, "xjbt-continue-edu", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/continue-edu`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body = {};
				try {
					const raw = await readRequestBody(request, 65536);
					if (raw !== "") body = JSON.parse(raw);
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const url = typeof body["url"] === "string" && body["url"] !== "" ? body["url"] : "";
				try {
					const saved = await readXjbtCredentials(path.join(os.homedir(), ".dsh", "profiles", "desktop"));
					const loginHelper = await buildLoginHelperScript(pluginRoot$1(), DIGIT_TEMPLATES, saved);
					sendJsonBody(response, 200, {
						ok: true,
						...await launchContinueEdu({
							root: pluginRoot$1(),
							home: os.homedir(),
							url,
							loginHelper
						}),
						hasSavedCredential: saved !== void 0
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					if (message.includes("没有找到 Edge 或 Chrome")) {
						sendJsonBody(response, 200, {
							ok: false,
							code: "no-browser",
							error: message,
							downloadUrl: "https://www.microsoft.com/edge"
						});
						return;
					}
					ctx.logger.warn("xjbt continue-edu failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeXjbtCredentials = registerRouteSafely(ctx, host, "xjbt-credentials", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/credentials`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const profileDir = path.join(os.homedir(), ".dsh", "profiles", "desktop");
				if (request.method === "GET" || request.method === "HEAD") {
					const saved = await readXjbtCredentials(profileDir);
					sendJsonBody(response, 200, {
						ok: true,
						hasCredential: saved !== void 0,
						account: saved?.account ?? ""
					});
					return;
				}
				if (request.method === "DELETE") {
					await clearXjbtCredentials(profileDir);
					sendJsonBody(response, 200, { ok: true });
					return;
				}
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "GET, HEAD, POST, DELETE" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 16384));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const account = typeof body["account"] === "string" ? body["account"].trim() : "";
				const password = typeof body["password"] === "string" ? body["password"] : "";
				if (account === "" || password === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "账号和密码都不能为空。"
					});
					return;
				}
				try {
					await writeXjbtCredentials(profileDir, {
						account,
						password
					});
					sendJsonBody(response, 200, { ok: true });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("xjbt credentials save failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `保存失败：${message}`
					});
				}
			}
		});
		const disposeJxjyData = registerRouteSafely(ctx, host, "jxjy-data", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-login`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 16384));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const account = typeof body["account"] === "string" ? body["account"].trim() : "";
				const password = typeof body["password"] === "string" ? body["password"] : "";
				if (account === "" || password === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "账号和密码都不能为空。"
					});
					return;
				}
				try {
					const session = await loginJxjy(account, password);
					jxjySession = session;
					await writeXjbtCredentials(path.join(os.homedir(), ".dsh", "profiles", "desktop"), {
						account,
						password
					});
					sendJsonBody(response, 200, {
						ok: true,
						account,
						apiToken: session.apiToken.slice(0, 8)
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("jxjy login failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeJxjyOverview = registerRouteSafely(ctx, host, "jxjy-overview", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/overview`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					const annual = await withJxjySession(ctx, async (session) => {
						return await fetchAnnualRecords(session);
					});
					sendJsonBody(response, 200, {
						ok: true,
						account: jxjySession?.account ?? "",
						annual,
						learning: null
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					if (error instanceof JxjyLoginRequiredError || message.includes("过期") || message.includes("失效")) {
						jxjySession = null;
						sendJsonBody(response, 200, {
							ok: false,
							code: "need-login",
							error: error instanceof JxjyLoginRequiredError ? "" : message
						});
						return;
					}
					ctx.logger.warn("jxjy overview failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeDrawingsList = registerRouteSafely(ctx, host, "drawings-list", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/list",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					sendJsonBody(response, 200, {
						ok: true,
						drawings: await listDrawings(pluginRoot$1())
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("list drawings failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeDrawingsRaw = registerRouteSafely(ctx, host, "drawings-raw", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/raw",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const id = (new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "").trim();
				if (id === "" || id.includes("..") || id.includes("/") || id.includes("\\")) {
					response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
					response.end("bad id");
					return;
				}
				try {
					const svg = await readDrawing(pluginRoot$1(), id);
					if (svg === void 0) {
						response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
						response.end("not found");
						return;
					}
					const ready = escapeBareAmpersand(ensureSvgSizeForImage(stripPromptTail(svg)));
					response.writeHead(200, {
						"content-type": "image/svg+xml; charset=utf-8",
						"cache-control": "public, max-age=3600"
					});
					response.end(ready);
				} catch (error) {
					ctx.logger.warn("read drawing raw failed: %s", error instanceof Error ? error.message : String(error));
					response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
					response.end("error");
				}
			}
		});
		const disposeCvaeDicts = registerRouteSafely(ctx, host, "cvae-dicts", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/dicts",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const level = (new URL(request.url ?? "/", "http://localhost").searchParams.get("level") ?? "").trim();
				try {
					const [categories, levels, majorCategories] = await Promise.all([
						fetchCategories(),
						fetchLevels(),
						fetchMajorCategories(level)
					]);
					sendJsonBody(response, 200, {
						ok: true,
						categories,
						levels,
						majorCategories
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae dicts failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeCvaeStandards = registerRouteSafely(ctx, host, "cvae-standards", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/standards",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const num = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
				const str = (value) => typeof value === "string" ? value : "";
				try {
					const page = await fetchStandards(num(body["page"], 1), num(body["pageSize"], 20), {
						category: str(body["category"]),
						level: str(body["level"]),
						majorCategory: str(body["majorCategory"]),
						keyword: str(body["keyword"])
					});
					sendJsonBody(response, 200, {
						ok: true,
						total: page.total,
						list: page.list
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae standards failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeCvaeStandard = registerRouteSafely(ctx, host, "cvae-standard", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/standard",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const id = (new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "").trim();
				if (id === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 id。"
					});
					return;
				}
				try {
					sendJsonBody(response, 200, {
						ok: true,
						standard: await fetchStandardDetail(id)
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae standard failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeCvaeStandardText = registerRouteSafely(ctx, host, "cvae-standard-text", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/standard-text",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const id = (new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "").trim();
				if (id === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 id。"
					});
					return;
				}
				try {
					const standard = await fetchStandardDetail(id);
					if (standard.fj === void 0 || standard.fj === "") {
						sendJsonBody(response, 200, {
							ok: false,
							error: "这条标准没有附件。"
						});
						return;
					}
					const result = await fetchPdfText(standard.fj);
					sendJsonBody(response, 200, {
						ok: true,
						pageCount: result.pageCount,
						pages: result.pages,
						attachmentId: standard.fj
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae standard text failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeCvaePolicies = registerRouteSafely(ctx, host, "cvae-policies", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/policies",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const num = (value, fallback) => typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : fallback;
				try {
					const page = await fetchPolicies(num(body["page"], 1), num(body["pageSize"], 20));
					const list = page.list.map((item) => ({
						...item,
						xwnr: item.xwnr === void 0 ? "" : sanitizePolicyHtml(item.xwnr)
					}));
					sendJsonBody(response, 200, {
						ok: true,
						total: page.total,
						list
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae policies failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeCvaePolicy = registerRouteSafely(ctx, host, "cvae-policy", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/policy",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const id = (new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "").trim();
				if (id === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 id。"
					});
					return;
				}
				try {
					const policy = await fetchPolicyDetail(id);
					sendJsonBody(response, 200, {
						ok: true,
						policy: {
							...policy,
							xwnr: policy.xwnr === void 0 ? "" : sanitizePolicyHtml(policy.xwnr)
						}
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae policy failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeTalentPlanUpload = registerRouteSafely(ctx, host, "talent-plan-upload", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/talent-plan/upload",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 41943040));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体过大或格式错误。"
					});
					return;
				}
				const name = typeof body["name"] === "string" ? body["name"].trim() : "";
				const data = typeof body["data"] === "string" ? body["data"] : "";
				if (data === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少文件内容。"
					});
					return;
				}
				let bytes;
				try {
					const buffer = Buffer.from(data, "base64");
					if (buffer.length === 0) throw new Error("empty");
					bytes = new Uint8Array(buffer);
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "文件内容不是合法的 base64。"
					});
					return;
				}
				if (bytes.byteLength > 31457280) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "单个文件不能超过 30 MB。"
					});
					return;
				}
				try {
					const extracted = await extractFileText({
						name,
						data: bytes
					});
					if (extracted.text.trim() === "") {
						sendJsonBody(response, 200, {
							ok: false,
							error: extracted.looksScanned === true ? "这是扫描版 PDF（没有文字层），读不出内容。请上传 Word 版方案。" : "读不出文字内容（文件可能是空的，或内容都是图片）。",
							looksScanned: extracted.looksScanned === true
						});
						return;
					}
					const names = guessMajorNames(extracted.text);
					const candidates = [];
					await Promise.all(names.map(async (keyword) => {
						try {
							const page = await fetchStandards(1, 3, { keyword });
							for (const item of page.list) {
								if (candidates.some((existing) => existing.id === item.id)) continue;
								candidates.push({
									id: item.id,
									bzmc: item.bzmc,
									zymc: item.zymc ?? "",
									bzlb: item.bzlb
								});
							}
						} catch {}
					}));
					candidates.sort((a, b) => {
						const rank = (value) => value === "4" ? 0 : 1;
						return rank(a.bzlb) - rank(b.bzlb);
					});
					sendJsonBody(response, 200, {
						ok: true,
						text: extracted.text,
						length: extracted.text.length,
						truncated: extracted.text.length >= 3e4,
						candidates: candidates.slice(0, 8),
						guessed: names
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger?.warn?.("talent plan upload failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message.includes("不支持的文件类型") ? `${message}\n如果是 WPS 格式（.wps），请另存为 .docx 再上传。` : message.includes("读取 DOCX 失败") || message.includes("读取 ZIP") ? `${message}\n文件可能损坏或被加密。请在 Word 里打开后「另存为 .docx」再试。` : message
					});
				}
			}
		});
		const disposeTalentPlanReview = registerRouteSafely(ctx, host, "talent-plan-review", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/talent-plan/review",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 67108864));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体过大或格式错误。"
					});
					return;
				}
				const planText = typeof body["planText"] === "string" ? body["planText"] : "";
				const planFileName = typeof body["planFileName"] === "string" ? body["planFileName"] : "";
				const standardId = typeof body["standardId"] === "string" ? body["standardId"].trim() : "";
				if (planText.trim() === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "方案正文为空，请重新上传。"
					});
					return;
				}
				if (standardId === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请先选择对照的教学标准。"
					});
					return;
				}
				response.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-store",
					connection: "keep-alive",
					"x-accel-buffering": "no"
				});
				const stream = response;
				const sendEvent = (event, payload) => {
					if (stream.writableEnded === true) return;
					stream.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
				};
				const heartbeat = setInterval(() => {
					if (stream.writableEnded === true) return;
					stream.write(": ping\n\n");
				}, 15e3);
				const controller = new AbortController();
				response.on?.("close", () => {
					controller.abort();
				});
				try {
					sendEvent("meta", { phase: "standard" });
					const detail = await fetchStandardDetail(standardId);
					if (detail.fj === void 0 || detail.fj === "") {
						sendEvent("error", { message: "这条标准没有附件正文，换一条试试。" });
						return;
					}
					const standardText = (await fetchPdfText(detail.fj)).pages.map((item) => item.text).join("\n\n");
					if (standardText.trim() === "") {
						sendEvent("error", { message: "标准正文提取为空（可能是扫描版）。" });
						return;
					}
					sendEvent("meta", {
						phase: "review",
						standardTitle: detail.bzmc,
						standardLength: standardText.length
					});
					const llm = ctx.get("llm");
					const defaultModel = ctx.get("agentDefaultModel");
					const raw = await runPlanReview({
						planText,
						planFileName,
						standardTitle: detail.bzmc,
						standardText
					}, llm, defaultModel, (text) => {
						sendEvent("delta", { text });
					}, controller.signal);
					if (raw.trim() === "") {
						sendEvent("error", { message: `模型没有返回任何内容。输入共约 ${planText.length + standardText.length} 字，可能超出了模型上下文；换一个上下文更大的模型再试。` });
						return;
					}
					const result = parseReviewResult(raw);
					sendEvent("done", {
						result: result ?? void 0,
						raw: result === void 0 ? raw : void 0
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger?.warn?.("talent plan review failed: %s", message);
					try {
						sendEvent("error", { message });
					} catch {}
				} finally {
					clearInterval(heartbeat);
					if (stream.writableEnded !== true) response.end();
				}
			}
		});
		const disposeCvaeFile = registerRouteSafely(ctx, host, "cvae-file", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/cvae/file",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const url = new URL(request.url ?? "/", "http://localhost");
				const attachment = (url.searchParams.get("fj") ?? "").trim();
				if (attachment === "") {
					response.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
					response.end("缺少附件 id");
					return;
				}
				const title = (url.searchParams.get("title") ?? "").trim();
				try {
					const result = await fetchFile(attachment);
					const built = buildDownloadName(title, result.data, `附件-${attachment.slice(0, 8)}`);
					response.writeHead(200, {
						"content-type": built.contentType,
						"content-length": String(result.data.byteLength),
						"content-disposition": `inline; filename="${encodeURIComponent(built.fileName)}"; filename*=UTF-8''${encodeURIComponent(built.fileName)}`,
						"cache-control": "no-store"
					});
					response.end(Buffer.from(result.data));
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("cvae file failed: %s", message);
					response.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
					response.end(`附件下载失败：${message}`);
				}
			}
		});
		const disposeLoginHubCredentials = registerRouteSafely(ctx, host, "login-hub-credentials", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/login-hub/credentials",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const result = { ok: true };
				try {
					const credentials = (await readYibanCredentials())?.credentials;
					const username = typeof credentials?.username === "string" ? credentials.username : "";
					const password = typeof credentials?.password === "string" ? credentials.password : "";
					result["yiban"] = username === "" ? { hasPassword: false } : {
						username,
						hasPassword: password !== ""
					};
				} catch {
					result["yiban"] = { hasPassword: false };
				}
				try {
					const saved = await readJwCredentials();
					const credentials = saved?.credentials ?? saved;
					const username = typeof credentials?.username === "string" ? credentials.username : "";
					const password = typeof credentials?.password === "string" ? credentials.password : "";
					result["jw"] = username === "" ? { hasPassword: false } : {
						username,
						hasPassword: password !== ""
					};
				} catch {
					result["jw"] = { hasPassword: false };
				}
				try {
					const credentials = (await readXsgCredentials())?.credentials;
					const username = typeof credentials?.username === "string" ? credentials.username : "";
					const password = typeof credentials?.password === "string" ? credentials.password : "";
					result["xsg"] = username === "" ? { hasPassword: false } : {
						username,
						hasPassword: password !== ""
					};
				} catch {
					result["xsg"] = { hasPassword: false };
				}
				sendJsonBody(response, 200, result);
			}
		});
		const disposeDrawingsModels = registerRouteSafely(ctx, host, "drawings-models", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/models",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const llm = ctx.get("llm");
				if (llm === void 0 || typeof llm.listProviders !== "function") {
					sendJsonBody(response, 200, {
						ok: false,
						error: "当前 DSH 版本不支持列出模型。"
					});
					return;
				}
				try {
					const rawProviders = await Promise.resolve(llm.listProviders());
					const providers = await Promise.all(rawProviders.map(async (provider) => {
						let models = [];
						if (typeof llm.listModels === "function") try {
							models = await Promise.resolve(llm.listModels(provider.id));
						} catch (error) {
							ctx.logger.warn("list models for %s failed: %s", provider.id, error instanceof Error ? error.message : String(error));
							models = [];
						}
						return {
							id: provider.id,
							name: provider.name,
							models: models.map((model) => ({
								id: model.id,
								name: model.name,
								...model.description === void 0 ? {} : { description: model.description }
							}))
						};
					}));
					const selection = ctx.get("agentDefaultModel")?.currentSelection?.();
					sendJsonBody(response, 200, {
						ok: true,
						providers,
						current: typeof selection?.provider === "string" && typeof selection?.model === "string" ? {
							provider: selection.provider,
							model: selection.model
						} : null
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("list models failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeDrawingsUpload = registerRouteSafely(ctx, host, "drawings-ai-upload", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/ai-upload",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 83886080));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体过大或格式错误。"
					});
					return;
				}
				const kind = body["kind"] === "image" ? "image" : "file";
				const data = typeof body["data"] === "string" ? body["data"] : "";
				const name = typeof body["name"] === "string" ? body["name"] : "";
				const mediaType = typeof body["mediaType"] === "string" ? body["mediaType"] : "";
				if (data === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少文件内容。"
					});
					return;
				}
				let bytes;
				try {
					const buffer = Buffer.from(data, "base64");
					if (buffer.length === 0) throw new Error("empty");
					bytes = new Uint8Array(buffer);
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "文件内容不是合法的 base64。"
					});
					return;
				}
				if (bytes.byteLength > 52428800) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "单个文件不能超过 50 MB。"
					});
					return;
				}
				const attachments = ctx.get("attachments");
				if (attachments === void 0) {
					sendJsonBody(response, 503, {
						ok: false,
						error: "当前 DSH 版本不支持附件，无法上传文件。"
					});
					return;
				}
				try {
					if (kind === "image") {
						if (typeof attachments.saveImage !== "function") {
							sendJsonBody(response, 503, {
								ok: false,
								error: "附件服务不支持图片。"
							});
							return;
						}
						const type = [
							"image/png",
							"image/jpeg",
							"image/webp",
							"image/gif"
						].includes(mediaType) ? mediaType : "image/png";
						const ref = await attachments.saveImage({
							data: bytes,
							mediaType: type,
							name
						});
						sendJsonBody(response, 200, {
							ok: true,
							kind: "image",
							attachmentId: ref.attachmentId,
							name,
							bytes: ref.bytes
						});
						return;
					}
					if (typeof attachments.saveFile !== "function") {
						sendJsonBody(response, 503, {
							ok: false,
							error: "附件服务不支持文件。"
						});
						return;
					}
					const ref = await attachments.saveFile({
						data: bytes,
						name
					});
					let text = "";
					let looksScanned = false;
					let extractError = "";
					try {
						const extracted = await extractFileText({
							name,
							data: bytes
						});
						text = extracted.text;
						looksScanned = extracted.looksScanned === true;
					} catch (error) {
						extractError = error instanceof Error ? error.message : String(error);
						ctx.logger.warn("extract text from %s failed: %s", name, extractError);
					}
					sendJsonBody(response, 200, {
						ok: true,
						kind: "file",
						attachmentId: ref.attachmentId,
						name,
						bytes: ref.bytes,
						text,
						...text === "" && extractError !== "" ? { textError: extractError } : {},
						...looksScanned ? { looksScanned: true } : {}
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("drawings ai upload failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: `附件保存失败：${message}`
					});
				}
			}
		});
		const disposeDrawingsAi = registerRouteSafely(ctx, host, "drawings-ai-edit", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/ai-edit",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 4194304));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const svg = typeof body["svg"] === "string" ? body["svg"] : "";
				const instruction = typeof body["instruction"] === "string" ? body["instruction"] : "";
				if (svg.trim() === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 SVG 内容。"
					});
					return;
				}
				if (instruction.trim() === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请填写修改要求。"
					});
					return;
				}
				const rawSelected = body["selected"];
				const selected = rawSelected !== null && typeof rawSelected === "object" && !Array.isArray(rawSelected) ? rawSelected : void 0;
				const rawAttachments = body["attachments"];
				const attachments = Array.isArray(rawAttachments) ? rawAttachments.filter((item) => item !== null && typeof item === "object" && typeof item.attachmentId === "string").map((item) => ({
					attachmentId: item.attachmentId,
					kind: item.kind === "image" ? "image" : "file",
					...typeof item.name === "string" ? { name: item.name } : {},
					...typeof item.text === "string" && item.text !== "" ? { text: item.text } : {}
				})) : [];
				const rawModel = body["model"];
				const modelChoice = rawModel !== null && typeof rawModel === "object" && typeof rawModel.provider === "string" && typeof rawModel.model === "string" ? rawModel : void 0;
				response.writeHead(200, {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-store",
					connection: "keep-alive",
					"x-accel-buffering": "no"
				});
				const stream = response;
				const send = (event, data) => {
					if (stream.writableEnded === true) return;
					stream.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
				};
				const heartbeat = setInterval(() => {
					if (stream.writableEnded === true) return;
					stream.write(": ping\n\n");
				}, 15e3);
				const abort = new AbortController();
				try {
					const defaultModel = modelChoice === void 0 ? ctx.get("agentDefaultModel") : { currentSelection: () => ({
						provider: modelChoice.provider,
						model: modelChoice.model
					}) };
					send("done", { svg: await runAiEdit({
						svg,
						instruction,
						selected,
						attachments
					}, ctx.get("llm"), defaultModel, (text) => {
						send("delta", { text });
					}, abort.signal) });
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("drawings ai edit failed: %s", message);
					send("error", { message });
				} finally {
					clearInterval(heartbeat);
					response.end();
				}
			}
		});
		const disposeDrawingsItem = registerRouteSafely(ctx, host, "drawings-item", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/drawings/item",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const id = (new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "").trim();
				if (id === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 id。"
					});
					return;
				}
				if (id.includes("..") || id.includes("/") || id.includes("\\")) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "id 不合法。"
					});
					return;
				}
				try {
					const svg = await readDrawing(pluginRoot$1(), id);
					if (svg === void 0) {
						sendJsonBody(response, 404, {
							ok: false,
							error: "没有这张图。"
						});
						return;
					}
					sendJsonBody(response, 200, {
						ok: true,
						id,
						svg: stripPromptTail(svg),
						prompt: extractPrompt(svg)
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("read drawing failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeSaveVcf = registerRouteSafely(ctx, host, "save-vcf", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/save-vcf",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 8388608));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const rawName = typeof body["filename"] === "string" ? body["filename"].trim() : "";
				const content = typeof body["content"] === "string" ? body["content"] : "";
				if (content === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "通讯录内容为空。"
					});
					return;
				}
				const filename = rawName === "" ? "学生通讯录.vcf" : rawName;
				if (!filename.toLowerCase().endsWith(".vcf")) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "文件名必须以 .vcf 结尾。"
					});
					return;
				}
				if (filename.includes("..") || filename.includes("/") || filename.includes("\\")) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "文件名不合法。"
					});
					return;
				}
				try {
					const directory = defaultOutputDir();
					sendJsonBody(response, 200, {
						ok: true,
						path: await writeGeneratedFile(directory, filename, Buffer.from(content, "utf8")),
						directory
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("save vcf failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeJxbtOpenLearn = registerRouteSafely(ctx, host, "jxbt-open-learn", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/xjbt/open-learn",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 8192));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const site = body["site"] === "zyk" ? "zyk" : "gxk";
				try {
					const idCard = await fetchIdCard(await withJxjySession(ctx, async (current) => current));
					const authEntry = buildAuthorizeUrl(site === "zyk" ? ZYK_HOST : GXK_HOST, idCard);
					sendJsonBody(response, 200, {
						ok: true,
						...await openLearnSite(site, pluginRoot$1(), authEntry)
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("open learn site failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeJxbtExams = registerRouteSafely(ctx, host, "jxbt-exams", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/xjbt/exams",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					await withJxjySession(ctx, async () => void 0);
				} catch (error) {
					sendJsonBody(response, 200, {
						ok: false,
						code: "need-login",
						error: error instanceof Error ? error.message : String(error)
					});
					return;
				}
				const [gxkResult, zykResult] = await Promise.allSettled([fetchExamForHost(ctx, GXK_HOST), fetchExamForHost(ctx, ZYK_HOST)]);
				const pack = (result) => result.status === "fulfilled" ? result.value : { error: result.reason instanceof Error ? result.reason.message : String(result.reason) };
				let entryUrls;
				try {
					const session = jxjySession;
					if (session !== null) entryUrls = await buildExamEntryUrls(session);
				} catch (error) {
					ctx.logger.warn("build exam entry urls failed: %s", error instanceof Error ? error.message : String(error));
				}
				sendJsonBody(response, 200, {
					ok: true,
					gxk: {
						...pack(gxkResult),
						examUrl: entryUrls?.gxk ?? "http://xjbt.gxk.yxlearning.com/my/exam"
					},
					zyk: {
						...pack(zykResult),
						examUrl: entryUrls?.zyk ?? "http://xjbt.zyk.yxlearning.com/my/exam"
					}
				});
			}
		});
		const disposeJxbtInvoices = registerRouteSafely(ctx, host, "jxbt-invoices", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/xjbt/invoices",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				try {
					await withJxjySession(ctx, async () => void 0);
					const listUrl = "http://xjbt.gxk.yxlearning.com/train/cms/invoice/query-my-invoice.gson?pageNo=1&pageSize=9999&random=" + String(Math.random());
					sendJsonBody(response, 200, {
						ok: true,
						invoices: parseInvoiceList(await withGxkSession(ctx, async (cookie) => {
							const listResponse = await fetch(listUrl, { headers: {
								"user-agent": JXJY_USER_AGENT,
								cookie,
								referer: "http://xjbt.gxk.yxlearning.com/my/invoice",
								"x-requested-with": "XMLHttpRequest",
								accept: "application/json, text/javascript, */*; q=0.01"
							} });
							return {
								status: listResponse.status,
								read: async () => await listResponse.json()
							};
						}))
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("jxbt invoices failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeJxbtInvoiceDownload = registerRouteSafely(ctx, host, "jxbt-invoice-download", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/xjbt/invoice-download",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 65536));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const rawItems = Array.isArray(body["items"]) ? body["items"] : [];
				const items = [];
				for (const entry of rawItems) {
					if (typeof entry !== "object" || entry === null) continue;
					const record = entry;
					const url = typeof record["downloadUrl"] === "string" ? record["downloadUrl"] : "";
					if (url === "") continue;
					items.push({
						downloadUrl: url,
						year: typeof record["year"] === "string" ? record["year"] : ""
					});
				}
				if (items.length === 0 && typeof body["downloadUrl"] === "string" && body["downloadUrl"] !== "") items.push({
					downloadUrl: body["downloadUrl"],
					year: ""
				});
				if (items.length === 0) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请至少选择一张发票。"
					});
					return;
				}
				if (items.length > 20) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "一次最多下载 20 张发票。"
					});
					return;
				}
				const directory = defaultOutputDir();
				const files = [];
				const failures = [];
				for (const item of items) try {
					const bill = await fetchBillInfo(item.downloadUrl);
					const year = item.year !== "" ? item.year : bill.issueDate.length >= 4 ? bill.issueDate.slice(0, 4) : "发票";
					const pdf = await downloadInvoicePdf(item.downloadUrl, bill);
					const file = await writeGeneratedFile(directory, "继续教育发票-" + year + ".pdf", pdf);
					files.push({
						path: file,
						bytes: pdf.length
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("jxbt invoice download failed: %s", message);
					failures.push((item.year === "" ? "发票" : item.year + " 年") + "：" + message);
				}
				if (files.length === 0) {
					sendJsonBody(response, 200, {
						ok: false,
						error: failures.length > 0 ? failures.join("；") : "下载失败。"
					});
					return;
				}
				sendJsonBody(response, 200, {
					ok: true,
					directory,
					files,
					...failures.length > 0 ? { warnings: failures } : {}
				});
			}
		});
		const disposeJxjyCertificate = registerRouteSafely(ctx, host, "jxjy-certificate", {
			kind: "exact",
			path: CODEX_UI_API_ENDPOINTS.preferences + "/xjbt/certificate",
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 65536));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const rawYears = Array.isArray(body["years"]) ? body["years"] : [];
				const years = [];
				for (const item of rawYears) {
					const year = typeof item === "number" ? item : Number(item);
					if (Number.isInteger(year) && year >= 2e3 && year <= 2100) years.push(year);
				}
				if (years.length === 0) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请至少选择一个年度。"
					});
					return;
				}
				if (years.length > 20) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "一次最多下载 20 个年度。"
					});
					return;
				}
				const directory = defaultOutputDir();
				try {
					sendJsonBody(response, 200, {
						ok: true,
						directory,
						files: await withJxjySession(ctx, async (session) => {
							const staffId = await fetchStaffId(session);
							const out = [];
							for (const year of years) {
								const pdf = await downloadCertificate(session, staffId, year);
								const file = await writeGeneratedFile(directory, "继续教育证书-" + String(year) + ".pdf", pdf);
								out.push({
									year,
									path: file,
									bytes: pdf.length
								});
							}
							return out;
						})
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					if (message.includes("过期") || message.includes("失效")) {
						jxjySession = null;
						sendJsonBody(response, 200, {
							ok: false,
							code: "need-login",
							error: message
						});
						return;
					}
					ctx.logger.warn("jxjy certificate failed: %s", message);
					sendJsonBody(response, 200, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeJxjyLogout = registerRouteSafely(ctx, host, "jxjy-logout", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/xjbt/jxjy-logout`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				jxjySession = null;
				sendJsonBody(response, 200, { ok: true });
			}
		});
		const disposeGradesExport = registerRouteSafely(ctx, host, "grades-export", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.grades}/export`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 134217728));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const rows = Array.isArray(body["rows"]) ? body["rows"] : [];
				const directory = typeof body["directory"] === "string" ? body["directory"] : "";
				const fileName = typeof body["fileName"] === "string" && body["fileName"] !== "" ? body["fileName"] : `学生成绩-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}.xlsx`;
				if (rows.length === 0) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "没有可导出的成绩记录。"
					});
					return;
				}
				if (directory === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "没有指定保存目录。"
					});
					return;
				}
				try {
					sendJsonBody(response, 200, {
						ok: true,
						path: await writeGeneratedFile(directory, fileName, await buildGradesWorkbook(rows)),
						rows: rows.length
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("grades export failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `导出失败：${message}`
					});
				}
			}
		});
		const disposeSaveFile = registerRouteSafely(ctx, host, "save-file", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/save-file`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 67108864));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const directory = typeof body["directory"] === "string" ? body["directory"] : "";
				const fileName = typeof body["fileName"] === "string" ? body["fileName"] : "";
				const base64 = typeof body["data"] === "string" ? body["data"] : "";
				if (directory === "" || fileName === "" || base64 === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "缺少 directory / fileName / data。"
					});
					return;
				}
				try {
					sendJsonBody(response, 200, {
						ok: true,
						path: await writeGeneratedFile(directory, fileName, new Uint8Array(Buffer.from(base64, "base64")))
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("save-file failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `保存失败：${message}`
					});
				}
			}
		});
		const disposeTeacherImportPreview = registerRouteSafely(ctx, host, "teacher-import-preview", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/teacher-import-preview`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 16777216));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const base64 = typeof body.data === "string" ? body.data : "";
				if (base64 === "") {
					sendJsonBody(response, 400, {
						ok: false,
						error: "没有收到文件内容。"
					});
					return;
				}
				const classNames = Array.isArray(body.classNames) ? body.classNames.filter((item) => typeof item === "string") : [];
				const allowed = Array.isArray(body.allowedClasses) ? new Set(body.allowedClasses.filter((item) => typeof item === "string")) : void 0;
				try {
					const result = await parseTeacherRows(new Uint8Array(Buffer.from(base64, "base64")), classNames, allowed);
					const teachers = [...result.teachers.entries()].map(([studentNo, entry]) => ({
						studentNo,
						name: entry.name,
						row: entry.row,
						classes: entry.classes
					}));
					sendJsonBody(response, 200, {
						ok: true,
						total: teachers.length,
						teachers,
						errors: result.errors
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("teacher import preview failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `读取失败：${message}`
					});
				}
			}
		});
		const disposePickDirectory = registerRouteSafely(ctx, host, "pick-directory", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.preferences}/pick-directory`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let title = "选择导出位置";
				try {
					const raw = await readRequestBody(request, 4096);
					if (raw !== "") {
						const body = JSON.parse(raw);
						if (typeof body.title === "string" && body.title !== "") title = body.title;
					}
				} catch {}
				sendJsonBody(response, 200, {
					ok: true,
					path: await pickDirectory(title)
				});
			}
		});
		const disposeStudentExportLocal = registerRouteSafely(ctx, host, "student-export-local", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.studentCloud}/export-local`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 67108864));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const students = Array.isArray(body.students) ? body.students : [];
				if (students.length === 0) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "没有要导出的学生。"
					});
					return;
				}
				const fields = Array.isArray(body.fields) ? body.fields.filter((item) => typeof item === "string") : void 0;
				const outputDir = typeof body.outputDir === "string" && body.outputDir !== "" ? body.outputDir : defaultOutputDir();
				const fileName = typeof body.fileName === "string" && body.fileName !== "" ? body.fileName : "学生数据.xlsx";
				try {
					const records = students;
					const withPhotos = body.includePhotos === true;
					ctx.logger.info("student export: %d records, includePhotos=%s", records.length, String(withPhotos));
					const fetchPhotos = withPhotos ? async (ids) => {
						const config = readCloudConfig();
						const authToken = await resolveHostAuthToken(config);
						const headers = { "content-type": "application/json" };
						if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
						const upstream = await fetch(`${config.baseUrl}/api/students/photos-batch`, {
							method: "POST",
							headers,
							body: JSON.stringify({ ids }),
							signal: AbortSignal.timeout(18e4)
						});
						if (!upstream.ok) throw new Error(`取照片失败（HTTP ${upstream.status}）`);
						const data = await upstream.json();
						const out = /* @__PURE__ */ new Map();
						for (const [id, item] of Object.entries(data.photos ?? {})) {
							const binary = Buffer.from(item.data, "base64");
							out.set(id, {
								name: item.key,
								data: new Uint8Array(binary)
							});
						}
						return out;
					} : void 0;
					const result = await exportStudents(records, {
						fields,
						outputDir,
						fileName: fileName.replace(/\.(xlsx|zip)$/i, ""),
						includePhotos: withPhotos,
						fetchPhotos
					});
					sendJsonBody(response, 200, {
						ok: true,
						directory: outputDir,
						path: result.path,
						photos: result.photos,
						missing: result.missing
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("student export local failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `导出失败：${message}`
					});
				}
			}
		});
		const disposeJwCredentials = host.webServer.register({
			kind: "exact",
			path: jwCredentialsEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const send = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				try {
					if (request.method === "GET" || request.method === "HEAD") {
						const stored = await readJwCredentials();
						send(200, {
							ok: true,
							configured: stored !== void 0,
							username: stored?.username ?? "",
							updatedAt: stored?.updatedAt ?? ""
						});
						return;
					}
					if (request.method === "PUT" || request.method === "POST") {
						const raw = JSON.parse(await readRequestBody(request));
						if ((raw !== null && typeof raw === "object" ? raw : {}).action === "logout") {
							jwSession.reset();
							const stored = await readJwCredentials();
							send(200, {
								ok: true,
								configured: stored !== void 0,
								username: stored?.username ?? ""
							});
							return;
						}
						const body = raw !== null && typeof raw === "object" ? raw : {};
						if (typeof body["password"] !== "string" || body["password"] === "") {
							const saved = await readJwCredentials();
							console.error("[jw-login] 密码为空，尝试回落：", saved === void 0 ? "没有保存的凭据" : `读到 username=${saved.username} passwordLen=${saved.password?.length ?? 0}`);
							if (saved !== void 0) {
								body["password"] = saved.password;
								if (typeof body["username"] !== "string" || body["username"].trim() === "") body["username"] = saved.username;
							}
						} else console.error("[jw-login] 收到密码，长度=", String(body["password"]).length);
						const credentials = parseJwCredentials(body);
						if (credentials === void 0) {
							const diag = {
								username: String(body["username"] ?? ""),
								passwordLength: String(body["password"] ?? "").length
							};
							console.error("[jw-login] 校验失败", diag);
							send(400, {
								ok: false,
								error: "账号或密码格式无效。",
								detail: diag
							});
							return;
						}
						const result = await jwSession.loginWith(credentials);
						if (!result.loggedIn) {
							send(401, {
								ok: false,
								error: result.error === "" ? "账号或密码不正确。" : result.error
							});
							return;
						}
						await writeJwCredentials(credentials);
						jwSession.reset();
						const stored = await readJwCredentials();
						send(200, {
							ok: true,
							configured: true,
							username: credentials.username,
							updatedAt: stored?.updatedAt ?? ""
						});
						return;
					}
					if (request.method === "DELETE") {
						await clearJwCredentials();
						jwSession.reset();
						send(200, {
							ok: true,
							configured: false,
							username: ""
						});
						return;
					}
					response.writeHead(405, { allow: "GET, HEAD, PUT, POST, DELETE" });
					response.end();
				} catch (error) {
					const message = error instanceof Error ? error.message : "账号管理暂不可用。";
					ctx.logger.warn("jw-credentials endpoint failed: %s", message);
					send(error instanceof SyntaxError ? 400 : 503, {
						ok: false,
						error: message
					});
				}
			}
		});
		const disposeClassTimetable = host.webServer.register({
			kind: "exact",
			path: classTimetableEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const pick = (key) => {
					const value = url.searchParams.get(key);
					return value === null || value === "" ? void 0 : value;
				};
				await respondWithCachedTimetable(ctx, request, response, "class", url, () => jwSession.classTimetable(void 0, {
					xnm: pick("xnm"),
					xqm: pick("xqm"),
					grades: pick("grades"),
					colleges: pick("colleges"),
					majors: pick("majors"),
					campuses: pick("campuses"),
					bhId: pick("bhId")
				}), "班级课表");
			}
		});
		const disposeClassCascade = host.webServer.register({
			kind: "exact",
			path: classCascadeEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const pick = (key) => {
					const value = url.searchParams.get(key);
					return value === null || value === "" ? void 0 : value;
				};
				try {
					const payload = await jwSession.classCascade(void 0, {
						colleges: pick("colleges"),
						majors: pick("majors")
					});
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(request.method === "HEAD" ? void 0 : JSON.stringify({
						ok: true,
						...payload
					}));
				} catch (error) {
					const missing = error instanceof JwCredentialsMissingError;
					const message = error instanceof Error ? error.message : "级联选项暂不可用。";
					if (!missing) ctx.logger.warn("class cascade endpoint failed: %s", message);
					response.writeHead(missing ? 428 : 503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						needsCredentials: missing,
						error: message
					}));
				}
			}
		});
		const disposeRoomTimetable = host.webServer.register({
			kind: "exact",
			path: roomTimetableEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const pick = (key) => {
					const value = url.searchParams.get(key);
					return value === null || value === "" ? void 0 : value;
				};
				await respondWithCachedTimetable(ctx, request, response, "room", url, () => jwSession.roomTimetable(void 0, {
					xnm: pick("xnm"),
					xqm: pick("xqm"),
					campuses: pick("campuses"),
					buildings: pick("buildings"),
					zcd: pick("zcd"),
					cdId: pick("cdId")
				}), "场地课表");
			}
		});
		/**
		* 教师课表（kbdy/N214510）。
		*
		* 不带 jgh → 教师名册 + 筛选选项 + 本人；带 jgh → 该老师课表。
		* 默认（两者都不带）前端会选中本人。
		*/
		const disposeTeacherTimetable = host.webServer.register({
			kind: "exact",
			path: teacherTimetableEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const url = new URL(request.url ?? "/", "http://localhost");
				const pick = (key) => {
					const value = url.searchParams.get(key);
					return value === null || value === "" ? void 0 : value;
				};
				await respondWithCachedTimetable(ctx, request, response, "teacher", url, () => jwSession.teacherTimetable(void 0, {
					xnm: pick("xnm"),
					xqm: pick("xqm"),
					jgh: pick("jgh")
				}), "教师课表");
			}
		});
		/**
		* 教学设计会话登记：POST { sessionId }。
		*
		* 客户端把十五项提示词写进新会话后会调用它，Host 记下这个会话由「教学设计」
		* 发起，工具守卫随后只对这类会话强制走内置教案技能。
		* 只登记 id，不读会话内容，也不改变会话本身。
		*/
		const disposeLessonDesignSession = host.webServer.register({
			kind: "exact",
			path: lessonDesignSessionEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				try {
					const body = JSON.parse(await readRequestBody(request));
					const record = body !== null && typeof body === "object" ? body : void 0;
					const sessionId = typeof record?.sessionId === "string" ? record.sessionId.trim() : "";
					if (sessionId === "") {
						response.writeHead(400, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: false,
							error: "会话标识无效。"
						}));
						return;
					}
					markLessonDesignSession(sessionId);
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({ ok: true }));
				} catch (error) {
					if (error instanceof RequestBodyTooLargeError) {
						response.writeHead(413, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: false,
							error: "请求体过大。"
						}));
						return;
					}
					if (error instanceof SyntaxError) {
						response.writeHead(400, {
							"content-type": "application/json; charset=utf-8",
							"cache-control": "no-store"
						});
						response.end(JSON.stringify({
							ok: false,
							error: "请求格式无效。"
						}));
						return;
					}
					ctx.logger.warn("lesson design session endpoint failed: %s", error);
					response.writeHead(503, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify({
						ok: false,
						error: "教学设计会话登记暂不可用。"
					}));
				}
			}
		});
		const disposeTimetablePdf = host.webServer.register({
			kind: "exact",
			path: timetablePdfEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const sendJson = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				try {
					const raw = JSON.parse(await readRequestBody(request, maxTimetablePdfBodyBytes));
					const record = raw !== null && typeof raw === "object" ? raw : {};
					const directory = normalizeTargetDirectory(record.directory);
					const jobsRaw = Array.isArray(record.jobs) ? record.jobs : [];
					const jobs = [];
					for (const item of jobsRaw) {
						if (item === null || typeof item !== "object") continue;
						const entry = item;
						const name = typeof entry.name === "string" ? entry.name : "";
						const html = typeof entry.html === "string" ? entry.html : "";
						if (html === "") continue;
						jobs.push({
							name,
							html
						});
					}
					if (jobs.length === 0) {
						sendJson(400, {
							ok: false,
							error: "没有要导出的课表。"
						});
						return;
					}
					const result = await exportTimetablePdfs(jobs, directory);
					sendJson(200, {
						ok: true,
						files: result.files,
						failures: result.failures
					});
				} catch (error) {
					if (error instanceof RequestBodyTooLargeError) {
						sendJson(413, {
							ok: false,
							error: "课表内容过大，请减少一次导出的数量。"
						});
						return;
					}
					if (error instanceof SyntaxError) {
						sendJson(400, {
							ok: false,
							error: "请求格式无效。"
						});
						return;
					}
					if (error instanceof PdfBrowserMissingError) {
						sendJson(200, {
							ok: false,
							code: "browser-missing",
							error: error.message
						});
						return;
					}
					ctx.logger.warn("timetable pdf endpoint failed: %s", error);
					sendJson(503, {
						ok: false,
						error: error instanceof Error ? error.message : "导出 PDF 失败。"
					});
				}
			}
		});
		const registerXsgRoute = (label, suffix, handler) => registerRouteSafely(ctx, host, label, {
			kind: "exact",
			path: `${xsgAuthEndpoint}${suffix}`,
			handler
		});
		/** 三条路由共用的响应工具。 */
		const xsgSend = (response, status, body) => {
			response.writeHead(status, {
				"content-type": "application/json; charset=utf-8",
				"cache-control": "no-store"
			});
			response.end(JSON.stringify(body));
		};
		const disposeXsgStatus = registerXsgRoute("xiaoshigong-auth-status", "/status", async (request, response) => {
			if (!authenticateBusinessRequest(ctx, request, response)) return;
			if (request.method !== "GET" && request.method !== "HEAD") {
				response.writeHead(405, { allow: "GET, HEAD" });
				response.end();
				return;
			}
			try {
				const session = await readXsgSession();
				if (session === void 0) {
					xsgSend(response, 200, {
						ok: true,
						loggedIn: false,
						username: "",
						displayName: "",
						role: "",
						classes: []
					});
					return;
				}
				const config = readCloudConfig();
				try {
					const upstream = await fetch(`${config.baseUrl}/api/xiaoshigong-auth/status`, {
						headers: { authorization: `Bearer ${session.token}` },
						signal: AbortSignal.timeout(8e3)
					});
					if (upstream.ok) {
						const live = await upstream.json();
						xsgSend(response, 200, {
							ok: true,
							loggedIn: true,
							username: typeof live.username === "string" ? live.username : session.username,
							displayName: typeof live.displayName === "string" ? live.displayName : session.displayName,
							role: typeof live.role === "string" ? live.role : session.role,
							classes: Array.isArray(live.classes) ? live.classes.map(String) : session.classes,
							mustChangePassword: live.mustChangePassword === true
						});
						return;
					}
					if (upstream.status === 401) {
						await clearXsgSession();
						xsgSend(response, 200, {
							ok: true,
							loggedIn: false,
							username: "",
							displayName: "",
							role: "",
							classes: []
						});
						return;
					}
					ctx.logger.warn("xiaoshigong status upstream %d, falling back to local session", upstream.status);
				} catch (error) {
					ctx.logger.warn("xiaoshigong status upstream failed: %s", error instanceof Error ? error.message : error);
				}
				xsgSend(response, 200, {
					ok: true,
					loggedIn: true,
					username: session.username,
					displayName: session.displayName,
					role: session.role,
					classes: session.classes,
					mustChangePassword: session.mustChangePassword === true
				});
			} catch (error) {
				ctx.logger.warn("xiaoshigong status failed: %s", error instanceof Error ? error.message : error);
				xsgSend(response, 503, {
					ok: false,
					error: "账号服务暂不可用。"
				});
			}
		});
		const disposeXsgLogin = registerXsgRoute("xiaoshigong-auth-login", "/login", async (request, response) => {
			if (!authenticateBusinessRequest(ctx, request, response)) return;
			if (request.method !== "POST") {
				response.writeHead(405, { allow: "POST" });
				response.end();
				return;
			}
			try {
				const raw = await readRequestBody(request, maxPreferencesBodyBytes);
				const parsed = JSON.parse(raw);
				const record = parsed !== null && typeof parsed === "object" ? parsed : {};
				let username = typeof record.username === "string" ? record.username.trim() : "";
				let password = typeof record.password === "string" ? record.password : "";
				if (password === "") try {
					const saved = await readXsgCredentials();
					if (saved !== void 0) {
						password = saved.credentials.password;
						if (username === "") username = saved.credentials.username;
					}
				} catch {}
				if (username === "" || password === "") {
					xsgSend(response, 400, {
						ok: false,
						error: "请填写账号和密码。"
					});
					return;
				}
				const config = readCloudConfig();
				const upstream = await fetch(`${config.baseUrl}/api/xiaoshigong-auth/login`, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						accept: "application/json"
					},
					body: JSON.stringify({
						username,
						password
					}),
					signal: AbortSignal.timeout(3e4)
				});
				const text = await upstream.text();
				let payload = {};
				try {
					payload = JSON.parse(text);
				} catch {
					xsgSend(response, 502, {
						ok: false,
						error: `云端返回的不是 JSON：${text.slice(0, 120)}`
					});
					return;
				}
				if (!upstream.ok || typeof payload.token !== "string") {
					const detail = typeof payload.detail === "string" && payload.detail !== "" ? payload.detail : upstream.status === 401 ? "账号或密码不正确" : `登录失败（HTTP ${upstream.status}）`;
					xsgSend(response, upstream.status === 401 || upstream.status === 403 ? upstream.status : 502, {
						ok: false,
						error: detail
					});
					return;
				}
				const session = {
					token: payload.token,
					username: typeof payload.username === "string" ? payload.username : username,
					displayName: typeof payload.displayName === "string" ? payload.displayName : "",
					role: typeof payload.role === "string" ? payload.role : "teacher",
					classes: Array.isArray(payload.classes) ? payload.classes.map(String) : [],
					mustChangePassword: payload.mustChangePassword === true,
					loggedInAt: (/* @__PURE__ */ new Date()).toISOString()
				};
				await writeXsgSession(session);
				clearDictCache();
				try {
					await writeXsgCredentials({
						username,
						password
					});
				} catch (error) {
					ctx.logger.warn("save xiaoshigong credentials failed: %s", error instanceof Error ? error.message : String(error));
				}
				xsgSend(response, 200, {
					ok: true,
					username: session.username,
					displayName: session.displayName,
					role: session.role,
					classes: session.classes
				});
			} catch (error) {
				const message = error instanceof Error ? error.message : "登录失败。";
				ctx.logger.warn("xiaoshigong login failed: %s", message);
				xsgSend(response, 503, {
					ok: false,
					error: message
				});
			}
		});
		const disposeXsgLogout = registerXsgRoute("xiaoshigong-auth-logout", "/logout", async (request, response) => {
			if (!authenticateBusinessRequest(ctx, request, response)) return;
			if (request.method !== "POST") {
				response.writeHead(405, { allow: "POST" });
				response.end();
				return;
			}
			await clearXsgSession();
			clearDictCache();
			xsgSend(response, 200, { ok: true });
		});
		const registerAccountAdminGet = (label, path) => registerRouteSafely(ctx, host, label, {
			kind: "exact",
			path,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET, HEAD" });
					response.end();
					return;
				}
				const config = readCloudConfig();
				const authToken = await resolveHostAuthToken(config);
				try {
					const upstream = await fetch(`${config.baseUrl}/api${path.slice(17)}`, {
						headers: authToken === "" ? {} : { authorization: `Bearer ${authToken}` },
						signal: AbortSignal.timeout(3e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					const outHeaders = {
						"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					};
					const disposition = upstream.headers.get("content-disposition");
					if (disposition !== null) outHeaders["content-disposition"] = disposition;
					response.writeHead(upstream.status, outHeaders);
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn(`${label} failed: %s`, error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		const disposeAccountTemplate = registerAccountAdminGet("account-admin-template", `${CODEX_UI_API_ENDPOINTS.accountAdmin}/template`);
		const disposeAccountList = registerAccountAdminGet("account-admin-list", `${CODEX_UI_API_ENDPOINTS.accountAdmin}/list`);
		const disposeAccountClasses = registerAccountAdminGet("account-admin-classes", `${CODEX_UI_API_ENDPOINTS.accountAdmin}/classes`);
		const disposeCertTemplates = registerRouteSafely(ctx, host, "certificate-templates", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.certificates}/templates`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				sendJsonBody(response, 200, {
					ok: true,
					templates: [{
						id: "freshman",
						label: "新生在学证明"
					}, {
						id: "senior",
						label: "在校证明（老生）"
					}]
				});
			}
		});
		const disposeCertGenerate = registerRouteSafely(ctx, host, "certificate-generate", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.certificates}/generate`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 262144));
				} catch {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const students = Array.isArray(body.students) ? body.students : [];
				const template = body.template === "freshman" ? "freshman" : "senior";
				const outputDir = typeof body.outputDir === "string" && body.outputDir !== "" ? body.outputDir : defaultOutputDir();
				const certDate = typeof body.certDate === "string" && body.certDate !== "" ? new Date(body.certDate) : /* @__PURE__ */ new Date();
				if (students.length === 0) {
					sendJsonBody(response, 400, {
						ok: false,
						error: "请先选择学生。"
					});
					return;
				}
				try {
					const reader = makeTemplateReader(pluginRoot$1());
					const jobs = students.map((item) => ({
						student: studentFromRow(item),
						template
					}));
					const problems = checkStudents(jobs, certDate);
					if (problems.length > 0) {
						sendJsonBody(response, 200, {
							ok: false,
							error: "有学生不能开证明",
							problems: problems.map((item) => ({
								studentNo: item.student.studentNo,
								name: item.student.name,
								messages: item.messages
							}))
						});
						return;
					}
					const results = await buildCertificates(jobs, (fileName) => reader("certificate", fileName), certDate);
					const written = [];
					for (const item of results) {
						const full = await writeGeneratedFile(outputDir, item.name, item.data);
						written.push({
							name: item.name,
							path: full
						});
					}
					sendJsonBody(response, 200, {
						ok: true,
						directory: outputDir,
						files: written
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("certificate generate failed: %s", message);
					sendJsonBody(response, 500, {
						ok: false,
						error: `生成失败：${message}`
					});
				}
			}
		});
		const disposeDormOverview = registerAccountAdminGet("dormitory-overview", `${CODEX_UI_API_ENDPOINTS.dormitory}/overview`);
		const disposeDormCounselors = registerRouteSafely(ctx, host, "dormitory-counselors", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.dormitory}/counselors`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const config = readCloudConfig();
				const authToken = await resolveHostAuthToken(config);
				const search = new URL(request.url ?? "/", "http://localhost").search;
				try {
					const upstream = await fetch(`${config.baseUrl}/api/dormitory/counselors${search}`, {
						headers: authToken === "" ? {} : { authorization: `Bearer ${authToken}` },
						signal: AbortSignal.timeout(3e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					response.writeHead(upstream.status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					});
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn("dormitory counselors failed: %s", error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		registerRouteSafely(ctx, host, "dormitory-export-local", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.dormitory}/export-docx`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const sendJson = (status, body) => {
					const payload = Buffer.from(JSON.stringify(body), "utf8");
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					});
					response.end(payload);
				};
				let body;
				try {
					const raw = await readRequestBody(request, 2097152);
					body = JSON.parse(raw);
				} catch {
					sendJson(400, {
						ok: false,
						error: "请求体格式错误。"
					});
					return;
				}
				const rooms = Array.isArray(body.rooms) ? body.rooms : [];
				if (rooms.length === 0) {
					sendJson(400, {
						ok: false,
						error: "请先选择宿舍。"
					});
					return;
				}
				const outputDir = typeof body.outputDir === "string" && body.outputDir !== "" ? body.outputDir : defaultOutputDir();
				const fileName = typeof body.fileName === "string" && body.fileName !== "" ? body.fileName : "宿舍门牌.docx";
				try {
					const reader = makeTemplateReader(pluginRoot$1());
					sendJson(200, {
						ok: true,
						directory: outputDir,
						path: await writeGeneratedFile(outputDir, fileName, await buildDoorplates(rooms, (fileName2) => reader("doorplate", fileName2)))
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("dormitory export local failed: %s", message);
					sendJson(500, {
						ok: false,
						error: `生成失败：${message}`
					});
				}
			}
		});
		/** 宿舍的两个 POST 接口：都只是转发 JSON，返回体按需是 JSON 或二进制。 */
		const registerDormPost = (label, action) => registerRouteSafely(ctx, host, label, {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.dormitory}/${action}`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const config = readCloudConfig();
				let raw;
				try {
					raw = await readRequestBody(request, 262144);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "请求体过大。"
					}));
					return;
				}
				const authToken = await resolveHostAuthToken(config);
				const headers = { "content-type": "application/json" };
				if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
				try {
					const upstream = await fetch(`${config.baseUrl}/api/dormitory/${action}`, {
						method: "POST",
						headers,
						body: raw,
						signal: AbortSignal.timeout(12e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					const outHeaders = {
						"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					};
					const disposition = upstream.headers.get("content-disposition");
					if (disposition !== null) outHeaders["content-disposition"] = disposition;
					response.writeHead(upstream.status, outHeaders);
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn("dormitory %s failed: %s", action, error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		const disposeDormMove = registerDormPost("dormitory-move", "move");
		const disposeDormCapacity = registerDormPost("dormitory-set-capacity", "set-capacity");
		const disposeDormExport = registerDormPost("dormitory-export", "export");
		const registerImaProxy = (label, upstreamPath) => registerRouteSafely(ctx, host, label, {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.ima}${upstreamPath}`,
			handler: async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const reqHeaders = request.headers ?? {};
				const clientId = String(reqHeaders["x-ima-client-id"] ?? "");
				const apiKey = String(reqHeaders["x-ima-api-key"] ?? "");
				let raw;
				try {
					raw = await readRequestBody(request, 65536);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({ detail: "请求体过大。" }));
					return;
				}
				try {
					const upstream = await fetch(`${readCloudConfig().baseUrl}/api/ima${upstreamPath}`, {
						method: "POST",
						headers: {
							"content-type": "application/json",
							"x-ima-client-id": clientId,
							"x-ima-api-key": apiKey
						},
						body: raw,
						signal: AbortSignal.timeout(12e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					response.writeHead(upstream.status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					});
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn("%s failed: %s", label, error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({ detail: "连不上云端服务。" }));
				}
			}
		});
		const disposeImaKbList = registerImaProxy("ima-knowledge-base-list", "/wiki/search_knowledge_base");
		const disposeImaAsk = registerImaProxy("ima-ask", "/ask");
		const disposeImaWebKb = registerRouteSafely(ctx, host, "ima-web-kb", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/knowledge-bases`,
			handler: async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const reqHeaders = request.headers ?? {};
				const cookieRaw = String(reqHeaders["x-ima-cookie"] ?? "").trim();
				if (cookieRaw === "") {
					sendJsonBody(response, 401, { detail: {
						code: "ima-not-bound",
						message: "还没有绑定 ima 账号，请先扫码绑定。"
					} });
					return;
				}
				try {
					await readRequestBody(request, 262144);
				} catch {}
				const session = parseCookieString(cookieRaw);
				if (session.token === "") {
					sendJsonBody(response, 401, { detail: {
						code: "ima-not-bound",
						message: "ima 登录态不完整，请重新扫码绑定。"
					} });
					return;
				}
				try {
					const fresh = await ensureFresh(session);
					const items = await listKnowledgeBases(fresh);
					const payload = Buffer.from(JSON.stringify({
						ok: true,
						items
					}), "utf8");
					const headers = {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					};
					if (fresh.token !== session.token) headers["x-ima-token-refresh"] = sessionCookie$2(fresh);
					response.writeHead(200, headers);
					response.end(payload);
				} catch (error) {
					const imaError = error instanceof ImaWebError ? error : void 0;
					const message = imaError?.message ?? (error instanceof Error ? error.message : "列知识库失败。");
					const expired = imaError?.code === "login-expired" || /登录.*过期|重新扫码|凭证|服务繁忙|繁忙/i.test(message);
					ctx.logger.warn("ima knowledge-bases failed: %s", message);
					sendJsonBody(response, expired ? 401 : 502, { detail: {
						code: expired ? "ima-login-expired" : "ima-error",
						message: expired ? "ima 登录已过期，请重新扫码绑定。" : message
					} });
				}
			}
		});
		const disposeImaWebAsk = registerRouteSafely(ctx, host, "ima-web-ask", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/ask`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				let body;
				try {
					body = JSON.parse(await readRequestBody(request, 1048576));
				} catch {
					sendJsonBody(response, 400, { detail: {
						code: "ima-bad-request",
						message: "请求体格式错误。"
					} });
					return;
				}
				const question = String(body["question"] ?? "").trim();
				const knowledgeIds = Array.isArray(body["knowledgeBaseIds"]) ? body["knowledgeBaseIds"].filter((item) => typeof item === "string" && item.trim() !== "") : [];
				const headerCookie = request.headers === void 0 ? void 0 : request.headers["x-ima-cookie"];
				const cookieRaw = String(headerCookie ?? body["cookie"] ?? "").trim();
				if (knowledgeIds.length === 0) {
					sendJsonBody(response, 400, { detail: {
						code: "ima-no-knowledge-base",
						message: "请先选择一个知识库。"
					} });
					return;
				}
				if (cookieRaw === "") {
					sendJsonBody(response, 401, { detail: {
						code: "ima-not-bound",
						message: "还没有绑定 ima 账号。"
					} });
					return;
				}
				const session = parseCookieString(cookieRaw);
				if (session.token === "") {
					sendJsonBody(response, 401, { detail: {
						code: "ima-not-bound",
						message: "绑定信息不完整，请重新扫码绑定。"
					} });
					return;
				}
				let fresh;
				let sessionId;
				try {
					fresh = await ensureFresh(session);
					sessionId = await initSession(fresh);
				} catch (error) {
					const imaError = error instanceof ImaWebError ? error : void 0;
					const message = imaError?.message ?? (error instanceof Error ? error.message : "ima 请求失败。");
					const expired = imaError?.code === "login-expired" || /登录.*过期|重新扫码|凭证|服务繁忙|繁忙/i.test(message);
					const code = expired ? "ima-login-expired" : imaError?.code === "not-bound" ? "ima-not-bound" : "ima-error";
					ctx.logger.warn("ima ask prep failed: %s", message);
					sendJsonBody(response, code === "ima-error" ? 502 : 401, { detail: {
						code,
						message: expired ? "ima 登录已过期，请重新扫码绑定。" : message
					} });
					return;
				}
				const out = response;
				const headers = {
					"content-type": "text/event-stream; charset=utf-8",
					"cache-control": "no-store",
					"x-accel-buffering": "no"
				};
				if (fresh.token !== session.token) headers["x-ima-token-refresh"] = sessionCookie$2(fresh);
				out.writeHead(200, headers);
				const emit = (event) => {
					const name = String(event["type"] ?? "message");
					out.write(Buffer.from(`event: ${name}
data: ${JSON.stringify(event)}

`, "utf8"));
				};
				try {
					for await (const event of askStream(fresh, sessionId, question, knowledgeIds)) emit(event);
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("ima ask stream failed: %s", message);
					emit({
						type: "error",
						message: `生成答案时出错：${message}`
					});
				} finally {
					out.end();
				}
			}
		});
		const disposeImaWebBind = registerRouteSafely(ctx, host, "ima-web-bind", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/bind`,
			handler: async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const send = (status, body) => {
					const payload = Buffer.from(JSON.stringify(body), "utf8");
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					});
					response.end(payload);
				};
				try {
					send(200, {
						ok: true,
						cookie: await bindByBrowser({ warn: (message) => {
							ctx.logger.warn(message);
						} })
					});
				} catch (error) {
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("ima bind failed: %s", message);
					send(500, { detail: {
						code: "ima-bind-failed",
						message
					} });
				}
			}
		});
		const qrSessions = /* @__PURE__ */ new Map();
		let qrPortSeed = 9350;
		/** 回收过期会话。 */
		const sweepQrSessions = () => {
			for (const [id, session] of qrSessions) if (session.isExpired()) {
				session.dispose();
				qrSessions.delete(id);
			}
		};
		const disposeImaQrStart = registerRouteSafely(ctx, host, "ima-web-qr-start", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/start`,
			handler: async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const send = (status, body) => {
					const payload = Buffer.from(JSON.stringify(body), "utf8");
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					});
					response.end(payload);
				};
				sweepQrSessions();
				const session = new QrSession();
				qrPortSeed = qrPortSeed >= 9400 ? 9350 : qrPortSeed + 1;
				try {
					await session.start(qrPortSeed, (message) => {
						ctx.logger.warn(message);
					});
					qrSessions.set(session.id, session);
					send(200, {
						ok: true,
						sessionId: session.id,
						qr: session.qrBase64
					});
				} catch (error) {
					await session.dispose();
					const message = error instanceof Error ? error.message : String(error);
					ctx.logger.warn("ima qr start failed: %s", message);
					send(500, { detail: {
						code: "ima-qr-failed",
						message
					} });
				}
			}
		});
		const disposeImaQrStatus = registerRouteSafely(ctx, host, "ima-web-qr-status", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.imaWeb}/qr/status`,
			handler: async (request, response) => {
				const send = (status, body) => {
					const payload = Buffer.from(JSON.stringify(body), "utf8");
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					});
					response.end(payload);
				};
				const id = new URL(request.url ?? "/", "http://localhost").searchParams.get("id") ?? "";
				const session = qrSessions.get(id);
				if (session === void 0) {
					send(404, { detail: {
						code: "ima-qr-not-found",
						message: "绑定会话已失效，请重新点击绑定。"
					} });
					return;
				}
				const body = {
					ok: true,
					status: session.status
				};
				if (session.status === "success") {
					body["cookie"] = session.cookie;
					qrSessions.delete(id);
				}
				if (session.status === "failed" || session.status === "expired") {
					body["message"] = session.error;
					qrSessions.delete(id);
				}
				send(200, body);
			}
		});
		const disposeImaAnswer = registerRouteSafely(ctx, host, "ima-answer", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.ima}/answer`,
			handler: async (request, response) => {
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const reqHeaders = request.headers ?? {};
				const clientId = String(reqHeaders["x-ima-client-id"] ?? "");
				const apiKey = String(reqHeaders["x-ima-api-key"] ?? "");
				let raw;
				try {
					raw = await readRequestBody(request, 65536);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({ detail: "请求体过大。" }));
					return;
				}
				const body = JSON.parse(raw === "" ? "{}" : raw);
				const knowledgeBaseId = typeof body.knowledgeBaseId === "string" ? body.knowledgeBaseId : "";
				const question = typeof body.question === "string" ? body.question : "";
				if (knowledgeBaseId === "" || question.trim() === "") {
					response.writeHead(400, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({ detail: "缺少知识库或问题。" }));
					return;
				}
				try {
					const result = await answerQuestion({
						llm: ctx.get("llm"),
						defaultModel: ctx.get("agentDefaultModel"),
						question: question.trim(),
						backendAsk: async () => {
							const upstream = await fetch(`${readCloudConfig().baseUrl}/api/ima/ask`, {
								method: "POST",
								headers: {
									"content-type": "application/json",
									"x-ima-client-id": clientId,
									"x-ima-api-key": apiKey
								},
								body: JSON.stringify({
									knowledgeBaseId,
									question
								}),
								signal: AbortSignal.timeout(12e4)
							});
							if (!upstream.ok) {
								const text = await upstream.text();
								let detail = `检索失败（HTTP ${upstream.status}）`;
								try {
									const parsed = JSON.parse(text);
									if (typeof parsed.detail === "string") detail = parsed.detail;
								} catch {}
								throw new Error(detail);
							}
							return await upstream.json();
						}
					});
					const payload = Buffer.from(JSON.stringify(result), "utf8");
					response.writeHead(200, {
						"content-type": "application/json; charset=utf-8",
						"content-length": String(payload.byteLength),
						"cache-control": "no-store"
					});
					response.end(payload);
				} catch (error) {
					ctx.logger.warn("ima answer failed: %s", error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({ detail: error instanceof Error ? error.message : "生成答案失败。" }));
				}
			}
		});
		const disposeAccountChangePassword = registerRouteSafely(ctx, host, "account-admin-change-password", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}/change-password`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const config = readCloudConfig();
				let raw;
				try {
					raw = await readRequestBody(request, 16384);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "请求体过大。"
					}));
					return;
				}
				const authToken = await resolveHostAuthToken(config);
				const headers = { "content-type": "application/json" };
				if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
				try {
					const upstream = await fetch(`${config.baseUrl}/api/account-admin/change-password`, {
						method: "POST",
						headers,
						body: raw,
						signal: AbortSignal.timeout(3e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					response.writeHead(upstream.status, {
						"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					});
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn("account-admin-change-password failed: %s", error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		const registerAccountAdminPost = (label, suffix, maxBytes) => registerRouteSafely(ctx, host, label, {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}${suffix}`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const config = readCloudConfig();
				let raw;
				try {
					raw = await readRequestBody(request, maxBytes);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "请求体过大。"
					}));
					return;
				}
				const authToken = await resolveHostAuthToken(config);
				const headers = { "content-type": "application/json" };
				if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
				try {
					const upstream = await fetch(`${config.baseUrl}/api/account-admin${suffix}`, {
						method: "POST",
						headers,
						body: raw,
						signal: AbortSignal.timeout(3e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					response.writeHead(upstream.status, {
						"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					});
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn(`${label} failed: %s`, error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		const disposeAccountCreate = registerAccountAdminPost("account-admin-create", "/create", 8192);
		const disposeAccountSetClasses = registerAccountAdminPost("account-admin-set-classes", "/set-classes", 262144);
		const disposeAccountResetPassword = registerAccountAdminPost("account-admin-reset-password", "/reset-password", 8192);
		const disposeAccountDisable = registerAccountAdminPost("account-admin-disable", "/disable", 8192);
		const disposeAccountImport = registerRouteSafely(ctx, host, "account-admin-import", {
			kind: "exact",
			path: `${CODEX_UI_API_ENDPOINTS.accountAdmin}/import`,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "POST" });
					response.end();
					return;
				}
				const config = readCloudConfig();
				let body;
				try {
					body = await readRawBody(request, 8388608);
				} catch {
					response.writeHead(413, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "文件太大（上限 8 MB）"
					}));
					return;
				}
				const authToken = await resolveHostAuthToken(config);
				const headers = { "content-type": String(request.headers["content-type"] ?? "") };
				if (authToken !== "") headers.authorization = `Bearer ${authToken}`;
				try {
					const upstream = await fetch(`${config.baseUrl}/api/account-admin/import`, {
						method: "POST",
						headers,
						body: new Uint8Array(body).buffer,
						signal: AbortSignal.timeout(6e4)
					});
					const buffer = Buffer.from(await upstream.arrayBuffer());
					response.writeHead(upstream.status, {
						"content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
						"content-length": String(buffer.byteLength),
						"cache-control": "no-store"
					});
					response.end(buffer);
				} catch (error) {
					ctx.logger.warn("account-admin-import failed: %s", error instanceof Error ? error.message : error);
					response.writeHead(502, { "content-type": "application/json; charset=utf-8" });
					response.end(JSON.stringify({
						ok: false,
						error: "连不上云端服务。"
					}));
				}
			}
		});
		const disposeYibanLogin = registerRouteSafely(ctx, host, "yiban-login", {
			kind: "exact",
			path: yibanLoginEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const sendJson = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				if (request.method === "GET" || request.method === "HEAD") {
					const [session, saved] = await Promise.all([readYibanSession(), readYibanCredentials()]);
					sendJson(200, {
						ok: true,
						loggedIn: session === void 0 ? false : await probeYibanSessionAlive(session.cookie),
						username: session?.username ?? saved?.credentials.username ?? "",
						loggedInAt: session?.loggedInAt ?? "",
						hasSavedPassword: saved !== void 0
					});
					return;
				}
				if (request.method !== "POST") {
					response.writeHead(405, { allow: "GET, POST" });
					response.end();
					return;
				}
				try {
					const raw = JSON.parse(await readRequestBody(request, maxPreferencesBodyBytes));
					const record = raw !== null && typeof raw === "object" ? raw : {};
					const action = typeof record.action === "string" ? record.action : "";
					if (action === "captcha" || action === "refresh") {
						const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
						const result = action === "refresh" && sessionId !== "" ? await refreshCaptcha(sessionId) : await startLogin();
						sendJson(200, {
							ok: true,
							sessionId: result.sessionId,
							image: result.image
						});
						return;
					}
					if (action === "login") {
						const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
						const username = typeof record.username === "string" ? record.username : "";
						let password = typeof record.password === "string" ? record.password : "";
						const captcha = typeof record.captcha === "string" ? record.captcha : "";
						if (password === "") {
							const saved = await readYibanCredentials();
							if (saved !== void 0 && (username === "" || saved.credentials.username === username.trim())) password = saved.credentials.password;
						}
						if (password === "") {
							sendJson(200, {
								ok: false,
								error: "请输入密码。"
							});
							return;
						}
						const result = await submitLogin(sessionId, username, password, captcha);
						if (!result.ok) {
							sendJson(200, {
								ok: false,
								error: result.error
							});
							return;
						}
						await writeYibanSession({
							cookie: result.cookie,
							username: username.trim(),
							loggedInAt: (/* @__PURE__ */ new Date()).toISOString()
						});
						invalidateYibanProbe();
						await writeYibanCredentials({
							username: username.trim(),
							password
						});
						sendJson(200, {
							ok: true,
							username: username.trim()
						});
						return;
					}
					if (action === "logout") {
						await clearYibanSession();
						invalidateYibanProbe();
						sendJson(200, { ok: true });
						return;
					}
					sendJson(400, {
						ok: false,
						error: "未知操作。"
					});
				} catch (error) {
					if (error instanceof RequestBodyTooLargeError) {
						sendJson(413, {
							ok: false,
							error: "请求体过大。"
						});
						return;
					}
					if (error instanceof SyntaxError) {
						sendJson(400, {
							ok: false,
							error: "请求格式无效。"
						});
						return;
					}
					ctx.logger.warn("yiban login endpoint failed: %s", error);
					sendJson(503, {
						ok: false,
						error: error instanceof Error ? error.message : "请假审批登录服务暂不可用。"
					});
				}
			}
		});
		const disposeYibanLeave = registerRouteSafely(ctx, host, "yiban-leave", {
			kind: "exact",
			path: yibanLeaveEndpoint,
			handler: async (request, response) => {
				if (!authenticateBusinessRequest(ctx, request, response)) return;
				const sendJson = (status, body) => {
					response.writeHead(status, {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store"
					});
					response.end(JSON.stringify(body));
				};
				const url = new URL(request.url ?? "/", "http://localhost");
				const mode = url.searchParams.get("mode") ?? "list";
				if (mode === "approve") {
					if (request.method !== "POST") {
						response.writeHead(405, { allow: "POST" });
						response.end();
						return;
					}
					try {
						let body;
						try {
							body = JSON.parse(await readRequestBody(request));
						} catch {
							sendJson(400, {
								ok: false,
								error: "审核请求体格式错误。"
							});
							return;
						}
						if (body === null || typeof body !== "object") {
							sendJson(400, {
								ok: false,
								error: "审核请求体格式错误。"
							});
							return;
						}
						const rawIds = body.ids;
						const idsFromArray = Array.isArray(rawIds) ? rawIds.filter((item) => typeof item === "string") : [];
						const singleId = typeof body.id === "string" ? body.id : "";
						const ids = (idsFromArray.length > 0 ? idsFromArray : [singleId]).map((item) => item.trim()).filter((item) => item !== "");
						const verdict = body.verdict === "N" ? "N" : body.verdict === "Y" ? "Y" : "";
						const memo = typeof body.memo === "string" ? body.memo : "";
						if (ids.length === 0) {
							sendJson(400, {
								ok: false,
								error: "缺少请假记录标识。"
							});
							return;
						}
						if (verdict === "") {
							sendJson(400, {
								ok: false,
								error: "审核结论必须是 Y 或 N。"
							});
							return;
						}
						if (verdict === "N" && memo.trim() === "") {
							sendJson(400, {
								ok: false,
								error: "退回必须填写审核备注。"
							});
							return;
						}
						sendJson(200, {
							ok: true,
							message: (await submitLeaveApproval({
								ids,
								verdict,
								memo
							})).message
						});
					} catch (error) {
						if (error instanceof YibanSessionExpiredError) {
							sendJson(200, {
								ok: false,
								code: "session-expired",
								error: error.message
							});
							return;
						}
						ctx.logger.warn("yiban leave approve failed: %s", error);
						sendJson(503, {
							ok: false,
							error: error instanceof Error ? error.message : "审核提交失败。"
						});
					}
					return;
				}
				if (request.method !== "GET" && request.method !== "HEAD") {
					response.writeHead(405, { allow: "GET" });
					response.end();
					return;
				}
				try {
					if (mode === "dept") {
						const parent = url.searchParams.get("parent") ?? "";
						sendJson(200, {
							ok: true,
							options: await fetchDeptOptions(parent === "" ? void 0 : parent)
						});
						return;
					}
					if (mode === "status") {
						const options = await fetchStatusOptions();
						sendJson(200, {
							ok: true,
							options,
							allValue: allStatusValue(options)
						});
						return;
					}
					if (mode === "outofcampus") {
						const map = await fetchOutOfCampus();
						const values = {};
						for (const [key, value] of map) values[key] = value;
						sendJson(200, {
							ok: true,
							values
						});
						return;
					}
					if (mode === "attachments") {
						const ids = (url.searchParams.get("ids") ?? "").split(",").map((text) => text.trim()).filter((text) => text !== "");
						if (ids.length === 0) {
							sendJson(200, {
								ok: true,
								attachments: {}
							});
							return;
						}
						const map = await fetchAttachmentsByIds(ids);
						const attachments = {};
						for (const [id, list] of map) attachments[id] = list;
						sendJson(200, {
							ok: true,
							attachments
						});
						return;
					}
					if (mode === "detail") {
						const id = url.searchParams.get("id") ?? "";
						if (id === "") {
							sendJson(400, {
								ok: false,
								error: "缺少请假记录标识。"
							});
							return;
						}
						sendJson(200, {
							ok: true,
							detail: await fetchLeaveDetail(id)
						});
						return;
					}
					if (mode !== "list") {
						sendJson(400, {
							ok: false,
							error: "未知的查询类型。"
						});
						return;
					}
					const filter = { ...EMPTY_LEAVE_FILTER };
					for (const key of Object.keys(EMPTY_LEAVE_FILTER)) filter[key] = url.searchParams.get(key) ?? "";
					if (filter.status === "") filter.status = allStatusValue(await fetchStatusOptions());
					if (filter.fifteenDays === "") filter.fifteenDays = "Y";
					const pageNum = Number(url.searchParams.get("pageNum") ?? "1");
					const pageSize = Number(url.searchParams.get("pageSize") ?? "20");
					sendJson(200, {
						ok: true,
						...await fetchLeaveList({
							pageNum: Number.isFinite(pageNum) ? pageNum : 1,
							pageSize: Number.isFinite(pageSize) ? pageSize : 20,
							filter
						})
					});
				} catch (error) {
					if (error instanceof YibanSessionExpiredError) {
						sendJson(200, {
							ok: false,
							code: "session-expired",
							error: error.message
						});
						return;
					}
					if (error instanceof YibanEmptyResultError) {
						sendJson(200, {
							ok: true,
							rows: [],
							total: 0,
							pageNum: 1,
							pageSize: 20,
							totalPage: 0
						});
						return;
					}
					ctx.logger.warn("yiban leave endpoint failed: %s", error);
					sendJson(503, {
						ok: false,
						error: error instanceof Error ? error.message : "请假审批服务暂不可用。"
					});
				}
			}
		});
		const disposePreload = scheduleTimetablePreload(ctx, timetableCache, {
			teacherRoster: () => jwSession.teacherTimetable(void 0, {}),
			classList: () => jwSession.classTimetable(void 0, {}),
			roomList: () => jwSession.roomTimetable(void 0, {})
		});
		return () => {
			disposeDependencyInstaller();
			disposePreload();
			foregroundExplorer.dispose();
			disposeConnectors();
			disposeDependencies();
			disposeExplorer();
			disposePreferences();
			disposeSessionMove();
			disposeYibanLogin();
			disposeYibanLeave();
			disposeAccountTemplate();
			disposeAccountList();
			disposeAccountClasses();
			disposeCertTemplates();
			disposeStudentImportPreview();
			disposeStudentTemplate();
			disposeStudentExportLocal();
			disposePickDirectory();
			disposeSaveFile();
			disposeGradesExport();
			disposeXjbtContinueEdu();
			disposeXjbtCredentials();
			disposeJxjyData();
			disposeDrawingsList();
			disposeDrawingsRaw();
			disposeDrawingsAi();
			disposeDrawingsModels();
			disposeLoginHubCredentials();
			disposeCvaeDicts();
			disposeCvaeStandards();
			disposeCvaeStandard();
			disposeCvaeStandardText();
			disposeCvaeFile();
			disposeCvaePolicies();
			disposeCvaePolicy();
			disposeTalentPlanUpload();
			disposeTalentPlanReview();
			disposeDrawingsUpload();
			disposeDrawingsItem();
			disposeSaveVcf();
			disposeJxjyOverview();
			disposeJxjyLogout();
			disposeJxjyCertificate();
			disposeJxbtInvoices();
			disposeJxbtExams();
			disposeJxbtOpenLearn();
			disposeJxbtInvoiceDownload();
			disposeTeacherImportPreview();
			disposeCertGenerate();
			disposeDormOverview();
			disposeDormCounselors();
			disposeDormMove();
			disposeDormCapacity();
			disposeDormExport();
			disposeImaKbList();
			disposeImaAsk();
			disposeImaAnswer();
			disposeImaWebKb();
			disposeImaWebAsk();
			disposeImaWebBind();
			disposeImaQrStart();
			disposeImaQrStatus();
			for (const session of qrSessions.values()) session.dispose();
			qrSessions.clear();
			disposeAccountImport();
			disposeAccountChangePassword();
			disposeAccountCreate();
			disposeAccountSetClasses();
			disposeAccountResetPassword();
			disposeAccountDisable();
			disposeXsgStatus();
			disposeXsgLogin();
			disposeXsgLogout();
			disposeTimetablePdf();
			disposeTimetable();
			disposeTimetableTerms();
			disposeJwSession();
			disposeJwCredentials();
			disposeGrades();
			disposeStudentYiban();
			disposeStudentLocal();
			disposeClassTimetable();
			disposeClassCascade();
			disposeRoomTimetable();
			disposeTeacherTimetable();
			disposeLessonDesignSession();
		};
	}, "michengai-codex-ui: catalogs");
}
//#endregion
export { RequestBodyTooLargeError, apply, inject, publicDependencyError, readRawBody, readRequestBody };
