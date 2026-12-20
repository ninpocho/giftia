# giftia

> **ninpocho 统一交互看板、审批与 Email 路由平台（TypeScript / Node 22）**  
> 采用 **Hono（后端 + SSE + Connect-ES v2 客户端）+ React + Vite + Tailwind（前端 SPA，单进程静态托管）**，与 `ordo` 同驻控制面节点。

## 快速开始（本地开发）

```powershell
# 确保 sibling 目录 ../yezelhlev 已跑过 `pnpm run check` 生成 TypeScript SDK
pnpm install
pnpm run build
pnpm run test

# 本地开发需显式开启 GIFTIA_DEV_MODE=1（生产必须配置全部密钥，缺失时 Fail-closed 拒绝启动）
$env:GIFTIA_DEV_MODE = "1"
pnpm --filter @giftia/server start
```

## 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `GIFTIA_PORT` | `3001` | Hono 监听端口 |
| `ORDO_BASE_URL` | `http://127.0.0.1:8080` | `ordo` ConnectRPC 服务端地址 |
| `ORDO_TOKEN` | 必填（Fail-closed） | 拥有 `giftia:*` Scope 的 Bearer Token（仅服务端持有，绝不下发浏览器） |
| `GIFTIA_ADMIN_TOKEN` | 必填（Fail-closed） | Owner 登录与 `/api/*` 管理接口鉴权 Token（支持 `HttpOnly; SameSite=Strict` 会话 Cookie 或 `Authorization: Bearer`） |
| `EMAIL_INBOUND_SECRET` | 必填（Fail-closed） | `/api/email/inbound` 独立 HMAC-SHA256 验签密钥（供 Cloudflare Email Worker 回调） |
| `OWNER_EMAIL_ALLOWLIST` | `GIFTIA_DEV_MODE=1` 时为 `owner@ninpocho.local` | 允许通过回邮执行审批的发件人白名单（逗号分隔） |
| `GIFTIA_DEV_MODE` | 未启用 | 设为 `1`/`true` 才允许使用本地开发默认密钥（含 `dev-giftia-admin-token`） |
