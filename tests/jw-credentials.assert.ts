/**
 * 教务凭据的落盘。
 *
 * 这里出过一个只在真实 Windows 上复现的 bug：
 * 临时文件名写成 `.${basename(path)}...`，而目标文件名本身就以点开头
 * （`.dsh-jw-credentials.json`），于是临时文件名变成
 * `..dsh-jw-credentials.json.xxx.tmp` —— **以 `..` 开头**。
 * Windows 的 rename 直接拒绝这种名字（EPERM: operation not permitted），
 * 结果是「保存并验证登录」永远失败，界面上显示一条 rename 报错。
 *
 * 所以断言两件事：
 *   1. 临时文件名不能以 `..` 开头
 *   2. 目标文件名本身以点开头时，写入仍然能成功
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearJwCredentials, readJwCredentials, writeJwCredentials } from '../src/jw-credentials.ts'

const t = (message: string): void => { console.log(`✓ ${message}`) }

const dir = mkdtempSync(join(tmpdir(), 'jw-cred-'))
try {
  /*
   * 用与真实环境同名的文件：点开头的隐藏文件。
   * 这是触发 bug 的必要条件，所以测试必须用这个名字。
   */
  const path = join(dir, '.dsh-jw-credentials.json')

  await writeJwCredentials({ username: '2021011', password: 'Zmx6.28621' }, path)
  assert.ok(existsSync(path), '点开头的目标文件必须能写出来')

  const back = await readJwCredentials(path)
  assert.equal(back?.username, '2021011', '账号要能读回')
  assert.equal(back?.password, 'Zmx6.28621', '密码要能读回')
  t(`凭据写入：点开头文件名（${'.dsh-jw-credentials.json'}）可正常落盘并读回`)

  // 临时文件不能残留，且名字里不能出现 `..` 前缀
  const leftovers = readdirSync(dir).filter(name => name !== '.dsh-jw-credentials.json')
  assert.deepEqual(leftovers, [], `写入后不应残留临时文件，实际：${leftovers.join(', ')}`)
  t('凭据写入：不留临时文件')

  // 反复写同一路径（模拟多次保存）不能出错
  await writeJwCredentials({ username: '2021003', password: 'Aaa@2833020' }, path)
  await writeJwCredentials({ username: '2021011', password: 'Zmx6.28621' }, path)
  const again = await readJwCredentials(path)
  assert.equal(again?.username, '2021011', '连续覆盖写入后读到的应是最后一次')
  t('凭据写入：连续覆盖不报错')

  await clearJwCredentials(path)
  assert.equal(await readJwCredentials(path), undefined, '清除后应读不到')
  await clearJwCredentials(path)
  t('凭据清除：清除生效，重复清除不报错')
} finally {
  rmSync(dir, { recursive: true, force: true })
}

/*
 * 源码约定：临时文件名里不能再加一个点前缀。
 *
 * 这条是防回归：把 `.${basename(path)}` 那种写法写回去就会立刻失败。
 * 只看 `temporaryPath` 函数体，避免命中注释里对这次 bug 的说明。
 */
{
  const { readFileSync } = await import('node:fs')
  const src = readFileSync(new URL('../src/jw-credentials.ts', import.meta.url), 'utf8')
  const start = src.indexOf('function temporaryPath')
  assert.ok(start >= 0, '必须有 temporaryPath 函数')
  const body = src.slice(start, src.indexOf('\n}', start) + 2)
  assert.doesNotMatch(
    body,
    /basename\(/,
    '临时文件名不得用 basename（目标名本身以点开头，会得到 `..` 前缀导致 rename 失败）',
  )
  assert.match(body, /dsh-tmp-/, '临时文件名应用固定前缀，不依赖目标文件名')
  assert.match(src, /async function replaceFile/, 'rename 失败要有降级路径')
  t('源码约定：临时文件名不用点前缀，且 rename 失败会降级为直接覆盖')
}

console.log('\n✓ 教务凭据：点开头的文件名能正常落盘（修复 Windows rename EPERM）')
