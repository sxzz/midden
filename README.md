# Midden（存推）

将 X、Instagram、Threads 与 Telegram 频道的动态、账号、图片和视频保存到自己的服务器，通过 Telegram、网页或 REST API 提交和查看。管理员邀请其他用户加入：所有人采集到同一个库中，标签、备注和收藏夹各人分开；删除只有管理员能做。

- 在 Telegram 私聊 Bot 发送链接即可保存，每条消息最多 200 个链接；群聊中需 @Bot。
- 自动下载图片与视频，按内容去重；重新抓取时保留内容变化前的版本。
- X 默认通过 FxTwitter 公共接口采集，无需账号；也可添加自己的 X 账号。Instagram 需要添加自己的账号。Threads 需要添加自己的 Threads 账号（粘贴 threads.com 登录后的 Cookie）。Telegram 频道用一个 Telegram 账号读取：在「设置 → Telegram」填写应用的 `api_id` 与 `api_hash` 后扫码登录，见 `docs/operations.md`「Telegram 频道」。Bilibili 的视频链接目前只在 Telegram 中预览，不保存。
- 保存账号时会连同时间线中的动态一起保存，可按条件筛选、继续翻页或中止。
- 网页（含 Telegram Mini App）用于浏览、筛选、多选更新、标签与备注、管理采集账号；管理员还可以删除和管理用户。

所有数据保存在一个目录中：SQLite 数据库 `midden.db` 和按内容哈希存放的 `media/`。媒体原文件也可以存到 Cloudflare R2，上传确认后本地只留缩略图。

## 部署

需要 Docker Compose。在一个空目录中放入本仓库的 `compose.yaml`，并按 `.env.example` 创建 `.env`：

```sh
cp .env.example .env
# 填写 SECRET_KEY（至少 32 个随机字符，例如 openssl rand -base64 48）
docker compose up -d
```

`compose.yaml` 启动两个容器，共用数据目录和 `.env`：`midden` 提供网页、API 和 Telegram Bot，`midden-worker` 运行采集、下载等后台任务。服务监听本机 `127.0.0.1:8080`：

| 路径 | 用途 |
| --- | --- |
| `/` | 网页，`/agent.md` 是给 AI agent 的说明 |
| `/v1/` | REST API |
| `/agent/v1/` | 给 AI agent 与脚本的 API |
| `/media/` | 签名的媒体链接 |
| `/healthz` | 健康检查：HTTP 服务与数据库可用，与 Telegram 无关 |

数据保存在 `./data`（可用 `DATA_PATH` 修改）。`SECRET_KEY` 用于加密已保存的账号凭据、签名媒体链接与通行密钥挑战：务必与数据一起备份，更换后已保存的账号需要重新添加。

### 配置

| 变量 | 说明 |
| --- | --- |
| `SECRET_KEY` | 必填，见上 |
| `TELEGRAM_BOT_TOKEN`、`OWNER_TELEGRAM_ID` | Telegram Bot 的 token 与所有者的用户 ID，需同时设置；不设置则不启动 Bot，也无法添加第一个通行密钥 |
| `WEB_APP_URL` | 网页的公开 HTTPS 地址，只写域名（如 `https://midden.example.com/`），也是 Mini App 的地址；设置后才能登录网页。网页的其他域名在「设置 → 域名」中添加 |
| `DATA_PATH` | 宿主机上的数据目录，默认 `./data` |
| `PORT` | 宿主机端口，默认 `8080` |
| `LOG_LEVEL` | 日志级别，默认 `info` |
| `MEDIA_STORE` 等 | 可选，把媒体原文件存到 Cloudflare R2，见 [运维](docs/operations.md#媒体存储cloudflare-r2) |
| `COMPOSE_PROFILES=litestream`、`LITESTREAM_ACCESS_KEY_ID`、`LITESTREAM_SECRET_ACCESS_KEY` | 可选，用 Litestream 把数据库持续复制到 R2，见 [运维](docs/operations.md#litestream) |
| `RAW_R2_BUCKET` | 可选，把原始响应移到 R2 的私有存储桶（密钥由 `CF_API_TOKEN` 派生），见 [运维](docs/operations.md#原始响应r2) |
| `SESSION_PROXY` | 可选，带采集账号会话的请求经这个正向代理（`http://<host>:<port>` 或 `socks5://<host>:<port>`）发出，见 [运维](docs/operations.md#采集账号的出口session_proxy) |

### 接入 Telegram

1. 通过 BotFather 创建 Bot，取得 token；通过 [@userinfobot](https://t.me/userinfobot) 等方式查到自己的用户 ID。
2. 填入 `TELEGRAM_BOT_TOKEN` 和 `OWNER_TELEGRAM_ID`，重新启动：`docker compose up -d`。
3. 网页需通过 HTTPS 对外提供（有公网 IP 时用 Caddy 等反向代理，没有时用 Cloudflare Tunnel，把整个域名转发到本服务，见 [运维](docs/operations.md#对外访问)），并设置 `WEB_APP_URL`。网页也可以单独部署、API 用另一个域名，见 [运维](docs/operations.md#网页单独部署)。
4. 浏览器用通行密钥登录。第一次打开网页进程启动日志中的初始链接（`docker compose logs midden | grep passkey`），或在 Telegram 私聊 Bot 发送 `/passkey` 点开链接，创建通行密钥，见 [运维](docs/operations.md#网页登录)。

5. 在 BotFather 中为 Bot 设置 Main Mini App（Bot Settings → Configure Mini App），地址为 `WEB_APP_URL`：消息中「打开小程序」「在小程序中打开」等按钮都是 `https://t.me/<Bot>?startapp=…` 链接，打开的就是它。

Bot 只用来保存、登录和通知，查看与管理都在网页中。所有者在私聊中直接发送链接或命令（`/start`、`/save`、`/usage`、`/passkey`、`/login`、`/help`）；群聊中需 @Bot 或使用 `/命令@Bot`，能用 `/save`、`/usage`、`/help`。用户在网页「设置 → 登录方式」绑定 Telegram 后，可以使用同样的命令（`/usage` 是同样的全站统计）并登录 Mini App；其他人私聊时只得到去网页绑定的提示，群聊中不回应。群聊中结果大家都看得到，进度和错误只有发起的人看得到（Bot 是群组管理员时；不是时 Telegram 只在按钮和 ephemeral 命令的回答中允许，其余的就不发，不会改发到群组）。每个人的命令菜单只有他能用的，`/help` 查看说明。

### REST API

REST API 使用 Bearer token：

```sh
docker compose exec -T midden midden token create --rw --label 脚本名称
```

token 只显示这一次；`midden token list` 查看、`midden token revoke` 撤销，见[运维文档](docs/operations.md#命令行)。例如保存一个链接：

```sh
curl -H "Authorization: Bearer <token>" -H 'Content-Type: application/json' \
  -d '{"url":"https://x.com/jack/status/20"}' http://127.0.0.1:8080/v1/captures
```

### 更新与备份

```sh
docker compose pull && docker compose up -d
```

数据库可以由可选的 `litestream` 容器持续复制到 R2，能恢复到最近 7 天内的任一时刻；也可以手动备份（服务运行中即可）：

```sh
docker compose exec -T midden midden backup /data/backups
```

媒体文件写入后不再修改，用 `rsync` 等工具增量复制 `data/media/` 即可；使用 R2 时原文件只在 R2 中，不需要复制。`.env` 自己另存一份。详见 [运维文档](docs/operations.md#备份与恢复)。

## 开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)。架构说明见 [docs/architecture.md](docs/architecture.md)。

旧的 Go 多服务实现保存在 `golang` 分支。
