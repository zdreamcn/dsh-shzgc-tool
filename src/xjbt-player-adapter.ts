/**
 * 播放器兼容层 —— 让老脚本能在新播放器上工作。
 *
 * ## 背景
 *
 * 用户的辅助脚本（`xjbt_continue_edu.user.js`）是按**旧版播放器**写的：
 *
 *     判断在播：document.querySelector('.bplayer-play-btn').querySelector('svg').id === 'stop'
 *     播放：    document.querySelector('.bplayer-play-btn').click()
 *
 * 现在站点换成了**白板云播放器 + ffmpeg 软解 + canvas 渲染**：
 *
 *     · `.bplayer-play-btn` 里的 svg.id 变成了 'play'（结构变了）
 *     · 真正的播放状态在 `window.baiJiaYunPlayer.paused`
 *     · 真正的控制是 `baiJiaYunPlayer.play() / .pause()`
 *
 * 结果：脚本的 `isPlaying()` 永远返回 false → 每 3 秒误报「检测到暂停，
 * 已点击播放」→ 面板上一直刷这句话，但视频其实一直播得好好的。
 *
 * ## 做法：不改用户的脚本，补一层适配
 *
 * 在脚本**之前**注入这段，把 `baiJiaYunPlayer` 的状态同步到一个
 * 「影子元素」上，让老选择器重新读到正确结果：
 *
 *   · 造一个 `.bplayer-play-btn` 的替身（如果页面上没有真的）
 *   · 内部放一个 `<svg id="stop">` 或 `<svg id="play">`，
 *     随 `baiJiaYunPlayer.paused` 的变化实时切换
 *   · 替身上的 `click()` 被重定向成 `baiJiaYunPlayer.play() / .pause()`
 *
 * 这样用户脚本**一个字都不用改**，行为就对了。
 *
 * ## 为什么用「影子元素」而不是直接改脚本
 *
 * 用户的脚本是从他那里拿来的原始文件，改了就和他手上的版本对不上，
 * 以后他更新脚本、我们也得跟着改。适配层单独放，边界清楚：
 * 站点再次换播放器时，只需要改这一个文件。
 */

/**
 * 注入的适配层源码。
 *
 * ⚠️ 用**数组 join** 而不是模板字符串 ——
 * 里面的 JS 含反引号和 `${}`，塞进模板串会被 TS 当成插值。
 */
export const PLAYER_ADAPTER_SCRIPT: string = [
  '(function () {',
  "  'use strict';",
  '',
  '  /* 只在播放器存在的页面干活 */',
  '  function hasPlayer() {',
  "    return typeof window.baiJiaYunPlayer === 'object' && window.baiJiaYunPlayer !== null;",
  '  }',
  '',
  '  /** 造一个「假播放按钮」，让老选择器能找到它。 */',
  '  function makeShadowButton() {',
  "    var btn = document.createElement('div');",
  "    btn.className = 'bplayer-play-btn dsh-player-adapter';",
  "    btn.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none';",
  '',
  "    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');",
  "    svg.id = 'play';",
  '    btn.appendChild(svg);',
  '',
  '    /* 老脚本调用 click() 来切播放态 —— 转给真正的播放器 */',
  "    btn.addEventListener('click', function (event) {",
  '      event.stopPropagation();',
  '      var player = window.baiJiaYunPlayer;',
  '      if (!player) return;',
  '      try {',
  '        if (player.paused) {',
  "          if (typeof player.play === 'function') player.play();",
  '        } else {',
  "          if (typeof player.pause === 'function') player.pause();",
  '        }',
  '      } catch (e) {',
  '        /* 播放器自己出错就算了，别把脚本带崩 */',
  '      }',
  '    }, true);',
  '',
  '    return btn;',
  '  }',
  '',
  '  var shadow = null;',
  '  var lastPaused = null;',
  '',
  '  /**',
  '   * 同步状态：把 baiJiaYunPlayer.paused 反映到影子按钮的 svg.id 上。',
  '   *',
  "   * 老脚本的判据是 svg.id === 'stop' 表示「正在播」——",
  '   * 这个命名反直觉，但它就是这么写的，我们照它的约定来。',
  '   */',
  '  function sync() {',
  '    if (!hasPlayer()) return;',
  '    var player = window.baiJiaYunPlayer;',
  '',
  '    if (shadow === null) {',
  '      shadow = makeShadowButton();',
  "      var host = document.querySelector('.bplayer-wrap') || document.body;",
  '      host.appendChild(shadow);',
  '    }',
  '',
  '    var paused = player.paused === true;',
  '    if (paused === lastPaused) return;',
  '    lastPaused = paused;',
  '',
  "    var svg = shadow.querySelector('svg');",
  '    if (svg !== null) {',
  "      svg.id = paused ? 'play' : 'stop';",
  '    }',
  '  }',
  '',
  '  /* 立刻试一次，然后每 800ms 同步（够快，也不至于太耗） */',
  '  var boot = setInterval(function () {',
  '    if (hasPlayer()) {',
  '      clearInterval(boot);',
  '      sync();',
  '    }',
  '  }, 500);',
  '',
  '  setInterval(sync, 800);',
  '})();',
].join('\n')

/** 供 Host 日志用。 */
export const PLAYER_ADAPTER_NAME = 'dsh-player-adapter'
