/**
 * 校内问答的 Host 侧：调后端检索 + 用 DSH 自己的模型生成答案。
 *
 * ## 为什么模型调用放在 Host
 *
 * 后端是独立的 Python 进程，**调不到 DSH 的服务**。
 * DSH 的模型能力通过 `ctx.get('llm')` 暴露给插件（Host 侧 TS），
 * 所以「搜索交给后端，回答交给 DSH」：
 *
 *     浏览器
 *        ↓ POST /api/ima/answer
 *     Host（本文件）
 *        ↓ ① fetch 后端 /api/ima/ask     → 拿到文档 + 原文片段
 *        ↓ ② ctx.llm.stream()           → 生成答案
 *        ↑ 返回 { answer, documents }
 *     浏览器
 *
 * ## 用哪个模型
 *
 * `ctx.agentDefaultModel.currentSelection()` —— 用户在 DSH 里选的默认模型。
 * 不写死 provider/model，换模型不用改代码。
 *
 * ## 计费
 *
 * 消耗的是 **DSH 账号自己的额度**（用户确认有余额）。
 * 老师端不用配任何 Key。
 *
 * ## 不校验小石工登录
 *
 * 和 `/api/ima/ask` 一致：这个接口只是转发 + 生成答案，
 * 不读学校数据。真正的权限在 ima 那边（凭证无效拿不到任何文档）。
 */

/** DSH 的 llm 服务里我们用到的部分。 */
export type LlmLike = {
  stream: (options: Record<string, unknown>) => AsyncIterable<unknown>
  prepareCall?: (
    route: { provider: string; model: string; maxTokens?: number },
    signal?: AbortSignal,
  ) => Promise<{ config: Record<string, unknown>; stream: (options: Record<string, unknown>) => AsyncIterable<unknown> }>
}

/** DSH 的默认模型选择。 */
export type DefaultModelLike = {
  currentSelection: () => { provider?: string; model?: string; reasoningEffort?: string } | undefined
  saveSelection?: (value: { provider: string; model: string; reasoningEffort?: string }) => Promise<void>
}

/** 后端 `/api/ima/ask` 返回的一份文档。 */
type AskDocument = {
  mediaId: string
  title: string
  snippet: string
  matched: boolean
  downloadUrl: string
  note: string
}

type AskResult = {
  documents?: AskDocument[]
  total?: number
}

/** 一次问答的最终结果。 */
export type AnswerResult = {
  answer: string
  /** 生成答案用的模型（provider/model），便于排查。 */
  model: string
  /** 引用到的文档（后端返回的命中列表）。 */
  documents: AskDocument[]
}

/** 输出上限。答案一般几百字，留足余量但不浪费。 */
const MAX_OUTPUT_TOKENS = 1600

/** 拼给模型的提示词。 */
function buildPrompt(question: string, documents: readonly AskDocument[]): string {
  const parts: string[] = []
  documents.forEach((doc, index) => {
    const body = doc.snippet.trim()
    if (body === '') return
    parts.push(`【资料 ${index + 1}】${doc.title}\n${body}`)
  })
  const material = parts.join('\n\n')
  return [
    `老师问：${question}`,
    '',
    '下面是学校里相关制度的原文片段：',
    '',
    material,
    '',
    '请**只根据上面的资料**回答问题。',
    '- 如果资料里没有答案，直接说「知识库里没有找到相关规定」，不要编造。',
    '- 回答要简明，先给结论，再补必要的依据。',
    '- 引用时写明出自哪份文件（用《文件名》的形式）。',
  ].join('\n')
}

/**
 * 把 `llm.stream()` 的流式输出拼成完整文字。
 *
 * 和 `session-title-provider.ts` 里的 `collectText` 同一套逻辑：
 * 文本按 block index 累积，遇到 `block-end` 就以最终文本为准
 *（有些适配器两种通道都发，直接拼接会重复）。
 */
async function collectStreamText(chunks: AsyncIterable<unknown>): Promise<string> {
  const parts = new Map<number, { text: string; closed: boolean }>()
  const part = (index: number): { text: string; closed: boolean } => {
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
      block?: { type?: unknown; text?: unknown }
    }
    if (row.type !== 'text-delta' && row.type !== 'block-end') continue
    if (typeof row.index !== 'number' || !Number.isSafeInteger(row.index)) continue

    if (row.type === 'text-delta') {
      if (typeof row.text !== 'string') continue
      const target = part(row.index)
      if (!target.closed) target.text += row.text
      continue
    }
    // block-end：以块自带的最终文本为准
    const block = row.block
    if (block !== undefined && block.type === 'text' && typeof block.text === 'string') {
      const target = part(row.index)
      target.text = block.text
      target.closed = true
    }
  }

  return [...parts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, value]) => value.text)
    .join('')
    .trim()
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
export async function answerQuestion(input: {
  llm: LlmLike | undefined
  defaultModel: DefaultModelLike | undefined
  backendAsk: () => Promise<AskResult>
  question: string
  signal?: AbortSignal
}): Promise<AnswerResult> {
  const { llm, defaultModel, backendAsk, question, signal } = input

  // ---- ① 先检索 ----
  const search = await backendAsk()
  const documents = search.documents ?? []

  const usable = documents.filter(doc => doc.snippet.trim() !== '')
  if (usable.length === 0) {
    return {
      answer: documents.length === 0
        ? '知识库里没有找到相关内容。换个说法再试试，比如少用些修饰词。'
        : '找到了文件，但没能读取到里面的文字（可能是扫描版 PDF）。可以点下面的「打开文件」直接看原文。',
      model: '',
      documents,
    }
  }

  // ---- ② 没有模型能力时降级：把片段原样给出 ----
  if (llm === undefined) {
    return {
      answer: '（当前没有可用的模型，下面是检索到的原文片段）',
      model: '',
      documents,
    }
  }

  // ---- ③ 解析用哪个模型 ----
  const selection = defaultModel?.currentSelection?.()
  const provider = selection?.provider ?? ''
  const model = selection?.model ?? ''
  if (provider === '' || model === '') {
    return {
      answer: '（没有找到可用的模型配置，下面是检索到的原文片段）',
      model: '',
      documents,
    }
  }

  // ---- ④ 生成答案 ----
  const prompt = buildPrompt(question, usable)
  const messages = [{
    id: crypto.randomUUID(),
    role: 'user' as const,
    content: [{ type: 'text' as const, text: prompt }],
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
    chunks = llm.stream({
      provider,
      model,
      messages,
      maxTokens: MAX_OUTPUT_TOKENS,
      signal,
    })
  }

  const answer = await collectStreamText(chunks)
  return {
    answer: answer === '' ? '（模型没有返回内容，请重试）' : answer,
    model: `${provider}/${model}`,
    documents,
  }
}
