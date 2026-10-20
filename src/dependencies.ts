export const SUITE_PACKAGE = '@michengai/dsh-codex-suite'

export const SUITE_MEMBER_PACKAGES = [
  '@michengai/dsh-archive-manager',
  '@michengai/dsh-codex-ui',
  '@michengai/dsh-skills-manager',
  '@michengai/dsh-agency-agents',
  '@michengai/dsh-im-connect',
  '@michengai/dsh-automation',
] as const

/**
 * 关于页列出并提供快捷安装/更新的配套插件。
 * 归档、定时任务、BTW、Simplify、PUA、代码审查不在此表内：按学院定制要求，
 * 这几项不再提供快捷安装入口，也不能被「全部更新」顺带装回，因此直接从清单删除。
 * 旧 Codex 套件的成员识别仍保留在 SUITE_MEMBER_PACKAGES 里，只用于迁移与卸载判定。
 */
export const MANAGED_DEPENDENCIES = [
  // 本插件自己的那一行必须指向自身包名：若仍指向上游 @michengai/dsh-codex-ui，
  // About 页会把它显示成“未安装”并提供一个安装按钮，点下去会把上游 codex-ui
  // 装进同一个 profile——两者争夺同一批 sidebar 槽位，客户端启动会直接失败。
  { id: 'ui', packageName: 'shzgczyjsxy-tool' },
  { id: 'experts', packageName: '@michengai/dsh-agency-agents' },
  { id: 'skills', packageName: '@michengai/dsh-skills-manager' },
  { id: 'im', packageName: '@michengai/dsh-im-connect' },
  // 第三方插件：WorkBuddy 桌面 App 的模型接入能力，包名无 scope，主页需单独登记。
  { id: 'workbuddy', packageName: 'dsh-workbuddy-connect' },
  { id: 'pet', packageName: '@michengai/dsh-codex-pet' },
  { id: 'market', packageName: 'dshmarket' },
] as const

export type ManagedDependencyId = typeof MANAGED_DEPENDENCIES[number]['id']

export function managedDependency(id: string | null): typeof MANAGED_DEPENDENCIES[number] | undefined {
  return MANAGED_DEPENDENCIES.find(dependency => dependency.id === id)
}
