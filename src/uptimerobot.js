/*!
 * uptimerobot.js — UptimeRobot v2 API 客户端 + 状态快照整形
 *
 * 一次 getMonitors 请求拿齐：
 *   - 监控列表与当前状态
 *   - 按天区间可用率（custom_uptime_ranges，用 - 拼接，默认 90 天）
 *   - 近 24 小时响应时间（response_times）
 *   - 统计窗口内的状态事件（logs）
 *   - SSL 到期时间（ssl=1，免费账户通常为空）
 *
 * 输出契约与前端 app.js 一一对应，完全不暴露 API Key。
 */

export const DAY = 86400;
export const MONITOR_DAYS = 90;
export const UPTIMEROBOT_ENDPOINT = 'https://api.uptimerobot.com/v2/getMonitors';
const PAGE_LIMIT = 50;
const MAX_PAGES = 4;

const STATUS_MAP = { 0: 'PAUSED', 1: 'STARTED', 2: 'UP', 8: 'LOOKS_DOWN', 9: 'DOWN' };
const TYPE_MAP = { 1: 'HTTP', 2: 'KEYWORD', 3: 'PING', 4: 'PORT', 5: 'HEARTBEAT' };

export class UptimeRobotError extends Error {
  constructor(message, { httpStatus = null, code = null } = {}) {
    super(message);
    this.name = 'UptimeRobotError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

/* ---------- 时区 ---------- */

/** 某个 UTC 毫秒时间点在该时区的偏移（毫秒） */
export function timeZoneOffsetMs(ms, timeZone) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(ms));
  const fields = {};
  for (const part of parts) if (part.type !== 'literal') fields[part.type] = part.value;
  return (
    Date.UTC(
      Number(fields.year),
      Number(fields.month) - 1,
      Number(fields.day),
      Number(fields.hour) % 24,
      Number(fields.minute),
      Number(fields.second)
    ) - ms
  );
}

/** 该时间点所在「站点时区」的当天零点（秒） */
export function startOfDay(ts, timeZone) {
  const ms = ts * 1000;
  let guess = ms;
  for (let i = 0; i < 4; i++) {
    const offset = timeZoneOffsetMs(guess, timeZone);
    /* local = utc + offset；对齐到本地零点后再换回 UTC */
    const next = Math.floor((ms + offset) / 86400000) * 86400000 - offset;
    if (next === guess) break;
    guess = next;
  }
  return Math.floor(guess / 1000);
}

/** 最近 N 天，每天零点的秒时间戳，最后一个是今天 */
export function dayStarts(now, timeZone, days = MONITOR_DAYS) {
  const today = startOfDay(now, timeZone);
  const out = [];
  for (let i = days - 1; i >= 0; i--) out.push(today - i * DAY);
  return out;
}

/** 每天一个区间（start_end）的字符串参数 */
export function buildRanges(starts, now) {
  return starts
    .map((start, index) => {
      const isLast = index === starts.length - 1;
      const end = isLast ? Math.max(start + 1, now) : Math.min(start + DAY, now);
      return `${start}_${end}`;
    })
    .join('-');
}

/** 秒或毫秒时间戳统一成秒 */
function toSeconds(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n > 1e12 ? Math.floor(n / 1000) : Math.floor(n);
}

/* ---------- 拉取 ---------- */

export async function fetchRawMonitors(apiKey, options = {}) {
  const {
    now = Math.floor(Date.now() / 1000),
    timeZone = 'UTC',
    monitorDays = MONITOR_DAYS,
    fetchImpl = fetch,
    logsLimit = 100,
    responsePoints = 288,
  } = options;

  if (!apiKey) throw new UptimeRobotError('未配置 UPTIMEROBOT_API_KEY');

  const starts = dayStarts(now, timeZone, monitorDays);
  const ranges = buildRanges(starts, now);
  const monitors = [];
  let offset = 0;

  for (let page = 0; page < MAX_PAGES; page++) {
    const form = new URLSearchParams();
    form.set('api_key', apiKey);
    form.set('format', 'json');
    form.set('logs', '1');
    form.set('logs_limit', String(logsLimit));
    form.set('logs_start_date', String(starts[0]));
    form.set('ssl', '1');
    form.set('response_times', '1');
    form.set('response_times_start_date', String(now - DAY));
    form.set('response_times_limit', String(responsePoints));
    form.set('custom_uptime_ranges', ranges);
    form.set('all_time_uptime_ratio', '1');
    form.set('offset', String(offset));
    form.set('limit', String(PAGE_LIMIT));

    let response;
    try {
      response = await fetchImpl(UPTIMEROBOT_ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
        },
        body: form,
      });
    } catch {
      throw new UptimeRobotError('无法连接 UptimeRobot API');
    }

    if (!response.ok) {
      throw new UptimeRobotError(`UptimeRobot 返回 HTTP ${response.status}`, { httpStatus: response.status });
    }

    let json;
    try {
      json = await response.json();
    } catch {
      throw new UptimeRobotError('UptimeRobot 返回了无法解析的响应');
    }

    if (json.stat !== 'ok') {
      const detail = json?.error?.message ? String(json.error.message) : 'UptimeRobot 拒绝了请求';
      throw new UptimeRobotError(detail, { code: json?.error?.type ?? null });
    }

    const list = Array.isArray(json.monitors) ? json.monitors : [];
    monitors.push(...list);
    offset += list.length;
    const total = Number(json?.pagination?.total);
    if (!list.length || !Number.isFinite(total) || offset >= total) break;
  }

  return { monitors, starts, now };
}

/* ---------- 整形 ---------- */

export function tone(percent) {
  if (!Number.isFinite(percent)) return 'none';
  if (percent >= 99.995) return 'ok';
  if (percent >= 99) return 'minor';
  if (percent >= 95) return 'warn';
  return 'bad';
}

export function incidentReason(code, detail) {
  const c = String(code || '');
  const d = String(detail || '').trim();
  if (c === '333333') return { cause: 'T/O', reason: d || 'Connection Timeout', http: null };
  if (c === '444444') return { cause: 'RES', reason: d || 'No Response', http: null };
  if (c === '100001') return { cause: 'DNS', reason: d || 'DNS Resolving problem', http: null };
  if (/^[45]\d\d$/.test(c)) return { cause: c, reason: d || `HTTP ${c}`, http: Number(c) };
  if (d) return { cause: 'ERR', reason: d, http: /^\d{3}$/.test(c) ? Number(c) : null };
  return { cause: 'ERR', reason: 'Service unavailable', http: null };
}

function normalizeLogs(value, now) {
  if (!Array.isArray(value)) return [];
  const out = [];
  const seen = new Set();
  for (const item of value) {
    const type = Number(item?.type);
    const at = toSeconds(item?.datetime);
    if (!Number.isFinite(type) || !Number.isFinite(at) || at > now + 300) continue;
    if (type !== 1 && type !== 2 && type !== 98 && type !== 99) continue;
    const key = `${type}:${at}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      type,
      datetime: at,
      duration: Math.max(0, Number(item?.duration) || 0),
      reason: item?.reason && typeof item.reason === 'object' ? item.reason : null,
    });
  }
  out.sort((a, b) => a.datetime - b.datetime);
  return out;
}

function buildPauseIntervals(logs, now) {
  const intervals = [];
  for (let i = 0; i < logs.length; i++) {
    if (logs[i].type !== 99) continue;
    const start = logs[i].datetime;
    let end = now;
    for (let j = i + 1; j < logs.length; j++) {
      if (logs[j].type === 98 || logs[j].type === 2) {
        end = Math.min(logs[j].datetime, now);
        break;
      }
    }
    if (end > start) intervals.push([start, end]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const interval of intervals) {
    const last = merged[merged.length - 1];
    if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
    else merged.push([interval[0], interval[1]]);
  }
  return merged;
}

function parseRanges(value, count) {
  const raw = String(value || '').split('-').map(Number);
  const valid = raw.filter((n) => Number.isFinite(n));
  const out = new Array(count).fill(null);
  if (!valid.length) return out;
  if (valid.length === 1) return out.fill(valid[0]);
  if (valid.length === count) return valid.map((n) => (Number.isFinite(n) ? n : null));
  for (let i = 0; i < count; i++) out[i] = valid[valid.length - count + i] ?? null;
  return out;
}

function classifyDay({ percent, start, end, created, now, status, pauseIntervals }) {
  const activeEnd = Math.min(end, now);
  if (created && activeEnd <= created) return { state: 'none', uptime: null };

  if (!Number.isFinite(percent)) {
    if (status === 'PAUSED') return { state: 'paused', uptime: null };
    return { state: 'none', uptime: null };
  }

  const mid = start + Math.max(1, activeEnd - start) / 2;
  if (pauseIntervals.some(([from, to]) => mid >= from && mid < to)) return { state: 'paused', uptime: null };
  if (status === 'PAUSED' && percent <= 0) return { state: 'paused', uptime: null };
  if (percent <= 0) return { state: 'bad', uptime: 0 };
  return { state: tone(percent), uptime: percent };
}

function buildResponse(raw, now) {
  const points = new Map();
  for (const point of Array.isArray(raw.response_times) ? raw.response_times : []) {
    const at = toSeconds(point?.datetime);
    const value = Number(point?.value);
    if (!Number.isFinite(at) || !Number.isFinite(value) || value <= 0) continue;
    if (at < now - DAY || at > now + 300) continue;
    points.set(at, value);
  }
  if (!points.size) return null;
  const list = [...points.entries()].sort((a, b) => a[0] - b[0]);
  const values = list.map((p) => p[1]);
  const calcAvg = values.reduce((sum, v) => sum + v, 0) / values.length;
  const apiAvg = Number(raw.average_response_time);
  const avg = Number.isFinite(apiAvg) && apiAvg > 0 ? apiAvg : calcAvg;
  return {
    avg: Math.round(avg),
    min: Math.round(Math.min(...values)),
    max: Math.round(Math.max(...values)),
    points: list,
  };
}

function buildSsl(rawSsl, now) {
  if (!rawSsl || typeof rawSsl !== 'object') return null;
  let expires = Number(rawSsl.expires);
  if (!Number.isFinite(expires) || expires <= 0) return null;
  if (expires > 1e12) expires = Math.floor(expires / 1000);
  if (expires <= now) return null;
  const issuer = String(rawSsl.brand || rawSsl.product || '').trim() || 'Unknown';
  return {
    issuer,
    expiresAt: Math.floor(expires),
    daysLeft: Math.max(0, Math.ceil((expires - now) / DAY)),
  };
}

function buildMonitor(raw, { now, starts, windowStart }) {
  const id = Number(raw?.id);
  if (!Number.isFinite(id)) return null;

  const name = String(raw.friendly_name || raw.name || `Monitor ${id}`).trim() || `Monitor ${id}`;
  const status = STATUS_MAP[raw.status] || 'STARTED';
  const type = TYPE_MAP[raw.type] || 'HTTP';
  const created = toSeconds(raw.create_datetime);
  const interval = Math.max(0, Number(raw.interval) || 0);

  const logs = normalizeLogs(raw.logs, now);
  const pauseIntervals = buildPauseIntervals(logs, now);
  const downEvents = logs
    .map((log, index) => ({ log, index }))
    .filter(({ log }) => log.type === 1 && log.datetime >= windowStart && log.datetime <= now);
  const lastDown = downEvents.length ? downEvents[downEvents.length - 1] : null;
  const percents = parseRanges(raw.custom_uptime_ranges, starts.length);

  let activeSeconds = 0;
  let downtimeSeconds = 0;

  const days = starts.map((start, index) => {
    const end = index === starts.length - 1 ? now : start + DAY;
    const activeEnd = Math.min(end, now);
    const day = classifyDay({
      percent: percents[index],
      start,
      end,
      created,
      now,
      status,
      pauseIntervals,
    });
    const spanStart = created ? Math.max(start, created) : start;
    const span = Math.max(0, activeEnd - spanStart);
    const counted = day.state !== 'none' && day.state !== 'paused' && Number.isFinite(day.uptime);
    let downSeconds = 0;
    if (counted && span > 0) {
      downSeconds = (span * (100 - day.uptime)) / 100;
      activeSeconds += span;
      downtimeSeconds += downSeconds;
    }
    return {
      ts: start,
      uptime: day.uptime,
      state: day.state,
      downtime: Math.round(downSeconds),
    };
  });

  const incidents = downEvents
    .map(({ log, index }) => {
      const startedAt = log.datetime;
      const isOpen = (status === 'DOWN' || status === 'LOOKS_DOWN') && log === lastDown?.log;
      let recovery = null;
      for (let i = index + 1; i < logs.length; i++) {
        if (logs[i].type === 2) {
          recovery = logs[i].datetime;
          break;
        }
      }
      const logged = Math.max(0, Number(log.duration) || 0);
      const duration = isOpen
        ? Math.max(0, now - startedAt)
        : logged > 0
          ? logged
          : recovery
            ? Math.max(0, recovery - startedAt)
            : 0;
      const info = incidentReason(log.reason?.code, log.reason?.detail);
      return {
        id: `${id}-${startedAt}`,
        monitorId: id,
        monitorName: name,
        type: 'Downtime',
        cause: info.cause,
        reason: info.reason,
        http: info.http,
        startedAt,
        resolvedAt: isOpen ? null : startedAt + duration,
        duration,
        status: isOpen ? 'Ongoing' : 'Resolved',
      };
    })
    .sort((a, b) => b.startedAt - a.startedAt);

  /* 事件日志与统计分开：异常、恢复都作为独立事件展示，incidents 仍只统计故障 */
  const lastLog = logs.length ? logs[logs.length - 1] : null;
  let pausedAt = null;
  if (status === 'PAUSED') {
    for (let i = logs.length - 1; i >= 0; i--) {
      if (logs[i].type === 99) {
        pausedAt = logs[i].datetime;
        break;
      }
    }
  }
  const base = created || windowStart;
  const statusSince =
    status === 'PAUSED'
      ? pausedAt || base
      : lastLog
        ? lastLog.datetime
        : Math.max(base, windowStart);

  const percent = activeSeconds > 0 ? 100 * (1 - downtimeSeconds / activeSeconds) : null;

  return {
    monitor: {
      id,
      name,
      type,
      interval,
      status,
      statusSince,
      createdAt: created,
      pausedAt,
      uptime: {
        percent,
        incidents: incidents.length,
        downtimeSeconds: Math.round(downtimeSeconds),
        mtbfSeconds: incidents.length ? Math.max(0, (activeSeconds - downtimeSeconds) / incidents.length) : null,
        days,
      },
      response: buildResponse(raw, now),
      ssl: buildSsl(raw.ssl, now),
    },
    incidents,
    activeSeconds,
  };
}

export function transformSnapshot(rawMonitors, options) {
  const {
    now,
    timeZone,
    site,
    refreshSeconds = 300,
    monitorDays = MONITOR_DAYS,
    starts = dayStarts(now, timeZone, monitorDays),
    /* UptimeRobot v3 的监控标签：Map<monitorId, string[]> */
    tagsById = new Map(),
  } = options;

  const windowStart = starts[0];
  const monitors = [];
  const incidents = [];
  let activeSecondsTotal = 0;
  let downtimeSecondsTotal = 0;

  for (const raw of Array.isArray(rawMonitors) ? rawMonitors : []) {
    const built = buildMonitor(raw, { now, starts, windowStart });
    if (!built) continue;
    /* 标签来自 v3，v2 的监控对象本身没有该字段 */
    built.monitor.tags = tagsById.get(built.monitor.id) || [];
    monitors.push(built.monitor);
    incidents.push(...built.incidents);
    activeSecondsTotal += built.activeSeconds;
    downtimeSecondsTotal += built.monitor.uptime.downtimeSeconds;
  }

  incidents.sort((a, b) => b.startedAt - a.startedAt);

  const up = monitors.filter((m) => m.status === 'UP').length;
  const down = monitors.filter((m) => m.status === 'DOWN' || m.status === 'LOOKS_DOWN').length;
  const paused = monitors.filter((m) => m.status === 'PAUSED').length;
  const openIncidents = incidents.filter((i) => i.status === 'Ongoing').length;

  const overall = {
    status: down > 0 ? 'outage' : up > 0 ? 'operational' : 'paused',
    total: monitors.length,
    up,
    down,
    paused,
    uptimePercent:
      activeSecondsTotal > 0 ? 100 * (1 - downtimeSecondsTotal / activeSecondsTotal) : null,
    incidents: incidents.length,
    openIncidents,
    affectedMonitors: monitors.filter((m) => m.uptime.incidents > 0).length,
    downtimeSeconds: Math.round(downtimeSecondsTotal),
    mtbfSeconds:
      incidents.length > 0 && activeSecondsTotal > 0
        ? Math.max(0, (activeSecondsTotal - downtimeSecondsTotal) / incidents.length)
        : null,
  };

  return {
    site: {
      title: site.title,
      description: site.description,
      timezone: timeZone,
      links: site.links,
      source: 'UptimeRobot',
    },
    generatedAt: now,
    refreshInterval: refreshSeconds,
    monitorDays,
    overall,
    monitors,
    incidents,
  };
}