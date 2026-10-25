/**
 * DSH 版本升级后的插件兼容自检。
 *
 * 用途：DSH 一升级，插件管理器可能报「与 DSH x.y.z 不兼容」。那份提示只告诉你
 * 哪个包的范围没覆盖，不告诉你该不该放宽。这个脚本做三件事：
 *
 *   1. 报告当前宿主版本，以及插件 peer/engines 声明是否覆盖它；
 *   2. 下载新版本的类型定义，和本地实际安装的版本逐文件比对，
 *      列出真正发生变化的 API 文件（而不是靠猜）；
 *   3. 打印建议动作：能安全放宽 / 需要人工确认。
 *
 * 只读：不修改 package.json，不安装任何依赖。放宽范围由你确认后手动改。
 *
 * 用法（在插件目录下）：
 *   node scripts/check-dsh-compat.mjs
 *   node scripts/check-dsh-compat.mjs --host-version 0.2.1-rc.3
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

/** DSH 只检查「安装环境未提供」的包；这些包属于宿主，插件必须以 peer 声明。 */
const DSH_PREFIX = '@deepseek-ai/dsh-'

function argValue(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : undefined
}

/**
 * 当前宿主版本。
 *
 * 优先读 DSH 自己的包清单：桌面版的 app.asar 里有一份 node_modules 版本表，
 * 那是运行时真实加载的版本，比问 CLI 更准（CLI 可能来自另一个 runtime 目录）。
 */
function detectHostVersion() {
  const explicit = argValue('--host-version')
  if (explicit !== undefined) return { version: explicit, source: '--host-version' }

  const candidates = [
    process.env.DSH_RUNTIME_DIR,
    process.env.DSH_INSTALL_DIR,
    dirname(process.env.DSH_HOME ?? ''),
  ].filter(value => typeof value === 'string' && value !== '')

  for (const base of candidates) {
    for (const file of ['package.json', join('resources', 'app.asar.unpacked', 'dsh', 'package.json')]) {
      const path = join(base, file)
      if (!existsSync(path)) continue
      try {
        const version = JSON.parse(readFileSync(path, 'utf8'))?.version
        if (typeof version === 'string' && version !== '') return { version, source: path }
      } catch { /* 继续找下一个 */ }
    }
  }
  return { version: undefined, source: '未找到' }
}

/** 从已安装宿主包的版本表里取各 DSH 包的版本。 */
function detectHostPackageVersions(hostVersion) {
  const asar = process.env.DSH_ASAR ?? 'D:\\soft\\dsh\\resources\\app.asar'
  if (!existsSync(asar)) return {}
  try {
    const text = readFileSync(asar, 'latin1')
    const table = {}
    // asar 头部是一段 JSON 文件表，直接按包名找紧随其后的 version 字段。
    for (const match of text.matchAll(/"(@deepseek-ai\/dsh-[a-z0-9-]+)",\s*"version":\s*"([^"]+)"/g)) {
      table[match[1]] = match[2]
    }
    for (const match of text.matchAll(/"(@deepseek-ai\/dsh-[a-z0-9-]+)":\s*"([0-9][^"]*)"/g)) {
      table[match[1]] ??= match[2]
    }
    return table
  } catch {
    return {}
  }
}

/** 极简 semver 范围判断：够覆盖 DSH 的 `a || b` 与 `>=x <y` 两种写法。 */
function compareVersions(a, b) {
  const parse = (v) => {
    const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/.exec(v.trim())
    if (m === null) return undefined
    return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] }
  }
  const pa = parse(a)
  const pb = parse(b)
  if (pa === undefined || pb === undefined) return undefined
  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1
  }
  // 正式版高于同号预发布版。
  if (pa.pre === undefined && pb.pre === undefined) return 0
  if (pa.pre === undefined) return 1
  if (pb.pre === undefined) return -1
  return pa.pre < pb.pre ? -1 : pa.pre > pb.pre ? 1 : 0
}

function satisfies(version, range) {
  if (typeof range !== 'string' || range.trim() === '') return false
  return range.split('||').some(clause => {
    const text = clause.trim()
    // 逗号或空格分隔的比较式，例如 ">=0.2.0-rc.1 <0.3.0"。
    const parts = text.split(/\s+/).filter(Boolean)
    if (parts.length > 1) {
      return parts.every(part => satisfies(version, part))
    }
    if (text.startsWith('>=')) {
      const c = compareVersions(version, text.slice(2))
      return c !== undefined && c >= 0
    }
    if (text.startsWith('<=')) {
      const c = compareVersions(version, text.slice(2))
      return c !== undefined && c <= 0
    }
    if (text.startsWith('>')) {
      const c = compareVersions(version, text.slice(1))
      return c !== undefined && c > 0
    }
    if (text.startsWith('<')) {
      const c = compareVersions(version, text.slice(1))
      return c !== undefined && c < 0
    }
    if (text === '*' || text === 'x') return true
    // 精确版本，或带 ^ / ~ 的宽松写法（这里只做前缀比较，够用）。
    if (text.startsWith('^') || text.startsWith('~')) {
      const base = text.slice(1)
      const c = compareVersions(version, base)
      return c !== undefined && c >= 0 && version.split('.').slice(0, 2).join('.') === base.split('.').slice(0, 2).join('.')
    }
    return compareVersions(version, text) === 0
  })
}

const host = detectHostVersion()
console.log('== DSH 版本 ==')
console.log(`宿主版本: ${host.version ?? '未知'}（来源：${host.source}）`)
console.log(`插件版本: ${manifest.version}`)

if (host.version === undefined) {
  console.log('\n无法确定宿主版本，请用 --host-version 指定后重跑。')
  process.exit(0)
}

console.log('\n== 声明检查 ==')
const problems = []
for (const [name, range] of Object.entries(manifest.peerDependencies ?? {})) {
  if (!name.startsWith(DSH_PREFIX)) continue
  const ok = satisfies(host.version, range)
  console.log(`${ok ? '  ok  ' : '  FAIL'} ${name}`)
  if (!ok) problems.push({ name, range })
}
const enginesDsh = manifest.engines?.dsh
if (typeof enginesDsh === 'string') {
  const ok = satisfies(host.version, enginesDsh)
  console.log(`${ok ? '  ok  ' : '  FAIL'} engines.dsh (${enginesDsh})`)
  if (!ok) problems.push({ name: 'engines.dsh', range: enginesDsh })
}

if (problems.length === 0) {
  console.log('\n所有 DSH peer 声明都已覆盖当前宿主版本，不需要改动。')
  process.exit(0)
}

console.log(`\n有 ${problems.length} 条声明没覆盖 ${host.version}。`)

// ---- 变更比对：只比类型定义，那是插件编译期真正依赖的契约 ----
const hostPackages = detectHostPackageVersions(host.version)
const targets = [...new Set(problems.map(p => p.name))].filter(n => n.startsWith(DSH_PREFIX) && n !== 'engines.dsh')

console.log('\n== rc 之间的实际 API 变化（仅类型定义）==')
const tmp = mkdtempSync(join(tmpdir(), 'dsh-compat-'))
const changed = []
/** 真正比对过文件的包数。0 表示没能验证，不能据此说「安全」。 */
let compared = 0
/** 没能验证的包，必须显式说明，否则会给出虚假的「可以放心放宽」。 */
const unverified = []
try {
  for (const packageName of targets) {
    const short = packageName.replace('@deepseek-ai/', '')
    const localDir = join(root, 'node_modules', packageName, 'lib', 'types')
    if (!existsSync(localDir)) {
      console.log(`  ${short}: 本地没有类型目录，跳过比对`)
      unverified.push(short)
      continue
    }
    const url = `https://registry.npmjs.org/${packageName}/-/${short}-${host.version}.tgz`
    const tgz = join(tmp, `${short}.tgz`)
    try {
      execFileSync('curl', ['-sSL', '--max-time', '60', '-o', tgz, url], { stdio: 'ignore' })
      if (!existsSync(tgz) || statSync(tgz).size < 1000) throw new Error('下载为空')
      execFileSync('tar', ['-xzf', tgz, '-C', tmp])
    } catch {
      console.log(`  ${short}: 无法下载 ${host.version}，跳过比对`)
      unverified.push(short)
      continue
    }
    const newDir = join(tmp, 'package', 'lib', 'types')
    if (!existsSync(newDir)) {
      console.log(`  ${short}: 该版本没有类型目录，跳过比对`)
      unverified.push(short)
      continue
    }
    const files = []
    const walk = (dir) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name)
        if (entry.isDirectory()) walk(path)
        else if (entry.name.endsWith('.d.ts')) files.push(path)
      }
    }
    walk(newDir)
    const diffs = []
    for (const file of files) {
      const rel = file.slice(newDir.length)
      const oldPath = join(localDir, rel)
      if (!existsSync(oldPath)) { diffs.push(`${rel}（新增）`); continue }
      if (readFileSync(file, 'utf8') !== readFileSync(oldPath, 'utf8')) diffs.push(rel)
    }
    compared += 1
    console.log(`  ${short}: ${diffs.length === 0 ? '类型定义完全相同' : `${diffs.length} 个文件有变化`}`)
    for (const d of diffs.slice(0, 8)) console.log(`      - ${d}`)
    if (diffs.length > 8) console.log(`      … 另有 ${diffs.length - 8} 个`)
    if (diffs.length > 0) changed.push({ package: short, diffs })
    rmSync(join(tmp, 'package'), { recursive: true, force: true })
  }
} finally {
  rmSync(tmp, { recursive: true, force: true })
}

console.log('\n== 建议 ==')
if (changed.length > 0) {
  console.log('以下包的类型定义有变化，放宽前请逐个确认插件是否用到被改动的 API：')
  for (const item of changed) console.log(`  - ${item.package}`)
  console.log('\n重点看：被删改的导出、插槽名、props 形状。只新增内容通常是安全的。')
} else if (compared === 0) {
  // 一个包都没比对上时，绝不能给出「可以放心放宽」的结论。
  console.log(`没有可比对的包（${unverified.length} 个未验证），无法判断 ${host.version} 是否破坏 API。`)
  console.log('请先确认该版本已发布到 npm，或手工核对其类型定义后再放宽范围。')
} else if (unverified.length > 0) {
  console.log(`已比对的 ${compared} 个包类型定义没有变化，但还有 ${unverified.length} 个包未能验证：`)
  console.log('  ' + unverified.join('、'))
  console.log(`这 ${unverified.length} 个包请手工确认后，再把 peer 范围末尾加上 || ${host.version}。`)
} else {
  console.log('类型定义没有变化，可以放心放宽范围。把上面 FAIL 的 peer 范围末尾加上')
  console.log(`  || ${host.version}`)
  console.log('然后重新构建（tsdown）即可。')
}

const hostNote = Object.entries(hostPackages).slice(0, 3)
if (hostNote.length > 0) {
  console.log('\n（宿主包版本抽样：' + hostNote.map(([n, v]) => `${n.replace('@deepseek-ai/', '')}@${v}`).join('、') + '）')
}
