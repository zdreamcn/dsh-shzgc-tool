/**
 * 科研绘图：AI 修改 SVG。
 *
 * ## 流程
 *
 *     浏览器（AI 弹窗）
 *        ↓ POST /preferences/drawings/ai-edit（SSE）
 *     Host（本文件）
 *        ↓ ctx.get('llm').stream()
 *        ↑ 边生成边推给前端
 *     浏览器
 *        ↓ 拿到完整 SVG → 替换画布 → 记一步撤销
 *
 * ## 为什么用 SSE 而不是普通 JSON
 *
 * 生成一张 SVG 要几十秒。普通 JSON 要等全部生成完才返回，
 * 界面上一直是「转圈」，用户不知道是在跑还是卡住了。
 *
 * SSE（`text/event-stream`）可以边生成边推进度，用户能看到：
 *
 *     event: delta   data: {"text":"<svg xmln"}
 *     event: delta   data: {"text":"s=..."}
 *     event: done    data: {"svg":"<svg>…</svg>","note":"改了 3 个矩形"}
 *
 * 还能取消 —— 前端 `abort()` 掉 fetch，Host 收到 signal 停止生成。
 *
 * ## 提示词为什么要写这么死
 *
 * AI 输出不可控。不加约束它会：
 *   · 加 markdown 代码块（```svg … ```）
 *   · 前面写一段「好的，我来帮你修改…」
 *   · 把中文翻译成英文
 *   · 加 `<script>` 或 `onclick`（XSS 风险）
 *   · 用外部图片/字体链接（离线打不开）
 *
 * 所以提示词里逐条禁止，拿到结果后再**校验一遍**（`extractSvg`）。
 */

import type { DefaultModelLike, LlmLike } from './campus-qa-answer.ts'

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
const MAX_OUTPUT_TOKENS = 16_000

/** 上传好的附件引用（由 `/drawings/ai-upload` 返回）。 */
export type AiAttachment = {
  /** 附件库里的 id。 */
  attachmentId: string
  /** 图片还是普通文件。 */
  kind: 'image' | 'file'
  /** 显示名（给日志用）。 */
  name?: string
}

/** 请求体。 */
export type AiEditInput = {
  /** 当前 SVG 源码。 */
  svg: string
  /** 用户的修改要求。 */
  instruction: string
  /** 当前选中的元素（可选）。 */
  selected?: {
    tag: string
    attrs: Record<string, string>
    text?: string
  }
  /** 已上传的附件（图片 / 文档）。 */
  attachments?: AiAttachment[]
}

/** 拼提示词。 */
export function buildEditPrompt(input: AiEditInput): string {
  /*
   * ## 提示词的两部分
   *
   *   `instruction` = 用户输入框的**全文**（含模板那段引导语）
   *   `svg`         = 当前画布内容（作为视觉模板）
   *
   * 模板那段（「请根据我给你的文字内容…以下为我的内容：」）已经在
   * `instruction` 里了，这里**不能重复拼**。
   */
  const lines: string[] = [
    '你是 SVG 图形编辑助手。按用户要求修改给定的 SVG，返回修改后的完整 SVG 源码。',
    '',
    '## 硬性要求（必须全部遵守）',
    '',
    '1. 只输出 SVG 源码本身：从 `<svg` 开始，到 `</svg>` 结束。',
    '2. **不要**用 markdown 代码块包裹（不要 ```svg 也不要 ```）。',
    '3. **不要**在前后写任何解释、说明、寒暄。',
    '4. 保留原有的 `viewBox`、`xmlns`、`width`、`height` 属性。',
    '5. 不要引入外部资源（图片链接、字体文件、CSS 文件）。',
    '6. 不要添加 `<script>` 标签，也不要添加 `onclick` 这类事件属性。',
    '7. 文字内容保持原语言（中文还是中文），不要翻译。',
    '8. 只改用户要求改的部分，其它元素尽量保持原样。',
  ]

  if (input.selected !== undefined) {
    lines.push(
      '',
      '## 当前选中的元素',
      '',
      '如果用户说「这个」「它」「选中的」，指的就是下面这个元素：',
      '',
      `\`<${input.selected.tag}>\``,
      ...Object.entries(input.selected.attrs).map(([name, value]) => `- ${name}: ${value}`),
      ...(input.selected.text !== undefined && input.selected.text !== ''
        ? [`- 文字内容: ${input.selected.text}`]
        : []),
    )
  }

  /*
   * 带了附件时加一句提醒 —— 大文档（几万字的 Word）会撑爆上下文，
   * 让模型自己取舍「哪些内容对这张图有用」。
   */
  if ((input.attachments?.length ?? 0) > 0) {
    lines.push(
      '',
      '## 关于附件',
      '',
      '我上传了文件，请从里面提取**和这张图相关的内容**来填充模板。',
      '文件可能很长，**不要逐字照搬** —— 挑出关键的标题、条目、层次即可，',
      '保持图形本身的布局和简洁。',
    )
  }

  lines.push(
    '',
    '## 当前 SVG（这是要修改的视觉模板）',
    '',
    input.svg,
    '',
    '---',
    '',
    /* 用户输入框的全文（含模板那段引导语 + 用户自己写的内容） */
    input.instruction.trim() === '' ? '请按你的判断优化这张图的视觉效果。' : input.instruction.trim(),
  )

  return lines.join('\n')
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
export function extractSvg(raw: string): string | undefined {
  const start = raw.indexOf('<svg')
  if (start < 0) return undefined

  const end = raw.lastIndexOf('</svg>')
  if (end < start) return undefined

  let svg = raw.slice(start, end + '</svg>'.length).trim()

  /* 去掉 <script>…</script> */
  svg = svg.replace(/<script\b[\s\S]*?<\/script>/gi, '')
  /* 去掉 on* 事件属性（onclick="…"、onload='…'） */
  svg = svg.replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')

  /*
   * 裸 `&` 会让 XML 解析失败（和缩略图那边是同一个坑）。
   * 已转义的 `&amp;` 等不能重复转。
   */
  svg = svg.replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')

  return svg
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
export async function runAiEdit(
  input: AiEditInput,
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

  const prompt = buildEditPrompt(input)

  /*
   * ## 内容块的格式（从 DSH 的 asar 里挖出来的）
   *
   *     { type: 'text',  text: '…' }
   *     { type: 'image', attachment: ImageAttachmentRef }
   *     { type: 'file',  attachment: FileAttachmentRef }
   *
   * 图片和文件**必须**是附件引用，不能直接塞 base64 —— 这是 DSH
   * 附件库的设计（按内容哈希存储，同一个文件只存一份）。
   */
  const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }]

  for (const attachment of input.attachments ?? []) {
    /*
     * 附件库给的是 id，但 `llm` 要的是完整的引用对象。
     * 这里只传 `attachmentId` —— DSH 的请求投影层会用 id 去附件库
     * 取完整信息（`readImage` / 读文件）。
     */
    content.push({
      type: attachment.kind === 'image' ? 'image' : 'file',
      attachment: { attachmentId: attachment.attachmentId },
    })
  }

  const messages = [{
    id: crypto.randomUUID(),
    role: 'user' as const,
    content,
    source: { kind: 'plugin' as const, plugin: 'shzgczyjsxy-tool' },
  }]

  let chunks: AsyncIterable<unknown>
  if (typeof llm.prepareCall === 'function') {
    const call = await llm.prepareCall({ provider, model, maxTokens: MAX_OUTPUT_TOKENS }, signal)
    chunks = call.stream({
      ...call.config,
      messages,
      maxTokens: MAX_OUTPUT_TOKENS,
      signal,
    })
  } else {
    chunks = llm.stream({ provider, model, messages, maxTokens: MAX_OUTPUT_TOKENS, signal })
  }

  /*
   * 边收边推。拼接方式和 `campus-qa-answer.ts` 的 `collectStreamText`
   * 一致：按 block index 累积，`block-end` 时以块自带的最终文本为准。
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
      /*
       * `block-end` 给的是这一块的**最终全文**。之前已经推给前端的
       * delta 可能和它不完全一致（有的适配器会修正），所以这里
       * 只更新内部记录，不重复推送。
       */
      target.text = block.text
      target.closed = true
    }
  }

  const raw = [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value.text)
    .join('')

  const svg = extractSvg(raw)
  if (svg === undefined) {
    throw new Error('模型没有返回 SVG 源码，请换个说法再试。')
  }

  return svg
}
