# giftia

> **ninpocho 统一交互看板、审批与 Email 路由平台（TypeScript / Node 22）**  
> 采用 **Hono（后端 + SSE + Connect-ES v2 客户端）+ React + Vite + Tailwind（前端 SPA，单进程静态托管）**，与 `ordo` 同驻控制面节点。

## 快速开始（本地开发）

```powershell
# 确保 sibling 目录 ../yezelhlev 已跑过 `pnpm run check` 生成 TypeScript SDK
pnpm install
pnpm run build
pnpm --filter @giftia/server start
```

## 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `GIFTIA_PORT` | `3001` | Hono 监听端口 |
| `ORDO_BASE_URL` | `http://127.0.0.1:8080` | `ordo` ConnectRPC 服务端地址 |
| `ORDO_TOKEN` | `dev-giftia-token` | 拥有 `giftia:*` Scope 的 Bearer Token（仅服务端持有，绝不下发浏览器） |
