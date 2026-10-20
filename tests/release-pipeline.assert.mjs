/** 隔离目录验证自动升版至双语说明的完整链路，不访问 npm 或用户配置。 */
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { parseDocument } from 'workflow-yaml'

{
  const installer = readFileSync('.github/workflows/release-suite-installer.yml', 'utf8')
  const publish = readFileSync('.github/workflows/publish.yml', 'utf8')
  const uiRelease = readFileSync('.github/workflows/release.yml', 'utf8')
  // 开发阶段：两个发布工作流都必须停用，且不得留下任何可自动触发的发布路径。
  for (const [name, source] of [['publish.yml', publish], ['release-suite-installer.yml', installer]]) {
    assert.ok(!/^\s*push:/m.test(source), `${name} 不得再由 push 触发，避免打 tag 时误发布`)
    assert.ok(!/^\s*tags:/m.test(source), `${name} 不得声明 tags 触发`)
    assert.ok(source.includes('开发阶段'), `${name} 必须写明当前为开发阶段、发布已停用`)
    assert.ok(source.includes('exit 1'), `${name} 被手动触发时也必须拦截退出`)
    assert.ok(!source.includes('npm publish'), `${name} 不得保留可执行的 npm publish 步骤`)
  }
  assert.ok(!/gh release (create|edit)\b/.test(installer), 'Installer 只打 tag，不创建 GitHub Release')
  assert.ok(!installer.includes('CHANGELOG'), 'Installer 发布不得改写 UI 更新日志')
  assert.ok(!installer.includes('extract-release-notes'), 'Installer 不再从更新日志提取组合包说明')
  assert.ok(!installer.includes('git tag -a'), '停用期间不得自动创建发布标签')
  assert.ok(uiRelease.includes('gh release create') && uiRelease.includes('gh release edit'), 'UI 标签仍须同步 GitHub Release 说明')
}

// 开发阶段：私有仓库 Actions 计费异常，CI 不得再由推送或 PR 自动触发，
// 否则每次提交都会失败并发一封邮件。
{
  const ci = readFileSync('.github/workflows/ci.yml', 'utf8')
  const workflow = parseDocument(ci, { uniqueKeys: true }).toJS()
  assert.ok(!('push' in workflow.on), '开发阶段 CI 不得由 push 自动触发')
  assert.ok(!('pull_request' in workflow.on), '开发阶段 CI 不得由 PR 自动触发')
  assert.ok('workflow_dispatch' in workflow.on, 'CI 仍须保留手动触发入口')
  assert.ok(ci.includes('开发阶段'), 'CI 必须写明自动触发已停用及恢复办法')
}

for (const name of ['ci.yml', 'publish.yml', 'release.yml', 'release-suite-installer.yml']) {
  const doc = parseDocument(readFileSync(`.github/workflows/${name}`, 'utf8'), { uniqueKeys: true })
  assert.deepEqual(doc.errors, [], `${name} 必须是有效 YAML`)
  const workflow = doc.toJS()
  assert.ok(workflow.on && workflow.jobs)
  for (const key of Object.keys(workflow)) assert.ok(['name', 'on', 'permissions', 'concurrency', 'jobs', 'env', 'defaults', 'run-name'].includes(key), `${name} 根级字段无效：${key}`)
  for (const job of Object.values(workflow.jobs)) {
    if (job.uses) {
      assert.equal(job.steps, undefined)
      assert.ok(job.uses.startsWith('./.github/workflows/'))
      assert.ok(readFileSync(job.uses, 'utf8').includes('workflow_call:'))
      continue
    }
    assert.ok(Array.isArray(job.steps))
    for (const [index, step] of job.steps.entries()) {
      assert.notEqual(step.run === undefined, step.uses === undefined, '步骤必须且只能指定 run 或 uses')
      if (step.run?.trim() === 'pnpm test') {
        const install = job.steps.findIndex(item => item.run?.includes('pnpm install --frozen-lockfile'))
        const browser = job.steps.findIndex(item => item.run?.includes('playwright install --with-deps chromium'))
        assert.ok(install >= 0 && browser > install && browser < index, `${name} 必须先安装依赖及 Chromium 再测试`)
      }
    }
  }
}

const directory = mkdtempSync(join(tmpdir(), 'dcu-release-contract-'))
try {
  for (const file of ['package.json', 'scripts/prepare-suite-installer-release.mjs', 'scripts/extract-release-notes.mjs', 'scripts/release-changelog.mjs', 'packages/dsh-codex-suite-installer/installer.mjs', 'packages/dsh-codex-suite-installer/package.json', 'packages/dsh-codex-suite/package.json']) {
    mkdirSync(dirname(join(directory, file)), { recursive: true })
    copyFileSync(resolve(file), join(directory, file))
  }
  const fixture = '# 更新记录\n\n## Unreleased\n\nPending work\n\n## 0.0.1 - 2020-01-01\n\nHistorical entry\n'
  for (const file of ['CHANGELOG.md', 'CHANGELOG.zh-CN.md']) writeFileSync(join(directory, file), fixture)
  writeFileSync(join(directory, 'mock-registry.mjs'), 'globalThis.fetch = async () => new Response(JSON.stringify({ "dist-tags": { latest: "1.2.3" } }));')
  const run = (script, args = []) => spawnSync(process.execPath, ['--import', './mock-registry.mjs', `scripts/${script}`, ...args], { cwd: directory, encoding: 'utf8' })
  const prepared = run('prepare-suite-installer-release.mjs', ['--release-notes', 'prepared.md'])
  assert.equal(prepared.status, 0, prepared.stderr)
  const notes = readFileSync(join(directory, 'prepared.md'), 'utf8')
  assert.match(notes, /## 中文说明/)
  assert.match(notes, /## English/)
  assert.match(notes, /@michengai\/dsh-codex-ui@1\.2\.3/)
  for (const file of ['CHANGELOG.md', 'CHANGELOG.zh-CN.md']) {
    assert.equal(readFileSync(join(directory, file), 'utf8'), fixture, '组合包发布不得写入 UI 更新日志')
  }
  assert.equal(run('prepare-suite-installer-release.mjs', ['--version', JSON.parse(readFileSync(join(directory, 'packages/dsh-codex-suite-installer/package.json'), 'utf8')).version]).status, 0)
  assert.equal(readFileSync(join(directory, 'CHANGELOG.md'), 'utf8'), fixture, '重试仍不得写入 UI 更新日志')
  const uiVersion = JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8')).version
  writeFileSync(join(directory, 'CHANGELOG.md'), `## ${uiVersion} - 2026-01-01\n\nUI note\n\n`)
  writeFileSync(join(directory, 'CHANGELOG.zh-CN.md'), fixture)
  assert.notEqual(run('extract-release-notes.mjs', [`v${uiVersion}`, 'incomplete.md']).status, 0, '缺少一种语言必须阻止发布')
} finally { rmSync(directory, { recursive: true, force: true }) }
