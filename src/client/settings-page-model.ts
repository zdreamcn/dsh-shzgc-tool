/** 设置页只投影已注册能力；未知插件保留在扩展组，不隐藏入口。 */
export type SettingsRow = { id: string; label: string; order: number }
export type SettingsGroup = 'personal' | 'integrations' | 'records'

/**
 * 不出现在设置导航里的分区 id（仅隐藏 UI 入口，不注销宿主能力）。
 *
 * - agent-presets：「Agent预设」、plugins：「内置插件」——按产品要求不展示；
 * - agency-agents / skills-manager / connectors / im-assistant：
 *   这些页面的入口已搬到工作台，设置里不再出现，保证页面上只有一份实例。
 *
 * 这些分区仍由宿主注册，仍可被程序化跳转，只是不再列进左侧菜单。
 */
export const HIDDEN_SETTINGS_SECTION_IDS: readonly string[] = [
  'agent-presets',
  'plugins',
  'agency-agents',
  'skills-manager',
  'connectors',
  'im-assistant',
  /*
   * 「本校账号」「易班账号」：用户嫌设置页列太多，要求从导航里去掉（2026-12）。
   *
   * 只藏导航，**不删注册** —— 这两个页面是凭据管理入口（看当前账号、
   * 改密码、清除过期凭据），删了就没有补救入口了。真正登录不依赖它们：
   * 课表/成绩页会自己弹登录框（jw-guard），易班有 YibanLoginDialog，
   * 登录中心也有对应页签。
   *
   * 藏在这里意味着「程序化跳转仍然可用」，改一行就能恢复显示。
   */
  'jw-account',
  'yiban-account',
]

/** 已知分区的显示顺序由 UI 插件固定。各插件自带 order 只用于同组未知项之间。 */
const SETTINGS_NAV: Record<SettingsGroup, readonly string[]> = {
  personal: ['account', 'general'],
  integrations: ['models', 'agent-presets', 'plugins', 'plugin-config', 'agency-agents', 'skills-manager', 'codex-pet', 'connectors', 'scheduled-tasks', 'im-assistant'],
  records: ['archived-sessions', 'about'],
}

const GROUP_INDEX: Record<SettingsGroup, number> = { personal: 0, integrations: 1, records: 2 }

export function settingsGroup(id: string): SettingsGroup {
  for (const group of ['personal', 'integrations', 'records'] as const) {
    if (SETTINGS_NAV[group].includes(id)) return group
  }
  if (/archive|about/.test(id)) return 'records'
  if (/^(general|appearance|theme|language|shortcuts|voice|account)$/.test(id)) return 'personal'
  return 'integrations'
}

/** 去掉产品要求隐藏的分区，供导航投影使用。 */
export function hideSettingsRows(rows: readonly SettingsRow[], hidden: readonly string[] = HIDDEN_SETTINGS_SECTION_IDS): readonly SettingsRow[] {
  if (hidden.length === 0) return rows
  return rows.filter(row => !hidden.includes(row.id))
}

/** 先按 UI 插件的固定顺位，未知项跟在同组已知项之后，彼此仍保持原 order。 */
export function orderSettingsRows(rows: readonly SettingsRow[]): SettingsRow[] {
  const rank = (row: SettingsRow) => {
    const group = settingsGroup(row.id)
    const known = SETTINGS_NAV[group].indexOf(row.id)
    const item = known >= 0 ? known : SETTINGS_NAV[group].length + Math.min(Math.max(row.order, 0), 1_000_000) / 1_000_000_000
    return GROUP_INDEX[group] * 1000 + item
  }
  return [...rows].sort((left, right) => rank(left) - rank(right) || left.id.localeCompare(right.id))
}

export function filterSettingsRows(rows: readonly SettingsRow[], query: string): readonly SettingsRow[] {
  const needle = query.trim().toLocaleLowerCase()
  return needle === '' ? rows : rows.filter(row => `${row.label} ${row.id}`.toLocaleLowerCase().includes(needle))
}

export function generalItemGroup(id: string): 'permissions' | 'general' | 'editor' {
  if (/permission|approval|sandbox/.test(id)) return 'permissions'
  if (/composer|font|conversation|chat|enter/.test(id)) return 'editor'
  return 'general'
}
