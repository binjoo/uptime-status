# Uptime Status

基于 Cloudflare Workers 的服务可用性状态页，数据来自 UptimeRobot 只读 API。
单页、无前端框架、无 CDN 依赖，可部署在 Workers 免费计划。

## 特点

- 深空 / Mission Control 风格的单页界面，整页锁定一屏，服务矩阵与事件日志各自滚动
- 浅色、深色、跟随系统三种主题，首屏无闪烁，切换带 View Transitions
- 顶部整体状态与 KPI；服务卡展示当前状态、可用率、MTBF、SSL 剩余天数
- 每日可用率日条（默认 90 天，`MONITOR_DAYS` 可配 7–365 天；超过 120 天自动无缝排列）
- 近 24 小时响应时间曲线
- 故障记录只展示 UptimeRobot `type=1`（Down），按 Root Cause 分类；点击服务卡可筛选
- 监控标签来自 UptimeRobot v3，显示在服务名后（灰色标签）
- 监控黑白名单：只接受监控 ID，可只显示或隐藏指定监控
- 快照缓存在 KV，Cron 定时刷新；上游失败时保留上一次快照并提示
- 不向前端暴露 API Key 与监控 URL/IP，带 CSP 与安全响应头
- 字体自托管，移动端自适应

## 实施部署

### 1. 准备

- Node.js 22.12+（GitHub Actions 使用 Node 26）
- Cloudflare 账户
- UptimeRobot 只读（Read-Only）API Key：UptimeRobot → My Settings → API Settings

### 2. 安装依赖

```bash
npm install
```

### 3. 创建 KV 命名空间

```bash
npx wrangler login
npx wrangler kv namespace create UPTIME_STATUS
```

把命令输出的 namespace id 填入 `wrangler.jsonc`：

```jsonc
"kv_namespaces": [
  { "binding": "STATUS_KV", "id": "你的 namespace id" }
]
```

> 绑定名固定为 `STATUS_KV`；`UPTIME_STATUS` 是创建 KV 时使用的命名空间名称，默认值来自 `KV_NAME`。

### 4. 配置站点

在 `wrangler.jsonc` 的 `vars` 中修改站点信息：

```jsonc
"vars": {
  "SITE_TITLE": "Uptime Status",
  "SITE_DESCRIPTION": "服务可用性监控",
  "SITE_TIMEZONE": "Asia/Shanghai",
  "REFRESH_SECONDS": "300",
  "KV_NAME": "UPTIME_STATUS",
  "SITE_LINKS": "[{\"label\":\"Blog\",\"url\":\"https://example.com\"}]"
}
```

`MONITOR_DAYS`、`MONITOR_WHITELIST`、`MONITOR_BLACKLIST` 等可选参数见下方环境变量表。

### 5. 写入 API Key

```bash
npx wrangler secret put UPTIMEROBOT_API_KEY
# 按提示粘贴只读 Key，回车
```

### 6. 部署

```bash
npm run deploy
```

部署完成后访问 `https://uptime-status.<你的子域>.workers.dev`；首次访问会自动生成快照。
在 Cloudflare Dashboard → Workers → 你的 Worker → Settings → Domains & Routes 可以绑定自定义域名。

Cron Trigger 部署后自动生效，默认每 5 分钟刷新一次。

### 7. 更新

修改代码或配置后重新执行：

```bash
npm run deploy
```

> KV 免费额度为 1,000 写/天。默认 5 分钟刷新约 288 次/天，仍在额度内；调整 `triggers.crons` 时同步修改 `REFRESH_SECONDS`。

### 8. 自动部署（可选）

仓库包含 `.github/workflows/deploy.yml`：推送 `main` 后自动执行 `wrangler deploy --config wrangler.production.jsonc`。

首次启用需在 GitHub 仓库添加 Secret：

`Settings → Secrets and variables → Actions → New repository secret`，名称 `CLOUDFLARE_API_TOKEN`。

Token 建议权限：

- Account → Workers Scripts → Edit
- Account → Workers KV Storage → Edit
- Zone → Workers Routes → Edit（自定义域名）
- Zone → DNS → Edit（可选，绑定自定义域名时）

未配置 Secret 时工作流会跳过部署并给出警告；配置后可在 Actions 页面手动运行，或再次 push 触发。
`wrangler.production.jsonc` 保存本次部署使用的 KV id、自定义域名与 vars，`wrangler.jsonc` 仍是通用模板。

## 本地开发

```bash
cp .dev.vars.example .dev.vars
# 编辑 .dev.vars，填入 UPTIMEROBOT_API_KEY
npm run dev
```

默认地址为 `http://127.0.0.1:8787`。本地 KV 由 wrangler 在 `.wrangler/` 下模拟，无需提前创建。

没有 API Key 时使用内置演示数据：

```bash
MOCK=1 npm run dev
```

演示数据包含正常、故障、暂停三类状态的监控，可直接检查各种卡片和事件日志样式。

手动触发一次本地 Cron：

```bash
curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled"
```

其它命令：

```bash
npm run check   # 语法检查
```

`.dev.vars` 已在 `.gitignore` 中，不会提交。

## 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `UPTIMEROBOT_API_KEY` | — | **Secret**，UptimeRobot 只读 Key |
| `SITE_TITLE` | `Uptime Status` | 页面标题与顶栏品牌 |
| `SITE_DESCRIPTION` | `服务可用性监控` | `<meta name="description">` |
| `SITE_TIMEZONE` | `Asia/Shanghai` | IANA 时区，日条切天与时间显示 |
| `SITE_LINKS` | `[]` | 最多 6 个导航：`[{"label":"Blog","url":"https://..."}]` |
| `REFRESH_SECONDS` | `300` | 快照过期时间与页面轮询间隔（60–86400） |
| `MONITOR_DAYS` | `90` | 统计窗口天数（7–365） |
| `MONITOR_WHITELIST` | 空 | 只显示这些监控，半角逗号分隔的监控 ID |
| `MONITOR_BLACKLIST` | 空 | 隐藏这些监控，半角逗号分隔的监控 ID |
| `KV_NAME` | `UPTIME_STATUS` | KV 命名空间名称，用于部署命名与健康检查展示 |
| `MOCK` | 关闭 | `1/true/yes` 时使用内置演示数据，不访问 UptimeRobot |

黑白名单只接受纯数字监控 ID，非法项忽略，最多 200 条。只配黑名单 = 其余全部显示；
只配白名单 = 只显示白名单；两者都配 = 白名单 ∩ 非黑名单。名单变化会立即使旧快照失效。

## 技术栈

- Cloudflare Workers、Static Assets、KV、Cron Triggers
- 原生 JavaScript / CSS，无前端框架、无 CDN
- UptimeRobot API v2（统计）与 v3（标签）
- wrangler 部署与本地开发

## 目录

```
uptime-status/
├─ wrangler.jsonc        # Worker / Assets / KV / Cron 配置
├─ .dev.vars.example     # 本地环境变量模板
├─ src/
│  ├─ index.js           # Worker 入口与 API 路由
│  ├─ config.js          # 环境变量读取、校验与默认值
│  ├─ uptimerobot.js     # v2 客户端与快照整形
│  ├─ tags.js            # v3 监控标签
│  └─ demo.js            # MOCK 演示数据
└─ public/
   ├─ index.html
   ├─ style.css
   ├─ app.js
   ├─ theme-init.js
   ├─ fonts/
   └─ _headers
```