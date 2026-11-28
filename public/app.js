/*!
 * app.js — 深空 · Mission Control 前端
 *
 * 零依赖。只从 /api/status 读取已经整形的快照：
 *   site / generatedAt / refreshInterval / monitorDays / overall / monitors / incidents
 *
 * 所有时间按站点时区（site.timezone）展示；
 * 所有用户数据在写入 HTML 前转义。
 */
(function () {
  'use strict';

  var DAY = 86400;
  var STATUS = {
    UP: { label: '正常', cls: 'up', text: '运行正常' },
    DOWN: { label: '故障', cls: 'down', text: '发生故障' },
    LOOKS_DOWN: { label: '疑似故障', cls: 'down', text: '疑似故障' },
    PAUSED: { label: '已暂停', cls: 'paused', text: '已暂停监控' },
    STARTED: { label: '待检测', cls: 'paused', text: '等待首次检测' },
  };
  var TYPE = { HTTP: 'HTTP(s)', KEYWORD: 'Keyword', PING: 'Ping', PORT: 'Port', HEARTBEAT: 'Heartbeat' };

  var $ = function (selector) { return document.querySelector(selector); };
  var state = {
    data: null,
    filter: 'all',
    tagFilter: null,
    loading: false,
    timer: null,
    nextPollAt: 0,
    rollValues: {},
    logFilter: null,
    sheetOpen: false,
    lastFetch: 0,
    sparkSeen: {},
    sparkPoints: {},
    sparkLive: false,
  };
  var byId = {};

  /* ---------------- 基础工具 ---------------- */

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }
  function attr(value) {
    return String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  }
  function pad(n) { return String(n).padStart(2, '0'); }
  function pad2(n) { return String(Math.max(0, Number(n) || 0)).padStart(2, '0'); }
  function num(n) {
    if (!Number.isFinite(Number(n))) return '—';
    return Math.round(Number(n)).toLocaleString('en-US');
  }
  function pct(value) {
    if (!Number.isFinite(value)) return '—';
    return value >= 99.995 ? '100%' : value.toFixed(2) + '%';
  }
  function pct3(value) {
    if (!Number.isFinite(value)) return '—';
    return (value >= 99.9995 ? 100 : value).toFixed(value >= 99.9995 ? 0 : 3) + '%';
  }
  function tone(value) {
    if (!Number.isFinite(value)) return 'none';
    if (value >= 99.995) return 'ok';
    if (value >= 99) return 'minor';
    if (value >= 95) return 'warn';
    return 'bad';
  }
  function dur(sec) {
    if (!Number.isFinite(sec)) return '—';
    sec = Math.max(0, Math.round(sec));
    var d = Math.floor(sec / DAY), h = Math.floor((sec % DAY) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    var parts = [];
    if (d) parts.push(d + ' 天');
    if (h) parts.push(h + ' 小时');
    if (m) parts.push(m + ' 分');
    if (s || !parts.length) parts.push(s + ' 秒');
    return parts.slice(0, 3).join(' ');
  }
  function durEn(sec) {
    if (!Number.isFinite(sec)) return '—';
    sec = Math.max(0, Math.round(sec));
    var d = Math.floor(sec / DAY), h = Math.floor((sec % DAY) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (d) return d + 'd' + (h ? pad(h) + 'h' : '');
    if (h) return h + 'h' + pad(m) + 'm';
    if (m) return m + 'm' + pad(s) + 's';
    return s + 's';
  }
  function mtbfLabel(value) {
    var sec = Number(value);
    return Number.isFinite(sec) && sec > 0 ? durEn(sec) : 'N/A';
  }
  function countdown(sec) {
    sec = Math.max(0, Math.floor(sec));
    return pad(Math.floor(sec / 60)) + ':' + pad(sec % 60);
  }
  function nowSec() { return Math.floor(Date.now() / 1000); }
  function rel(ts) {
    var s = Math.max(0, nowSec() - (Number(ts) || 0));
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < DAY) return Math.floor(s / 3600) + ' 小时前';
    return Math.floor(s / DAY) + ' 天前';
  }

  /* ---------------- 滚动数字板 ---------------- */

  function rollingHtml(text, previousText) {
    var current = String(text);
    var previous = previousText != null && String(previousText).length === current.length ? String(previousText) : null;
    var digits = '0123456789';
    var html = '<span class="roll" aria-hidden="true">';
    for (var i = 0; i < current.length; i++) {
      var ch = current.charAt(i);
      if (ch >= '0' && ch <= '9') {
        var target = Number(ch);
        var start = previous && previous.charAt(i) >= '0' && previous.charAt(i) <= '9' ? Number(previous.charAt(i)) : target;
        html += '<span class="roll-d"><span class="roll-s" data-to="' + target + '" style="transform:translateY(-' + start + 'em)">';
        for (var d = 0; d < 10; d++) html += '<i>' + digits.charAt(d) + '</i>';
        html += '</span></span>';
      } else {
        html += '<span class="roll-c">' + esc(ch) + '</span>';
      }
    }
    return html + '</span>';
  }

  function rollValue(key, text) {
    var hasPrevious = Object.prototype.hasOwnProperty.call(state.rollValues, key);
    /* 首次出现（或从暂停恢复）时从 0 滚到真实值，让数字板有入场效果 */
    var previous = hasPrevious && state.rollValues[key] != null
      ? state.rollValues[key]
      : String(text).replace(/\d/g, '0');
    state.rollValues[key] = text;
    return rollingHtml(text, previous);
  }

  function activateRollers(root) {
    var scope = root || document.documentElement;
    var strips = scope.querySelectorAll('.roll-s[data-to]');
    if (!strips.length) return;
    /* 先让浏览器记录起始位置，再写入目标值，触发滚动过渡 */
    void scope.offsetWidth;
    for (var i = 0; i < strips.length; i++) {
      strips[i].style.transform = 'translateY(-' + strips[i].getAttribute('data-to') + 'em)';
    }
  }

  /* ---------------- 站点时区格式化 ---------------- */

  var tz = (function () {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (e) { return 'UTC'; }
  })();
  var FMT = null;

  function setupFormatters() {
    var opts = { timeZone: tz };
    FMT = {
      date: new Intl.DateTimeFormat('en-US', Object.assign({}, opts, { year: 'numeric', month: '2-digit', day: '2-digit' })),
      md: new Intl.DateTimeFormat('en-US', Object.assign({}, opts, { month: '2-digit', day: '2-digit' })),
      clock: new Intl.DateTimeFormat('en-US', Object.assign({}, opts, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })),
      clockSec: new Intl.DateTimeFormat('en-US', Object.assign({}, opts, { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' })),
    };
  }
  setupFormatters();

  function partsOf(formatter, ts) {
    var out = {};
    var parts = formatter.formatToParts(new Date(ts * 1000));
    for (var i = 0; i < parts.length; i++) if (parts[i].type !== 'literal') out[parts[i].type] = parts[i].value;
    return out;
  }
  function dateStr(ts) {
    if (!Number.isFinite(ts)) return '—';
    var p = partsOf(FMT.date, ts);
    return p.year + '-' + p.month + '-' + p.day;
  }
  function mdStr(ts) {
    if (!Number.isFinite(ts)) return '--';
    var p = partsOf(FMT.md, ts);
    return p.month + '-' + p.day;
  }
  function clockStr(ts) {
    if (!Number.isFinite(ts)) return '--:--';
    var p = partsOf(FMT.clock, ts);
    return p.hour + ':' + p.minute;
  }
  function clockSecStr(ts) {
    if (!Number.isFinite(ts)) return '--:--:--';
    var p = partsOf(FMT.clockSec, ts);
    return p.hour + ':' + p.minute + ':' + p.second;
  }
  function setTimezone(next) {
    if (!next || next === tz) return;
    tz = next;
    setupFormatters();
  }

  /* ---------------- 状态映射 ---------------- */

  function statusMeta(monitor) { return STATUS[monitor.status] || STATUS.STARTED; }
  function typeLabel(monitor) { return TYPE[monitor.type] || monitor.type || 'HTTP'; }
  function intervalLabel(seconds) {
    if (!seconds) return '—';
    return seconds % 60 === 0 ? seconds / 60 + ' 分钟' : seconds + ' 秒';
  }
  function monitorMeta(monitor) {
    var parts = [typeLabel(monitor).toUpperCase(), '每 ' + intervalLabel(monitor.interval)];
    if (monitor.group) parts.push(monitor.group);
    return parts.join(' · ');
  }
  function sinceText(monitor, data) {
    if (monitor.status === 'PAUSED') return 'PAUSED';
    var from = Number(monitor.statusSince) || data.generatedAt;
    return durEn(Math.max(0, data.generatedAt - from));
  }

  /* 至少两个有效点才画得出曲线；只有一个点（新监控）时显示占位提示 */
  function hasPlottableResponse(response) {
    if (!response || !response.points) return false;
    var numeric = 0;
    for (var i = 0; i < response.points.length; i++) {
      if (response.points[i][1] != null) {
        numeric += 1;
        if (numeric >= 2) return true;
      }
    }
    return false;
  }

  function responseEmptyText(monitor) {
    if (monitor.status === 'PAUSED') return 'NO RESPONSE DATA · 监控已暂停';
    if (!monitor.response) return 'NO RESPONSE DATA · 无响应数据';
    return 'NO RESPONSE DATA · 暂无足够数据';
  }
  function buildIndex() {
    byId = {};
    var list = state.data && state.data.monitors ? state.data.monitors : [];
    for (var i = 0; i < list.length; i++) byId[list[i].id] = list[i];
  }

  /* ---------------- 提示气泡 ---------------- */

  var tipEl = null, tipCur = null;
  /* 滚动会让指针下方的元素改变，浏览器随即补发 mouseover，
     导致提示在滚动后自己弹出来。要求指针真实移动过才允许 hover 提示。 */
  var tipArmed = true;

  function dayTip(mid, index) {
    var monitor = byId[mid];
    if (!monitor || !monitor.uptime || !monitor.uptime.days) return null;
    var day = monitor.uptime.days[index];
    if (!day) return null;
    var today = index === monitor.uptime.days.length - 1;
    if (day.state === 'paused') return '<b>' + esc(dateStr(day.ts)) + '</b><br>已暂停监控';
    if (!Number.isFinite(day.uptime)) return '<b>' + esc(dateStr(day.ts)) + '</b><br>无数据';
    return '<b>' + esc(dateStr(day.ts)) + (today ? '（今天）' : '') + '</b><br>可用率 ' + esc(pct(day.uptime)) +
      (day.downtime ? '<br>故障 ' + esc(dur(day.downtime)) : '');
  }
  function tipContent(target) {
    if (target.hasAttribute('data-tip')) return target.getAttribute('data-tip');
    var mid = target.getAttribute('data-mid');
    var day = target.getAttribute('data-day');
    if (mid != null && day != null) return dayTip(Number(mid), Number(day));
    return null;
  }
  function tipShow(target) {
    var html = tipContent(target);
    if (!html) return;
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.className = 'st-tip';
      tipEl.setAttribute('role', 'tooltip');
      document.body.appendChild(tipEl);
    }
    tipEl.innerHTML = html;
    tipEl.classList.add('on');
    tipCur = target;
    var rect = target.getBoundingClientRect();
    var tipRect = tipEl.getBoundingClientRect();
    var left = Math.max(8, Math.min(rect.left + rect.width / 2 - tipRect.width / 2, window.innerWidth - tipRect.width - 8));
    var top = rect.top - tipRect.height - 8;
    if (top < 8) top = rect.bottom + 8;
    tipEl.style.left = left + 'px';
    tipEl.style.top = top + 'px';
  }
  function tipHide() {
    if (tipEl) tipEl.classList.remove('on');
    tipCur = null;
  }
  /* 只有真正支持悬停的设备才用 hover 提示。触屏点按会合成 mouseover，
     滚动时日条也会重新触发，导致提示反复弹出并遮挡卡片内容。 */
  var canHover = !!(window.matchMedia && window.matchMedia('(hover:hover) and (pointer:fine)').matches);

  document.addEventListener('mouseover', function (event) {
    if (!canHover || !tipArmed) return;
    var target = event.target.closest ? event.target.closest('[data-tip],[data-mid]') : null;
    if (target && target !== tipCur) tipShow(target);
    else if (!target && tipCur) tipHide();
  });
  /* 真实移动指针才重新允许 hover 提示；滚动补发的 mouseover 不带 mousemove */
  document.addEventListener('mousemove', function () { tipArmed = true; }, { passive: true });
  document.addEventListener('touchstart', function (event) {
    /* 触屏只对显式 data-tip 生效；日条（data-mid）仅 12px 高，
       点按会与卡片的"筛选日志"动作冲突并遮挡内容 */
    var target = event.target.closest ? event.target.closest('[data-tip]') : null;
    if (target && target !== tipCur) tipShow(target);
    else tipHide();
  }, { passive: true });
  /* 滚动期间先收起，并暂停 hover，直到指针再次移动 */
  document.addEventListener('scroll', function () {
    tipArmed = false;
    tipHide();
  }, true);

  /* ---------------- SVG 图表 ---------------- */

  function segments(points) {
    var out = [], current = [];
    for (var i = 0; i < points.length; i++) {
      if (points[i][1] == null) {
        if (current.length) out.push(current);
        current = [];
      } else current.push(points[i]);
    }
    if (current.length) out.push(current);
    return out;
  }

  function linePath(points, x, y, opts) {
    var d = '';
    var groups = segments(points);
    for (var g = 0; g < groups.length; g++) {
      var group = groups[g];
      if (group.length === 1) {
        d += 'M' + x(group[0][0]).toFixed(1) + ' ' + y(group[0][1]).toFixed(1);
        continue;
      }
      var line = 'M' + x(group[0][0]).toFixed(1) + ' ' + y(group[0][1]).toFixed(1);
      if (opts.smooth) {
        for (var i = 0; i < group.length - 1; i++) {
          var p0 = group[i - 1] || group[i], p1 = group[i], p2 = group[i + 1], p3 = group[i + 2] || p2;
          var c1y = Math.min(opts.yMaxPx, Math.max(opts.yMinPx, y(p1[1]) + (y(p2[1]) - y(p0[1])) / 6));
          var c2y = Math.min(opts.yMaxPx, Math.max(opts.yMinPx, y(p2[1]) - (y(p3[1]) - y(p1[1])) / 6));
          line += 'C' + (x(p1[0]) + (x(p2[0]) - x(p0[0])) / 6).toFixed(1) + ' ' + c1y.toFixed(1) + ' ' +
            (x(p2[0]) - (x(p3[0]) - x(p1[0])) / 6).toFixed(1) + ' ' + c2y.toFixed(1) + ' ' + x(p2[0]).toFixed(1) + ' ' + y(p2[1]).toFixed(1);
        }
      } else {
        for (var k = 1; k < group.length; k++) line += 'L' + x(group[k][0]).toFixed(1) + ' ' + y(group[k][1]).toFixed(1);
      }
      d += line;
      if (opts.close) {
        d += 'L' + x(group[group.length - 1][0]).toFixed(1) + ' ' + opts.basePx.toFixed(1) +
          'L' + x(group[0][0]).toFixed(1) + ' ' + opts.basePx.toFixed(1) + 'Z';
      }
    }
    return d;
  }

  function spark(points, area, animate) {
    if (!points || !points.length) return '';
    var W = 120, H = 32;
    var values = [];
    for (var i = 0; i < points.length; i++) if (points[i][1] != null) values.push(points[i][1]);
    if (!values.length) return '';
    var initial = animate === true;
    var max = Math.max.apply(null, values), min = Math.min.apply(null, values), span = max - min || 1;
    var t0 = points[0][0], t1 = points[points.length - 1][0] || t0 + 1;
    var x = function (t) { return ((t - t0) / (t1 - t0)) * W; };
    var y = function (v) { return 3 + (1 - (v - min) / span) * (H - 6); };
    var opts = { smooth: true, yMinPx: 3, yMaxPx: H - 3 };
    var svg = '<svg class="st-spark' + (initial ? ' st-spark-initial' : '') + '" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" aria-hidden="true">';
    if (area) svg += '<path class="s-area" vector-effect="non-scaling-stroke" d="' + linePath(points, x, y, Object.assign({ close: true, basePx: H }, opts)) + '"/>';
    svg += (initial ? '<g class="s-draw">' : '<g>') + '<path class="s-line" vector-effect="non-scaling-stroke" d="' + linePath(points, x, y, opts) + '"/></g></svg>';
    return svg;
  }

  /* 后续刷新：旧曲线向左淡出，新曲线从右侧滑入，不再重播初始扫出动画 */
  function animateSparkInsert(id, oldSvg) {
    if (!oldSvg || prefersReducedMotion()) return;
    var sparkEl = document.querySelector('#tiles .tile[data-filter-id="' + id + '"] .spark');
    if (!sparkEl) return;
    var next = null;
    for (var child = sparkEl.firstChild; child; child = child.nextSibling) {
      if (child.nodeType === 1 && child.tagName && child.tagName.toLowerCase() === 'svg') {
        next = child;
        break;
      }
    }
    if (!next) return;
    oldSvg.classList.remove('st-spark-initial');
    oldSvg.classList.remove('spark-live');
    oldSvg.style.animation = 'none';
    var nodes = oldSvg.querySelectorAll('*');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].style.animation = 'none';
      nodes[i].style.clipPath = 'none';
      nodes[i].style.opacity = '1';
    }
    var ghost = document.createElement('span');
    ghost.className = 'spark-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.appendChild(oldSvg);
    sparkEl.insertBefore(ghost, next);
    next.classList.add('spark-live');
    setTimeout(function () {
      if (ghost.parentNode) ghost.parentNode.removeChild(ghost);
    }, 760);
  }

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* 日条：窗口超过 120 天时去掉 1px 间隙，否则长窗口的日条会撑破卡片 */
  function dayBars(monitor) {
    var days = (monitor.uptime && monitor.uptime.days) || [];
    var dense = days.length > 120 ? ' is-dense' : '';
    return '<div class="bars' + dense + '" aria-hidden="true">' + days.map(function (day, index) {
      return '<i class="b ' + day.state + '" data-mid="' + monitor.id + '" data-day="' + index + '"></i>';
    }).join('') + '</div>';
  }

  /* ---------------- 渲染：顶栏 / KPI / 状态筛选 ---------------- */

  function renderRibbon() {
    var data = state.data;
    $('#ribbon').innerHTML = data.monitors.map(function (monitor) {
      var meta = statusMeta(monitor);
      var tip = '<b>' + esc(monitor.name) + '</b><br>' + meta.text +
        (monitor.status === 'PAUSED' ? '' : ' · 可用率 ' + pct(monitor.uptime ? monitor.uptime.percent : null));
      return '<button type="button" class="' + meta.cls + (state.logFilter === monitor.id ? ' is-sel' : '') +
        '" data-filter-id="' + monitor.id + '" aria-pressed="' + (state.logFilter === monitor.id) +
        '" data-tip="' + attr(tip) + '" aria-label="' + attr(monitor.name + ' · ' + meta.text + ' · 点击筛选事件日志') + '"></button>';
    }).join('');
  }

  function renderKpis() {
    var data = state.data, o = data.overall;
    var text;
    var stateClass = '';
    var overallMtbf = mtbfLabel(o.mtbfSeconds);
    var windowLabel = (Number(data.monitorDays) || 90) + 'D UPTIME ';
    if (o.total === 0) {
      text = ['NO MONITORS · 尚未添加监控', 'ADD A MONITOR IN UPTIMEROBOT TO BEGIN'];
      stateClass = 'is-paused';
    } else if (o.status === 'outage') {
      text = ['DEGRADED · 部分服务出现故障', windowLabel + pct3(o.uptimePercent) + ' · MTBF ' + overallMtbf];
      stateClass = 'is-outage';
    } else if (o.status === 'paused') {
      text = ['STANDBY · 所有服务已暂停', 'NO ACTIVE MONITORS'];
      stateClass = 'is-paused';
    } else {
      text = ['ALL SYSTEMS NOMINAL · 所有服务运行正常', windowLabel + pct3(o.uptimePercent) + ' · MTBF ' + overallMtbf];
    }

    function kpiCard(key, label, zh, value, cls) {
      var text = pad2(value);
      var on = state.filter === key;
      return '<button type="button" class="kpi' + (on ? ' is-on' : '') + '" data-f="' + key + '" aria-pressed="' + on + '">' +
        '<small>' + label + '<span class="zh"> · ' + zh + '</span></small>' +
        '<b class="' + cls + '" aria-label="' + attr(text) + '">' + rollValue('kpi:' + key, text) + '</b></button>';
    }

    $('#kpis').innerHTML =
      kpiCard('all', 'SERVICES', '服务总数', o.total, '') +
      kpiCard('up', 'UP', '正常', o.up, 'ok') +
      kpiCard('down', 'DOWN', '故障', o.down, o.down ? 'bad' : 'dim') +
      kpiCard('paused', 'PAUSED', '已暂停', o.paused, 'dim') +
      '<div class="state ' + stateClass + '"><span class="led"></span><div><b>' + esc(text[0]) + '</b><span>' + esc(text[1]) + '</span></div></div>';

    activateRollers($('#kpis'));

    var live = $('#live');
    live.classList.toggle('is-outage', o.status === 'outage');
  }

  /* 状态筛选直接做在 KPI 大数字块上（data-f），不再有单独的 tabs 行 */

  /* ---------------- 渲染：服务矩阵 ---------------- */

  function matchFilter(monitor) {
    /* 标签筛选优先：选中的标签不在服务标签里就整体排除 */
    if (state.tagFilter && (!Array.isArray(monitor.tags) || monitor.tags.indexOf(state.tagFilter) === -1)) return false;
    if (state.filter === 'all') return true;
    if (state.filter === 'down') return monitor.status === 'DOWN' || monitor.status === 'LOOKS_DOWN';
    if (state.filter === 'up') return monitor.status === 'UP';
    return monitor.status === 'PAUSED';
  }

  /* 服务上的全部标签（按首次出现顺序去重） */
  function tagNames() {
    var seen = [];
    var monitors = state.data && Array.isArray(state.data.monitors) ? state.data.monitors : [];
    monitors.forEach(function (monitor) {
      var tags = Array.isArray(monitor.tags) ? monitor.tags : [];
      tags.forEach(function (tag) {
        if (tag && seen.indexOf(tag) === -1) seen.push(tag);
      });
    });
    return seen;
  }

  /* 标签筛选：点一下只看带该标签的服务，再点一下取消 */
  function renderTagFilter() {
    var host = $('#tag-filter');
    if (!host) return;
    var monitors = state.data && Array.isArray(state.data.monitors) ? state.data.monitors : [];
    var names = tagNames();
    if (state.tagFilter && names.indexOf(state.tagFilter) === -1) state.tagFilter = null;
    host.innerHTML = names.map(function (tag) {
      var count = monitors.filter(function (monitor) {
        return Array.isArray(monitor.tags) && monitor.tags.indexOf(tag) !== -1;
      }).length;
      var on = state.tagFilter === tag;
      return '<button type="button" class="' + (on ? 'on' : '') + '" data-tag="' + attr(tag) +
        '" aria-pressed="' + on + '">' + esc(tag) + ' ' + count + '</button>';
    }).join('');
  }

  function incidentCount(monitor) {
    var data = state.data;
    if (data && Array.isArray(data.incidents)) {
      var count = 0;
      for (var i = 0; i < data.incidents.length; i++) {
        if (data.incidents[i].monitorId === monitor.id) count += 1;
      }
      return count;
    }
    return Number(monitor.uptime && monitor.uptime.incidents) || 0;
  }

  function tileHtml(monitor) {
    var data = state.data;
    var meta = statusMeta(monitor);
    var paused = monitor.status === 'PAUSED';
    var uptime = monitor.uptime || {};
    /* INC 与右侧故障记录条数一致，只统计 type=1 的 Down 记录 */
    var incidents = incidentCount(monitor);
    var sslWarn = monitor.ssl && monitor.ssl.daysLeft <= 14;
    var mtbfText = mtbfLabel(uptime.mtbfSeconds);
    var uptimeClass = paused ? 'dim' : (Number.isFinite(uptime.percent) ? tone(uptime.percent) : 'dim');
    var since = sinceText(monitor, data);
    var downNow = monitor.status === 'DOWN' || monitor.status === 'LOOKS_DOWN';
    var sinceLabel = paused ? 'UP' : downNow ? 'SINCE' : 'UP';
    var plottable = hasPlottableResponse(monitor.response);
    var initialSpark = plottable && !state.sparkSeen[monitor.id];
    if (plottable) state.sparkSeen[monitor.id] = true;
    var percentText = pct(uptime.percent);
    var percentHtml;
    if (paused) {
      percentHtml = 'PAUSED';
      state.rollValues['monitor:' + monitor.id] = null;
    } else if (Number.isFinite(uptime.percent)) {
      percentHtml = rollValue('monitor:' + monitor.id, percentText);
    } else {
      percentHtml = '—';
      state.rollValues['monitor:' + monitor.id] = null;
    }

    var isFiltered = state.logFilter === monitor.id;
    var tags = Array.isArray(monitor.tags) ? monitor.tags : [];
    var tagHtml = tags.length
      ? '<span class="mtags">' + tags.slice(0, 3).map(function (tag) {
          return '<span class="mtag" title="' + attr(tag) + '">' + esc(tag) + '</span>';
        }).join('') + '</span>'
      : '';

    return '<button type="button" class="tile s-' + meta.cls + (isFiltered ? ' is-sel' : '') +
      '" data-filter-id="' + monitor.id + '" aria-pressed="' + isFiltered +
      '" title="' + attr((isFiltered ? '取消筛选 ' : '筛选 ') + monitor.name + ' 的事件日志') + '">' +
      '<div class="th"><span class="led ' + meta.cls + '"></span>' +
        '<span class="tname"><span class="tn">' + esc(monitor.name) + '</span>' + tagHtml + '</span>' +
        '<b class="tp ' + uptimeClass + '" aria-label="' + attr(paused ? 'PAUSED' : percentText) + '">' + percentHtml + '</b></div>' +
      '<div class="tm"><span class="tm-meta">' + esc(monitorMeta(monitor)) + (sslWarn ? ' · <em>SSL ' + monitor.ssl.daysLeft + 'D</em>' : '') + '</span>' +
        '<span class="tm-mtbf" title="近 ' + (Number(data.monitorDays) || 90) + ' 天平均无故障时间">MTBF <b>' + mtbfText + '</b></span></div>' +
      dayBars(monitor) +
      (plottable
        ? '<div class="ts"><span class="spark">' + spark(monitor.response.points, true, initialSpark) + '</span>' +
          '<span class="ta">AVG <b>' + num(monitor.response.avg) + '</b>ms</span></div>'
        : '<div class="ts none">' + responseEmptyText(monitor) + '</div>') +
      '<div class="tf"><span class="tf-up">' + sinceLabel + ' <b>' + (paused ? '—' : since) + '</b></span>' +
        '<span class="tf-down">DOWN <b>' + (paused ? '—' : durEn(uptime.downtimeSeconds)) + '</b></span>' +
        '<span class="tf-inc">INC <b class="' + (incidents ? 'has' : '') + '">' + incidents + '</b></span></div>' +
      '</button>';
  }

  function renderTiles(resetScroll, options) {
    var data = state.data;
    var list = data.monitors.filter(matchFilter);
    var container = $('#tiles');
    var empty = $('#tiles-empty');
    var scroll = resetScroll ? 0 : container.scrollTop;
    var live = !!(options && options.live);
    var oldSparks = {};
    var liveIds = {};

    if (live) {
      var oldTiles = container.querySelectorAll('.tile[data-filter-id]');
      for (var i = 0; i < oldTiles.length; i++) {
        var oldId = Number(oldTiles[i].getAttribute('data-filter-id'));
        var monitor = byId[oldId];
        var points = monitor && monitor.response && monitor.response.points;
        var previous = state.sparkPoints[oldId];
        var oldSvg = oldTiles[i].querySelector('.spark > svg');
        if (oldSvg && points && points.length && previous &&
            (previous.n !== points.length || previous.last !== points[points.length - 1][0])) {
          oldSparks[oldId] = oldSvg.cloneNode(true);
          liveIds[oldId] = true;
        }
      }
    }

    container.hidden = list.length === 0;
    empty.hidden = list.length !== 0;
    if (!list.length) {
      empty.textContent = data.monitors.length
        ? 'NO SERVICES MATCH THIS FILTER · 当前筛选下没有服务'
        : 'NO MONITORS · 尚未添加监控';
      container.innerHTML = '';
      container.scrollTop = 0;
      state.sparkPoints = {};
      return;
    }
    container.innerHTML = list.map(tileHtml).join('');
    activateRollers(container);

    if (live) {
      Object.keys(liveIds).forEach(function (key) { animateSparkInsert(Number(key), oldSparks[key]); });
    }

    for (var j = 0; j < list.length; j++) {
      var id = list[j].id;
      var series = list[j].response && list[j].response.points;
      if (hasPlottableResponse(list[j].response) && series && series.length) {
        state.sparkPoints[id] = { n: series.length, last: series[series.length - 1][0] };
      } else {
        delete state.sparkPoints[id];
      }
    }

    container.scrollTop = scroll;
  }

  /* 只更新卡片的选中态，不重建卡片，避免迷你图动画反复重播 */
  function updateTileSelection() {
    var tiles = document.querySelectorAll('#tiles .tile[data-filter-id]');
    for (var i = 0; i < tiles.length; i++) {
      var id = Number(tiles[i].getAttribute('data-filter-id'));
      var active = state.logFilter === id;
      var monitor = byId[id];
      tiles[i].classList.toggle('is-sel', active);
      tiles[i].setAttribute('aria-pressed', String(active));
      tiles[i].title = (active ? '取消筛选 ' : '筛选 ') + (monitor ? monitor.name : '') + ' 的事件日志';
    }
  }

  function updateRibbonSelection() {
    var buttons = document.querySelectorAll('#ribbon [data-filter-id]');
    for (var i = 0; i < buttons.length; i++) {
      var id = Number(buttons[i].getAttribute('data-filter-id'));
      var active = state.logFilter === id;
      buttons[i].classList.toggle('is-sel', active);
      buttons[i].setAttribute('aria-pressed', String(active));
    }
  }

  /* 移动端把事件日志做成底部上滑抽屉：
     页面上不再保留日志区，首屏空间全部让给服务卡片。
     点卡片 = 打开抽屉并只看该服务；右下角悬浮按钮 = 打开全部事件。 */
  function isSheetMode() {
    return !!(window.matchMedia && window.matchMedia('(max-width:900px)').matches);
  }

  function setSheetOpen(open) {
    var panel = $('#log-panel');
    var backdrop = $('#sheet-backdrop');
    var fab = $('#log-fab');
    if (!panel) return;
    state.sheetOpen = !!open;
    panel.classList.toggle('is-open', state.sheetOpen);
    if (backdrop) backdrop.hidden = !state.sheetOpen || !isSheetMode();
    if (fab) fab.setAttribute('aria-expanded', String(state.sheetOpen));
    document.body.classList.toggle('sheet-open', state.sheetOpen && isSheetMode());
    if (!state.sheetOpen) tipHide();
    updateFabAway();
  }

  /* 已经滚到页脚附近时淡出悬浮入口，页脚就不需要为它留白 */
  function updateFabAway() {
    if (!isSheetMode()) { document.body.classList.remove('fab-away'); return; }
    var max = document.documentElement.scrollHeight - window.innerHeight;
    document.body.classList.toggle('fab-away', window.scrollY >= max - 90);
  }

  (function bindFabAway() {
    if (!window.requestAnimationFrame) return;
    var queued = false;
    window.addEventListener('scroll', function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; updateFabAway(); });
    }, { passive: true });
    window.addEventListener('resize', function () {
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () { queued = false; updateFabAway(); });
    }, { passive: true });
  })();

  /* 事件范围下拉：首项"全部事件"，其余是各服务名。
     保留原生 select，手机端唤起系统弹窗选择，桌面端是普通下拉。
     服务列表变化时才重建选项，避免每次刷新都重置选择状态。 */
  function renderLogScope() {
    var sel = $('#log-scope');
    if (!sel) return;
    var monitors = state.data && Array.isArray(state.data.monitors) ? state.data.monitors : [];
    var incidents = state.data && Array.isArray(state.data.incidents) ? state.data.incidents : [];
    var wanted = monitors.map(function (monitor) { return String(monitor.id); }).join(',');
    if (sel.getAttribute('data-sig') !== wanted) {
      var html = '<option value="all">全部事件</option>';
      html += monitors.map(function (monitor) {
        var count = incidents.filter(function (incident) { return incident.monitorId === monitor.id; }).length;
        return '<option value="' + monitor.id + '">' + esc(monitor.name) + '（' + count + '）</option>';
      }).join('');
      sel.innerHTML = html;
      sel.setAttribute('data-sig', wanted);
    }
    sel.value = state.logFilter ? String(state.logFilter) : 'all';
  }

  function updateFabCount() {
    var fabN = $('#fab-n');
    var fab = $('#log-fab');
    if (!fabN) return;
    var all = state.data && Array.isArray(state.data.incidents) ? state.data.incidents : [];
    fabN.textContent = String(all.length);
    if (fab) fab.hidden = !isSheetMode();
  }

  /* ---------------- 渲染：事件日志 ---------------- */

  function renderLog(resetScroll) {
    var data = state.data;
    var all = Array.isArray(data.incidents) ? data.incidents : [];
    var incidents = state.logFilter
      ? all.filter(function (incident) { return incident.monitorId === state.logFilter; })
      : all;
    var list = $('#log');
    var scroll = resetScroll ? 0 : list.scrollTop;
    var monitorDays = Number(data.monitorDays) || 90;

    renderLogScope();
    updateFabCount();

    list.classList.toggle('is-empty', incidents.length === 0);

    if (!incidents.length) {
      list.innerHTML = state.logFilter
        ? '<li class="log-empty">NO INCIDENTS FOR THIS SERVICE<br>该服务近 ' + monitorDays + ' 天没有记录到故障</li>'
        : '<li class="log-empty">NO INCIDENTS IN THE LAST ' + monitorDays + ' DAYS<br>近 ' + monitorDays + ' 天没有记录到故障</li>';
    } else {
      list.innerHTML = incidents.map(function (incident) {
        var ongoing = incident.status === 'Ongoing';
        var tag = ongoing ? 'ONGOING' : 'RESOLVED';
        var rowClass = ongoing ? 'Ongoing' : 'Resolved';
        var hideName = state.logFilter === incident.monitorId;
        var duration = Number(incident.duration);
        var durText = Number.isFinite(duration) ? durEn(duration) : '—';
        var type = incident.cause || 'Unknown';
        var reason = String(incident.reason || '服务异常').trim().replace(/[.。!！?？]+$/, '');
        return '<li class="row ' + rowClass + '">' +
          '<div class="r1"><span class="mk"></span><time>' + mdStr(incident.startedAt) + ' ' + clockStr(incident.startedAt) + '</time>' +
          '<span class="dur-wrap"><strong class="dur"' +
          (ongoing ? ' data-live-dur data-start="' + incident.startedAt + '"' : '') + '>' + durText + '</strong></span>' +
          '<span class="tag">' + tag + '</span></div>' +
          '<div class="r2' + (hideName ? ' is-filtered' : '') + '">' +
          (hideName ? '' : '<b>' + esc(incident.monitorName) + '</b>') +
          '<span class="kind" aria-label="故障类型 ' + attr(type) + '">' + esc(type) + '</span>' +
          '<span class="desc">' + esc(reason) + '</span>' +
          '</div></li>';
      }).join('');
    }
    list.scrollTop = scroll;
  }

  /* ---------------- 渲染：页脚 / 状态条 ---------------- */

  function renderFooter() {
    var data = state.data;
    var links = (data.site && data.site.links) || [];
    $('#links').innerHTML = links.map(function (link) {
      return '<a href="' + esc(link.url) + '" target="_blank" rel="noopener noreferrer">' + esc(String(link.label).toUpperCase()) + ' ↗</a>';
    }).join(' · ');
  }

  function showBanner(text, toneName) {
    var banner = $('#banner');
    $('#banner-text').textContent = text;
    banner.setAttribute('data-tone', toneName || 'warn');
    banner.hidden = false;
  }
  function hideBanner() { $('#banner').hidden = true; }

  function syncBanner() {
    var data = state.data;
    if (!data) return;
    if (data.error) {
      showBanner('数据源异常：' + data.error + ' · 上次同步 ' + clockSecStr(data.generatedAt) + '，正在重试', 'warn');
    } else if (data.stale) {
      showBanner('TELEMETRY STALE · 数据更新于 ' + rel(data.generatedAt) + '，正在尝试刷新', 'warn');
    } else {
      hideBanner();
    }
  }

  /* ---------------- 主渲染 ---------------- */

  function renderAll() {
    var data = state.data;
    if (!data) return;
    if (state.logFilter && !byId[state.logFilter]) state.logFilter = null;
    document.title = data.site && data.site.title ? data.site.title + ' · STATUS' : 'Uptime Status';
    var brand = $('#brand-name');
    var title = (data.site && data.site.title) || 'UPTIME STATUS';
    brand.textContent = title;
    brand.title = title;
    $('#boot-name').textContent = title.toUpperCase();

    renderRibbon();
    renderKpis();
    renderTagFilter();
    renderTiles(false, { live: state.sparkLive });
    state.sparkLive = false;
    renderLog();
    renderFooter();
    syncBanner();
    /* 手机端抽屉默认收起，只留悬浮入口 */
    var fab = $('#log-fab');
    if (fab) fab.hidden = !isSheetMode();
    setSheetOpen(isSheetMode() ? state.sheetOpen : false);
    tick();
  }

  /* ---------------- 数据加载与轮询 ---------------- */

  function hideBoot() {
    var boot = $('#boot');
    if (boot) boot.classList.add('out');
  }
  function showFatal(message) {
    $('#fatal-msg').textContent = message || '数据源暂时不可用，请稍后重试。';
    $('#fatal').hidden = false;
  }
  function hideFatal() { $('#fatal').hidden = true; }

  function scheduleNext() {
    clearTimeout(state.timer);
    state.nextPollAt = 0;
    var data = state.data;
    var interval = Math.max(30, Number(data && data.refreshInterval) || 300);
    var generated = Number(data && data.generatedAt) || nowSec();
    var wait = Math.min(interval, Math.max(30, generated + interval - nowSec() + 5));
    state.nextPollAt = nowSec() + wait;
    state.timer = setTimeout(function () { fetchStatus(); }, wait * 1000);
  }

  function fetchStatus() {
    if (state.loading) return;
    state.loading = true;
    var controller = new AbortController();
    var timeout = setTimeout(function () { controller.abort(); }, 15000);

    fetch('/api/status', {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(function (response) {
        if (!response.ok) {
          return response.json().catch(function () { return null; }).then(function (body) {
            throw new Error((body && body.error) || ('HTTP ' + response.status));
          });
        }
        return response.json();
      })
      .then(function (data) {
        if (!data || !Array.isArray(data.monitors)) throw new Error('返回数据格式不正确');
        var previous = state.data;
        var fresh = !previous || previous.generatedAt !== data.generatedAt;
        var changed = !previous || previous.generatedAt !== data.generatedAt ||
          previous.overall.status !== data.overall.status;
        state.data = data;
        state.lastFetch = Date.now();
        setTimezone(data.site && data.site.timezone);
        buildIndex();
        hideFatal();
        hideBoot();
        if (changed) {
          /* 只有拿到新快照时才播放曲线插入动画；切换筛选/标签不重播 */
          state.sparkLive = !!previous && fresh;
          renderAll();
        } else { syncBanner(); tick(); }
      })
      .catch(function (error) {
        hideBoot();
        if (state.data) {
          showBanner('连接中断，显示 ' + rel(state.data.generatedAt) + ' 的数据 · 正在重试', 'error');
        } else {
          var message = error && error.name === 'AbortError'
            ? '请求状态接口超时，请检查网络或 Worker 配置。'
            : '无法获取监控数据：' + (error && error.message ? error.message : '未知错误');
          showFatal(message);
        }
      })
      .finally(function () {
        clearTimeout(timeout);
        state.loading = false;
        scheduleNext();
      });
  }

  /* ---------------- 时钟与倒计时 ---------------- */

  function tick() {
    var now = nowSec();

    var data = state.data;
    if (!data) return;

    var updated = document.querySelectorAll('[data-live="updated"]');
    for (var j = 0; j < updated.length; j++) updated[j].textContent = clockSecStr(data.generatedAt);

    var interval = Math.max(30, Number(data.refreshInterval) || 300);
    var left = document.querySelectorAll('[data-live="left"]');
    var nextPollAt = Number(state.nextPollAt) || (data.generatedAt + interval);
    var remaining = Math.max(0, nextPollAt - now);
    for (var k = 0; k < left.length; k++) {
      left[k].textContent = countdown(remaining);
      left[k].classList.toggle('stale', remaining <= 0);
    }

    /* 倒计时归零即发起请求：即使 setTimeout 被浏览器节流，tick 也会兜底触发 */
    if (remaining <= 0 && !state.loading) fetchStatus();

    var ongoing = document.querySelectorAll('[data-live-dur]');
    for (var n = 0; n < ongoing.length; n++) {
      ongoing[n].textContent = durEn(now - Number(ongoing[n].getAttribute('data-start')));
    }
  }

  /* ---------------- 事件绑定 ---------------- */

  document.addEventListener('click', function (event) {
    var tab = event.target.closest ? event.target.closest('[data-f]') : null;
    if (tab) {
      tipHide();
      state.filter = tab.getAttribute('data-f');
      state.logFilter = null;
      renderKpis();
      updateRibbonSelection();
      renderTiles(true);
      renderLog(true);
      return;
    }

    /* 点标签筛选：再次点击同一标签即取消 */
    var tagBtn = event.target.closest ? event.target.closest('[data-tag]') : null;
    if (tagBtn) {
      tipHide();
      var tag = tagBtn.getAttribute('data-tag');
      state.tagFilter = state.tagFilter === tag ? null : tag;
      renderTagFilter();
      renderTiles(true);
      return;
    }

    /* 点服务卡：手机端打开抽屉并只看该服务；桌面端沿用原地筛选 */
    var filterTarget = event.target.closest ? event.target.closest('[data-filter-id]') : null;
    if (filterTarget) {
      tipHide();
      var id = Number(filterTarget.getAttribute('data-filter-id'));
      if (isSheetMode()) {
        state.logFilter = id;
        updateTileSelection();
        updateRibbonSelection();
        renderLog(true);
        setSheetOpen(true);
      } else {
        state.logFilter = state.logFilter === id ? null : id;
        updateTileSelection();
        updateRibbonSelection();
        renderLog(true);
      }
      return;
    }

    /* 事件范围下拉：点按交给系统弹窗处理，不做额外响应 */
    if (event.target.closest ? event.target.closest('#log-scope') : null) return;

    /* 右下角悬浮入口：打开全部事件 */
    if (event.target.closest('#log-fab')) {
      state.logFilter = null;
      updateTileSelection();
      updateRibbonSelection();
      renderLog(true);
      setSheetOpen(true);
      return;
    }

    /* 点遮罩关闭抽屉 */
    if (event.target.closest('#sheet-backdrop')) {
      setSheetOpen(false);
      return;
    }

    /* 其它位置点按也收起残留气泡 */
    if (!(event.target.closest && event.target.closest('[data-tip]'))) tipHide();

    if (event.target.closest('#fatal-retry')) {
      hideFatal();
      fetchStatus();
    }
  });

  /* 事件范围下拉：选中服务即按该服务过滤，"全部事件"回到全量 */
  document.addEventListener('change', function (event) {
    var sel = event.target;
    if (!sel || sel.id !== 'log-scope') return;
    var value = sel.value;
    state.logFilter = !value || value === 'all' ? null : Number(value);
    updateTileSelection();
    updateRibbonSelection();
    renderLog(true);
  });

  /* 抽屉拖拽把手：下滑关闭 */
  (function bindSheetDrag() {
    var grip = $('#log-grip');
    var panel = $('#log-panel');
    if (!grip || !panel) return;
    var startY = 0, dragging = false;
    grip.addEventListener('pointerdown', function (event) {
      dragging = true;
      startY = event.clientY;
      grip.setPointerCapture && grip.setPointerCapture(event.pointerId);
    });
    grip.addEventListener('pointermove', function (event) {
      if (!dragging) return;
      var dy = event.clientY - startY;
      if (dy > 0) panel.style.transform = 'translateY(' + Math.min(dy, 200) + 'px)';
    });
    grip.addEventListener('pointerup', function (event) {
      if (!dragging) return;
      dragging = false;
      panel.style.transform = '';
      if (event.clientY - startY > 60) setSheetOpen(false);
    });
    grip.addEventListener('pointercancel', function () {
      dragging = false;
      panel.style.transform = '';
    });
  })();

  /* 视口跨过断点时同步抽屉状态，避免桌面残留遮罩 */
  if (window.matchMedia) {
    var sheetMedia = window.matchMedia('(max-width:900px)');
    var onSheetMedia = function () {
      var fab = $('#log-fab');
      if (fab) fab.hidden = !sheetMedia.matches;
      if (!sheetMedia.matches) setSheetOpen(false);
      else setSheetOpen(state.sheetOpen);
    };
    if (sheetMedia.addEventListener) sheetMedia.addEventListener('change', onSheetMedia);
    else if (sheetMedia.addListener) sheetMedia.addListener(onSheetMedia);
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    var age = state.data ? nowSec() - state.data.generatedAt : Infinity;
    if (age > 60) fetchStatus();
    else scheduleNext();
  });

  window.addEventListener('online', function () {
    if (state.data) fetchStatus();
  });

  /* ---------------- 明暗切换 ---------------- */

  var MODE_LABEL = { auto: '跟随系统', light: '浅色主题', dark: '深色主题' };
  var MODE_ICON = {
    auto: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="5.4" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M8 2.6a5.4 5.4 0 0 1 0 10.8z" fill="currentColor"/></svg>',
    light: '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="3" fill="currentColor"/><path d="M8 1.2v2M8 12.8v2M1.2 8h2M12.8 8h2M3.2 3.2l1.4 1.4M11.4 11.4l1.4 1.4M3.2 12.8l1.4-1.4M11.4 4.6l1.4-1.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    dark: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M13.6 9.9A6 6 0 0 1 6.1 2.4a6 6 0 1 0 7.5 7.5z" fill="currentColor"/></svg>',
  };

  function syncMode() {
    var current = window.ThemeInit ? window.ThemeInit.current() : 'auto';
    var nodes = document.querySelectorAll('#mode [data-mode]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].setAttribute('aria-pressed', String(nodes[i].getAttribute('data-mode') === current));
    }
  }

  var switchingMode = false;

  function applyMode(mode) {
    if (window.ThemeInit) window.ThemeInit.set(mode);
    syncMode();
  }

  /* 从点击位置向外做圆形扩散；不支持 View Transitions 时直接切换 */
  function switchMode(mode, event, button) {
    if (window.ThemeInit && window.ThemeInit.current() === mode) {
      syncMode();
      return;
    }
    var rect = button.getBoundingClientRect();
    var x = Number(event && event.clientX);
    var y = Number(event && event.clientY);
    if (!Number.isFinite(x) || !Number.isFinite(y) || (x === 0 && y === 0)) {
      x = rect.left + rect.width / 2;
      y = rect.top + rect.height / 2;
    }
    if (!document.startViewTransition || prefersReducedMotion() || switchingMode) {
      applyMode(mode);
      return;
    }

    switchingMode = true;
    var transition;
    try {
      transition = document.startViewTransition(function () { applyMode(mode); });
    } catch (error) {
      switchingMode = false;
      applyMode(mode);
      return;
    }
    transition.finished.finally(function () { switchingMode = false; });
    transition.ready.then(function () {
      var w = window.innerWidth || document.documentElement.clientWidth;
      var h = window.innerHeight || document.documentElement.clientHeight;
      var radius = Math.max(
        Math.hypot(x, y),
        Math.hypot(w - x, y),
        Math.hypot(x, h - y),
        Math.hypot(w - x, h - y)
      ) + 2;
      document.documentElement.animate(
        {
          clipPath: [
            'circle(0px at ' + x + 'px ' + y + 'px)',
            'circle(' + radius + 'px at ' + x + 'px ' + y + 'px)',
          ],
        },
        {
          duration: 520,
          easing: 'cubic-bezier(.22,.8,.3,1)',
          pseudoElement: '::view-transition-new(root)',
        }
      );
    }).catch(function () {});
  }

  function mountMode() {
    var host = $('#mode');
    if (!host) return;
    host.innerHTML = ['auto', 'light', 'dark'].map(function (mode) {
      return '<button type="button" data-mode="' + mode + '" title="' + MODE_LABEL[mode] +
        '" aria-label="' + MODE_LABEL[mode] + '" aria-pressed="false">' + MODE_ICON[mode] + '</button>';
    }).join('');
    host.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-mode]') : null;
      if (!button) return;
      switchMode(button.getAttribute('data-mode'), event, button);
    });
    syncMode();
    if (window.matchMedia) {
      var media = window.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () { syncMode(); };
      if (media.addEventListener) media.addEventListener('change', onChange);
      else if (media.addListener) media.addListener(onChange);
    }
  }

  /* ---------------- 启动 ---------------- */

  setInterval(tick, 1000);
  mountMode();
  tick();
  fetchStatus();
})();