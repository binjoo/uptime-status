/*!
 * config.js — 所有可变参数都来自环境变量 / Worker vars
 *
 * 原则：
 *   - 密钥只在这里读取，绝不写入日志、JSON 或前端
 *   - 任何非法值都回退到安全默认值，页面不会因为一个错字而崩
 */

export const DEFAULTS = {
  siteTitle: 'Uptime Status',
  siteDescription: '服务可用性监控',
  siteTimezone: 'Asia/Shanghai',
  refreshSeconds: 300,
  kvName: 'UPTIME_STATUS',
  monitorDays: 90,
};

const HTTP_HREF = /^https?:\/\//i;

function str(value) {
  return typeof value === 'string' ? value.trim() : value == null ? '' : String(value).trim();
}

function truthy(value) {
  return /^(1|true|yes|on)$/i.test(str(value));
}

export function clampInt(value, min, max, fallback) {
  const n = Number.parseInt(str(value), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function isTimeZone(value) {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/* 站外链接只允许 http(s) 与站内绝对路径，挡掉 javascript:/data: 等协议 */
export function normalizeHref(value) {
  const href = str(value);
  if (!href) return null;
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  if (!HTTP_HREF.test(href)) return null;
  try {
    const url = new URL(href);
    return url.protocol === 'http:' || url.protocol === 'https:' ? href : null;
  } catch {
    return null;
  }
}

/* 监控名单：只接受半角逗号分隔的监控 ID，例如 1234123,123645343,234234 */
const MAX_FILTER_IDS = 200;

/**
 * 解析 ID 名单。非数字（含监控名称）、超范围、重复项一律丢弃；
 * 结果升序去重，保证 filterKey 稳定。非法项不会导致崩溃，只相当于没配。
 */
export function parseMonitorIds(value) {
  const text = str(value);
  if (!text) return [];
  const ids = new Set();
  for (const part of text.split(',')) {
    const token = part.trim();
    if (!/^\d+$/.test(token)) continue;
    const id = Number(token);
    if (!Number.isSafeInteger(id) || id <= 0) continue;
    ids.add(id);
    if (ids.size >= MAX_FILTER_IDS) break;
  }
  return [...ids].sort((a, b) => a - b);
}

/* 名单为空 = 不过滤；只有白名单 = 只看白名单；只有黑名单 = 全看但排除黑名单；
   两者都有 = 白名单 ∩ 非黑名单 */
export function monitorVisible(id, filters) {
  const whitelist = filters?.whitelist || [];
  const blacklist = filters?.blacklist || [];
  if (!whitelist.length && !blacklist.length) return true;
  const monitorId = Number(id);
  if (!Number.isSafeInteger(monitorId) || monitorId <= 0) return false;
  if (whitelist.length && !whitelist.includes(monitorId)) return false;
  return !blacklist.includes(monitorId);
}

/* 名单指纹：用于缓存失效。名单为空时返回空串，兼容旧快照 */
export function buildFilterKey(filters) {
  const whitelist = (filters?.whitelist || []).slice().sort((a, b) => a - b);
  const blacklist = (filters?.blacklist || []).slice().sort((a, b) => a - b);
  if (!whitelist.length && !blacklist.length) return '';
  return `w:${whitelist.join(',')}|b:${blacklist.join(',')}`;
}

/* SITE_LINKS 采用 JSON 数组：[{"label":"Blog","url":"https://example.com"}] */
export function parseLinks(value) {
  let parsed;
  try {
    parsed = JSON.parse(str(value) || '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const links = [];
  for (const item of parsed.slice(0, 6)) {
    if (!item || typeof item !== 'object') continue;
    const href = normalizeHref(item.url);
    if (!href) continue;
    let label = str(item.label);
    if (!label) {
      try { label = new URL(href, 'https://placeholder.local').hostname || href; } catch { label = href; }
    }
    links.push({ label: label.slice(0, 40), url: href });
  }
  return links;
}

export function readConfig(env = {}) {
  const refreshSeconds = clampInt(env.REFRESH_SECONDS, 60, 86400, DEFAULTS.refreshSeconds);
  const timezone = str(env.SITE_TIMEZONE);
  const monitorFilters = {
    whitelist: parseMonitorIds(env.MONITOR_WHITELIST),
    blacklist: parseMonitorIds(env.MONITOR_BLACKLIST),
  };
  return {
    /* 密钥：只保存在 Worker secret 中 */
    apiKey: str(env.UPTIMEROBOT_API_KEY),

    /* 站点信息 */
    siteTitle: str(env.SITE_TITLE) || DEFAULTS.siteTitle,
    siteDescription: str(env.SITE_DESCRIPTION) || DEFAULTS.siteDescription,
    siteTimezone: isTimeZone(timezone) ? timezone : DEFAULTS.siteTimezone,
    siteLinks: parseLinks(env.SITE_LINKS),

    /* 刷新与缓存 */
    refreshSeconds,
    /* stale 横幅的判定阈值：默认为刷新间隔的 2 倍，不单独配置 */
    staleSeconds: Math.max(refreshSeconds * 2, refreshSeconds + 60),
    /* KV 命名空间名称：仅用于部署与健康检查展示，快照键固定 */
    kvName: str(env.KV_NAME) || DEFAULTS.kvName,

    /* 监控黑白名单：只认监控 ID，空名单即不过滤 */
    monitorFilters,
    filterKey: buildFilterKey(monitorFilters),

    /* 本地/离线预览：返回内置演示数据，不访问 UptimeRobot */
    mock: truthy(env.MOCK),

    monitorDays: clampInt(env.MONITOR_DAYS, 7, 365, DEFAULTS.monitorDays),
    source: 'UptimeRobot',
  };
}