/**
 * 继续教育登录页辅助脚本 —— 注入到 https://jxjy.xjbthrss.cn/ 执行。
 *
 * ⚠️ 这是**要注入到别人页面里**的脚本，不是模块。
 *    由 xjbt-login-helper.ts 读进来、替换占位符、注入。
 *
 * ## 占位符
 *
 *   __DSH_DIGIT_TEMPLATES__   数字模板（JSON 对象）
 *   __DSH_SAVED_CREDENTIAL__  已保存的账号密码（JSON 或 null）
 *
 * ## 页面结构（实测）
 *
 *   <select id="roles">                       身份
 *   <input id="username">                     账号
 *   <input id="pwd" type="password">          密码
 *   <input id="yzm">                          验证码输入
 *   <img id="checkCode" src="...">            验证码图片
 *   <span class="dl" onclick="gotoLogin()">   登录按钮
 */
(function () {
  'use strict';

  /* ========== 配置（由插件注入） ========== */
  var TEMPLATES = __DSH_DIGIT_TEMPLATES__;
  var SAVED_CREDENTIAL = __DSH_SAVED_CREDENTIAL__;

  var TEMPLATE_W = 20;
  var TEMPLATE_H = 32;
  var NOISE_MAX = 50;        /* 像素数小于它的连通块当噪点 */
  var MAX_DISTANCE = 0.25;   /* 匹配距离超过它就算识别失败 */

  /* ========== 验证码识别 ========== */
  /* 逻辑和 src/vcode-recognize.ts 完全一致，那边有单测覆盖 */

  function splitDigits(gray, width, height) {
    var dark = new Array(width * height);
    var i;
    for (i = 0; i < gray.length; i += 1) dark[i] = gray[i] < 128;

    var visited = new Uint8Array(width * height);
    var blocks = [];

    for (var start = 0; start < dark.length; start += 1) {
      if (!dark[start] || visited[start] === 1) continue;

      var seen = {};
      var count = 0;
      var stack = [start];
      visited[start] = 1;
      var x0 = width, x1 = 0, y0 = height, y1 = 0;

      while (stack.length > 0) {
        var index = stack.pop();
        seen[index] = 1;
        count += 1;

        var x = index % width;
        var y = (index - x) / width;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;

        if (x > 0 && dark[index - 1] && visited[index - 1] === 0) {
          visited[index - 1] = 1; stack.push(index - 1);
        }
        if (x < width - 1 && dark[index + 1] && visited[index + 1] === 0) {
          visited[index + 1] = 1; stack.push(index + 1);
        }
        if (y > 0 && dark[index - width] && visited[index - width] === 0) {
          visited[index - width] = 1; stack.push(index - width);
        }
        if (y < height - 1 && dark[index + width] && visited[index + width] === 0) {
          visited[index + width] = 1; stack.push(index + width);
        }
      }

      if (count >= NOISE_MAX) {
        blocks.push({ seen: seen, x0: x0, x1: x1, y0: y0, y1: y1 });
      }
    }

    blocks.sort(function (a, b) { return a.x0 - b.x0; });
    return blocks;
  }

  function normalizeBlock(block, width) {
    var bw = block.x1 - block.x0 + 1;
    var bh = block.y1 - block.y0 + 1;
    var out = new Array(TEMPLATE_W * TEMPLATE_H);

    for (var gy = 0; gy < TEMPLATE_H; gy += 1) {
      for (var gx = 0; gx < TEMPLATE_W; gx += 1) {
        var sx = block.x0 + Math.floor(gx * bw / TEMPLATE_W);
        var sy = block.y0 + Math.floor(gy * bh / TEMPLATE_H);
        out[gy * TEMPLATE_W + gx] = block.seen[sy * width + sx] === 1 ? 1 : 0;
      }
    }
    return out;
  }

  function recognizeCaptcha(gray, width, height) {
    var blocks = splitDigits(gray, width, height);
    if (blocks.length !== 4) return { text: '', worst: 1 };

    var text = '';
    var worst = 0;

    for (var bi = 0; bi < blocks.length; bi += 1) {
      var grid = normalizeBlock(blocks[bi], width);
      var bestDigit = '';
      var bestDistance = 1;

      for (var digit in TEMPLATES) {
        if (!Object.prototype.hasOwnProperty.call(TEMPLATES, digit)) continue;
        var template = TEMPLATES[digit];
        if (template.length !== grid.length) continue;

        var diff = 0;
        for (var i = 0; i < grid.length; i += 1) {
          var bit = template.charAt(i) === '1' ? 1 : 0;
          if (bit !== grid[i]) diff += 1;
        }
        var distance = diff / grid.length;
        if (distance < bestDistance) {
          bestDistance = distance;
          bestDigit = digit;
        }
      }

      if (bestDigit === '' || bestDistance > MAX_DISTANCE) {
        return { text: '', worst: Math.max(worst, bestDistance) };
      }
      text += bestDigit;
      if (bestDistance > worst) worst = bestDistance;
    }

    return { text: text, worst: worst };
  }

  /* ========== 页面工具 ========== */

  /** 等元素出现（登录框是异步渲染的）。 */
  function waitFor(selector, timeoutMs) {
    return new Promise(function (resolve) {
      var deadline = Date.now() + timeoutMs;
      var timer = setInterval(function () {
        var el = document.querySelector(selector);
        if (el) { clearInterval(timer); resolve(el); return; }
        if (Date.now() > deadline) { clearInterval(timer); resolve(null); }
      }, 200);
    });
  }

  /** 填值并触发事件（这类页面用 jQuery 监听，需要触发 input/change）。 */
  function setInputValue(input, value) {
    if (!input) return;
    var setter = Object.getOwnPropertyDescriptor(
      window.HTMLInputElement.prototype, 'value');
    if (setter && setter.set) setter.set.call(input, value);
    else input.value = value;

    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));
  }

  /**
   * 读验证码图片的像素。
   *
   * ## 跨域问题
   *
   * 图片来自 jxjy-mgm.xjbthrss.cn，页面在 jxjy.xjbthrss.cn ——
   * 直接 drawImage + getImageData 会因 canvas 污染被拦。
   *
   * 做法：先 fetch 成 blob（带 credentials 保留会话 cookie），
   * 再 createImageBitmap 画到 canvas。fetch 失败就返回 null，
   * 让老师手动输入 —— 不静默失败。
   */
  function readCaptchaPixels(img) {
    return new Promise(function (resolve) {
      var src = img.src || '';
      if (src === '') { resolve(null); return; }

      fetch(src, { credentials: 'include' })
        .then(function (res) { return res.blob(); })
        .then(function (blob) { return createImageBitmap(blob); })
        .then(function (bitmap) {
          var canvas = document.createElement('canvas');
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(bitmap, 0, 0);
          var data = ctx.getImageData(0, 0, bitmap.width, bitmap.height).data;

          var gray = new Uint8Array(bitmap.width * bitmap.height);
          for (var i = 0; i < gray.length; i += 1) {
            var r = data[i * 4];
            var g = data[i * 4 + 1];
            var b = data[i * 4 + 2];
            gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          }
          resolve({ gray: gray, width: bitmap.width, height: bitmap.height });
        })
        .catch(function () { resolve(null); });
    });
  }

  /** 顶部小提示条。 */
  function showTip(text, tone) {
    var id = 'dsh-ce-tip';
    var old = document.getElementById(id);
    if (old) old.remove();

    var box = document.createElement('div');
    box.id = id;
    box.textContent = text;
    box.style.cssText = [
      'position:fixed', 'top:12px', 'left:50%', 'transform:translateX(-50%)',
      'z-index:2147483647', 'padding:10px 18px', 'border-radius:6px',
      'font:14px/1.5 system-ui,-apple-system,sans-serif',
      'box-shadow:0 4px 16px rgba(0,0,0,.15)',
      tone === 'error'
        ? 'background:#fdecec;color:#c00000;border:1px solid #f5b5b5'
        : 'background:#e8f7ec;color:#146c2e;border:1px solid #a8dfb8',
    ].join(';');
    document.body.appendChild(box);
    setTimeout(function () { box.remove(); }, 5000);
  }

  /* ========== 主流程 ========== */

  async function run() {
    var yzm = await waitFor('#yzm', 15000);
    if (!yzm) return;   /* 不在登录页，安静退出 */

    var username = document.getElementById('username');
    var pwd = document.getElementById('pwd');
    var img = document.getElementById('checkCode');
    if (!username || !pwd || !img) return;

    /* ① 自动填账号密码（有保存过才填，不覆盖老师手输的） */
    if (SAVED_CREDENTIAL && SAVED_CREDENTIAL.account) {
      if (username.value === '') setInputValue(username, SAVED_CREDENTIAL.account);
      if (pwd.value === '') setInputValue(pwd, SAVED_CREDENTIAL.password);
    }

    /* ② 等图片加载完再读像素 */
    if (!img.complete || img.naturalWidth === 0) {
      await new Promise(function (resolve) {
        var done = false;
        function finish() { if (!done) { done = true; resolve(); } }
        img.addEventListener('load', finish, { once: true });
        img.addEventListener('error', finish, { once: true });
        setTimeout(finish, 8000);
      });
    }

    /* ③ 识别并填入验证码 */
    var pixels = await readCaptchaPixels(img);
    if (!pixels) {
      showTip('验证码图片读取失败，请手动输入', 'error');
    } else {
      var result = recognizeCaptcha(pixels.gray, pixels.width, pixels.height);
      if (result.text === '') {
        showTip('验证码识别失败，请手动输入', 'error');
      } else {
        setInputValue(yzm, result.text);
        showTip('已自动填入验证码：' + result.text, 'ok');
      }
    }

    /* ④ 点「登录」时把账号密码交给 Host 保存 */
    var loginBtn = document.querySelector('.login-btn .dl')
      || document.querySelector('span.dl');
    if (!loginBtn) return;

    loginBtn.addEventListener('click', function () {
      var account = username.value || '';
      var password = pwd.value || '';
      if (account === '' || password === '') return;
      var handler = window.__dshSaveCredential__;
      if (typeof handler === 'function') {
        try { handler({ account: account, password: password }); } catch (e) { /* 忽略 */ }
      }
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', run, { once: true });
  } else {
    run();
  }
})();
