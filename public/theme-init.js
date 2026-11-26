/*!
 * theme-init.js — 在首屏渲染前确定明暗模式（避免闪烁）
 *
 * 必须在 <head> 中同步加载，并且位于页面样式之前。
 * 优先级：地址栏 ?t=light|dark  →  手动选择（localStorage 的 st-mode）  →  跟随系统。
 * 选择「自动」时不写入 localStorage，系统切换明暗会实时生效。
 */
(function (global) {
  'use strict';
  var KEY = 'st-mode';
  /* 内存里的手动选择：即使地址栏因安全限制无法更新，也能覆盖 ?t= */
  var picked = null;

  function stored() {
    try {
      var value = localStorage.getItem(KEY);
      return value === 'light' || value === 'dark' ? value : 'auto';
    } catch (error) {
      return 'auto';
    }
  }
  function fromUrl() {
    try {
      var value = new URLSearchParams(location.search).get('t');
      return value === 'light' || value === 'dark' ? value : null;
    } catch (error) {
      return null;
    }
  }
  function system() {
    return global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  function sync() {
    var current = api.current();
    var nodes = document.querySelectorAll('[data-mode]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].setAttribute('aria-pressed', String(nodes[i].getAttribute('data-mode') === current));
    }
  }
  function themeColor(theme) {
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f6f8fb' : '#070a12');
  }

  var api = {
    stored: stored,
    fromUrl: fromUrl,
    system: system,
    /* 当前生效的明暗 */
    resolve: function () {
      var mode = picked || fromUrl() || stored();
      return mode === 'auto' ? system() : mode;
    },
    /* 切换控件上高亮的选项（可能是「自动」） */
    current: function () {
      return picked || fromUrl() || stored();
    },
    apply: function () {
      var theme = this.resolve();
      document.documentElement.setAttribute('data-theme', theme);
      themeColor(theme);
      sync();
      return theme;
    },
    set: function (mode) {
      picked = mode;
      try {
        if (mode === 'auto') localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, mode);
      } catch (error) {
        /* 隐私模式下忽略 */
      }
      try {
        var query = new URLSearchParams(location.search);
        if (mode === 'auto') query.delete('t');
        else query.set('t', mode);
        var search = query.toString();
        history.replaceState(null, '', location.pathname + (search ? '?' + search : '') + location.hash);
      } catch (error) {
        /* 某些环境不允许改写地址栏，不影响切换 */
      }
      return this.apply();
    },
  };

  api.apply();

  if (global.matchMedia) {
    var media = global.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function () {
      if (api.current() === 'auto') api.apply();
    };
    if (media.addEventListener) media.addEventListener('change', onChange);
    else if (media.addListener) media.addListener(onChange);
  }

  global.ThemeInit = api;
})(window);