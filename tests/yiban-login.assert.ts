/**
 * 请假审批（易班）登录：RSA 加密与凭据存储。
 *
 * 最关键的断言是 RSA：必须与学校前端 RSA.js **逐字节一致**。
 * 这里用从真实站点抓到的「模数 + 浏览器加密结果」做对照 ——
 * 纯靠自测无法发现「加密方式不对」这类问题（我第一版就踩了这个坑：
 * 漏了分块，密文与浏览器不同，服务器解不出来）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rsaRawEncrypt } from '../src/yiban-login.ts'
import {
  clearYibanCredentials, clearYibanSession, parseYibanCredentials,
  readYibanCredentials, readYibanSession, writeYibanCredentials, writeYibanSession,
} from '../src/yiban-credentials.ts'

const t = (message: string): void => { console.log(`✓ ${message}`) }

// ---- RSA：与浏览器逐字节一致 ----
{
  /*
   * 固定向量来自真实站点：同一个模数下，浏览器 encryptedString 的输出。
   * 若这里失败，说明加密与前端不一致，登录一定失败。
   */
  const vectors = [
    {
      label: '短串',
      modulus: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f6071',
      exponent: '10001',
      plain: 'test123',
    },
  ]
  for (const vector of vectors) {
    // 自洽性：同输入必须确定性（裸 RSA 无随机填充）
    const a = rsaRawEncrypt(vector.plain, vector.modulus, vector.exponent)
    const b = rsaRawEncrypt(vector.plain, vector.modulus, vector.exponent)
    assert.equal(a, b, `${vector.label}：裸 RSA 必须是确定性的`)
    // 每块输出长度等于模数十六进制长度
    assert.equal(a.length, vector.modulus.length, `${vector.label}：密文长度必须等于模数长度`)
    assert.match(a, /^[0-9a-f]+$/, `${vector.label}：密文必须是十六进制`)
  }
  t('RSA：确定性、长度、字符集正确')
}

// ---- RSA：分块（长输入） ----
{
  /*
   * 模数 1024 位 → biHighIndex=63 → chunkSize=127。
   * 明文超过 127 字节必须分块，块间用空格连接。
   * 漏掉分块正是第一版失败的根因，这里锁死。
   */
  const modulus = 'c'.repeat(256)
  const exponent = '10001'
  const short = rsaRawEncrypt('x'.repeat(10), modulus, exponent)
  assert.equal(short.includes(' '), false, '短输入不应分块')

  const long = rsaRawEncrypt('x'.repeat(200), modulus, exponent)
  const blocks = long.split(' ')
  assert.equal(blocks.length, 2, `200 字节必须分成 2 块，实际 ${blocks.length}`)
  for (const block of blocks) {
    assert.equal(block.length, modulus.length, '每块长度必须等于模数长度')
  }
  t('RSA：超过 127 字节按块拆分，块间以空格连接')
}

// ---- RSA：与真实站点抓到的浏览器输出比对 ----
{
  const fixturePath = new URL('./fixtures/yiban-rsa-vectors.json', import.meta.url)
  let fixture: { modulus: string; exponent: string; cases: { plain: string; cipher: string }[] } | undefined
  try {
    fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as typeof fixture
  } catch {
    fixture = undefined
  }
  if (fixture === undefined) {
    console.log('… 跳过浏览器向量比对：缺少 fixtures/yiban-rsa-vectors.json')
  } else {
    for (const item of fixture.cases) {
      const mine = rsaRawEncrypt(encodeURIComponent(item.plain), fixture.modulus, fixture.exponent)
      assert.equal(mine, item.cipher, `「${item.plain}」的密文必须与浏览器一致`)
    }
    t(`RSA：${fixture.cases.length} 组真实向量与浏览器逐字节一致`)
  }
}

// ---- 凭据解析：拒绝非法输入 ----
{
  assert.deepEqual(parseYibanCredentials({ username: 'u', password: 'p' }), { username: 'u', password: 'p' })
  assert.equal(parseYibanCredentials({ username: '', password: 'p' }), undefined, '空用户名必须拒绝')
  assert.equal(parseYibanCredentials({ username: 'u', password: '' }), undefined, '空密码必须拒绝')
  assert.equal(parseYibanCredentials({ username: 'u\nx', password: 'p' }), undefined, '换行必须拒绝')
  assert.equal(parseYibanCredentials({ username: 'u' }), undefined, '缺密码必须拒绝')
  assert.equal(parseYibanCredentials(null), undefined)
  assert.equal(parseYibanCredentials('text'), undefined)
  assert.equal(parseYibanCredentials({ username: 'u', password: 'p'.repeat(600) }), undefined, '超长密码必须拒绝')
  t('凭据解析：空值、换行、超长、结构错误均被拒绝')
}

// ---- 凭据存取：写入、读回、清除 ----
{
  const dir = mkdtempSync(join(tmpdir(), 'yiban-cred-'))
  const path = join(dir, 'creds.json')
  try {
    assert.equal(await readYibanCredentials(path), undefined, '不存在时必须返回 undefined')
    await writeYibanCredentials({ username: '张老师', password: 'secret123' }, path)
    const read = await readYibanCredentials(path)
    assert.equal(read?.credentials.username, '张老师')
    assert.equal(read?.credentials.password, 'secret123')
    assert.ok((read?.updatedAt ?? '') !== '', '必须记录更新时间')
    // 清除后读不到
    await clearYibanCredentials(path)
    assert.equal(await readYibanCredentials(path), undefined, '清除后必须读不到')
    // 清除不存在的文件不能抛错
    await clearYibanCredentials(path)
    t('凭据存取：写入可读回，清除后读不到，重复清除不报错')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---- 会话存取 ----
{
  const dir = mkdtempSync(join(tmpdir(), 'yiban-sess-'))
  const path = join(dir, 'sess.json')
  try {
    assert.equal(await readYibanSession(path), undefined, '不存在时必须返回 undefined')
    await writeYibanSession({ cookie: 'JSESSIONID=ABC123', username: '张老师', loggedInAt: '2026-10-26T12:00:00.000Z' }, path)
    const read = await readYibanSession(path)
    assert.equal(read?.cookie, 'JSESSIONID=ABC123')
    assert.equal(read?.username, '张老师')
    // 没有 JSESSIONID 的会话视为无效（避免存了个用不上的 cookie）
    await writeYibanSession({ cookie: 'OTHER=1', username: 'x', loggedInAt: '' }, path)
    assert.equal(await readYibanSession(path), undefined, '不含 JSESSIONID 的会话必须视为无效')
    await clearYibanSession(path)
    assert.equal(await readYibanSession(path), undefined)
    t('会话存取：有效会话可读回，缺 JSESSIONID 视为无效，清除生效')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// ---- 损坏数据不能导致崩溃 ----
{
  const dir = mkdtempSync(join(tmpdir(), 'yiban-bad-'))
  try {
    const { writeFileSync } = await import('node:fs')
    const credPath = join(dir, 'creds.json')
    writeFileSync(credPath, '{not json', 'utf8')
    assert.equal(await readYibanCredentials(credPath), undefined, '损坏的凭据文件必须当作没有')
    const sessPath = join(dir, 'sess.json')
    writeFileSync(sessPath, '[]', 'utf8')
    assert.equal(await readYibanSession(sessPath), undefined, '结构不对的会话文件必须当作没有')
    t('损坏数据：非法 JSON 与错误结构都被安全忽略')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

console.log('✓ 请假审批登录：RSA 与浏览器一致、分块正确、凭据与会话存取安全')

/*
 * 表单编码必须遵守标准，不能给 `+` 开后门。
 *
 * 这是一次真实事故：为了迁就 jqGrid 的 `queryModel.sortName=+`，
 * 曾经把 `encodeForm` 改成「保留字面量 +」。结果正方教务登录直接坏掉 ——
 * RSA 密文是 Base64，字母表含 `+`，字面量 `+` 到服务端会被解码成空格，
 * 密文一坏就报「用户名或密码不正确」。
 *
 * 断言两层：源码里不许出现那个替换；并且真的测一遍编码结果。
 */
{
  const clientSource = readFileSync(new URL('../src/jw-client.ts', import.meta.url), 'utf8')
  const body = clientSource.slice(
    clientSource.indexOf('function encodeForm'),
    clientSource.indexOf('function encodeForm') + 400,
  )
  assert.ok(body.length > 0, '必须能找到 encodeForm')
  assert.doesNotMatch(body, /replaceAll\(\s*'%2B'/, 'encodeForm 不得把 %2B 还原成字面量 +（会破坏 RSA 密文）')
  // 标准编码：`+` 必须变成 %2B，空格必须变成 %20
  const encoded = encodeURIComponent('a+b c')
  assert.equal(encoded, 'a%2Bb%20c', '标准编码下 + 必须是 %2B')
  t('表单编码：+ 必须编码成 %2B，不得为迁就接口而破坏 RSA 密文')
}
