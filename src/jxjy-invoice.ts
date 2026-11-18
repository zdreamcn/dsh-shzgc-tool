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
const BILL_API = 'https://www.btfssj.cn:18008/thirdcheck'

/** 浏览器 UA。 */
const USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36'

/** 一条发票记录（`query-my-invoice.gson` 的字段，只挑有用的）。 */
export type InvoiceRecord = {
  /** 发票 ID。 */
  id: string
  /** 申请时间（`2026-02-06 22:42:38`）。 */
  createTime: string
  /** 年度（从 createTime 取前 4 位）。 */
  year: string
  /** 金额（元）。 */
  price: string
  /** 发票抬头。 */
  head: string
  /** 状态文案（如「已开票」）。 */
  status: string
  /** 明细。 */
  item: string
  /** 发票号码。 */
  invoiceNo: string
  /** 票据平台详情页（含 pay_code / hmac 等参数）。 */
  downloadUrl: string
}

/** 票据平台返回的票据信息。 */
export type BillInfo = {
  /** 票据代码。 */
  billCode: string
  /** 票据号码。 */
  billNumber: string
  /** 校验码。 */
  randomNumber: string
  /** 开票方。 */
  invoicingParty: string
  /** 付款方。 */
  payerParty: string
  /** 开票日期（`20260206`）。 */
  issueDate: string
  /** 金额。 */
  totalAmount: string
  /** 票据图片（PNG 的 base64）。 */
  pngBase64: string
}

/** 发票操作失败。 */
export class InvoiceError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvoiceError'
  }
}

/** 从 `query-my-invoice.gson` 的原始响应里转成 `InvoiceRecord[]`。 */
export function parseInvoiceList(body: unknown): InvoiceRecord[] {
  const root = body as {
    attribute?: { data?: { list?: Record<string, unknown>[] } }
  }
  const list = root.attribute?.data?.list
  if (!Array.isArray(list)) return []

  const records: InvoiceRecord[] = []
  for (const item of list) {
    const createTime = String(item['createTime'] ?? '')
    records.push({
      id: String(item['invoiceId'] ?? ''),
      createTime,
      year: createTime.slice(0, 4),
      price: String(item['invoicePrice'] ?? ''),
      head: String(item['invoiceHead'] ?? ''),
      status: String(item['showStatus'] ?? ''),
      item: String(item['itemInfo'] ?? '').trim(),
      invoiceNo: String(item['invoiceNo'] ?? ''),
      downloadUrl: String(item['downLoadUrl'] ?? ''),
    })
  }
  return records
}

/** 从票据平台详情页 URL 里抠出四个参数。 */
export function parseBillParams(downloadUrl: string): {
  payCode: string
  payerName: string
  hmac: string
  appId: string
} {
  let parsed: URL
  try {
    parsed = new URL(downloadUrl)
  } catch {
    throw new InvoiceError('发票详情地址格式异常。')
  }
  return {
    payCode: parsed.searchParams.get('pay_code') ?? '',
    payerName: parsed.searchParams.get('payer_name') ?? '',
    hmac: parsed.searchParams.get('hmac') ?? '',
    appId: parsed.searchParams.get('app_id') ?? '',
  }
}

/**
 * 拉某张发票的票据信息（含 PNG）。
 *
 * @throws 参数不全或票据不存在时抛 `InvoiceError`
 */
export async function fetchBillInfo(downloadUrl: string): Promise<BillInfo> {
  const params = parseBillParams(downloadUrl)
  if (params.payCode === '' || params.payerName === '') {
    throw new InvoiceError('发票详情地址缺少必要参数。')
  }

  /*
   * ⚠️ hmac 和 app_id 必须带上 —— 少一个就返回
   * 「根据输入的条件,未查询到电子票据」，让人误以为发票不存在。
   */
  const query = new URLSearchParams({
    pay_code: params.payCode,
    payer_name: params.payerName,
    hmac: params.hmac,
    app_id: params.appId,
  })

  const response = await fetch(
    `${BILL_API}/appeinvoice/checkEInvoiceListByPayInfo?${query.toString()}`,
    {
      headers: {
        'user-agent': USER_AGENT,
        referer: downloadUrl,
        origin: 'http://36.189.17.11:18005',
        accept: '*/*',
      },
    },
  )

  const body = await response.json() as {
    state?: string
    message?: string
    data?: Record<string, unknown>[]
  }

  const first = body.data?.[0]
  if (body.state !== '200' || first === undefined) {
    throw new InvoiceError(body.message ?? '没查到这张发票的票据信息。')
  }

  return {
    billCode: String(first['billCode'] ?? ''),
    billNumber: String(first['billNumber'] ?? ''),
    randomNumber: String(first['randomNumber'] ?? ''),
    invoicingParty: String(first['invoicingPartyName'] ?? ''),
    payerParty: String(first['payerPartyName'] ?? ''),
    issueDate: String(first['issueDate'] ?? ''),
    totalAmount: String(first['totalAmount'] ?? ''),
    pngBase64: String(first['pngBase64'] ?? ''),
  }
}

/**
 * 下载发票 PDF。
 *
 * @param downloadUrl 发票详情页地址（从列表里来）
 * @param bill        票据信息（`fetchBillInfo` 拿）
 * @returns PDF 字节
 */
export async function downloadInvoicePdf(
  downloadUrl: string,
  bill: BillInfo,
): Promise<Buffer> {
  const { appId } = parseBillParams(downloadUrl)

  /* ① 先拿下载专用的 hmac */
  const hmacQuery = new URLSearchParams({
    app_id: appId,
    einvoice_code: bill.billCode,
    einvoice_number: bill.billNumber,
    random_number: bill.randomNumber,
  })

  const hmacResponse = await fetch(
    `${BILL_API}/appeinvoice/getHmac?${hmacQuery.toString()}`,
    { headers: { 'user-agent': USER_AGENT, referer: downloadUrl } },
  )
  const hmacBody = await hmacResponse.json() as { state?: string; data?: string }
  const downloadHmac = hmacBody.data ?? ''
  if (hmacBody.state !== '200' || downloadHmac === '') {
    throw new InvoiceError('获取下载校验码失败。')
  }

  /* ② 下载 */
  const pdfQuery = new URLSearchParams({
    app_id: appId,
    billcode: bill.billCode,
    billnumber: bill.billNumber,
    randomNumber: bill.randomNumber,
    hmac: downloadHmac,
  })

  const response = await fetch(
    `${BILL_API}/downloadEInvoice?&${pdfQuery.toString()}`,
    {
      headers: {
        'user-agent': USER_AGENT,
        referer: downloadUrl,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    },
  )

  if (!response.ok) {
    throw new InvoiceError(`下载发票失败（HTTP ${response.status}）`)
  }

  const buffer = Buffer.from(await response.arrayBuffer())
  if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new InvoiceError('下载到的不是有效的 PDF 文件。')
  }
  return buffer
}

/** 把票据 PNG 的 base64 转成字节。 */
export function decodeBillPng(bill: BillInfo): Buffer {
  if (bill.pngBase64 === '') {
    throw new InvoiceError('这张发票没有票据图片。')
  }
  return Buffer.from(bill.pngBase64, 'base64')
}
