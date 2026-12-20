# giftia

**任务管控看板、Diff 审阅面板与双向邮件审批网关（TypeScript / Node 22）**

`giftia` 是一个单进程托管的 Web 控制台与邮件审批路由服务，采用 **Hono（BFF + SSE + Connect-ES v2 客户端）+ React 19 + Vite + Tailwind CSS** 构建。它提供任务下发、实时执行时间线、在线节点与预算监控、代码 Diff 审阅审批，以及经由 HMAC-SHA256、DKIM/SPF 与发件人白名单保护的邮件回邮审批能力。

后端通过 [`yezelhlev.ordo.giftia.v1`](https://github.com/ninpocho/yezelhlev) ConnectRPC 契约（`MandateControlService`、`InboxService`、`RadarService`）与调度服务端交互，不耦合具体调度器或执行器的内部实现。

---

## 核心能力

- **Owner 鉴权与 Fail-closed 启动**：保护全部 `/api/*` 管理接口与 SSE 流，支持 `HttpOnly; SameSite=Strict` 会话 Cookie 与 `Authorization: Bearer`；缺失必填密钥时默认拒绝启动。
- **任务与实时进度看板**：下发代码协作任务、查看在线执行节点及其能力标签（缺失 `git.publish` 节点时主动提示）、通过 SSE 实时订阅任务执行事件，并支持手动取消运行中任务。
- **产物 Diff 审阅与审批**：流式拉取暂存于控制面的 Unified Diff 与评审报告，执行批准推送分支、拒绝或归档等操作。
- **每日简报与回邮审批网关**：
  - 支持通过 Resend API（或本地 Console Mock）发送含 `Digest-ID` 与短回复码（`R001` 等）的审批简报邮件；
  - `/api/email/inbound` 独立采用 HMAC-SHA256 验签 + DKIM/SPF 双通过 + Owner 邮箱白名单校验，不与 Web 登录态互相干扰；
  - 附带 `cloudflare-worker/` 模板，使用 `postal-mime` 解码真实邮件客户端（Gmail / iOS Mail / QQ 邮箱等）的 multipart / Base64 / Quoted-Printable 回邮正文并转发至 `/api/email/inbound`。

---

## 目录结构

```text
├── server/             # Hono BFF、Owner 鉴权、Connect-ES 客户端、SSE 与邮件路由
├── web/                # React + Vite + Tailwind SPA（构建后由 server 单进程静态托管）
└── cloudflare-worker/  # Cloudflare Email Routing Worker（postal-mime 解码 + HMAC 签名转发）
```

---

## 快速开始

### 前置依赖

- Node.js 22+ 与 `pnpm`
- 本地开发时需先在同级目录 `../yezelhlev` 生成 TypeScript SDK（`pnpm run check`）

### 构建与测试

```powershell
pnpm install
pnpm run build
pnpm run test
```

### 本地开发启动

非开发模式下缺失必填密钥会 Fail-closed 拒绝启动；本地联调需显式开启 `GIFTIA_DEV_MODE=1`：

```powershell
$env:GIFTIA_DEV_MODE = "1"
pnpm --filter @giftia/server start
```

默认打开 `http://127.0.0.1:3001`，开发模式下 Owner 登录口令为 `dev-giftia-admin-token`。

---

## 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `GIFTIA_PORT` | `3001` | Hono HTTP 监听端口 |
| `ORDO_BASE_URL` | `http://127.0.0.1:8080` | 实现 `yezelhlev.ordo.giftia.v1` 契约的后端地址 |
| `ORDO_TOKEN` | 必填（Fail-closed） | 访问后端 RPC 的 Bearer Token（仅服务端持有，不下发浏览器） |
| `GIFTIA_ADMIN_TOKEN` | 必填（Fail-closed） | Owner 登录与 `/api/*` 管理接口鉴权 Token |
| `EMAIL_INBOUND_SECRET` | 必填（Fail-closed） | `/api/email/inbound` 独立 HMAC-SHA256 验签密钥 |
| `OWNER_EMAIL_ALLOWLIST` | `GIFTIA_DEV_MODE=1` 时为 `owner@ninpocho.local` | 允许通过回邮触发审批的发件人白名单（逗号分隔） |
| `RESEND_API_KEY` | 未设置（回退 Console Mock） | 配置后通过 Resend API 发送简报与回执邮件 |
| `EMAIL_FROM` | `noreply@ninpocho.local` | 发信人地址 |
| `EMAIL_REPLY_DOMAIN` | 可选 | 启用后自动生成 `reply+<digestId>@<domain>` 的 `Reply-To` 地址 |
| `GIFTIA_DEV_MODE` | 未启用 | 设为 `1`/`true` 才允许回退到本地开发默认密钥 |

## License

MIT
