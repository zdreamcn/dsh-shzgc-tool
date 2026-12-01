/**
 * 人培修订：上传人才培养方案，对照专业教学标准查缺。
 *
 * ## 流程
 *
 *     浏览器（人培修订选项卡）
 *        ↓ POST /talent-plan/upload   传方案文件
 *     Host：提取文字 + 自动匹配标准
 *        ↑ { text, candidates }
 *     浏览器：老师确认/改选对照标准
 *        ↓ POST /talent-plan/review   （SSE）
 *     Host：拉标准正文 → 拼提示词 → ctx.get('llm').stream()
 *        ↑ event: delta  边生成边推
 *        ↑ event: done   完整结果（含解析好的 JSON）
 *     浏览器：渲染分维度清单
 *
 * ## 为什么让模型输出 JSON
 *
 * 查缺结果是「分维度清单」——每个维度有状态（符合/不足/缺失）、
 * 标准原文、方案内容、建议。纯文本没法渲染成卡片。
 *
 * 但 JSON 在流式里是**不完整**的（收到一半解析不了）。所以：
 *   · 流式阶段把原始文本推给前端，用户能看到在动
 *   · 结束时再解析一次，把结构化结果一起发过去
 */

import type { DefaultModelLike, LlmLike } from './campus-qa-answer.ts'

/**
 * 输出上限。
 *
 * 16 条 items × 每条约 300 字 ≈ 5000 字 ≈ 8000 token。
 * 给 8000 够用；再大会让模型啰嗦，反而不好解析。
 */
const MAX_OUTPUT_TOKENS = 8_000

/**
 * 标准正文截断长度。
 *
 * 教学标准 PDF 通常 3~9 页、每页 700~1300 字，全文约 1 万字。
 * 取 20000 字符足够覆盖，又不至于把上下文撑爆。
 */
const MAX_STANDARD_CHARS = 20_000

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
const MAX_PLAN_CHARS = 20_000

/** 一个维度的检查结果。 */
export type ReviewItem = {
  /** 维度名（培养目标 / 培养规格 / 课程设置…）。 */
  dimension: string
  /** match = 符合；insufficient = 有但不满足；missing = 缺失。 */
  status: 'match' | 'insufficient' | 'missing'
  /** 标准原文要求。 */
  requirement: string
  /** 方案里的对应内容。 */
  planContent: string
  /** 修改建议。 */
  suggestion: string
}

/** 一次查缺的完整结果。 */
export type ReviewResult = {
  /** 总体评价（一句话）。 */
  verdict: string
  items: ReviewItem[]
}

/** 一次查缺的输入。 */
export type ReviewInput = {
  /** 方案正文。 */
  planText: string
  /** 方案文件名（回显用）。 */
  planFileName: string
  /** 对照标准的名称。 */
  standardTitle: string
  /** 对照标准的正文。 */
  standardText: string
}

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
export function guessMajorNames(planText: string): string[] {
  /** 整条就是泛称，直接丢弃。 */
  const GENERIC = new Set(['专业', '本专业群', '专业群', '专业类', '专业大类'])

  /**
   * 剥完后如果**只剩这些词**，说明原串是「与相关专业」这类修饰语，
   * 不是专业名 —— 丢弃。
   *
   * （不加这一步的话，「与相关专业」会剥成「相关」再拼回去变成
   *   「相关专业」，实测混进过候选列表。）
   */
  const ONLY_MODIFIERS = new Set([
    '相关', '相近', '所属', '其他', '其它', '上述', '每个',
    '招生', '设置', '开设', '所有', '同类', '这种', '那种',
  ])

  /**
   * 开头的修饰语，按**从长到短**排列 —— 先剥长的，避免
   * `本方案适用于大数据技术` 只剥掉「本」变成「方案适用于…」。
   */
  const STOP_PREFIXES = [
    '本方案适用于', '本方案面向', '本方案针对', '本方案',
    '方案适用于', '方案面向', '方案针对', '方案',
    '本专业适用于', '本专业面向', '本专业',
    '适用于', '应用于', '面向', '针对', '覆盖', '涵盖', '包括',
    '相关', '相近', '所属', '其他', '其它', '上述', '每个',
    '招生', '设置', '开设', '所有', '同类', '各',
    '本', '该', '与', '和', '及', '或', '等', '按', '为',
    '是', '在', '从', '到', '对', '把', '被', '让', '使', '由', '向', '往',
    '给', '跟', '同', '就', '都', '也', '还', '只', '可', '能', '应', '需',
    '课程', '序号', '必修', '选修', '核心', '基础', '主干', '通识',
  ]

  /**
   * 专业名（不含「专业」两字）的长度上限。
   *
   * 最长的国标专业名是「新能源汽车检测与维修技术」（12 字）。
   * 超过 13 字的一律当句子碎片丢掉 —— 实测「职业技能等级证书学生
   * 根据个人」这种会被贪婪匹配抓出来。
   */
  const MAX_MAJOR_CHARS = 13

  const counts = new Map<string, number>()
  const pattern = /([\u4e00-\u9fa5]{2,14})专业/g

  let match: RegExpExecArray | null
  while ((match = pattern.exec(planText)) !== null) {
    let name = match[1] ?? ''

    /* 反复剥前缀，直到剥不动 */
    let changed = true
    while (changed) {
      changed = false
      for (const prefix of STOP_PREFIXES) {
        /*
         * 用 >= 而不是 > —— 当 name **恰好等于**停用词时
         * （比如抓到「必修」+「专业」），> 不会剥，于是一路留成
         * 「必修专业」。用 >= 剥成空串，下面 length < 2 会丢掉它。
         */
        if (name.startsWith(prefix) && name.length >= prefix.length) {
          name = name.slice(prefix.length)
          changed = true
          break
        }
      }
    }

    /* 剥完太短 / 太长 / 命中泛称 / 只剩修饰词 → 丢弃 */
    if (name.length < 2) continue
    if (name.length > MAX_MAJOR_CHARS) continue
    if (GENERIC.has(name)) continue
    if (ONLY_MODIFIERS.has(name)) continue

    const candidate = `${name}专业`
    counts.set(candidate, (counts.get(candidate) ?? 0) + 1)
  }

  const ranked = [...counts.entries()]
    /*
     * 次数优先；次数相同按**名字短的**优先 ——
     * 「大数据技术专业」比「课程是大数据技术专业」更可能是真名。
     */
    .sort((a, b) => (b[1] - a[1]) || (a[0].length - b[0].length))

  /*
   * 只留**出现 2 次以上**的。
   *
   * 真专业名在方案里会反复出现（标题、专业名称栏、培养目标、课程设置…），
   * 而句子碎片（「掌握…专业」「做好…专业」）只出现一两次。
   * 实测 964 KB 的方案里，这一步把 5 个候选从
   *   [大数据技术专业, 掌握专业, 挖掘专业, 事本专业, 做好专业]
   * 收敛成 [大数据技术专业]。
   *
   * 万一全是一次（方案写得极简），退回按次数排前的几个，
   * 不能让候选变成空。
   */
  const strong = ranked.filter(([, count]) => count >= 2)
  const chosen = strong.length > 0 ? strong : ranked

  return chosen.slice(0, 5).map(([name]) => name)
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
export function buildReviewPrompt(input: ReviewInput): string {
  const standard = input.standardText.length > MAX_STANDARD_CHARS
    ? `${input.standardText.slice(0, MAX_STANDARD_CHARS)}\n\n（标准正文过长，已截断）`
    : input.standardText

  const plan = input.planText.length > MAX_PLAN_CHARS
    ? `${input.planText.slice(0, MAX_PLAN_CHARS)}\n\n（方案正文过长，已截断；后面部分未参与检查）`
    : input.planText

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
`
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
export function parseReviewResult(raw: string): ReviewResult | undefined {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return undefined

  let parsed: unknown
  try {
    parsed = JSON.parse(raw.slice(start, end + 1))
  } catch {
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined

  const record = parsed as Record<string, unknown>
  const verdict = typeof record['verdict'] === 'string' ? record['verdict'].trim() : ''
  const rawItems = Array.isArray(record['items']) ? record['items'] : []

  const STATUSES = new Set(['match', 'insufficient', 'missing'])
  const items: ReviewItem[] = []
  for (const entry of rawItems) {
    if (entry === null || typeof entry !== 'object') continue
    const row = entry as Record<string, unknown>
    const dimension = typeof row['dimension'] === 'string' ? row['dimension'].trim() : ''
    const status = typeof row['status'] === 'string' ? row['status'].trim() : ''
    if (dimension === '' || !STATUSES.has(status)) continue
    items.push({
      dimension,
      status: status as ReviewItem['status'],
      requirement: typeof row['requirement'] === 'string' ? row['requirement'].trim() : '',
      planContent: typeof row['planContent'] === 'string' ? row['planContent'].trim() : '',
      suggestion: typeof row['suggestion'] === 'string' ? row['suggestion'].trim() : '',
    })
  }

  return { verdict, items }
}

/**
 * 跑一次查缺分析（流式）。
 *
 * @param onDelta 每收到一段文本调一次，用来推进度
 * @returns 完整文本
 */
export async function runPlanReview(
  input: ReviewInput,
  llm: LlmLike | undefined,
  defaultModel: DefaultModelLike | undefined,
  onDelta: (text: string) => void,
  signal?: AbortSignal,
): Promise<string> {
  if (llm === undefined) throw new Error('当前没有可用的模型服务。')

  const selection = defaultModel?.currentSelection?.()
  const provider = selection?.provider ?? ''
  const model = selection?.model ?? ''
  if (provider === '' || model === '') {
    throw new Error('没有找到默认模型，请先在 DSH 里选一个模型。')
  }

  const messages = [{
    id: crypto.randomUUID(),
    role: 'user' as const,
    content: [{ type: 'text', text: buildReviewPrompt(input) }],
    source: { kind: 'plugin' as const, plugin: 'shzgczyjsxy-tool' },
  }]

  let chunks: AsyncIterable<unknown>
  if (typeof llm.prepareCall === 'function') {
    const call = await llm.prepareCall({ provider, model, maxTokens: MAX_OUTPUT_TOKENS }, signal)
    chunks = call.stream({ ...call.config, messages, maxTokens: MAX_OUTPUT_TOKENS, signal })
  } else {
    chunks = llm.stream({ provider, model, messages, maxTokens: MAX_OUTPUT_TOKENS, signal })
  }

  /*
   * 按 block index 累积 —— 和 `drawings-ai.ts` / `campus-qa-answer.ts`
   * 的拼法一致：`block-end` 时以块自带的最终文本为准。
   */
  const parts = new Map<number, { text: string, closed: boolean }>()
  const part = (index: number): { text: string, closed: boolean } => {
    let existing = parts.get(index)
    if (existing === undefined) {
      existing = { text: '', closed: false }
      parts.set(index, existing)
    }
    return existing
  }

  for await (const chunk of chunks) {
    if (chunk === null || typeof chunk !== 'object') continue
    const row = chunk as {
      type?: unknown
      index?: unknown
      text?: unknown
      block?: { type?: unknown, text?: unknown }
    }
    if (row.type !== 'text-delta' && row.type !== 'block-end') continue
    if (typeof row.index !== 'number' || !Number.isSafeInteger(row.index)) continue

    if (row.type === 'text-delta') {
      if (typeof row.text !== 'string') continue
      const target = part(row.index)
      if (target.closed) continue
      target.text += row.text
      onDelta(row.text)
      continue
    }

    const block = row.block
    if (block !== undefined && block.type === 'text' && typeof block.text === 'string') {
      const target = part(row.index)
      if (!target.closed) {
        target.text = block.text
        target.closed = true
      }
    }
  }

  return [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value.text)
    .join('')
}
