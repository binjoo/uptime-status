/*!
 * demo.js — MOCK=1 时使用的内置演示数据
 *
 * 不访问 UptimeRobot，也不需要真实 API Key；
 * 用于本地预览、界面回归以及未配置密钥时的演示部署。
 * 数据结构与真实快照完全一致（额外包含 group/tags/regions，
 * 前端会对这些可选字段做条件渲染）。
 */

import { DAY, MONITOR_DAYS, startOfDay, tone } from './uptimerobot.js';
import { monitorVisible } from './config.js';

const SPECS = [
  {
    id: 797123001, name: 'Blog', url: 'https://blog.example.com', type: 'HTTP', interval: 300,
    group: '网站', tags: ['Reverse Proxy'], since: 29.4, ssl: 41,
    resp: { base: 330, amp: 190, spikes: [[0.05, 520], [0.07, 760], [0.1, 610], [0.47, 540], [0.56, 800], [0.585, 590], [0.74, 620], [0.845, 430], [0.955, 640]] },
    incidents: [
      { d: 59, h: 3, m: 12, dur: 1440, type: 'Downtime', cause: 'T/O', reason: '连接超时：服务器在 30 秒内未响应', http: null },
      { d: 59, h: 21, m: 40, dur: 300, type: 'Downtime', cause: '502', reason: 'HTTP 502 Bad Gateway', http: 502 },
      { d: 30, h: 14, m: 5, dur: 237, type: 'Downtime', cause: '503', reason: 'HTTP 503 Service Unavailable', http: 503 },
    ],
  },
  { id: 797123002, name: 'Digital Garden', url: 'https://garden.example.com', type: 'HTTP', interval: 300, group: '网站', tags: [], paused: 21, ssl: 23, resp: null, incidents: [] },
  {
    id: 797123003, name: 'Memos', url: 'https://memos.example.com', type: 'HTTP', interval: 300,
    group: '网站', tags: ['Service'], since: 212, ssl: 64,
    resp: { base: 210, amp: 130, spikes: [[0.3, 380], [0.62, 300]] }, incidents: [],
  },
  {
    id: 797123004, name: 'Music API', url: 'https://music.example.com', type: 'HTTP', interval: 300,
    group: '服务', tags: ['Service'], since: 134, ssl: 9,
    down: { minutesAgo: 14, cause: 'T/O', reason: '连接超时：多个区域探测均无响应', http: null },
    resp: { base: 380, amp: 170, spikes: [[0.2, 700], [0.66, 420]] }, incidents: [],
  },
  { id: 797123005, name: 'Oracle Cloud JP-1', url: '192.0.2.10', type: 'PING', interval: 300, group: '基础设施', tags: [], paused: 14, resp: null, incidents: [] },
  {
    id: 797123006, name: 'Oracle Cloud JP-2', url: '192.0.2.11', type: 'PING', interval: 300,
    group: '基础设施', tags: [], paused: 14, resp: null,
    incidents: [{ d: 48, h: 2, m: 51, dur: 20, type: 'Downtime', cause: 'T/O', reason: 'Ping 超时：10 个探测包全部丢包', http: null }],
  },
  {
    id: 797123007, name: 'Umami', url: 'https://umami.example.com', type: 'HTTP', interval: 300,
    group: '服务', tags: ['Service'], since: 87, ssl: 36,
    resp: { base: 290, amp: 150, spikes: [[0.15, 300], [0.88, 380]] }, incidents: [],
  },
  { id: 797123008, name: 'Uptime Status', url: 'https://status.example.com', type: 'HTTP', interval: 300, group: '服务', tags: ['Reverse Proxy'], paused: 9, ssl: 23, resp: null, incidents: [] },
  {
    id: 797123009, name: '消息推送', url: 'https://push.example.com', type: 'HTTP', interval: 300,
    group: '服务', tags: ['API'], since: 41, ssl: 78,
    resp: { base: 260, amp: 140, spikes: [[0.4, 350], [0.81, 290]] }, incidents: [],
  },
];

function rng(seed) {
  let s = seed >>> 0;
  return function random() {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function series(spec, seed, now, extra) {
  const cfg = spec.resp;
  if (!cfg) return null;
  const random = rng(seed);
  const count = 96;
  const step = 900;
  const points = [];
  let drift = 0;
  for (let i = 0; i < count; i++) {
    const at = now - (count - 1 - i) * step;
    const hour = (((at % DAY) + DAY) % DAY) / 3600;
    const daily = Math.sin(((hour - 4) / 24) * Math.PI * 2) * cfg.amp * 0.45;
    drift = drift * 0.86 + (random() - 0.5) * cfg.amp * 0.6;
    let value = cfg.base + daily + drift + (random() - 0.25) * cfg.amp * 0.9;
    for (const spike of cfg.spikes) if (Math.abs(i / (count - 1) - spike[0]) < 0.013) value += spike[1];
    if (extra && extra.spike && Math.abs(i / (count - 1) - extra.spike[0]) < 0.016) value += extra.spike[1];
    points.push([at, Math.max(60, Math.round(value))]);
  }
  if (extra && extra.dropTail) for (let k = 1; k <= extra.dropTail; k++) points[count - k][1] = null;
  return points;
}

function sumStats(points) {
  const values = points.map((p) => p[1]).filter((v) => v != null);
  if (!values.length) return null;
  return {
    avg: Math.round(values.reduce((a, b) => a + b, 0) / values.length),
    min: Math.min(...values),
    max: Math.max(...values),
  };
}

export function buildDemoSnapshot(options = {}) {
  const now = options.now || Math.floor(Date.now() / 1000);
  const timeZone = options.timeZone || 'Asia/Shanghai';
  const site = options.site || {};
  const refreshSeconds = options.refreshSeconds || 300;
  const monitorDays = options.monitorDays || MONITOR_DAYS;

  const todayStart = startOfDay(now, timeZone);
  const starts = [];
  for (let i = monitorDays - 1; i >= 0; i--) starts.push(todayStart - i * DAY);

  /* 站点时区里的「N 天前的 h:m」——演示数据不处理 DST，中国时区无影响 */
  const localTime = (daysAgo, h, m) => todayStart - daysAgo * DAY + h * 3600 + m * 60;

  const incidents = [];
  /* 与真实路径一致：先按黑白名单筛掉不可见监控，再统计 overall */
  const specs = SPECS.filter((spec) => monitorVisible(spec.id, options.monitorFilters));
  const monitors = specs.map(function build(spec, index) {
    const pausedAt = spec.paused ? localTime(spec.paused, 9, 20) : null;
    const createdAt = starts[0] - (200 + index * 17) * DAY;

    let status = spec.paused ? 'PAUSED' : spec.down ? 'DOWN' : 'UP';
    let statusSince = pausedAt || (spec.down ? now - spec.down.minutesAgo * 60 : now - spec.since * DAY);

    let own = spec.incidents.map(function mapIncident(item) {
      const startedAt = localTime(item.d, item.h, item.m);
      return {
        monitorId: spec.id,
        type: item.type,
        cause: item.cause,
        reason: item.reason,
        http: item.http,
        startedAt,
        resolvedAt: startedAt + item.dur,
        duration: item.dur,
        status: 'Resolved',
      };
    });
    if (spec.down) {
      const startedAt = now - spec.down.minutesAgo * 60;
      own.push({
        monitorId: spec.id,
        type: 'Downtime',
        cause: spec.down.cause,
        reason: spec.down.reason,
        http: spec.down.http,
        startedAt,
        resolvedAt: null,
        duration: 0,
        status: 'Ongoing',
      });
    }
    /* 与真实后端一致：窗口开始之前的事件不计入本次快照 */
    own = own.filter((incident) => incident.startedAt >= starts[0]);
    own.sort((a, b) => b.startedAt - a.startedAt);
    own.forEach((incident, n) => {
      incident.id = `${spec.id}-${own.length - n}`;
    });
    incidents.push(...own);

    let downtime = 0;
    const days = starts.map(function buildDay(start, i) {
      const end = i === monitorDays - 1 ? now : starts[i + 1];
      const elapsed = Math.max(1, Math.min(end, now) - start);
      let down = 0;
      own.forEach((incident) => {
        const from = Math.max(incident.startedAt, start);
        const to = Math.min(incident.resolvedAt || now, end);
        if (to > from) down += to - from;
      });
      downtime += down;
      let state;
      let uptime = null;
      if (pausedAt && start >= pausedAt && !down) state = 'paused';
      else {
        uptime = 100 * (1 - Math.min(down, elapsed) / elapsed);
        state = tone(uptime);
      }
      return { ts: start, uptime, state, downtime: down };
    });

    const count = own.length;
    const points = series(spec, spec.id % 10007, now, spec.down);
    const stats = points ? sumStats(points) : null;
    const https = /^https:\/\//.test(spec.url);

    return {
      id: spec.id,
      name: spec.name,
      type: spec.type,
      interval: spec.interval,
      status,
      group: spec.group,
      tags: spec.tags.slice(),
      statusSince,
      createdAt,
      pausedAt,
      uptime: {
        /* 与真实后端一致：暂停中的监控没有可统计的活跃窗口 */
        percent: pausedAt ? null : 100 * (1 - downtime / (monitorDays * DAY)),
        incidents: count,
        downtimeSeconds: downtime,
        mtbfSeconds: count ? (monitorDays * DAY - downtime) / count : null,
        days,
      },
      response: points
        ? {
            avg: stats.avg,
            min: stats.min,
            max: stats.max,
            points,
            regions: {
              as: Math.round(stats.avg * 0.72),
              na: Math.round(stats.avg * 2.05),
              eu: Math.round(stats.avg * 2.6),
              oc: Math.round(stats.avg * 1.35),
            },
          }
        : null,
      ssl: spec.ssl && https ? { issuer: "Let's Encrypt", expiresAt: now + spec.ssl * DAY, daysLeft: spec.ssl } : null,
    };
  });

  incidents.sort((a, b) => b.startedAt - a.startedAt);
  incidents.forEach((incident, n) => {
    const monitor = monitors.find((m) => m.id === incident.monitorId);
    incident.monitorName = monitor.name;
    incident.idx = incidents.length - n;
    if (incident.status === 'Ongoing') incident.duration = now - incident.startedAt;
  });

  const up = monitors.filter((m) => m.status === 'UP').length;
  const down = monitors.filter((m) => m.status === 'DOWN' || m.status === 'LOOKS_DOWN').length;
  const paused = monitors.filter((m) => m.status === 'PAUSED').length;
  const activeMonitors = monitors.filter((m) => m.status !== 'PAUSED');
  const downtimeTotal = activeMonitors.reduce((sum, m) => sum + m.uptime.downtimeSeconds, 0);
  const activeWindow = activeMonitors.length * monitorDays * DAY;

  return {
    site: {
      title: site.title || 'Digu Uptime Status',
      description: site.description || '服务可用性监控',
      timezone: timeZone,
      links: Array.isArray(site.links) ? site.links : [],
      source: '演示数据',
    },
    generatedAt: now,
    refreshInterval: refreshSeconds,
    monitorDays,
    overall: {
      status: down > 0 ? 'outage' : up === 0 ? 'paused' : 'operational',
      total: monitors.length,
      up,
      down,
      paused,
      uptimePercent: activeWindow > 0 ? 100 * (1 - downtimeTotal / activeWindow) : null,
      incidents: incidents.length,
      openIncidents: incidents.filter((i) => i.status === 'Ongoing').length,
      affectedMonitors: monitors.filter((m) => m.uptime.incidents > 0).length,
      downtimeSeconds: downtimeTotal,
      mtbfSeconds: incidents.length && activeWindow > 0 ? (activeWindow - downtimeTotal) / incidents.length : null,
    },
    demo: true,
    monitors,
    incidents,
  };
}