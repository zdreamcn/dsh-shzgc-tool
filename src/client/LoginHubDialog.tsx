/**
 * 统一登录弹窗：DeepSeek / 学校易班 / 正方教务，三个选项卡一个框。
 *
 * ## 为什么自己画容器，不用宿主的 Modal
 *
 * 宿主那个通用 Modal（`o6lrb` 组）的 body/footer 布局是固定的，塞不进
 * 「三选项卡 + 内嵌两块业务表单 + 验证码大图」这种结构。而且本插件已经有
 * `dialog-style.ts` 里统一过的层级表，换宿主容器会和它打架。
 * 所以这里沿用 `.dcu-exp-*` 的遮罩与面板样式，视觉上和现有弹框是同一家。
 *
 * ## 两块表单为什么放在这里复用，而不是调原来的弹窗
 *
 * `YibanLoginDialog` 和 `JwCredentialDialog` 各自都带一层**全屏遮罩**，
 * 直接嵌进来会变成「框里套框、遮罩压遮罩」。所以这里只复用它们的数据函数
 * （`fetchCaptcha` / `submitYibanLogin` / `submitJwCredentials`），
 * 表单本体另画一份 —— 并且刻意加了「工号预填」这条联动。
 *
 * 原来的两个弹窗仍然保留给设置页用，互不影响。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots'
import { NS } from './locales.ts'
import { CODEX_UI_API_ENDPOINTS } from '../business-api.ts'
import { DIALOG_SHARED_STYLE, Z } from './dialog-style.ts'
import { TIMETABLE_SHARED_STYLE } from './timetable-shared-style.ts'
import { ACCOUNT_MENU_SELECTOR, ACCOUNT_TRIGGER_SELECTOR, invokeAccountAction, type AccountActionId } from './account-actions.ts'
import { submitJwCredentials } from './jw-guard.ts'
import { fetchCaptcha, submitYibanLogin } from './YibanLoginDialog.tsx'
import {
  changeXiaoshigongPassword, closeLoginHub, leaveForcedLogin, loginXiaoshigong,
  logoutJwFromHub, logoutXiaoshigong,
  logoutYibanFromHub, refreshLoginStatus,
  selectLoginTab, signedOutServices, useLoginHub,
  LOGIN_SERVICE_ORDER, type LoginServiceId,
} from './login-hub.ts'

/**
 * 工号联动：教务和易班是**同一个工号、两套密码**。
 *
 * 所以工号在两条选项卡之间共享，密码**绝不**共享 ——
 * 用户这两个密码经常不一样，把教务密码自动填进易班登录只会把人锁在门外。
 * 存的是「用户在本弹窗里输入过的工号」，不落盘、不读凭据文件。
 */
let sharedStaffId = ''


/** 密码框在「用已保存密码」状态下的显示值。 */
const PASSWORD_MASK = '••••••••'

/** 一个系统已保存的凭据（密码只有「有没有」，不含真实值）。 */
type SavedCredential = {
  username?: string
  hasPassword: boolean
}

/**
 * 读已保存的账号（给输入框预填）。
 *
 * ## 只拿账号，不拿密码
 *
 * Host 只返回 `hasPassword`，密码永远不到前端。密码框显示
 * •••••••• 占位符，用户点登录时密码是空的，由 Host 用本机那份。
 *
 * ## 为什么在弹窗层读一次
 *
 * 三个选项卡都要用，各自请求三次没必要。
 */
function useSavedCredentials(): {
  yiban?: SavedCredential
  jw?: SavedCredential
  xsg?: SavedCredential
} {
  const [saved, setSaved] = useState<{
    yiban?: SavedCredential
    jw?: SavedCredential
    xsg?: SavedCredential
  }>({})

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const response = await fetch(
          `${CODEX_UI_API_ENDPOINTS.preferences}/login-hub/credentials`,
        )
        const data = JSON.parse(await response.text()) as Record<string, unknown>
        if (cancelled || data['ok'] !== true) return
        setSaved({
          yiban: readSaved(data['yiban']),
          jw: readSaved(data['jw']),
          xsg: readSaved(data['xsg']),
        })
      } catch {
        /* 读不到就当没保存，让用户正常输入 */
      }
    })()
    return () => { cancelled = true }
  }, [])

  return saved
}

/** 从接口返回里抠出一个系统的凭据。 */
function readSaved(value: unknown): SavedCredential | undefined {
  if (value === null || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const username = typeof record['username'] === 'string' ? record['username'] : ''
  const hasPassword = record['hasPassword'] === true
  if (username === '' && !hasPassword) return undefined
  return { ...(username === '' ? {} : { username }), hasPassword }
}


export function LoginHubDialog({ t }: { t: TranslateNS<typeof NS> }) {
  const hub = useLoginHub()

  // 弹窗打开时先查一遍状态：用户点这个按钮就是为了知道「还差什么」。
  useEffect(() => {
    if (!hub.open) return
    void refreshLoginStatus()
  }, [hub.open])

  // Esc 关闭。只绑在最外层，避免内层表单自己也监听导致关两次。
  // 强制模式下 Esc 无效 —— closeLoginHub 内部会拒绝，这里不用再判断。
  useEffect(() => {
    if (!hub.open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeLoginHub()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [hub.open])

  if (!hub.open) return null

  const remaining = signedOutServices(hub).length
  /*
   * 强制模式（locked）：从「没登录就拦住」的页面弹出来，
   * 不能关、不能点遮罩、Esc 无效。出口只有登录成功或「离开，不登录」。
   */
  const locked = hub.locked

  return <div
    className="dcu-exp-mask"
    role="presentation"
    data-dcu-login-hub=""
    data-locked={locked ? 'true' : undefined}
    onMouseDown={event => {
      // 只有点在遮罩本身才关；拖动选中文字时不会误关。
      if (locked) return
      if (event.target === event.currentTarget) closeLoginHub()
    }}
  >
    {/*
      ⚠️ 必须带上 `DIALOG_SHARED_STYLE` —— 它定义了 `.dcu-exp-mask`
      （`position: fixed; inset: 0` 的全屏遮罩 + 居中）。

      漏了它，遮罩就退化成普通块级元素，弹窗被挤在侧栏里、
      既不居中也不覆盖页面 —— 用户看到的就是"没弹出来"。
      （实测：截图里登录面板糊在左侧栏，就是这个原因）
    */}
    <style>{DIALOG_SHARED_STYLE}{TIMETABLE_SHARED_STYLE}{HUB_STYLE}</style>
    <div className="dcu-lh" role="dialog" aria-modal="true" aria-labelledby="dcu-lh-title">
      <div className="dcu-lh-head">
        <strong id="dcu-lh-title">{t('loginHub.title')}</strong>
        {hub.pending && <span className="dcu-lh-pending">{t('loginHub.state.checking')}</span>}
        <span className="dcu-lh-gap" />
        <button
          type="button"
          className="dcu-lh-iconbtn"
          data-dcu-lh-refresh=""
          title={t('loginHub.refresh')}
          aria-label={t('loginHub.refresh')}
          onClick={() => { void refreshLoginStatus() }}
        >↻</button>
        {/*
          强制模式下不显示 × —— 关不掉，露出按钮只会让人反复点。
          出口是底部的「离开，不登录」。
        */}
        {!locked && <button
          type="button"
          className="dcu-lh-iconbtn"
          data-dcu-lh-close=""
          title={t('loginHub.close')}
          aria-label={t('loginHub.close')}
          onClick={closeLoginHub}
        >×</button>}
      </div>

      <p className="dcu-lh-desc">{t('loginHub.desc')}</p>

      <div className="dcu-lh-tabs" role="tablist" aria-label={t('loginHub.tabsLabel')}>
        {LOGIN_SERVICE_ORDER.map(id => {
          const service = hub.status[id]
          return <button
            key={id}
            type="button"
            role="tab"
            id={`dcu-lh-tab-${id}`}
            aria-selected={hub.tab === id}
            aria-controls={`dcu-lh-panel-${id}`}
            className="dcu-lh-tab"
            data-state={service.kind}
            data-dcu-lh-tab={id}
            onClick={() => { selectLoginTab(id) }}
          >
            <span className="dcu-lh-tab-dot" data-state={service.kind} aria-hidden="true" />
            <span className="dcu-lh-tab-label">{t(TAB_LABELS[id])}</span>
          </button>
        })}
      </div>

      <div
        className="dcu-lh-body"
        role="tabpanel"
        id={`dcu-lh-panel-${hub.tab}`}
        aria-labelledby={`dcu-lh-tab-${hub.tab}`}
      >
        {hub.tab === 'deepseek' && <DeepSeekPane t={t} />}
        {hub.tab === 'yiban' && <YibanPane t={t} onDone={closeLoginHub} />}
        {hub.tab === 'jw' && <JwPane t={t} onDone={closeLoginHub} />}
        {hub.tab === 'xiaoshigong' && <XiaoshigongPane t={t} onDone={closeLoginHub} />}
      </div>

      <div className="dcu-lh-foot">
        <span className="dcu-lh-remaining" data-empty={remaining === 0}>
          {remaining === 0 ? t('loginHub.state.loggedInAnon') : t('loginHub.badgeHint').replace('{count}', String(remaining))}
        </span>
        <span className="dcu-lh-gap" />
        {/*
          强制模式：不给「关闭」，改给「离开，不登录」。
          点它会关掉弹窗，并由调用方切回对话页 —— 用户不会被困在页面里。
        */}
        {locked
          ? <button
            type="button"
            className="dcu-exp-cancel"
            data-dcu-lh-leave=""
            onClick={() => { leaveForcedLogin() }}
          >
            {t('loginHub.xsg.leave')}
          </button>
          : <button type="button" className="dcu-exp-cancel" onClick={closeLoginHub}>
            {remaining === 0 ? t('loginHub.done') : t('loginHub.close')}
          </button>}
      </div>
    </div>
  </div>
}

const TAB_LABELS: Record<
  LoginServiceId,
  'loginHub.tab.deepseek' | 'loginHub.tab.yiban' | 'loginHub.tab.jw' | 'loginHub.tab.xiaoshigong'
> = {
  deepseek: 'loginHub.tab.deepseek',
  yiban: 'loginHub.tab.yiban',
  jw: 'loginHub.tab.jw',
  xiaoshigong: 'loginHub.tab.xiaoshigong',
}

/* ------------------------------------------------------------------ */
/* 每个选项卡共用的「当前状态」条                                        */
/* ------------------------------------------------------------------ */

/** 把状态翻译成一行话。退出按钮由各选项卡自己放在状态条下面。 */
function StateBanner({ service, t }: {
  service: ReturnType<typeof useLoginHub>['status'][LoginServiceId]
  t: TranslateNS<typeof NS>
}) {
  if (service.kind === 'checking') {
    return <div className="dcu-lh-state" data-kind="checking">{t('loginHub.state.checking')}</div>
  }
  if (service.kind === 'error') {
    return <div className="dcu-lh-state" data-kind="error" role="alert">
      {t('loginHub.statusFailed').replace('{error}', service.message)}
    </div>
  }
  if (service.kind === 'in') {
    return <div className="dcu-lh-state" data-kind="in">
      {service.username === '' ? t('loginHub.state.loggedInAnon') : t('loginHub.state.loggedIn').replace('{user}', service.username)}
    </div>
  }
  if (service.kind === 'expired') {
    return <div className="dcu-lh-state" data-kind="expired">{t('loginHub.state.expired')}</div>
  }
  return <div className="dcu-lh-state" data-kind="out">{t('loginHub.state.out')}</div>
}

/* ------------------------------------------------------------------ */
/* DeepSeek                                                            */
/* ------------------------------------------------------------------ */

/**
 * DeepSeek 这一栏只能「转发」，不能内嵌。
 *
 * 宿主的 OAuth 登录与退出流程整个封装在 `@deepseek-ai/dsh-client-ui-settings-account`
 * 的闭包里，第三方拿不到入口。唯一稳定的做法是：复用 `account-actions.ts`
 * 那套「转发点击宿主菜单项」的做法，把用户的点击送进宿主自己的动作。
 *
 * 注意**登录与退出用的是两个不同的菜单**：
 *   未登录 → 触发按钮带 `data-signed-out="true"`，菜单是「登录 / 设置 / 意见反馈」
 *   已登录 → 同一个按钮变成头像菜单，菜单是「设置 / 意见反馈 / 退出登录」
 * 所以退出必须传 `ACCOUNT_MENU_SELECTOR`，用未登录那个选择器会找不到按钮。
 *
 * 退出后宿主会重新挂上 `data-signed-out`，登录中心通过 MutationObserver 感知到。
 */
function DeepSeekPane({ t }: { t: TranslateNS<typeof NS> }) {
  const hub = useLoginHub()
  const service = hub.status.deepseek
  const signedIn = service.kind === 'in'
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  /**
   * 转发一个宿主动作，并在之后重查状态。
   *
   * 失败（菜单里没有那一项、或宿主没挂这个按钮）时不要静默 ——
   * 用户点了没反应比看到一句「没找到」更糟，所以置 failed 让界面给出替代路径。
   */
  const forward = async (
    id: AccountActionId,
    selector: string,
  ): Promise<void> => {
    setBusy(true)
    setFailed(false)
    const ok = await invokeAccountAction(id, selector)
    setBusy(false)
    if (!ok) {
      setFailed(true)
      return
    }
    // 宿主的登录是窗口式、退出是即时生效；统一延迟一点再查，避免查到旧状态。
    window.setTimeout(() => { void refreshLoginStatus(['deepseek']) }, 1200)
  }

  /** 兜底：打开宿主的账号设置页，用户可以在那里手动登录/退出。 */
  const openSettings = async (): Promise<void> => {
    setBusy(true)
    setFailed(false)
    const ok = await invokeAccountAction('settings', signedIn ? ACCOUNT_MENU_SELECTOR : ACCOUNT_TRIGGER_SELECTOR)
    setBusy(false)
    if (!ok) setFailed(true)
  }
  /*
   * openSettings 目前**没有按钮在用**：已登录时只留一个「退出」，
   * 排版和易班那一栏一致（状态条 → 说明 → 一个次要按钮）。
   * 留着是因为「退出转到宿主的联系人菜单里点」这条链路将来若改了宿主结构，
   * 还留着一个手动入口可以接回去；现在它只在下面的失败提示里被指向。
   */
  void openSettings

  return <div className="dcu-lh-pane" data-service="deepseek">
    <StateBanner service={service} t={t} />
    <p className="dcu-lh-note">{t('loginHub.deepseek.desc')}</p>
    {signedIn
      ? <>
        {/*
          这条是**钱**的事 —— 必须让老师看清「充值去 DeepSeek 官方，
          跟我们无关」。灰色小字容易被忽略，所以用红色 + ⚠ 标出来。
        */}
        <p className="dcu-lh-note dcu-lh-warn" data-dcu-lh-warn="">
          <span aria-hidden="true">⚠ </span>{t('loginHub.deepseek.loggedInNote')}
        </p>
        {/*
          样式与易班 / 教务的退出按钮一致：占满一行的次要按钮。
          之前用了主色实心按钮 + 一个「打开账号设置」副按钮，和另两栏不像一家，
          而且用户只想要一个退出。
        */}
        <button
          type="button"
          className="dcu-exp-cancel dcu-lh-block"
          data-dcu-lh-deepseek-logout=""
          disabled={busy}
          onClick={() => { void forward('signout', ACCOUNT_MENU_SELECTOR) }}
        >{t('loginHub.logout')}</button>
      </>
      : <button
        type="button"
        className="dcu-lh-primary"
        data-dcu-lh-deepseek-open=""
        disabled={busy}
        onClick={() => { void forward('signin', ACCOUNT_TRIGGER_SELECTOR) }}
      >{busy ? t('loginHub.state.checking') : t('loginHub.deepseek.open')}</button>}
    {failed && <p className="dcu-lh-msg" data-kind="error" role="alert">
      {signedIn ? t('loginHub.deepseek.logoutFailed') : t('loginHub.deepseek.settingsNote')}
    </p>}
  </div>
}

/* ------------------------------------------------------------------ */
/* 小石工账号                                                          */
/* ------------------------------------------------------------------ */

/**
 * 小石工账号这一栏 —— **我们自己的用户体系**，不是学校系统。
 *
 * 它决定「你能查看和录入哪些班级的学生」，所以登录走 Host 的
 * `/xiaoshigong-auth`，token 由 **Host 持有**（凭据不出 Host，
 * 和教务/易班一个模式），前端只拿到「登着谁、能管哪些班」。
 *
 * 登录成功后显示被授权的班级列表 —— 老师能立刻确认
 * 「我确实只被分到这两个班」，而不是等打开学生资料才发现看不到数据。
 */
function XiaoshigongPane({ t, onDone }: { t: TranslateNS<typeof NS>; onDone: () => void }) {
  const hub = useLoginHub()
  const service = hub.status.xiaoshigong
  const extra = hub.extra.xiaoshigong
  const saved = useSavedCredentials()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  /** 用不用已保存的密码（同 YibanPane 的说明）。 */
  const [useSavedPassword, setUseSavedPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  /* 保存过密码 → 默认用（显示掩码）；没保存过 → 空着让用户输 */
  useEffect(() => {
    setUseSavedPassword(saved.xsg?.hasPassword === true)
  }, [saved.xsg?.hasPassword])

  /* 凭据读回来时把账号填进输入框（只在用户没手动改过时填） */
  useEffect(() => {
    const savedName = saved.xsg?.username ?? ''
    if (savedName === '') return
    setUsername(current => (current === '' ? savedName : current))
  }, [saved.xsg?.username])

  const submit = async (): Promise<void> => {
    if (busy) return
    const name = username.trim()
    if (name === '') { setMessage(t('loginHub.xsg.needUsername')); return }
    /* 密码框显示掩码时 `password` 是空的，但那不算「没填」 */
    if (!useSavedPassword && password === '') {
      setMessage(t('loginHub.xsg.needPassword'))
      return
    }
    setBusy(true)
    setMessage('')
    try {
      /* 用已保存密码时传空串，Host 会用本机那份 */
      const ok = await loginXiaoshigong(name, useSavedPassword ? '' : password)
      if (!ok.ok) {
        setMessage(ok.error)
        return
      }
      /* 不清密码 —— 已经存进 xsg-credentials.json，下次打开要用 */
      // 登录成功后重查一遍：班级列表是权限的依据，必须拿到最新的
      await refreshLoginStatus(['xiaoshigong'])
      onDone()
    } finally {
      setBusy(false)
    }
  }

  if (service.kind === 'in') {
    const isAdmin = extra.role === 'admin'
    const classes = extra.classes ?? []
    /*
     * 首次登录还没改密码：**直接把改密表单摆在最前面**。
     *
     * 批量导入的账号初始密码就是工号，后端在改掉之前拒绝一切数据接口。
     * 如果只让老师看到「读取学生列表失败：请先修改初始密码」，
     * 他多半找不到该去哪改 —— 所以这里把入口做成他自己会看到的样子。
     */
    if (extra.mustChangePassword === true) {
      return <ChangePasswordPane t={t} username={service.username} />
    }
    return <div className="dcu-lh-pane" data-service="xiaoshigong">
      <StateBanner service={service} t={t} />
      <p className="dcu-lh-note">{t('loginHub.xsg.desc')}</p>
      {isAdmin
        ? <p className="dcu-lh-note dcu-lh-muted">{t('loginHub.xsg.adminHint')}</p>
        : classes.length > 0
          ? <p className="dcu-lh-note" data-dcu-xsg-classes="">
            {t('loginHub.xsg.classesOf')
              .replace('{count}', String(classes.length))
              .replace('{list}', classes.join('、'))}
          </p>
          /* 没分配班级：必须说清楚，否则老师以为系统坏了 */
          : <p className="dcu-lh-msg" data-kind="error" role="status"
            data-dcu-xsg-noclasses="">
            {t('loginHub.xsg.noClasses')}
          </p>}
      <button
        type="button"
        className="dcu-exp-cancel dcu-lh-block"
        data-dcu-xsg-logout=""
        onClick={() => { void logoutXiaoshigong().then(() => { void refreshLoginStatus(['xiaoshigong']) }) }}
      >{t('loginHub.logout')}</button>
    </div>
  }

  return <div className="dcu-lh-pane" data-service="xiaoshigong">
    <StateBanner service={service} t={t} />
    <p className="dcu-lh-note">{t('loginHub.xsg.desc')}</p>

    <label className="dcu-lh-field">
      <span>{t('loginHub.xsg.username')}</span>
      <input
        type="text"
        autoComplete="username"
        value={username}
        data-dcu-xsg-username=""
        disabled={busy}
        onChange={event => { setUsername(event.target.value) }}
      />
    </label>

    <label className="dcu-lh-field">
      <span>{t('loginHub.xsg.password')}</span>
      <input
        type="password"
        autoComplete="current-password"
        /* 没主动改过就显示掩码，表示「已保存密码可用」 */
        value={useSavedPassword ? PASSWORD_MASK : password}
        data-dcu-xsg-password=""
        disabled={busy}
        onChange={event => {
          setUseSavedPassword(false)
          setPassword(event.target.value)
        }}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }}
      />
    </label>

    {message !== '' && <p className="dcu-lh-msg" data-kind="error" role="alert">{message}</p>}

    <button
      type="button"
      className="dcu-lh-primary"
      data-dcu-xsg-submit=""
      disabled={busy}
      onClick={() => { void submit() }}
    >{busy ? t('loginHub.xsg.loggingIn') : t('loginHub.xsg.login')}</button>
  </div>
}

/* ------------------------------------------------------------------ */
/* 小石工账号：首次登录强制改密                                        */
/* ------------------------------------------------------------------ */

/**
 * 改密码面板。
 *
 * ## 为什么一定要有它
 *
 * 批量导入的老师账号初始密码**就是工号**（工号是公开信息），
 * 后端在改掉之前拒绝所有数据接口。
 *
 * 没有这个面板时，老师看到的是：
 *   「读取学生列表失败：请先修改初始密码 …（HTTP 403）」
 * —— 知道要改，但不知道去哪儿改。所以这里必须给一个明确的表单。
 *
 * ## 规则提示要写清楚
 *
 * 「不能和工号相同」这条最容易踩：老师图省事会把新密码填成工号，
 * 然后被拒绝，觉得系统在找麻烦。所以输入框下面直接写明规则。
 */
function ChangePasswordPane({ t, username }: {
  t: TranslateNS<typeof NS>
  username: string
}) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const submit = async (): Promise<void> => {
    if (busy) return
    if (oldPassword === '') { setMessage(t('loginHub.xsg.pwNeedOld')); return }
    if (newPassword.length < 8) { setMessage(t('loginHub.xsg.pwTooShort')); return }
    if (newPassword !== repeat) { setMessage(t('loginHub.xsg.pwMismatch')); return }
    setBusy(true)
    setMessage('')
    try {
      const result = await changeXiaoshigongPassword(oldPassword, newPassword)
      if (!result.ok) {
        setMessage(result.error)
        return
      }
      // 成功后 mustChangePassword 已经翻成 false，面板会自动切回正常视图
      setOldPassword('')
      setNewPassword('')
      setRepeat('')
    } finally {
      setBusy(false)
    }
  }

  return <div className="dcu-lh-pane" data-service="xiaoshigong" data-dcu-xsg-changepw="">
    <p className="dcu-lh-msg" data-kind="error" role="status">
      {t('loginHub.xsg.pwRequired').replace('{user}', username)}
    </p>

    <label className="dcu-lh-field">
      <span>{t('loginHub.xsg.pwOld')}</span>
      <input type="password" autoComplete="current-password"
        value={oldPassword} data-dcu-xsg-oldpw="" disabled={busy}
        onChange={event => { setOldPassword(event.target.value) }} />
    </label>

    <label className="dcu-lh-field">
      <span>{t('loginHub.xsg.pwNew')}</span>
      <input type="password" autoComplete="new-password"
        value={newPassword} data-dcu-xsg-newpw="" disabled={busy}
        onChange={event => { setNewPassword(event.target.value) }} />
    </label>

    <label className="dcu-lh-field">
      <span>{t('loginHub.xsg.pwRepeat')}</span>
      <input type="password" autoComplete="new-password"
        value={repeat} data-dcu-xsg-repeat="" disabled={busy}
        onChange={event => { setRepeat(event.target.value) }}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }} />
    </label>

    <p className="dcu-lh-note" data-dcu-xsg-pwrule="">{t('loginHub.xsg.pwRule')}</p>

    {message !== '' && <p className="dcu-lh-msg" data-kind="error" role="alert">{message}</p>}

    <button type="button" className="dcu-lh-primary" disabled={busy}
      data-dcu-xsg-pwsubmit="" onClick={() => { void submit() }}>
      {busy ? t('loginHub.xsg.pwSubmitting') : t('loginHub.xsg.pwSubmit')}
    </button>

    {/*
      **必须有退出。**

      改密面板一出现就占满整个选项卡，如果只给「修改密码」一个按钮，
      老师登错了账号（比如用了别人的工号）就卡在这儿 ——
      既进不去，也退不出来，只能关掉整个 DSH。
      用户实测反馈过：「首次登录没改密码的情况下，没有退出按钮」。
    */}
    <button type="button" className="dcu-exp-cancel dcu-lh-block"
      data-dcu-xsg-changepw-logout="" disabled={busy}
      onClick={() => { void logoutXiaoshigong().then(() => { void refreshLoginStatus(['xiaoshigong']) }) }}
    >
      {t('loginHub.xsg.pwLogout')}
    </button>
  </div>
}

/* ------------------------------------------------------------------ */
/* 易班                                                                */
/* ------------------------------------------------------------------ */

/**
 * 易班登录：验证码必须人工输入，Host 明确说了不做自动识别。
 *
 * 这里和其他两个最大的不同是**没有静默重登**：会话过期后一定得走一次验证码。
 * 所以状态是 expired 时直接把表单摊开，而不是让用户再点一次「登录」。
 */
function YibanPane({ t, onDone }: { t: TranslateNS<typeof NS>; onDone: () => void }) {
  const hub = useLoginHub()
  const service = hub.status.yiban
  const extra = hub.extra.yiban

  const saved = useSavedCredentials()

  const [sessionId, setSessionId] = useState('')
  const [image, setImage] = useState('')
  /* 账号：已保存的直接预填明文，否则用共享的工号 */
  const [username, setUsername] = useState(sharedStaffId)
  const [password, setPassword] = useState('')
  /*
   * 用不用已保存的密码。
   *
   * 默认 `true`（如果保存过）—— 密码框显示掩码，用户点登录就直接用
   * 本机那份。用户一输入就切成 `false`，用他输的真实值。
   *
   * 为什么不用「把 * 填进 value 再判断」：那样要判断 `password === '********'`
   * 当成空，用户真输了 8 个星号就误判了。独立状态干净得多。
   */
  const [useSavedPassword, setUseSavedPassword] = useState(false)
  const [captcha, setCaptcha] = useState('')

  /*
   * 同步「用不用已保存密码」：
   *   · 保存过密码 → 默认用（显示掩码，点登录就行）
   *   · 没保存过   → 不用（密码框空着，用户得输）
   *
   * ⚠️ 不能直接 `useState(true)` —— `extra` 是异步拉的，
   * 初始值还没到，那样会让没保存过密码的人也看到假掩码，
   * 提交时传空串导致登录失败。
   */
  useEffect(() => {
    setUseSavedPassword(extra.hasSavedPassword === true)
  }, [extra.hasSavedPassword])

  /*
   * 凭据读回来时把账号填进输入框（只在用户没手动改过时填）。
   */
  useEffect(() => {
    const savedName = saved.yiban?.username ?? ''
    if (savedName === '') return
    setUsername(current => (current === '' || current === sharedStaffId ? savedName : current))
  }, [saved.yiban?.username])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [ok, setOk] = useState(false)
  /*
   * 每次表单「摊开」自增一次。验证码在 effect 里异步拉，
   * 拉到的时候表单可能已经关掉（用户切去别的选项卡），
   * 靠这个序号把过期的那张图丢掉，免得它回来覆盖新状态。
   */
  const [formRound, setFormRound] = useState(0)
  const alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])

  const load = useCallback(async (reuse: string, keepMessage = false): Promise<void> => {
    try {
      if (!keepMessage) setMessage('')
      const result = await fetchCaptcha(reuse === '' ? undefined : reuse)
      if (!alive.current) return
      setSessionId(result.sessionId)
      setImage(result.image)
      // 换图后旧输入已失效，清掉免得用户以为那张图还能用。
      if (reuse !== '') setCaptcha('')
    } catch (error) {
      if (!alive.current) return
      setMessage(error instanceof Error ? error.message : '获取验证码失败。')
    }
  }, [])

  /* 表单摊开时才拉验证码：切到别的选项卡时不该继续占着学校的会话。 */
  const formVisible = service.kind !== 'in'
  useEffect(() => {
    // 关掉表单时把这一轮作废：已经发出去的那次请求回来也别再改状态。
    setFormRound(round => round + 1)
    if (!formVisible) return
    void load('')
    // load 是稳定引用；这里只关心「表单是开还是关」。
  }, [formVisible, load])

  const submit = async (): Promise<void> => {
    if (busy) return
    const staffId = username.trim()
    if (staffId === '') { setMessage(t('jw.dialog.usernameRequired')); return }
    /*
     * 密码框显示掩码时 `password` 是空的，但那不算「没填」——
     * 只要保存过就能用。所以判断条件是「没输 且 没保存过」。
     */
    if (!useSavedPassword && password === '' && extra.hasSavedPassword !== true) {
      setMessage(t('jw.dialog.passwordRequired'))
      return
    }
    if (useSavedPassword && extra.hasSavedPassword !== true) {
      setMessage(t('jw.dialog.passwordRequired'))
      return
    }
    if (captcha.trim().length < 4) { setMessage(t('yiban.needCaptcha')); return }
    setBusy(true)
    setMessage('')
    try {
      /*
       * 用已保存密码时传空串 —— Host 会用本机存的那一份。
       * 用户改过就传他输的真实值。
       */
      const result = await submitYibanLogin({
        sessionId,
        username: staffId,
        password: useSavedPassword ? '' : password,
        captcha,
        remember: false,
      })
      if (!alive.current) return
      if (result.ok) {
        sharedStaffId = staffId
        setOk(true)
        setMessage(t('yiban.loginOk'))
        await refreshLoginStatus(['yiban'])
        /*
         * 先让老师看到「登录成功」，再关窗。
         *
         * 直接 onDone() 的话窗口"啪"一下没了，用户不知道到底成没成
         *（用户反馈：「点了之后窗口直接关闭，像没反应」）。
         */
        setTimeout(onDone, 800)
        return
      }
      setMessage(result.error)
      // 登录失败后这张验证码通常已作废，自动换一张能省一次点击。
      await load(sessionId, true)
    } catch (error) {
      if (!alive.current) return
      setMessage(error instanceof Error ? error.message : t('yiban.loginFailed'))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  const logout = async (): Promise<void> => {
    await logoutYibanFromHub()
  }

  if (service.kind === 'in') {
    return <div className="dcu-lh-pane" data-service="yiban">
      <StateBanner service={service} t={t} />
      <p className="dcu-lh-note">{t('loginHub.yiban.desc')}</p>
      <button type="button" className="dcu-exp-cancel dcu-lh-block" data-dcu-lh-yiban-logout="" onClick={() => { void logout() }}>
        {t('loginHub.logout')}
      </button>
    </div>
  }

  return <div className="dcu-lh-pane" data-service="yiban">
    <StateBanner service={service} t={t} />
    <p className="dcu-lh-note">
      {service.kind === 'expired' ? t('loginHub.yiban.reason.expired') : t('loginHub.yiban.reason.out')}
    </p>

    <label className="dcu-lh-field">
      <span>{t('jw.dialog.username')}</span>
      <input
        type="text"
        autoComplete="username"
        value={username}
        data-dcu-lh-yiban-username=""
        onChange={event => { setUsername(event.target.value) }}
      />
    </label>

    <label className="dcu-lh-field">
      <span>{t('jw.dialog.password')}</span>
      <input
        type="password"
        autoComplete="current-password"
        /* 没主动改过就显示掩码，表示「已保存密码可用」 */
        value={useSavedPassword ? PASSWORD_MASK : password}
        data-dcu-lh-yiban-password=""
        placeholder={extra.hasSavedPassword === true ? t('yiban.passwordSaved') : ''}
        onChange={event => {
          setUseSavedPassword(false)
          setPassword(event.target.value)
        }}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }}
      />
    </label>

    <div className="dcu-lh-field">
      <span>{t('yiban.captcha')}</span>
      <div className="dcu-lh-captcha-row">
        {image === ''
          ? <span className="dcu-lh-captcha-empty">{t('yiban.captchaLoading')}</span>
          : <img
            className="dcu-lh-captcha"
            src={image}
            alt={t('yiban.captcha')}
            data-dcu-lh-yiban-captcha=""
            title={t('yiban.captchaHint')}
            onClick={() => { void load(sessionId) }}
          />}
        <button type="button" className="dcu-exp-cancel" onClick={() => { void load(sessionId) }}>
          {t('yiban.refreshCaptcha')}
        </button>
      </div>
      <input
        type="text"
        value={captcha}
        data-dcu-lh-yiban-captcha-input=""
        placeholder={t('yiban.captchaPlaceholder')}
        autoComplete="off"
        maxLength={8}
        onChange={event => { setCaptcha(event.target.value) }}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }}
      />
    </div>

    {message !== '' && <p className="dcu-lh-msg" data-kind={ok ? 'ok' : 'error'} role="status">{message}</p>}

    <button
      type="button"
      className="dcu-lh-primary"
      data-dcu-lh-yiban-submit=""
      disabled={busy || ok}
      onClick={() => { void submit() }}
    >{busy ? t('yiban.loggingIn') : t('yiban.login')}</button>
  </div>
}

/* ------------------------------------------------------------------ */
/* 正方教务                                                            */
/* ------------------------------------------------------------------ */

/**
 * 教务登录：和易班不同，这里**有静默重登** —— Host 存着凭据就会自己登录。
 * 所以只有当 Host 明确要密码（`needsCredentials` / 密码失效）时才会停在这一栏。
 */
function JwPane({ t, onDone }: { t: TranslateNS<typeof NS>; onDone: () => void }) {
  const hub = useLoginHub()
  const service = hub.status.jw
  const extra = hub.extra.jw

  const saved = useSavedCredentials()
  const [username, setUsername] = useState(sharedStaffId)
  const [password, setPassword] = useState('')
  /** 用不用已保存的密码（同 YibanPane 的说明）。 */
  const [useSavedPassword, setUseSavedPassword] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  /* 保存过凭据 → 默认用（显示掩码）；没保存过 → 空着让用户输 */
  useEffect(() => {
    setUseSavedPassword(extra.hasSavedCredentials === true)
  }, [extra.hasSavedCredentials])

  /* 凭据读回来时把账号填进输入框（只在用户没手动改过时填） */
  useEffect(() => {
    const savedName = saved.jw?.username ?? ''
    if (savedName === '') return
    setUsername(current => (current === '' || current === sharedStaffId ? savedName : current))
  }, [saved.jw?.username])

  const submit = async (): Promise<void> => {
    if (busy) return
    const staffId = username.trim()
    /*
     * 有保存的凭据时允许留空：Host 会用存下来的那一份。
     * 之前强制非空，用户明明存过密码还得再敲一遍。
     */
    if (staffId === '' && extra.hasSavedCredentials !== true) { setMessage(t('jw.dialog.usernameRequired')); return }
    /* 密码框显示掩码不算「没填」 */
    if (!useSavedPassword && password === '' && extra.hasSavedCredentials !== true) {
      setMessage(t('jw.dialog.passwordRequired'))
      return
    }
    setBusy(true)
    setMessage('')
    try {
      /* 用已保存密码时传空串，Host 用本机那份 */
      const result = await submitJwCredentials(staffId, useSavedPassword ? '' : password)
      if (result.ok) {
        sharedStaffId = staffId
        setMessage(t('jw.dialog.loginOk'))
        await refreshLoginStatus(['jw'])
        // 同 YibanPane：先让老师看到成功提示，再关窗
        setTimeout(onDone, 800)
        return
      }
      setMessage(result.error)
    } finally {
      setBusy(false)
    }
  }

  const logout = async (): Promise<void> => {
    await logoutJwFromHub()
  }

  if (service.kind === 'in') {
    return <div className="dcu-lh-pane" data-service="jw">
      <StateBanner service={service} t={t} />
      <p className="dcu-lh-note">{t('loginHub.jw.desc')}</p>
      <button type="button" className="dcu-exp-cancel dcu-lh-block" data-dcu-lh-jw-logout="" onClick={() => { void logout() }}>
        {t('loginHub.logout')}
      </button>
    </div>
  }

  return <div className="dcu-lh-pane" data-service="jw">
    <StateBanner service={service} t={t} />
    <p className="dcu-lh-note">
      {service.kind === 'expired' ? t('loginHub.jw.reason.expired') : t('loginHub.jw.reason.out')}
    </p>

    <label className="dcu-lh-field">
      <span>{t('jw.dialog.username')}</span>
      <input
        type="text"
        autoComplete="username"
        value={username}
        data-dcu-lh-jw-username=""
        disabled={busy}
        onChange={event => { setUsername(event.target.value) }}
      />
    </label>

    <label className="dcu-lh-field">
      <span>{t('jw.dialog.password')}</span>
      <input
        type="password"
        autoComplete="current-password"
        /* 没主动改过就显示掩码，表示「已保存密码可用」 */
        value={useSavedPassword ? PASSWORD_MASK : password}
        data-dcu-lh-jw-password=""
        disabled={busy}
        placeholder={extra.hasSavedCredentials === true ? t('jw.account.passwordKeep') : ''}
        onChange={event => {
          setUseSavedPassword(false)
          setPassword(event.target.value)
        }}
        onKeyDown={event => { if (event.key === 'Enter') void submit() }}
      />
    </label>

    {extra.hasSavedCredentials === true && <p className="dcu-lh-note dcu-lh-muted">{t('loginHub.jw.savedHint')}</p>}
    {message !== '' && <p className="dcu-lh-msg" data-kind="error" role="alert">{message}</p>}

    <button
      type="button"
      className="dcu-lh-primary"
      data-dcu-lh-jw-submit=""
      disabled={busy}
      onClick={() => { void submit() }}
    >{busy ? t('loginHub.jw.submitting') : t('loginHub.jw.submit')}</button>
  </div>
}

/* ------------------------------------------------------------------ */
/* 样式                                                                */
/* ------------------------------------------------------------------ */

const HUB_STYLE = `
.dcu-lh{width:min(600px,100%);max-height:86vh;display:flex;flex-direction:column;box-sizing:border-box;border-radius:14px;background:var(--dsw-alias-bg-base,#fff);border:1px solid rgba(0,0,0,.08);box-shadow:0 24px 64px rgba(16,24,20,.28);font:13px/20px var(--dsw-font-family,system-ui);color:var(--dsw-alias-label-primary,#23292b);overflow:hidden}
body[data-ds-dark-theme] .dcu-lh{background:#22271f;border-color:rgba(255,255,255,.12);color:#e6ebe8}
.dcu-lh-head{display:flex;align-items:center;gap:8px;padding:14px 16px 6px}
.dcu-lh-head strong{font-size:15px;font-weight:600}
.dcu-lh-pending{font-size:12px;color:var(--dcu-ttw-slot,#78857e)}
.dcu-lh-gap{flex:1}
.dcu-lh-iconbtn{appearance:none;border:0;background:transparent;font:inherit;font-size:16px;line-height:1;cursor:pointer;color:var(--dcu-ttw-slot,#78857e);padding:3px 7px;border-radius:6px}
.dcu-lh-iconbtn:hover{background:rgba(0,0,0,.06);color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-lh-iconbtn:hover{background:rgba(255,255,255,.1);color:#e6ebe8}
.dcu-lh-desc{margin:0;padding:0 16px 12px;font-size:12px;line-height:18px;color:var(--dcu-ttw-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-lh-desc{color:rgba(255,255,255,.6)}
/* 选项卡：三段等宽，激活项用底部指示条而不是填色，和其他弹框的克制风格一致。 */
/* 四个选项卡：等宽网格，窄屏时各自压缩（文字省略号），不会撑破弹窗 */
.dcu-lh-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:2px;padding:0 10px;border-bottom:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-lh-tabs{border-bottom-color:rgba(255,255,255,.1)}
.dcu-lh-tab{position:relative;display:inline-flex;align-items:center;justify-content:center;gap:6px;appearance:none;font:inherit;font-size:12.5px;height:34px;padding:0 8px;border:0;background:transparent;color:var(--dcu-ttw-slot,#5b6961);cursor:pointer;border-radius:8px 8px 0 0;white-space:nowrap;transition:color 140ms ease-out,background 140ms ease-out}
.dcu-lh-tab:hover{color:var(--dcu-ttw-head,#41524a);background:rgba(0,0,0,.04)}
body[data-ds-dark-theme] .dcu-lh-tab:hover{background:rgba(255,255,255,.06);color:#e6ebe8}
.dcu-lh-tab[aria-selected=true]{color:#127a2e;font-weight:600}
body[data-ds-dark-theme] .dcu-lh-tab[aria-selected=true]{color:#5dd68a}
.dcu-lh-tab[aria-selected=true]::after{content:"";position:absolute;left:10px;right:10px;bottom:-1px;height:2px;border-radius:2px;background:currentColor}
.dcu-lh-tab:focus-visible{outline:2px solid #15a93c;outline-offset:-2px}
/* 状态点：绿=已登录、黄=过期、灰=未登录、红=查询失败 */
.dcu-lh-tab-dot{width:6px;height:6px;border-radius:50%;flex:none;background:#9aa5a0}
.dcu-lh-tab-dot[data-state=in]{background:#12a150}
.dcu-lh-tab-dot[data-state=expired]{background:#e0a02c}
.dcu-lh-tab-dot[data-state=error]{background:#d93a3a}
.dcu-lh-tab-dot[data-state=checking]{background:#c3cec7;animation:dcu-lh-blink 1s ease-in-out infinite}
@keyframes dcu-lh-blink{0%,100%{opacity:.35}50%{opacity:1}}
.dcu-lh-body{padding:14px 16px;overflow:auto;min-height:0}
.dcu-lh-pane{display:flex;flex-direction:column;gap:10px}
.dcu-lh-state{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;font-size:12px;line-height:18px;background:#f1f3f2;color:var(--dcu-ttw-head,#41524a)}
body[data-ds-dark-theme] .dcu-lh-state{background:rgba(255,255,255,.06);color:#c3cec7}
.dcu-lh-state[data-kind=in]{background:#eef7f0;color:#1d6b36;border:1px solid rgba(21,169,60,.2)}
.dcu-lh-state[data-kind=expired]{background:#fdf3e2;color:#7a5312;border:1px solid rgba(186,124,26,.24)}
.dcu-lh-state[data-kind=error]{background:rgba(186,50,50,.1);color:#a63232}
body[data-ds-dark-theme] .dcu-lh-state[data-kind=in]{background:rgba(21,169,60,.14);color:#a8e0b8;border-color:rgba(21,169,60,.26)}
body[data-ds-dark-theme] .dcu-lh-state[data-kind=expired]{background:rgba(186,124,26,.14);color:#f0d3a4;border-color:rgba(186,124,26,.3)}
body[data-ds-dark-theme] .dcu-lh-state[data-kind=error]{background:rgba(220,90,90,.16);color:#f0a8a8}
.dcu-lh-state-sub{font-size:11px;opacity:.75}
.dcu-lh-note{margin:0;font-size:12px;line-height:18px;color:var(--dcu-ttw-slot,#5b6961)}
body[data-ds-dark-theme] .dcu-lh-note{color:rgba(255,255,255,.6)}

/* 红色警示：DeepSeek 充值说明用（说的是钱，必须显眼） */
.dcu-lh-warn{display:block;color:#c00000;background:rgba(192,0,0,.06);border-left:3px solid #c00000;padding:8px 10px;border-radius:4px;line-height:1.7}
body[data-ds-dark-theme] .dcu-lh-warn{color:#ff8f8f;background:rgba(255,80,80,.1);border-left-color:#ff8f8f}
.dcu-lh-muted{opacity:.8;font-size:11.5px}
.dcu-lh-field{display:flex;flex-direction:column;gap:5px;font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-lh-field>span{display:flex;align-items:baseline;gap:6px;flex-wrap:wrap}
.dcu-lh-hint{font-style:normal;font-size:11px;opacity:.75}
.dcu-lh-field input[type=text],.dcu-lh-field input[type=password]{font:inherit;font-size:13px;padding:7px 9px;border-radius:8px;border:1px solid rgba(0,0,0,.16);background:var(--dsw-alias-bg-base,#fff);color:inherit;outline:none}
.dcu-lh-field input:focus{border-color:#15a93c;box-shadow:0 0 0 3px rgba(21,169,60,.16)}
body[data-ds-dark-theme] .dcu-lh-field input[type=text],body[data-ds-dark-theme] .dcu-lh-field input[type=password]{background:#1b201d;border-color:rgba(255,255,255,.18)}
.dcu-lh-captcha-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
/* 验证码原图只有 75×30，放大到 260×104 才看得清；pixelated 保持像素不糊。 */
.dcu-lh-captcha{width:260px;height:104px;object-fit:fill;image-rendering:pixelated;border-radius:6px;border:1px solid rgba(0,0,0,.12);background:#fff;cursor:pointer}
body[data-ds-dark-theme] .dcu-lh-captcha{border-color:rgba(255,255,255,.18)}
.dcu-lh-captcha-empty{display:inline-flex;align-items:center;justify-content:center;width:260px;height:104px;border-radius:6px;border:1px dashed rgba(0,0,0,.14);font-size:12px;color:var(--dcu-ttw-slot,#5b6961)}
/* 已登录时的「退出」：三栏统一成占满整行的次要按钮，和表单提交按钮区分开。 */
.dcu-lh-block{display:block;width:100%;padding:7px 12px;font-size:13px}
.dcu-lh-primary{align-self:flex-start;appearance:none;font:inherit;font-size:13px;font-weight:600;padding:7px 18px;border-radius:8px;border:1px solid transparent;background:#15a93c;color:#fff;cursor:pointer}
.dcu-lh-primary:hover:not(:disabled){background:#12902f}
.dcu-lh-primary:disabled{opacity:.55;cursor:not-allowed}
.dcu-lh-msg{margin:0;padding:7px 9px;border-radius:8px;font-size:12px;line-height:17px;background:rgba(186,50,50,.1);color:#a63232}
.dcu-lh-msg[data-kind=ok]{background:rgba(21,169,60,.12);color:#1d6b36}
body[data-ds-dark-theme] .dcu-lh-msg{background:rgba(220,90,90,.16);color:#f0a8a8}
body[data-ds-dark-theme] .dcu-lh-msg[data-kind=ok]{background:rgba(21,169,60,.16);color:#a8e0b8}
.dcu-lh-foot{display:flex;align-items:center;gap:8px;padding:10px 16px 12px;border-top:1px solid rgba(0,0,0,.08)}
body[data-ds-dark-theme] .dcu-lh-foot{border-top-color:rgba(255,255,255,.1)}
.dcu-lh-remaining{font-size:11.5px;color:var(--dcu-ttw-slot,#5b6961)}
.dcu-lh-remaining[data-empty=true]{color:#127a2e}
body[data-ds-dark-theme] .dcu-lh-remaining[data-empty=true]{color:#5dd68a}
`

/** 供外部（守卫）确认样式里有层级值 —— 避免这里改了却没人引用 `Z`。 */
export const LOGIN_HUB_Z_INDEX = Z.dialog
