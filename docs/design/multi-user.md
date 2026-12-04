# 多用户（设计）

设计稿。A 已实现（服务端是第 9.1 节的五个提交，网页随后）：现有行为见[架构](../architecture.md)与[运维](../operations.md)，这里写要变的部分。先做 A：只读的查看者；然后是 B：所有用户都采集进同一个共享、去重的池，各自用自己的标签、备注和收藏夹整理。

所有者已经回答了 A 的问题（第 11.2 节）和 B 的主要问题（第 11.3 节，2026-12-03），本文按回答写。B 剩下的问题见第 11.4 节。

两项正在进行的工作会影响本文，相关处分别标注：

- **P3.4**：收藏夹改存查询，不再存 `CollectionFilter` 的查询字符串；
- **桌面界面**（`desktop-round4`）：历史页的「资料 / 数据 / 关注」三个标签、卡片的「⋯」菜单、侧栏中进行中的更新与 `GET /v1/collections/aggregate`。

## 1. 目标与非目标

A（现在）：

- 两种角色：管理员与查看者。管理员只有一个，就是现在的所有者。查看者对内容完全只读，能改的只有自己的通行密钥、登录设备和令牌。
- 邀请：管理员生成一次性链接，7 天有效，只能注册一次。朋友在自己的设备上创建通行密钥，成为查看者。
- 多用户只用一个域名：`WEB_APP_URL` 的域名。管理员的其他域名照旧只属于管理员。
- 通行密钥、已登录的设备（现有的滑动会话）和 API 令牌都按用户分开，各人只看到自己的。查看者只能建只读令牌，只能用于 Agent API，能看到的范围与网页上相同，并发与管理员分开。
- 管理员有「用户」页：用户列表、撤销、删除、邀请。
- 权限在服务端强制执行。路由默认对查看者关闭，由路由扫描测试和泄漏测试守住。
- 数据模型新增 `users` 与 `invites`，会话、通行密钥、令牌加上 `user_id`。收藏库、标签、收藏夹不改。

B（以后，见第 10 节）：只有一个共享、去重的池（动态、账号、版本、媒体、原始响应），没有按用户的收藏库。查看者成为能采集的用户，所有人看到、搜索整个池；标签、备注、收藏夹按用户分开，只有本人看得到；删除仍只归管理员；每次采集记下发起者。分三步上线（第 10.12 节）。

A 不做：

- 查看者的任何写入：标签、备注、采集、更新、删除、分享、收藏夹、定期更新。
- 改角色、多个管理员。
- 多个域名上的多用户，以及给已有用户的登录链接（换设备、换域名、撤销后恢复）。
- 用户的最近活动（访问记录），以及注册和查看者通行密钥变动时给管理员的通知。
- 存储额度，以及按用户计算的用量。
- 多用户的 Telegram Bot。Mini App 只给管理员（A 之后，查看者可以绑定 Telegram 账号，用它登录 Mini App，在 Bot 中用 `/start`、`/passkey`、`/login`、`/help`；通行密钥与 Telegram 合称登录方式，在 `/v1/login-methods` 下管理；见架构的「认证」与「Telegram Bot」）。
- 登录用户之间的可见性隔离：所有人看到同样的内容，包括采集账号读到的受保护账号的内容（第 11 节风险 1）。
- 公开分享页的任何变化。
- 自助注册、密码、邮件、OAuth：没有邀请就不能注册。

以后再做的（都不影响 A 的数据模型）：多个域名与登录链接（第 4.5 节）、改角色与多个管理员（第 10.13 节）、最近活动（第 3.1 节）与注册的通知（Q85）。

## 2. 角色与权限

### 2.1 主体

登录检查之后，每个请求有一个主体（`Principal`）：

- `userId`；`role`（`admin` 或 `viewer`）。
- `via`：`session`（网页会话）或 `token`（API 令牌）。令牌另带它的 `permission`。

有效权限：查看者无论用会话还是令牌都只读，令牌上写的 `rw` 不起作用；管理员的会话可以读写，令牌按 `ro` / `rw`。

管理员是迁移时由现在的所有者变成的 1 号用户，A 中只有这一个。`OWNER_TELEGRAM_ID` 对应他，Bot 和 Mini App 只属于他。他不能被撤销或删除。

### 2.2 守卫

| 守卫                  | 规则                                                                                                         | 来自                                      |
| --------------------- | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------- |
| 默认                  | 查看者 403；管理员按令牌权限                                                                                 | 新增                                      |
| `viewers`（路由标记） | 查看者也可以调用。写法与 `inline`、`readOnly` 相同（`.get('/collections', viewers, …)`），由 `routeHas` 判断 | 新增                                      |
| `adminSession`        | 管理员的网页会话；任何令牌都不行                                                                             | `ownerOnly`（删除类）                     |
| `sessionOnly`         | 任何用户的网页会话，只作用于自己的行                                                                         | `ownerOnly`（令牌、会话、通行密钥的管理） |
| 只读令牌              | `GET`、`HEAD` 和 `readOnly` 以外答 403                                                                       | 不变                                      |
| 查看者的令牌          | 只在 `/agent/v1` 有效，在 `/v1` 上答 403                                                                     | 新增                                      |

`viewers` 是白名单。新加的路由忘了归类时，查看者得到 403，不会泄漏。哪些路由带这个标记，由测试里的一张表固定（第 8 节）。拒绝发生在 `offload` 之前，被拒绝的请求不占读取线程。

### 2.3 `/v1`

查看者在 `/v1` 上只用网页会话；他的令牌在这里答 403（第 7.1 节）。

记号：

- **允许**：两种角色都可以，回答相同。
- **管理员**：只有管理员，会话或令牌都可以，令牌按其权限。
- **管理员会话**：只有管理员的网页会话。
- **自己的**：任何用户的网页会话，只看到、只改动自己的行。
- **过滤 ★**：查看者可以调用，回答按第 5 节过滤。
- **拒绝**：查看者得到 403。

登录（不需要登录）：

| 接口                                                                       | 管理员 | 查看者 | 说明                                                               |
| -------------------------------------------------------------------------- | ------ | ------ | ------------------------------------------------------------------ |
| `POST /v1/auth/passkey/options`、`POST /v1/auth/passkey`                   | 允许   | 允许   | 登录，会话属于这个通行密钥的用户                                   |
| `POST /v1/auth/passkey/register/options`、`POST /v1/auth/passkey/register` | 凭链接 | —      | Bot 的 `/passkey` 链接，给管理员添加通行密钥，不变                 |
| 新：`POST /v1/auth/invite/options`、`POST /v1/auth/invite`                 | —      | 凭邀请 | 凭邀请注册成为查看者（第 4.1 节），只在 `WEB_APP_URL` 的来源上可用 |
| `POST /v1/auth/telegram`                                                   | 允许   | 拒绝   | Mini App 只给管理员（现在就是这样）                                |

会话与实例：

| 接口                                                                                                       | 管理员 | 查看者 | 说明                                                       |
| ---------------------------------------------------------------------------------------------------------- | ------ | ------ | ---------------------------------------------------------- |
| `GET /v1/session`                                                                                          | 允许   | 过滤 ★ | 回答自己的用户（`id`、`name`、`role`）和 `can`，不再是 204 |
| `PATCH /v1/session`                                                                                        | 允许   | 允许   | 改自己的昵称（`{name}`），只限网页会话                     |
| `DELETE /v1/session`                                                                                       | 允许   | 允许   | 退出当前会话                                               |
| `GET /v1/instance`、`PUT /v1/instance/litestream`                                                          | 管理员 | 拒绝   |                                                            |
| `GET /v1/storage`、`POST /v1/storage/composition`、`PUT /v1/storage/alerts`                                | 管理员 | 拒绝   | 管理员面板的「存储用量」                                   |
| `GET /v1/queue`、`GET /v1/queue/slow-queries`、`PUT /v1/queue/control`、`POST /v1/queue/rate-limits/clear` | 管理员 | 拒绝   |                                                            |

收藏库的读取：

| 接口                                                                                                                      | 管理员 | 查看者 | 说明                                                                                          |
| ------------------------------------------------------------------------------------------------------------------------- | ------ | ------ | --------------------------------------------------------------------------------------------- |
| `GET /v1/collections`                                                                                                     | 允许   | 过滤 ★ | `tag`、`tag_mode`、`not_tag` 答 400；新参数 `folder=`（第 5.4 节）只认公开中的收藏夹          |
| `GET /v1/collections/count`                                                                                               | 允许   | 过滤 ★ | 参数的处理同上                                                                                |
| `GET /v1/collections/aggregate`（桌面界面）                                                                               | 允许   | 过滤 ★ | 同上，另外 `by=tag` 答 400                                                                    |
| `GET /v1/collections/authors`                                                                                             | 允许   | 允许   |                                                                                               |
| `GET /v1/query/suggest`（查询框的补全，本文写成后新加）                                                                   | 允许   | 过滤 ★ | `kind=tag` 为空，`kind=folder` 只有公开中的收藏夹                                             |
| `GET /v1/collections/perspectives`                                                                                        | 允许   | 过滤 ★ | 不标 `own`，采集账号也不排在最前                                                              |
| `GET /v1/collections/compare`、`GET /v1/collections/graph`、`GET /v1/collections/:id/graph`                               | 允许   | 允许   | `viewer` 参数照常；网页对查看者不默认标记任何账号                                             |
| `GET /v1/collections/:id`                                                                                                 | 允许   | 允许   | 包括占用空间与保存时间                                                                        |
| `GET /v1/collections/:id/history`、`…/history/:capture`、`…/counts`、`…/profile-changes`、`…/follows`、`…/follow-changes` | 允许   | 允许   | 历史的「资料 / 数据 / 关注」、原站状态                                                        |
| `GET /v1/entities/:id`                                                                                                    | 允许   | 允许   |                                                                                               |
| `GET /v1/library/stats`                                                                                                   | 允许   | 过滤 ★ | 全站统计：整个收藏库的数量与已用空间；今天开始的采集和更新（全站的数量）对查看者也不是 `null` |

收藏夹、标签与备注：

| 接口                                                                         | 管理员     | 查看者 | 说明                                                             |
| ---------------------------------------------------------------------------- | ---------- | ------ | ---------------------------------------------------------------- |
| `GET /v1/folders`                                                            | 允许       | 过滤 ★ | 只列公开中的收藏夹（有未取消的 `shares` 行），不给筛选条件或查询 |
| `POST /v1/folders`、`PATCH /v1/folders/:id`                                  | 管理员     | 拒绝   |                                                                  |
| `DELETE /v1/folders/:id`                                                     | 管理员会话 | 拒绝   |                                                                  |
| `GET /v1/tags`、`PATCH /v1/tags/:id`                                         | 管理员     | 拒绝   |                                                                  |
| `DELETE /v1/tags/:id`                                                        | 管理员会话 | 拒绝   |                                                                  |
| `GET /v1/collections/:id/annotation`、`PATCH /v1/collections/:id/annotation` | 管理员     | 拒绝   | 我的整理                                                         |

采集、更新与采集账号：

| 接口                                                                                                                            | 管理员                   | 查看者 | 说明                 |
| ------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | ------ | -------------------- |
| `POST /v1/captures`、`GET /v1/captures`、`GET /v1/captures/:id`、`GET /v1/captures/:id/members`                                 | 管理员                   | 拒绝   | 采集记录             |
| `POST /v1/captures/:id/retry`、`…/retry-failed`、`…/pages`、`…/stop`                                                            | 管理员                   | 拒绝   |                      |
| `POST /v1/updates`、`POST /v1/updates/preview`、`POST /v1/updates/:id/pause`、`…/resume`、`…/continue`                          | 管理员                   | 拒绝   |                      |
| `GET /v1/jobs/:id`                                                                                                              | 管理员                   | 拒绝   |                      |
| `GET /v1/collections/:id/update`、`GET /v1/collections/:id/availability`                                                        | 管理员                   | 拒绝   | 详情页的「更新」一组 |
| `GET /v1/library`                                                                                                               | 管理员                   | 拒绝   |                      |
| `POST /v1/library/delete-all`                                                                                                   | 管理员会话（仅开发模式） | 拒绝   |                      |
| `GET /v1/accounts`、`POST /v1/accounts`、`PUT /v1/accounts/selection`、`POST /v1/accounts/:id/check`、`DELETE /v1/accounts/:id` | 管理员                   | 拒绝   | 采集账号             |
| `GET /v1/watches`、`PUT /v1/watches`、`PATCH /v1/watches/:id`                                                                   | 管理员                   | 拒绝   | 定期更新             |
| `DELETE /v1/watches/:id`                                                                                                        | 管理员会话               | 拒绝   |                      |
| `GET /v1/shares`、`POST /v1/shares`、`PATCH /v1/shares/:id`、`DELETE /v1/shares/:id`                                            | 管理员                   | 拒绝   | 分享只归管理员       |

删除：

| 接口                                                                                                                                                            | 管理员     | 查看者 |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ------ |
| `DELETE /v1/collections/:id`、`POST /v1/collections/delete`                                                                                                     | 管理员会话 | 拒绝   |
| `POST /v1/collections/delete/preview`                                                                                                                           | 管理员     | 拒绝   |
| `POST /v1/media-removals`、`POST /v1/collections/:id/video-removal`                                                                                             | 管理员会话 | 拒绝   |
| `POST /v1/media-removals/preview`、`POST /v1/media-removals/restore`、`POST /v1/collections/:id/video-removal/preview`、`GET /v1/collections/:id/video-removal` | 管理员     | 拒绝   |

自己的凭据：

| 接口                                                                                                                                         | 管理员 | 查看者              | 说明                                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------ | ------------------- | --------------------------------------------------------------------------------------- |
| `GET /v1/passkeys`、`POST /v1/passkeys/options`、`POST /v1/passkeys`、`PATCH /v1/passkeys/:id`、`DELETE /v1/passkeys/:id`                    | 自己的 | 自己的              | 令牌曾能调用其中几个，已另行修复为只接受会话（风险 7）；之后移到 `/v1/login-methods` 下 |
| `GET /v1/sessions`、`POST /v1/sessions/revoke-others`、`DELETE /v1/sessions/:id`                                                             | 自己的 | 自己的              | 别人的 id 答 404                                                                        |
| `GET /v1/tokens`、`POST /v1/tokens`、`PATCH /v1/tokens/:id`、`POST /v1/tokens/:id/roll`、`GET /v1/tokens/:id/usage`、`DELETE /v1/tokens/:id` | 自己的 | 自己的，只能建 `ro` | 别人的 id 答 404                                                                        |

管理：

| 接口                                                                                            | 管理员     | 查看者 | 说明                     |
| ----------------------------------------------------------------------------------------------- | ---------- | ------ | ------------------------ |
| `GET /v1/origins`                                                                               | 管理员     | 拒绝   |                          |
| `POST /v1/origins`、`DELETE /v1/origins/:id`                                                    | 管理员会话 | 拒绝   | 添加域名同属凭据（#163） |
| 新：`GET /v1/users`、`PATCH /v1/users/:id`、`POST /v1/users/:id/revoke`、`DELETE /v1/users/:id` | 管理员会话 | 拒绝   | 第 4.3 节                |
| 新：`GET /v1/invites`、`POST /v1/invites`、`DELETE /v1/invites/:id`                             | 管理员会话 | 拒绝   | 第 4.1 节                |

用户和邀请的管理与令牌、会话的管理一样，只属于网页会话：令牌不能生成能注册的链接。

### 2.4 `/agent/v1`

Agent API 只接受令牌。查看者的令牌只读，写入本来就是 403；读取另外由 `viewers` 标记决定。

| 接口                                                                                                                     | 管理员 | 查看者 | 说明                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------ | ------ | ------ | ---------------------------------------------------------------------------------------------------- |
| `GET /whoami`                                                                                                            | 允许   | 过滤 ★ | 多出 `user`（`id`、`name`、`role`）；`limits` 给出自己所在通道的上限                                 |
| `GET /posts`、`GET /accounts`                                                                                            | 允许   | 过滤 ★ | `tag`、`not_tag`、`tag_mode`、`q` 中的 `tag:` 答 400；条目没有 `tags`、`note`；`folder` 只认公开中的 |
| `GET /posts/:id`、`GET /accounts/:id`、`POST /posts/batch`、`POST /accounts/batch`                                       | 允许   | 过滤 ★ | 条目没有 `tags`、`note`                                                                              |
| `GET /posts/:id/context`、`GET /accounts/:id/relations`                                                                  | 允许   | 过滤 ★ | 同上（回答中含条目）                                                                                 |
| `GET /posts/:id/metrics`、`GET /accounts/:id/metrics`、`GET /accounts/:id/history`、`GET /accounts/:id/relation-changes` | 允许   | 允许   |                                                                                                      |
| `GET /aggregate`                                                                                                         | 允许   | 过滤 ★ | `by=tag` 答 400；`q` 的处理同搜索                                                                    |
| `GET /folders`                                                                                                           | 允许   | 过滤 ★ | 只列公开中的收藏夹，不给 `filter`                                                                    |
| `GET /tags`、`GET /updates/:id`、`GET /jobs`、`GET /watches`、`GET /shares`、`GET /capture-accounts`                     | 允许   | 拒绝   |                                                                                                      |
| 全部 22 个写入（`docs/agent.md` 第 8 节）                                                                                | `rw`   | 拒绝   |                                                                                                      |

### 2.5 公开接口与其他

| 地址                                   | 谁可以访问               | 说明                     |
| -------------------------------------- | ------------------------ | ------------------------ |
| `/v1/public/:slug/…`（12 个 `GET`）    | 任何人，包括未登录的访客 | 不变，不看登录           |
| `GET /media/:key`                      | 持有签名链接的人         | 链接不绑定用户（风险 2） |
| `GET /healthz`；网页与它的 `/agent.md` | 任何人                   | 不变                     |
| 8081 端口的 Litestream 心跳            | 只在容器之间             | 不变                     |

### 2.6 Telegram

A 之后有变：查看者可以绑定 Telegram 账号（架构「认证」的 Telegram 账号），Bot 只保留采集、登录与通知，另有 `/login`（在浏览器中登录的一次性链接；架构「Telegram Bot」）。下表是 A 的。

| 功能           | 管理员 | 其他人 | 说明                                                                           |
| -------------- | ------ | ------ | ------------------------------------------------------------------------------ |
| 全部命令与按钮 | 允许   | 忽略   | `fromOwner` 不变：别人发来的消息照旧不回答                                     |
| `/passkey`     | 允许   | —      | 不变：为管理员生成各域名的 `/passkey` 链接                                     |
| Mini App 登录  | 允许   | 403    |                                                                                |
| Bot 的通知     | 收到   | —      | 只有现有的通知，包括管理员自己的通行密钥增删；查看者注册、增删通行密钥都不通知 |

## 3. 数据模型与迁移（A）

### 3.1 `users`

| 列            | 说明                                                                                                    |
| ------------- | ------------------------------------------------------------------------------------------------------- |
| `id`          | text 主键（UUIDv7）                                                                                     |
| `name`        | 昵称，1 到 32 字。注册时本人填写，之后本人在「设置 → 账号」或账号菜单中改（`PATCH /v1/session`）        |
| `note`        | 管理员的备注，最多 32 字，可以为空。注册时是邀请的备注；只有管理员能改、能看到。管理员自己没有          |
| `role`        | `admin` 或 `viewer`。部分唯一索引 `users_admin`（`WHERE role = 'admin'`）保证 A 中只有一个管理员        |
| `webauthn_id` | WebAuthn 的 user handle（base64url，唯一）。管理员沿用现在写死的 `midden-owner`，新用户用 32 字节随机数 |
| `created_at`  |                                                                                                         |
| `revoked_at`  | 撤销时间。非空时不能登录：凭据在撤销时已全部删除，这一列是第二道保险，也用来显示「已撤销」              |

A 不记录用户的最近活动，也没有别的访问记录。以后要有时，加 `last_seen_at`，在登录、会话续期（每天最多一次）和令牌用量写入（每分钟一次）这些本来就有的写入里顺带更新，精确到天。

每个用户的 user handle 都不同。原因是认证器按（RP ID、user handle）只保留一个通行密钥：如果所有人都用 `midden-owner`，在与管理员同步的设备上（iCloud 钥匙串、Google 密码管理器）注册第二个用户，就会覆盖管理员的通行密钥。管理员在第二个浏览器上邀请自己来测试（第 9.4 节）正是这种情况。

同样的原因，注册选项的 `excludeCredentials` 只列这个用户自己在该 RP ID 上的通行密钥。现在列的是该 RP ID 上的全部，持有管理员通行密钥的认证器会因此拒绝为测试用户注册。

### 3.2 `invites`

| 列                         | 说明                                                                                      |
| -------------------------- | ----------------------------------------------------------------------------------------- |
| `id`                       | text 主键，界面和 API 用它称呼一行                                                        |
| `digest`                   | 令牌的 SHA-256，唯一。按它查找邀请                                                        |
| `sealed_token`             | 令牌本身，加密存放（见下），让管理员能再次看到链接。用掉或撤销时清空                      |
| `webauthn_id`              | 邀请在创建时就生成新用户的 user handle。注册的响应不带 handle，选项与注册两步必须用同一个 |
| `label`                    | 备注（给谁的），只给管理员看                                                              |
| `created_at`、`expires_at` | 7 天                                                                                      |
| `used_at`、`used_by`       | 注册成功时在同一个事务里写下，之后不能再用；`used_by` 为 `ON DELETE SET NULL`             |
| `revoked_at`               | 管理员撤销时写下                                                                          |

`sealed_token` 是 AES-256-GCM（随机 nonce，附加数据 `invite:<id>`，所以换到别的行就打不开），密钥由 `SECRET_KEY` 派生（`deriveKey(…, 'invite-links')`，与凭据的密钥分开）。读出时还要核对它的 SHA-256 等于 `digest`；打不开、对不上或为空时（迁移前建的邀请、`SECRET_KEY` 换过）只是不显示链接，重新生成即可。

邀请总是新建查看者，也只在 `WEB_APP_URL` 的来源上可用，所以不记角色和来源。worker 在清理过期 `/passkey` 链接的同一个定时任务里，删除 7 天前就已过期、已用或已撤销的邀请。

`passkey_tokens`（Bot 的 `/passkey` 链接）在 A 中不变（之后加了 `user_id`：绑定了 Telegram 的查看者也能用 `/passkey`）：它们总是给管理员添加通行密钥，所以不需要 `user_id`。「再次发送 `/passkey` 时之前的链接作废」现在清空的是整张 `passkey_tokens`，与邀请无关。

### 3.3 外键

- `web_sessions.user_id`、`passkeys.user_id`、`api_tokens.user_id`：NOT NULL，`REFERENCES users(id) ON DELETE CASCADE`，各建一个 `(user_id)` 索引。删除用户时它们随之删除。
- `passkeys.credential_id` 仍然全局唯一。`api_token_usage` 经令牌 id 关联，随令牌级联删除。
- 收藏库、标签、收藏夹、分享、定期更新、采集账号、记录、任务都不加 `user_id`：A 中它们只属于管理员一侧，查看者根本碰不到。

### 3.4 迁移 `users`

一个迁移，一个事务：

1. 建 `users`，插入管理员：
   - `id` 在 SQL 中随机生成（做法与 `web_session_devices` 相同）；
   - `name` 为「管理员」，即 `RailUser` 现在写死的名字；
   - `role` 为 `admin`；
   - `webauthn_id` 为 `bWlkZGVuLW93bmVy`，即 `midden-owner` 的 base64url，所以已有的通行密钥不受影响；
   - `created_at` 取已有通行密钥、会话、令牌中最早的创建时间，都没有时取现在。
2. 按 `web_session_devices` 的办法重建 `web_sessions`、`passkeys`、`api_tokens`（`PRAGMA foreign_keys=OFF`，建 `__new_` 表，复制，改名），`user_id` 都填管理员。这几张表只有几十行，重建不到一毫秒。
3. 建 `invites`。

迁移之后：

- 已有的会话照常有效：摘要不变。
- 已有的通行密钥照常登录：user handle 不变。
- 已有的令牌照常可用，包括开发服务器的 `.local/dev-token`。
- 未用的 `/passkey` 链接照常可用。

它们都归管理员。`OWNER_TELEGRAM_ID` 仍只在 `.env` 中，不写进数据库：Bot 和 Mini App 认的是 `role = 'admin'` 的那一行。A 不需要 `users.telegram_id`（A 之后，查看者的 Telegram 账号记在 `telegram_bindings`）。

### 3.5 从 `ownerOnly` 到角色

| 现在                                                                                       | A                                                     |
| ------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `Env.session: boolean`：所有者的会话，或开发模式下的 `rw` 令牌                             | `Env.principal`（第 2.1 节），由 `via` 区分会话与令牌 |
| 删除收藏、媒体、所有视频、标签、收藏夹、定期更新、域名，开发模式的删除全部上的 `ownerOnly` | `adminSession`                                        |
| `/tokens`、`/sessions`、删除通行密钥上的 `ownerOnly`                                       | `sessionOnly`，并且只作用于自己的行                   |
| 没有守卫、`rw` 令牌可以做的写入                                                            | 只有管理员（查看者被默认规则挡住）                    |
| 开发模式下 `rw` 令牌等同会话                                                               | 只对管理员的 `rw` 令牌                                |
| Telegram 的 `fromOwner`、`OWNER_TELEGRAM_ID`                                               | 不变，对应管理员那一行                                |
| 架构文档「认证」中的「以后有多用户时，这些只给管理员」                                     | 就是 `adminSession`                                   |

## 4. 认证流程

沿用现有的机制：

- 令牌是 256 位随机数，放在地址的片段中（不发给服务器，不进日志），数据库只存它的 SHA-256；
- 挑战不入库，由 HMAC 绑定用途、来源和链接或调用者，5 分钟过期，只能用一次（`Challenges`）；
- 要求用户验证，检查计数器；
- 写入请求的 Origin 必须在来源列表中。

### 4.1 邀请

```mermaid
sequenceDiagram
    participant A as 管理员
    participant S as 服务端
    participant F as 朋友的设备
    A->>S: POST /v1/invites {label}
    S-->>A: <WEB_APP_URL>invite#<令牌>（用掉之前随时可以再看）
    A-->>F: 用别的渠道发送链接
    F->>S: POST /v1/auth/invite/check {token}
    F->>S: POST /v1/auth/invite/options {token, name}
    S-->>F: 注册选项（新用户的 handle，excludeCredentials 为空）
    F->>S: POST /v1/auth/invite {token, name, passkey_name, response}
    S-->>F: 新用户（查看者）+ 通行密钥 + 会话 Cookie
```

1. 管理员在「用户」页点「邀请」，填备注（1 到 32 字，注册后成为管理员对这个用户的备注）。`POST /v1/invites` 生成令牌（32 字节随机数的 base62，43 个字母和数字，没有 `-`、`_`，双击就能选中整个；以前生成的 base64url 令牌照常可用），回答链接：`WEB_APP_URL` 下的 `invite` 页，由 `WEB_APP_URL` 拼出，不写死路径。邀请还有效时，`GET /v1/invites` 每次都给出它的链接（`url`，令牌没有存下时为 `null`）。`POST /v1/invites/:id/regenerate` 给同一个邀请换一个令牌，备注不变，有效期从现在起重新算 7 天，旧链接立即失效（连同它已取到的注册选项）；已用、已撤销、已过期的邀请不能重新生成，也不给链接。
2. 朋友打开 `invite#<令牌>`。页面不需要登录，先 `POST /v1/auth/invite/check` 确认链接有效（204，或 403），再填昵称和通行密钥名称（默认是设备与浏览器）。邀请的备注是管理员的，不出现在这个页面，昵称从空白开始。取选项和注册时都带上昵称（`name`，必填），通行密钥名称是 `passkey_name`。
3. 取选项时，服务端确认两件事：Origin 是 `WEB_APP_URL` 的来源；邀请未用、未撤销、未过期。选项中：
   - `user.id` 是邀请上的 `webauthn_id`；
   - `userName` 是填写的昵称，同一台设备的账号选择器因此分得清；
   - `excludeCredentials` 为空；
   - 挑战绑定 `register`、来源和 `invite:<摘要>`，所以一个邀请的挑战不能用于别的邀请或 `/passkey` 链接。
4. 注册时先验证 WebAuthn 响应，再在一个写事务中：
   - 把邀请标为已用并清空 `sealed_token`：`UPDATE … SET used_at, used_by WHERE digest = ? AND used_at IS NULL AND revoked_at IS NULL AND expires_at > ? RETURNING`。没有行就答 403。两个人同时用同一个链接时只有一个成功；
   - 新建查看者，handle 取邀请上的，昵称是填写的，备注是邀请的备注；
   - 存通行密钥；
   - 建会话（`method = 'passkey'`）。

   回答之后网页进入收藏库。不给管理员发通知。

过期、已用、已撤销、来源不对，一律答 403「邀请链接已失效」，不区分原因。

### 4.2 登录与添加通行密钥

登录不变：可发现凭据，不需要用户名。按凭据 id 找到通行密钥，再找到它的用户，确认 `revoked_at` 为空，然后签发会话。登录选项不列凭据，所以账号选择器会列出设备上这个域名的全部通行密钥。管理员在同一个钥匙串里测试时会看到两个，各写着用户名。

已登录后添加通行密钥（`/v1/passkeys/options` 与 `POST /v1/passkeys`）也不变，只是用的是自己的 handle 和自己的 `excludeCredentials`。挑战仍绑定 Cookie 的哈希。查看者因此可以在同一个域名上给别的设备加通行密钥，前提是在那台设备上能用已有的通行密钥（同步的钥匙串，或扫码的跨设备登录）。

查看者丢了所有通行密钥，就只能删除或撤销后重新邀请，成为一个新用户。A 中这样就够了：查看者除了凭据没有别的数据。（A 之后：绑定了 Telegram 的查看者可以用 Bot 的 `/login` 或 `/passkey` 回来；任何人都不能移除自己的最后一种登录方式，见架构「认证」的登录方式。）

### 4.3 撤销、删除、备注与昵称

都只能由管理员的会话发起，都不能作用于管理员自己。

撤销：`POST /v1/users/:id/revoke`。一个事务内删除这个用户的通行密钥、会话和令牌（令牌的用量随之级联删除），写下 `revoked_at`。用户行保留，「用户」页显示「已撤销」。A 中没有恢复：要再用，就重新邀请。

删除：`DELETE /v1/users/:id`。删除用户行，会话、通行密钥、令牌随外键级联删除，他用过的邀请的 `used_by` 变为空。A 中查看者没有别的数据，所以删除只是这些。已撤销的用户也可以删除。

两者生效的时刻相同。从下一个请求起：

- Cookie 找不到会话，答 401；
- 令牌答 401 `token_invalid`；
- 读取线程上已经开始的读取照常读完。线程不检查登录，下一个请求由网页进程检查。

已经发出的媒体链接仍有效，直到过期（风险 2）。

备注：`PATCH /v1/users/:id`（`{note}`，空为清除），只有管理员的会话，不能作用于管理员自己。A 中不能改角色。

昵称是用户自己的：`PATCH /v1/session`（`{name}`，1 到 32 字），任何用户的网页会话，只改自己的，令牌不能。管理员也有昵称，没有备注。备注只出现在 `GET /v1/users` 和这里的回答中，查看者能到达的路由（`GET`/`PATCH /v1/session`、Agent API 的 `whoami` 等）只有昵称。

### 4.4 Mini App

A 之后有变：绑定了的查看者也能登录 Mini App，邀请也能在 Mini App 中接受，已用的邀请由本人再打开时回到首页（架构「认证」）。下面是 A 的。

`POST /v1/auth/telegram` 验签后仍只接受 `OWNER_TELEGRAM_ID`，会话属于管理员。查看者即使找到 Bot 的 Mini App 按钮也只会得到 403，而且 Bot 本来就不回答他们。

### 4.5 单一域名

- 多用户暂时只用 `WEB_APP_URL` 的域名：邀请的链接在这个域名上，注册只在这个来源上接受。通行密钥按 RP ID（主机名）区分，所以查看者的通行密钥只能在这个域名上登录，他的会话也只在这里。
- 管理员的其他域名（「设置 → 管理员面板 → 域名」）照旧只属于管理员：Bot 的 `/passkey` 只在 `WEB_APP_URL` 的域名上生成一个链接，不让人选域名；其他域名经登录页的「使用Telegram登录」登录后在设置中添加通行密钥。删除那些域名不影响查看者，`WEB_APP_URL` 的域名本来就不能删除。
- 来源列表只有管理员能看、能改。
- 以后要让查看者用多个域名，再给已有用户加「登录链接」：凭链接在另一个域名上添加通行密钥，流程与邀请相同，只是不新建用户。

## 5. 读取的过滤

### 5.1 原则

1. 路由层默认拒绝（`viewers` 标记）。
2. 开放给查看者的路由，敏感数据在产生它的函数里过滤，而不是在出口删减。产生标签、备注、收藏夹条件、采集账号的函数，参数从裸的 `db` 改成带主体的上下文。新路由复用这些函数时自动按主体处理；拿不到主体，类型上就调用不了。
3. 测试兜底：每个开放的路由都用带「金丝雀」的数据扫一遍（第 8 节）。

不照公开页那样在出口删减，是因为出口删减必须认得每个回答的每个字段。比如桌面界面新加的聚合接口，在有人把它加进删减表之前一直会泄漏。在源头过滤，漏掉的只会是「没有给出」。

### 5.2 主体怎样到达读取线程

- `Env` 的 `session: boolean` 换成 `principal`，`sessionId` 和 `token` 照旧保留。
- 网页进程检查登录：会话和令牌都连接 `users`，确认未撤销，得出主体。查看者的令牌用在 `/v1` 上时在这里答 403。`viewers` 检查也在这里，在 `offload` 之前。
- `ForwardedRequest` 的 `session: boolean` 换成 `principal`。线程照旧不重新检查登录，但同一个 `createApi` 中的 `viewers` 检查在线程里再跑一次。两边是同一个应用，不用另写。
- 路由用 `readCtx(c)` 得到线程的上下文加上请求的主体，交给 `library/*`。`ReadContext` 加一个必填的 `principal`。
- 按名称的读取（`agent/reads.ts`）把主体放进输入，`runRead` 用它组成 `AgentReader`（`{ db, blobs, types, principal }`）。写入之前先做的读取（各种计划）只有管理员会触发，主体就是管理员。
- worker 中的读取（收藏夹计数、更新的展开、维护）显式使用系统主体 `SYSTEM`，等同管理员、不属于任何用户。它不是缺省值，必须写出来。

`sees(principal)` 把角色换成能力：`tags`、`notes`、`records`、`captureAccounts`、`allFolders`。A 中管理员全为真，查看者全为假。代码检查能力而不是角色，B 只需要改这个映射。

### 5.3 产生处与处理

| 数据                       | 产生处                                                                                                                                                                                                         | 对查看者                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 标签名与 id                | `annotations.ts` 的 `listTags`、`readAnnotation`；agent 的 `tagsOf`，以及 `annotationsOf` 交给 `shape` 的 `tags`；agent 的 `describe` / `tagNames`（`applied`、收藏夹的 `filter`）                             | 路由拒绝。`annotationsOf(ctx, ids)` 对查看者返回空，`shape` 因此不输出 `tags`。`describe` 遇到标签就抛错，这本不应发生，由测试覆盖                                                                                                                                                                                                                        |
| 备注                       | `library.note`：`readAnnotation`；`annotationsOf` 交给 `shape` 的 `note`；搜索（`search.ts` 的 `notes`，`compile.ts` 的 `readsNotes`、`note:`）                                                                | 同上。搜索文本（`catalog` 的四列）不含备注和标签，所以网页在本地标出的摘要不涉及它们。管理员的搜索另读备注自己的索引（`note_search`、`note_fts`、`note_cjk`），只在 `searchesNotes(principal)`（管理员本人，不含 `SYSTEM`）时；查看者、公开页和收藏夹自己的查询从不读，`note:` 对他们是普通的词；筛选的 `notes` 与查询键的 `notes` 让缓存按是否读备注分开 |
| 标签条件                   | `/v1` 的 `tag` / `tag_mode` / `not_tag`（`filter-query.ts`）；agent 的同名参数（`filterOf`、`findTags`）；`tag:`（`compile.ts` 的 `tagId`）；`by=tag`（`aggregate.ts`）；作者账号的标签覆盖动态（`taggedSQL`） | 400，见 5.4。在读计数缓存之前就拒绝                                                                                                                                                                                                                                                                                                                       |
| 收藏夹                     | `/v1/folders` 的 `listFolders`、agent 的 `foldersOf`、`folder_counts`                                                                                                                                          | 只给公开中的：`shares` 中 `target_kind = 'folder'` 且未取消。只给 id、名称、数量和时间，不给 `filter`。P3.4 之后查询文本里直接写着标签名，泄漏会更直接                                                                                                                                                                                                    |
| `folder:`、`folder=`       | `compile.ts` 的 `folder()`、agent 的 `findFolder`                                                                                                                                                              | 只认公开中的收藏夹，其余的回答与不存在的收藏夹相同（400 `query_invalid` 或 404）。展开时，收藏夹保存的查询（其中可以有 `tag:`）按管理员的身份编译，查看者自己写的部分按查看者编译（依赖 P3.4）。`parsed` 只印 `folder:<名称>`，不展开                                                                                                                     |
| 采集记录与进度             | `capture/records.ts`、`updates.ts`、`record_summaries`、`record-cache.ts`                                                                                                                                      | 路由拒绝。没有任何开放的路由内嵌记录 id：历史点的 `capture_id` 是抓取，不是记录，只用来读历史点                                                                                                                                                                                                                                                           |
| 内嵌的记录链接             | `/collections/:id/update`、定期更新的 `last_run`、收藏夹菜单与侧栏中进行中的更新（桌面界面）、agent 的 `status_url`                                                                                            | 路由拒绝，网页不请求                                                                                                                                                                                                                                                                                                                                      |
| 采集账号                   | `/accounts`、agent 的 `capture-accounts`、`/queue` 限流中的账号名、`perspectives` 的 `own` 与排序、网页图谱默认的标记账号                                                                                      | 路由拒绝。`listPerspectives` 对查看者不计算 `own`，也不按它排序；网页因此没有默认的标记账号，关系页也没有默认中心，退回上次打开的或列表的第一个                                                                                                                                                                                                           |
| 已移除媒体                 | `AssetView` 的 `recoverable`、`restore_error`、`restoring`、`download_again`                                                                                                                                   | 照常给出：它们只说明媒体本身的状态。网页对查看者不显示「恢复」                                                                                                                                                                                                                                                                                            |
| 占用空间与保存时间         | `storage_bytes`、`total_storage_bytes`、全站统计的 `used_bytes`、`sort=storage`；`saved_at`、`sort=saved`、`saved:`、`saved_*`                                                                                 | 照常。A 中保存时间是管理员保存的时间。管理员面板的「存储用量」（`/v1/storage`）仍只给管理员                                                                                                                                                                                                                                                               |
| 原站状态、历史、关系、计数 | 内容本身                                                                                                                                                                                                       | 照常                                                                                                                                                                                                                                                                                                                                                      |
| 原始响应                   | 不在任何接口中                                                                                                                                                                                                 | —                                                                                                                                                                                                                                                                                                                                                         |

### 5.4 查询语言与参数

规则：A 中，查看者的标签命名空间是空的；B 中是他自己的标签。

- `tag:x`、`-tag:x`，以及 `tag=` / `not_tag=` 给出的任何名称或 id，都答 400（`query_invalid` / `invalid_request`），消息与不存在的标签完全相同（`Unknown tag x…`）。标签存不存在，回答都一样，所以没有可试探的差别。
- 选择拒绝而不是空结果，有三个原因：
  - 空结果会让 `-tag:x` 选中全部，让 `tag:x OR from:@a` 悄悄丢掉一半：查询照常运行，结果却是错的，agent 看不出来；
  - 拒绝的结果是明确的，而且与语言现在对不存在的标签的处理一致；
  - B 的个人标签接进来时，不用改这个约定。
- `by=tag` 答 400 `invalid_request`，错误消息列出的 `by` 可选值里没有 `tag`。
- `/v1` 列表的 `tag`、`tag_mode`、`not_tag` 答 400，与公开列表的严格写法相同。现在 `/v1` 遇到不存在的标签 id 只是选不到东西，查看者不走这条路。
- `folder:` 和 `folder=`：见 5.3。`/v1` 的列表、计数、聚合为此新增 `folder=<id>` 参数，与 Agent API 的 `folder` 相同：以收藏夹的条件为起点，其余参数只能缩小范围。P3.4 改的是收藏夹怎样保存条件，不改这个约定。
- `saved:`、`sort=saved`、`sort=storage` 照常可用。
- `applied`：标签不可能出现，因为条件已被拒绝；`folder` 只回显公开中的 `{id, name}`；`parsed` 中 `folder:` 保持原样，不展开。
- 翻页位置的指纹包含收藏夹的条件，但它只是规范形式的哈希，不泄漏内容。B 中再把用户 id 加进指纹。

### 5.5 缓存

| 缓存                                          | 键                   | A                                                                                  | B                                                                               |
| --------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 计数（`library/counts.ts`，每个读取线程一份） | 规范形式（不含排序） | 查看者的条件不能含标签，收藏夹只认公开的；同一个条件对两种角色的答案相同，不用分开 | 键加用户 id，因为标签、备注、`by:me` 都按用户；版本仍是全局的一个（第 10.4 节） |
| `folder_counts`                               | 收藏夹               | 不变：一个收藏夹的数量与谁在看无关                                                 | 仍按收藏夹，以所有者的命名空间计算                                              |
| 记录缓存、`record_summaries`                  | 记录 id              | 只有管理员读                                                                       | 仍按记录 id，读取时先确认记录是自己的                                           |
| agent 的翻页位置                              | 查询的指纹           | 不变                                                                               | 指纹加用户 id                                                                   |

规则：回答随主体而变的缓存，键必须包含主体（A 中是角色，B 中是用户 id）。第 8.3 节的测试检查新加的缓存有没有把两者混在一起。

## 6. 网页

### 6.1 会话与能力

`GET /v1/session` 回答 `{ user: { id, name, role }, can: { capture, organize, delete, share, admin } }`，`name` 是昵称。`user.ts` 的 `currentUser()` 由它而来，现在是写死的「管理员」。组件按 `can` 决定显示什么，不看角色；服务端仍是唯一的判断。

### 6.2 查看者看到的界面

- **导航**：导航栏和底部标签栏只有「探索」「关系」「设置」，没有「采集」（`tabbar.ts` 的 `tabs` 按 `can.capture` 过滤）。查看者打开 `/captures…` 时回到首页。
- **左下角身份**（`RailUser`）：昵称，第二行写「查看者 · 域名」（管理员写「管理员」）。菜单中都有「修改昵称」，管理员另有「管理员面板」「用户」，浏览器中还有「退出登录」（Mini App 中没有这一项）。
- **设置 → 账号**：一行「昵称」，点开修改。
- **设置**：查看者的分区是「账号」、「通行密钥」（含「已登录的设备」；A 之后改为「登录方式」，通行密钥与 Telegram 在一起）、「API 令牌」、「关于」。令牌表单没有权限的选择，写明「只读，只能用于 Agent API」，`/agent.md` 的地址照旧。管理员在「管理员面板」下多一个条目「用户」。
- **收藏库**：
  - 收藏夹一行只有公开中的收藏夹，没有「存为收藏夹」；
  - 筛选面板没有「标签」一节；
  - 排序、「结果」中的数量照常；
  - 多选的「⋯」只有「比较关系」，没有「更新」「删除媒体」「删除」。
- **收藏夹页**：在登录后的网页里只读打开，没有「保存条件」「另存为」，也没有右上角菜单（重命名、删除、公开分享、更新、定期更新）。筛选只能在收藏夹的范围内缩小：请求带 `folder=<id>` 加上查看者自己的条件，像公开页一样由服务端以收藏夹为起点。地址中不出现收藏夹的条件。
- **收藏详情**：
  - 没有：「我的整理」、「更新」一组（更新、定期更新、查看进度、抓取更早的动态）、「公开分享」、删除一组（删除这条收藏、删除所有视频、删除这条动态的所有媒体）、查看器的「删除此媒体」、已移除媒体的「恢复」；
  - 照常：已移除的媒体显示占位和「在原站查看」；
  - 侧栏的「采集」一栏有保存于、采集次数、占用空间、来源、最近的采集和历史的链接，没有定期更新和最近一次更新；
  - 桌面版卡片的「⋯」菜单只剩不写入的项，如「打开原文」（桌面界面）。
- **关系**：图谱、关系页、对比照常，只是没有默认的标记账号。对比页的「在收藏库中查看」照常，没有「存为收藏夹」。
- **侧栏**（桌面界面）：搜索框、结果、全站统计（与管理员的相同，包括今天的采集和更新）、公开中的收藏夹、热门话题和作者，没有进行中的更新。
- 开发模式的「删除全部」只给管理员。

### 6.3 「用户」页与邀请

管理员的「用户」页在 `/settings/admin/users`，是「管理员面板」下的一个条目（图标 `users`，说明「查看者、邀请与备注」）：

- **用户列表**：每行是昵称，旁边灰字是管理员的备注，然后是角色（管理员标「管理员」）、加入时间，以及通行密钥、已登录设备和令牌各有几个。已撤销的用户灰显，写「已撤销」。不显示最近活动。
- **操作**：「备注」、「撤销」、「删除」，管理员自己没有这些操作。确认面板写明效果：
  - 撤销：「将删除 2 个通行密钥、3 个登录、1 个令牌，他立即退出，用户保留为已撤销」；
  - 删除：「将删除这个用户和他的 2 个通行密钥、3 个登录、1 个令牌」。
- **邀请**：「邀请」按钮打开面板，填备注，然后「生成链接」。链接面板写「7天内有效，只能用一次。」，有「复制链接」和「重新生成」。未用的邀请列在用户列表下面：备注、剩余时间、「撤销」；点一行再次打开它的链接面板（令牌没有存下的只有「重新生成」）。「重新生成」先确认「原链接立即失效。」，再显示新链接。
- **邀请页** `/invite#<令牌>`：与 `/passkey` 一样不显示标签栏，不需要登录。标题「加入 Midden」，下面是昵称（空白）、通行密钥名称和「创建通行密钥」。失败时写服务端给的原因，成功后进入收藏库。（A 之后：左上角有回首页的按钮；已用的邀请由它注册的用户本人再打开时直接回到首页，其他人仍只看到「邀请链接已失效」。）

## 7. 查看者的 Agent API

### 7.1 令牌

- 每个令牌属于一个用户。查看者请求建 `rw` 令牌，`POST /v1/tokens` 答 403。有效权限的规则见第 2.1 节。
- 查看者的令牌只能用于 `/agent/v1`，在 `/v1` 上答 403。`/v1` 是网页自己的接口，形状随网页而变；这样过滤和扫描只需要覆盖一套给脚本用的接口。管理员的令牌照旧两边都能用。
- CLI 的 `midden token create` 仍为管理员创建令牌。A 不加 `--user`。

### 7.2 并发

|                        | 管理员                           | 查看者                                   |
| ---------------------- | -------------------------------- | ---------------------------------------- |
| 闸门（同时进行的请求） | 2，全部管理员令牌共用（同现在）  | 全部查看者共 2，每人 1                   |
| 读取线程通道           | `agent`：最多 2 个线程，5 秒超时 | 新通道 `viewer`：最多 1 个线程，5 秒超时 |
| 忙时                   | 503 `busy` 与 `Retry-After`      | 同样，不占管理员的名额                   |

池仍是 4 个线程。两个 agent 通道都占满时，网页还剩 1 个线程（现在是 2 个），网页通道仍然优先。如果不够，把池加到 5 个线程（每个约 60 MB）。查看者的网页请求仍走 `web` 通道：这是人在点，量很小；而查看者的脚本不能用 `/v1`。

### 7.3 `whoami`

多出 `user: {id, name, role}`。`limits.in_flight` 是自己的上限（查看者为 1），另加 `limits.lane_in_flight`，即所在通道共享的上限。

### 7.4 `docs/agent.md`

- 第 2 节：令牌属于各个用户；查看者的令牌只读，只能用于 Agent API；「the owner」改为「the admin」。
- 第 3 节：并发按通道计算（7.2）。
- 第 5 节：
  - 管理员才能用的接口标「admin only」，查看者调用它们答 403 `forbidden`；
  - 给查看者的条目没有 `tags` 和 `note`；
  - `folders` 只列公开中的收藏夹，不给 `filter`；
  - `by=tag` 只给管理员。
- 第 6、7 节：`tag:`、`tag`、`tag_mode`、`not_tag` 只给管理员；查看者使用时答 400，消息与不存在的标签相同。
- 现有测试核对接口与路由一一对应，再加一项：每个查看者不能用的接口都标了「admin only」。

## 8. 测试

### 8.1 路由扫描

新文件 `server/src/http/viewers.test.ts`，仿照 `offload.test.ts` 枚举 `createApi(...).routes` 和 agent 的路由：

- 测试里有一张表，列出查看者可调用的路由（方法加路由模式），即第 2 节中「允许」「过滤」「自己的」的那些。测试断言带 `viewers` 标记的路由集合等于这张表。新路由不在表中时测试失败，必须先归类。
- 对每个路由，参数按种子数据填写，`readOnly` 的预演带上请求体（同 offload 测试）：
  - 以查看者的会话请求 `/v1` 的每个路由：表外的必须答 403，而且没有任何写入（`library_version` 以及相关表的行数都不变）；表内的既不是 403，也不是 5xx；
  - 以查看者的令牌请求 `/agent/v1` 的每个路由，规则相同；请求 `/v1` 的每个路由都答 403。
- 同样的请求在真实的读取线程中再跑一遍，确认主体经 `ForwardedRequest` 传过去之后，仍然被拒绝或被过滤。

### 8.2 泄漏（金丝雀）

种子数据中的这些内容都是独特的字符串（`CANARY-TAG-…` 等）：标签名、备注、未公开收藏夹的名称、采集账号的名称、收藏夹查询里的标签名。另外记下全部标签 id、未公开收藏夹 id、记录 id 和采集账号 id。

对表内的每个路由，用多组参数各请求一次：`view=full`、`q` 中含公开收藏夹的 `folder:`、关系条件、详情、历史点、图谱、对比、`by` 的每个允许值。断言回答正文中没有任何金丝雀，也没有上面记下的 id。还要断言：

- 已有标签和不存在的标签，`tag:` 的回答完全相同；
- 未公开收藏夹和不存在的收藏夹，`folder:` 的回答完全相同；
- `by=tag`、`tag=` 都答 400。

### 8.3 缓存不混用

同一个列表和计数，依次以管理员、查看者、管理员的身份请求，每次的回答都与单独请求时相同。

### 8.4 邀请与登录

用 `passkeys.test.ts` 的虚拟认证器：

- 邀请注册新建一个查看者，并且已经登录；
- 同一个链接第二次使用答 403；两个并发的注册只有一个成功；
- 过期、已撤销的邀请答 403；在 `WEB_APP_URL` 以外的来源上答 403；
- 一个邀请的挑战不能用于另一个邀请或 `/passkey` 链接，反过来也不能；
- 注册选项的 `excludeCredentials` 为空，`user.id` 是新用户的 handle；
- Bot 的 `/passkey` 照旧给管理员添加通行密钥，不动邀请；
- 注册和查看者的通行密钥增删不发 Bot 消息；
- 还有效的邀请每次列出都给出同一个链接；数据库里没有明文的令牌（任何编码），密文只在自己的行、用派生的密钥打开；重新生成后旧链接（及它取到的选项）立即失效，新的从现在起 7 天有效；
- 邀请页的检查和选项都不含邀请的备注，昵称必填；
- 备注只有管理员能改、能看到：查看者能到达的路由都不含任何备注（`viewer-leaks.test.ts` 的金丝雀），改昵称不动备注，令牌不能改昵称。

### 8.5 撤销与删除

- 撤销之后，该用户的 Cookie 和令牌都答 401，通行密钥登录失败，会话行和令牌行都已删除，用户行带着 `revoked_at` 留下；
- 删除之后同样立即失效，用户行和他的会话、通行密钥、令牌都不在了，他用过的邀请 `used_by` 为空；
- 不能撤销或删除管理员；没有改角色的接口；`users_admin` 拒绝第二个管理员；
- 查看者建 `rw` 令牌答 403；
- 查看者只看到、只能撤销自己的会话、通行密钥和令牌，别人的 id 答 404。

### 8.6 迁移

用 `migratedBefore('users')`：

- 已有的会话、通行密钥、令牌（包括用量）都归管理员；
- 迁移后旧 Cookie 照常通过，旧通行密钥照常登录（user handle 不变），旧令牌和未用的 `/passkey` 链接照常可用；
- `users` 只有一行，是管理员。

### 8.7 Agent API

- 查看者令牌的闸门和通道：第三个请求答 503 `busy`，不占管理员的名额；
- `whoami` 带 `user`；
- 文档测试（7.4）。

### 8.8 网页

Playwright 测试：

- e2e 的模拟接口给出查看者的 `/v1/session`：没有采集标签、没有「我的整理」、没有删除和更新；收藏夹一行只有公开的；设置只有「账号」「通行密钥」「API令牌」「关于」；
- 邀请页用虚拟认证器完成注册。

## 9. 上线

### 9.1 提交顺序

每个提交都能单独通过测试、单独部署。第 3 个提交之前不可能出现查看者，所以前两个对使用者没有可见的变化：

1. `feat(server)`：`users`、`invites`；会话、通行密钥、令牌加 `user_id`；`Env.principal` 和转发的主体；`ownerOnly` 拆成 `adminSession` 和 `sessionOnly`。行为对管理员不变。附迁移测试。
2. `feat(server)`：`viewers` 标记与默认拒绝（`/v1` 和 `/agent/v1`）、查看者令牌只用于 `/agent/v1`、`ReadContext.principal` 和源头过滤、拒绝标签参数与 `tag:`、只认公开的收藏夹、`/v1` 的 `folder=`、`perspectives` 不标 `own`。附路由扫描、金丝雀和线程转发的测试。查看者在这时只存在于测试中。
3. `feat(server)`：邀请、注册新建查看者、每个用户的 handle 和 `excludeCredentials`、用户的列表、改名、撤销与删除。
4. `feat(server)`：Agent API 的查看者通道和闸门、`whoami` 的 `user`、只读令牌的限制、`docs/agent.md`。
5. `feat(web)`：`/v1/session` 的用户与 `can`，导航、标签栏、设置按能力显示，隐藏写入控件，只显示公开中的收藏夹，收藏夹页的缩小。
6. `feat(web)`：「用户」页、邀请面板、邀请页，附虚拟认证器的 e2e。
7. `docs`：架构的「认证」「Agent API」「网页导航」，运维的「网页登录」「API 令牌」。

按惯例合并成一两次推送：1 到 4 一次，5 到 7 一次，或者全部一次。

`GET /v1/collections/aggregate` 在源头过滤的提交时还不存在（桌面界面）。加上时它要经由 `/v1` 列表的 `listQuery`（拒绝标签参数、只认公开的 `folder=`），`by=tag` 对查看者答 400，并写进 `viewers.test.ts` 的表。

查看者在 Agent API 上给 `tag_mode` 时答 400（`Unknown parameter: tag_mode`）：他没有标签，`tag_mode` 无从说起，也不泄露什么。

实际的服务端分成五个提交，顺序与上面略有不同：数据模型与迁移；主体、守卫与 `viewers` 标记；邀请与用户管理；源头过滤；Agent API。邀请比源头过滤先上线，所以 `viewers` 标记在第 2 个提交中只加在 `/v1/session` 和自己的凭据（以及 Agent API 的 `whoami`）上，收藏库的读取等到源头过滤的提交才对查看者开放：中间部署的版本里，查看者即使已经注册，也读不到收藏库。

通行密钥的添加与改名曾经接受令牌（风险 7），已另行修复，不在这几个提交中。

### 9.2 依赖

- **P3.4**：`folder:` 展开时按管理员的身份编译（5.3）；`/v1/folders` 不给查询文本；`parsed` 不展开 `folder:`。P3.4 先合入时，第 2 个提交在它之上做；后合入时，P3.4 要遵守这三条。
- **桌面界面**：`/collections/aggregate` 的 `by=tag`；侧栏中进行中的更新、卡片的「⋯」、历史页的三个标签都按 `can` 显示。

### 9.3 迁移的风险

- 迁移重建三张小表，在一个事务里。失败就回滚，服务不启动，自动部署换回原来的版本。
- 成功之后，旧版本的代码插入会话时没有 `user_id`（NOT NULL），会失败。所以部署之后要退回，必须连同数据库快照一起退。部署脚本的不健康回滚本来就是这样做的。
- 停机时间与普通部署相同，不需要离线维护。

### 9.4 管理员怎样试

在生产上试即可，试完删除这个用户。

1. 在 `WEB_APP_URL` 的域名上打开「设置 → 管理员面板 → 用户 → 邀请」，备注写「测试」，复制链接。
2. 在另一个浏览器或浏览器的另一个配置中打开链接。共用同一个钥匙串也没关系：user handle 各不相同，会多出一个「测试」的通行密钥，不会覆盖自己的。
3. 注册之后检查：导航没有「采集」；详情页没有「我的整理」、更新和删除；收藏夹一行只有公开的；设置只有三个分区。
4. 在这个查看者身份下建一个只读令牌，然后：
   - `curl …/agent/v1/whoami` 看到 `role: "viewer"`；
   - `q=tag:任意` 答 400；
   - `/agent/v1/tags` 答 403；
   - `/v1/collections` 用这个令牌答 403。
5. 回到管理员：「用户」页显示「测试」。撤销他：第二个浏览器的下一个请求就回到登录页，令牌答 401，列表中他显示为「已撤销」。再删除他，列表中不再有他。
6. 在钥匙串或密码管理器里删掉「测试」的通行密钥。服务端已经删除了它，但认证器还会在登录时列出它，选它会答「找不到这个通行密钥」。

### 9.5 回退

- **部署不健康**：自动换回快照和旧版本，与现在相同。
- **部署之后发现问题**：优先修复后往前部署。确实要退回旧版本时，用部署快照，快照之后的写入会丢失。
- **只想停用查看者**：在「用户」页撤销或删除他们，撤销未用的邀请，立即生效，不用部署。

## 10. B：共享的池

所有者 2026-12-03 决定了 B 的做法（第 11.3 节，Q117 到 Q147）。B 不是「每个用户一个收藏库」，而是：所有用户都采集进同一个共享、去重的池，每个人用自己的标签、备注和收藏夹整理。本节按这些决定写，仍待定的问题见第 11.4 节。

### 10.1 概要

- **角色**：管理员（仍只有一个，就是所有者）与用户。A 的查看者都成为用户，可以采集（Q117）。
- **池**：只有一个收藏库，就是现在的 `library`。任何人采集的内容都进入它；所有用户看到、搜索的都是整个池（Q118、Q124）。没有「保存到我的收藏库」「移出我的收藏库」，不想看的内容用筛选排除。
- **整理**：标签、备注、收藏夹按用户分开，只有本人看得到，管理员也看不到（Q127）；管理员公开中的收藏夹也不在用户的收藏夹里（Q132）。
- **采集**：每个用户都能采集、更新、设定期更新（每人最多 20 个，间隔至少 1 小时，管理员不受这两个限制，Q120、Q133）；用管理员添加的公共账号，或自己的个人账号（Q119）。普通用户在队列中同时最多 2 个采集任务，管理员不限（Q136）。
- **删除**：只有管理员能删除内容（从池中删除、删除媒体、删除所有视频、删除全部），用户不能（Q128）。
- **记录发起者**：每次采集都记下是谁发起的；每条内容有「添加者」（Q129）。
- **不做**：额度和按用户计算的用量（Q121）；受保护内容的按用户授权（Q122）；用户的公开分享（Q123）；定期更新的通知（现在没有，也不加）。

| 能做的                                             | 管理员                                                     | 用户                                 |
| -------------------------------------------------- | ---------------------------------------------------------- | ------------------------------------ |
| 看、搜索整个池                                     | 允许                                                       | 允许                                 |
| 采集、更新（网页、Bot；第 3 步起也可用 Agent API） | 允许                                                       | 允许，发起者是自己                   |
| 定期更新                                           | 自己的，不受个数和间隔的限制；可以暂停、修改、删除任何人的 | 自己的，最多 20 个，间隔至少 1 小时  |
| 标签、备注、收藏夹                                 | 自己的                                                     | 自己的                               |
| 采集账号                                           | 添加公共账号；也可有个人账号                               | 用公共账号；添加、管理自己的个人账号 |
| 删除内容                                           | 管理员会话                                                 | 拒绝                                 |
| 公开分享                                           | 允许                                                       | 拒绝                                 |
| 用户与邀请、管理员面板                             | 管理员会话                                                 | 拒绝                                 |
| 全站的记录与定期更新                               | 切换到「全站」查看，带发起者                               | 拒绝（Q147）                         |

### 10.2 数据模型

| 表                                                                                                                                                                       | B 的变化                                                                                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `users`                                                                                                                                                                  | `role` 的 `viewer` 改为 `user`（第 2 步）。`users_admin` 不变                                                                                                                                               |
| `library`                                                                                                                                                                | 仍是全局的池，一条内容一行。加 `added_by`（添加者）。`note` 移到 `notes`。`created_at` 仍是保存时间，即进入池的时间。`provider_id`、`connection_id`、`adapter_id` 仍是第一次保存时的来源，刷新怎样用见 10.5 |
| 新 `notes`                                                                                                                                                               | 主键 (`user_id`, `collection_id`)，`note`；两个外键（`users`、`library`）都级联删除                                                                                                                         |
| `note_search`                                                                                                                                                            | 加 `user_id`，唯一键改为 (`user_id`, `collection_id`)；触发器从 `library` 移到 `notes`。`note_fts`、`note_cjk` 仍按 `id`                                                                                    |
| `tags`                                                                                                                                                                   | 加 `user_id`（外键级联），名称在用户内唯一                                                                                                                                                                  |
| `collection_tags`                                                                                                                                                        | 不变：标签属于谁，打上的标签就属于谁                                                                                                                                                                        |
| `folders`                                                                                                                                                                | 加 `user_id`（外键级联），名称在用户内唯一。保存的查询在所有者的命名空间中解释                                                                                                                              |
| `watches`                                                                                                                                                                | 加 `user_id`（外键级联）。第 2 步把 `watches_collection` 改为 (`user_id`, `collection_id`) 唯一：两个用户可以各自定期更新同一个账号                                                                         |
| `submissions`、`identity_requests`、`updates`                                                                                                                            | 加 `user_id`：发起者。第 2 步为列出自己的记录另加 (`user_id`, `created_at`, `id`) 的部分索引，条件同 `submissions_records`                                                                                  |
| `captures`                                                                                                                                                               | 加 `user_id`：建立这次抓取的提交的发起者，即这一版是谁采集的                                                                                                                                                |
| `jobs`                                                                                                                                                                   | 第 2 步加 `user_id`（任务的发起者，从它的提交或更新来），普通用户同时运行的采集任务不超过 2 个（10.5）                                                                                                      |
| `connections`、`account_selections`                                                                                                                                      | 已经按用户（迁移 `account_scopes`），不变                                                                                                                                                                   |
| `shares`                                                                                                                                                                 | 不变（分享只归管理员）                                                                                                                                                                                      |
| `collections`、`catalog`、`revisions`、`entities`、`entity_versions`、`assets`、`blobs`、`follow_edges`、`relation_fetches`、`collection_states`、话题、提及与域名的旁表 | 全局，不变                                                                                                                                                                                                  |

整理用的表（`notes`、`tags`、`folders`、`watches`）随用户删除。记下发起者和添加者的列不加外键，与 `connections.user_id` 相同：用户删除后，记录、版本和池中的内容都留下，显示为「已删除的用户」。

发起者：

| 入口                                               | 发起者                                       |
| -------------------------------------------------- | -------------------------------------------- |
| 网页、Agent API 的采集、更新、重试                 | 请求的主体                                   |
| Bot（发链接、转发频道动态、按钮）                  | 发消息的人：管理员，或绑定了 Telegram 的用户 |
| 更新的每一项                                       | 更新的发起者                                 |
| 定期更新                                           | 定期更新的所有者                             |
| 时间线的成员、续页、关联内容的展开、按用户名的识别 | 继承上级的提交                               |
| 维护（补下载媒体、补头像等）                       | 系统（`NULL`，显示「系统」）                 |

- **添加者**（`library.added_by`）：在 `submit` 插入 `library` 行的同一个事务里写下，是这次提交的发起者；之后不变。被管理员删除的内容又被采集进来时，是新的一行、新的添加者。
- **这一版是谁采集的**（`captures.user_id`）：建立抓取的提交的发起者。别的提交加入进行中的同一个抓取（`captures_one_active`），或者直接用足够新的已存内容，都不改它，历史中的一个点只显示一个人。
- 10 分钟的去重只看最近一次抓取的时间，不管是谁发起的（10.6）。
- 已有的数据都算管理员的（Q129）。

### 10.3 迁移

第 1 步的一个迁移（`per_user_organisation`），一个事务：

1. 建 `notes`，把 `library.note` 非空的行以管理员的名义复制过去；重建 `note_search`（加 `user_id`）和它的触发器，触发器从 `library` 移到 `notes`；删掉 `library` 上关于备注的触发器，再删 `note` 列。
2. `library` 加 `added_by`，填管理员。
3. `tags`、`folders` 重建，加 `user_id`，都填管理员，唯一键改为按用户。id 不变，所以收藏夹的查询（按 id 写标签和收藏夹）、`shares` 都不用改。
4. `watches`、`updates`、`identity_requests`、`submissions`、`captures` 加 `user_id`，填管理员。

迁移在事务中运行，外键一直有效，`PRAGMA foreign_keys=OFF` 不起作用：删除旧的 `tags`、`folders` 会级联删除引用它们的行（`collection_tags`；收藏夹的 `watches`，连带把它们开始的 `updates.watch_id` 置空；`folder_counts`）。所以这些行先复制到临时表，重建后再放回。drizzle-kit 生成的重建语句不能用，迁移是手写的。

`captures` 和 `submissions` 是大表，填管理员要重写每一行。在开发库副本（6 万条收藏、6 万次抓取与提交）上，这个迁移用时 0.26 秒，WAL 增长约 44 MB；`collection_tags` 全部保留，外键与完整性检查都通过。`ALTER TABLE` 加的列不能是 NOT NULL 而没有常量默认值，所以这几列在表结构上可空。

角色改名（`viewer` 改为 `user`）、`watches_collection` 改为按用户唯一、列出自己记录的索引、`by:` 的索引都等到第 2 步：第 1 步用不到它们。

迁移之后，现有的标签、备注、收藏夹、定期更新都属于管理员；管理员的界面和回答与迁移前相同，公开中的收藏夹回答也相同。

### 10.4 按用户的整理与查询语言

命名空间：一个主体的标签、备注、收藏夹，就是 `user_id` 等于这个用户的那些行。第 5.4 节的规则不变：看不到的与不存在的回答相同，只是 A 中查看者的命名空间是空的，B 中是本人的。

| 词或参数                                                | B 中                                                                                                                                                                          |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tag:`、`-tag:`、`tag=`、`not_tag=`、`by=tag`           | 只认自己的标签。别人的标签名或 id 与不存在的相同：400 `Unknown tag …`。两个用户可以各有一个同名标签                                                                           |
| 作者账号的标签覆盖动态（`taggedSQL`）                   | 只看自己给作者账号打的标签                                                                                                                                                    |
| `note:`、搜索读备注                                     | 只读自己的备注（`note_search` 加 `user_id = :u`）。`searchesNotes` 改为「本人，会话或令牌」：管理员和用户相同；系统主体和收藏夹自己的查询仍不读                               |
| `folder:`、`folder=`                                    | 只认自己的收藏夹（Q132）：管理员公开中的收藏夹对用户与不存在的相同，公开链接照常。收藏夹保存的查询在收藏夹所有者的命名空间中编译                                              |
| `saved:`、`saved-since:`、`saved-until:`、`sort=saved`  | 进入池的时间，对所有人相同                                                                                                                                                    |
| 新 `by:`                                                | 第 2 步：只有 `by:me`（添加者是自己的内容，「我采集的」）和 `-by:me`，没有 `by:<用户>`（Q131：昵称可以改，也不唯一）。用新索引 `library(added_by, created_at, collection_id)` |
| `from:`、`rel:`、话题、提及、域名、语言、关系、`state:` | 全局，不变                                                                                                                                                                    |

收藏夹所有者的命名空间：现在 worker 的收藏夹计数、更新的展开和公开页都以 `SYSTEM` 编译收藏夹的查询。`SYSTEM` 的 `userId` 是空串，按用户查标签就什么也找不到，所以改为「以某个用户的名义的系统主体」（如 `systemFor(userId)`）：编译收藏夹时用收藏夹的 `user_id`，公开页用分享的收藏夹的所有者（管理员）。它仍是显式写出、不读备注的。

缓存：

- 计数缓存（第 5.5 节）的键：回答随用户而变的地方，规范形式里本来就有用户。标签和收藏夹按 id 写，各人的 id 不会撞；读备注时 `filter.notes` 是读谁的备注（用户 id），`QueryExtra.key` 多一行 `notes:<用户 id>`。第 2 步的 `by:me` 也要这样，在规范形式里写成用户 id。
- `library_version` 仍是全局的一个。任何用户打标签都会让所有人的计数和所有收藏夹的 `folder_counts` 失效；标签的变动远少于采集，先接受，用户多了再像旧设计那样拆出按用户的版本。
- `folder_counts` 仍按收藏夹，以所有者的命名空间计算。
- Agent API 的翻页指纹加用户 id。

`applied`、`parsed` 只回显自己的标签和收藏夹，规则与第 5.4 节相同。

### 10.5 用户的采集

- **账号**：采集用 `selectedConnection(db, 平台, 发起者)`：先看发起者自己的选择（匿名、公共账号或个人账号，Q174），没有可用的就用第一个可用项（Q175）。各入口把发起者传进去，现在它们都默认管理员。个人账号只用于本人发起的采集（Q119）。
- **刷新的来源**：现在刷新一条内容用的是它第一次保存时的来源（`library.connection_id`；抓取更早的动态用上一页的 `connection_id`），B 中那可能是别人的个人账号。规则：来源是公共账号、匿名，或发起者自己的个人账号时照用；否则用发起者的选择。受保护账号的内容（`subject_protected`）没有能用的账号时，这一项跳过（`account`，「没有可用的账号」），不匿名去抓：匿名的请求会得到「不存在」，可能被记成原站已删除。
- **合并**：同一条内容、同一个账号（或都是匿名）的请求，不论谁发起，仍合并到同一个进行中的抓取（`captures_one_active`）；不同的个人账号各抓各的。
- **限流**：已经按账号区分。公共账号和 `fxtwitter:public` 的额度由全体用户共用，管理员自己的采集也会因此等待（风险见第 11.1 节）。
- **记录**：「采集」页列出自己发起的记录（新索引）。管理员的「采集」页上另有一个切换，改为看全站的记录，每条带发起者（Q140、Q147，`GET /v1/captures?scope=all`）；全站视图中别人的收藏夹更新不写收藏夹的名称（它只属于本人，管理员也看不到，Q127），写「收藏夹」。管理员的「后台任务」页给每个任务写上发起者（Q147）。两个人的提交合并到同一个抓取时，各自的记录都显示它的进度。
- **停止**：一个抓取上有几个用户的提交时，停止只撤出停止的人自己的提交，抓取照常给其他人进行；只剩他的提交时才像现在这样停止抓取（Q141）。
- **队列**：普通用户同时运行的采集任务最多 2 个，管理员和维护不限（Q136）：`jobs.user_id` 记下任务的发起者，领取任务时跳过已有 2 个任务在运行的用户的任务，它们仍是 `available`，排在后面的别人的任务先运行。排序仍按来源（手动、更新、定期更新、维护）。
- **公共账号**：不另加限制（Q137）；现在有这类限制的只有 Telegram。用户能看到公共账号的名称和平台上的用户名（Q143）。
- **全站统计**：今天开始的采集和更新仍是全站的数量。

### 10.6 定期更新

- 每个用户各有自己的定期更新（`watches.user_id`）。普通用户 `PUT /v1/watches` 新建时检查：本人已有 20 个时答 400「最多 20 个定期更新」；间隔短于 1 小时答 400（Q120）。管理员不受这两个限制，现有的定期更新照旧（Q133）。
- 运行时以所有者为发起者：用所有者的账号，收藏夹的查询在所有者的命名空间中展开。
- **去重**：定期更新（`updates.origin = 'watch'`）轮到一项时，如果这一项在 10 分钟内被任何人（包括管理员）抓取过，就跳过，记新的跳过原因 `recent`，显示「10 分钟内已更新」。依据是这条内容最近一次抓取的时间（`captures_collection` 索引，一次查找）；进行中的抓取算已更新，失败的不算（Q138）。管理员的定期更新同样去重（Q133）。手动的更新从不跳过。一次运行不限项数（Q135）。
- **全站列表**：定期更新的列表与「采集」页一样，默认是自己的，管理员切换后是全站的（`GET /v1/watches?scope=all`，只给管理员，Q147）：目标、间隔、下次运行、最近一次的结果、所有者的昵称；别人的收藏夹只写「收藏夹」。管理员在全站列表中可以暂停、修改、删除任何人的定期更新（Q134）。
- 用户被撤销或删除时，这个用户的定期更新不再运行：撤销时停用（`enabled = false`），删除时随之删除（Q134）。
- 不发通知：定期更新现在没有通知，B 也不加。

### 10.7 守卫与路由

第 2 步把角色和守卫改成：

- `sees(principal)`：用户与管理员一样能看到标签、备注、记录、采集账号，但都只限自己的（采集账号是公共的加上自己的；管理员另有记录和定期更新的全站视图）；`allFolders` 改为「自己的收藏夹」，管理员也只看自己的，查看者「只看公开中的收藏夹」的规则随查看者一起去掉（Q132）。`wholeLibrary` 不变。
- `writes(principal)`：用户的网页会话可以写入（采集、更新、整理、自己的定期更新和账号）。用户的令牌在第 2 步仍只读、只能用于 `/agent/v1`；第 3 步开放 `rw` 令牌和 `/v1`（Q130）。
- `abilities`：用户为 `{ capture: true, organize: true, share: false, delete: false, admin: false }`。
- 路由标记 `viewers` 改名（如 `members`），含义仍是「用户也可以调用」，仍是白名单。删除类、分享、管理员面板仍不带它。
- **自己的**：凡是接受标签、收藏夹、定期更新、记录、任务、个人账号 id 的路由，别人的 id 都答 404，与会话和令牌的管理相同。

`/v1` 中变化的路由（其余与第 2.3 节相同，「查看者」一栏换成「用户」）：

| 接口                                                                                              | 管理员                                    | 用户                               | 说明                                                                     |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------ |
| `GET /v1/tags`、`PATCH /v1/tags/:id`                                                              | 自己的                                    | 自己的                             |                                                                          |
| `DELETE /v1/tags/:id`                                                                             | 自己的，会话                              | 自己的，会话                       | 删的是自己的整理，不是内容                                               |
| `GET /v1/collections/:id/annotation`、`PATCH …/annotation`                                        | 自己的                                    | 自己的                             | 「我的整理」：自己的标签和备注                                           |
| `GET /v1/folders`                                                                                 | 自己的                                    | 自己的                             | 不再列出管理员公开中的收藏夹（Q132）                                     |
| `POST /v1/folders`、`PATCH /v1/folders/:id`                                                       | 自己的                                    | 自己的                             |                                                                          |
| `DELETE /v1/folders/:id`                                                                          | 自己的，会话                              | 自己的，会话                       | 公开中的收藏夹被删除时取消分享，与现在相同                               |
| `GET /v1/collections`、`…/count`、`…/aggregate`、`GET /v1/query/suggest`                          | 允许                                      | 允许                               | 标签参数、`by=tag`、`kind=tag` 都按自己的                                |
| `POST /v1/captures`                                                                               | 允许                                      | 允许                               | 发起者是自己                                                             |
| `GET /v1/captures`、`GET /v1/captures/:id`、`…/members`                                           | 自己的；`scope=all` 全站                  | 自己的；`scope=all` 答 403         | 全站视图带发起者（Q140、Q147）                                           |
| `POST /v1/captures/:id/retry`、`…/retry-failed`、`…/pages`、`…/stop`                              | 自己的                                    | 自己的                             | 停止只撤出自己的提交（Q141）                                             |
| `POST /v1/updates`、`POST /v1/updates/preview`                                                    | 允许                                      | 允许                               | 目标：池中的内容、自己的收藏夹、多选                                     |
| `POST /v1/updates/:id/pause`、`…/resume`、`…/continue`；`GET /v1/jobs/:id`                        | 自己的                                    | 自己的                             |                                                                          |
| `GET /v1/collections/:id/update`、`…/availability`                                                | 允许                                      | 允许                               | 只给自己的定期更新和自己最近的一次更新                                   |
| `GET /v1/accounts`、`PUT /v1/accounts/selection`                                                  | 允许                                      | 允许                               | 公共的（名称和用户名，Q143）和自己的；用户只能选自己的个人账号或「共享」 |
| `POST /v1/accounts`、`/v1/account-logins…`                                                        | 允许                                      | 只能添加个人账号                   | 用户给 `scope: 'shared'` 答 403                                          |
| `POST /v1/accounts/:id/check`、`DELETE /v1/accounts/:id`                                          | 公共的和自己的                            | 自己的                             | 删除的是凭据，不是内容                                                   |
| `GET /v1/watches`、`PUT /v1/watches`、`PATCH /v1/watches/:id`                                     | 自己的，不受上限；任何人的（`scope=all`） | 自己的，有上限；`scope=all` 答 403 |                                                                          |
| `DELETE /v1/watches/:id`                                                                          | 任何人的，会话                            | 自己的，会话                       |                                                                          |
| `POST /v1/watches/:id/pause`、`…/resume`（或 `PATCH` 的 `enabled`）                               | 任何人的                                  | 自己的                             | 管理员管理别人的定期更新（Q134）                                         |
| 删除类（第 2.3 节「删除」）、`/v1/shares…`、`GET /v1/library`、实例、存储、队列、域名、用户、邀请 | 不变                                      | 拒绝                               |                                                                          |

`/agent/v1`：条目的 `tags`、`note` 是自己的；`GET /tags`、`GET /watches`、`GET /jobs`、`GET /updates/:id` 只给自己的；`GET /folders` 只列自己的（Q132）；`GET /capture-accounts` 列公共的和自己的；`GET /shares` 仍只给管理员；用户的写入在第 3 步开放（Q130）。`docs/agent.md` 随之改「admin only」的标注。

### 10.8 网页

| 界面                    | 用户                                                                                                                                   | 管理员（与现在相比）                                                                 |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| 导航                    | 有「采集」                                                                                                                             | 不变                                                                                 |
| 左下角身份              | 第二行写「用户」                                                                                                                       | 不变                                                                                 |
| 收藏库的筛选            | 「标签」一节是自己的标签；新的「添加者」一节只有「我采集的」（`by:me`）与排除它（`-by:me`）                                            | 同样                                                                                 |
| 收藏夹一行              | 只有自己的收藏夹，有「存为收藏夹」；没有管理员公开中的（Q132）                                                                         | 不变                                                                                 |
| 多选的「⋯」             | 比较关系、更新、打标签；没有删除一组                                                                                                   | 不变                                                                                 |
| 收藏详情                | 「我的整理」、「更新」一组（更新、定期更新、查看进度、抓取更早的动态）；没有删除一组和「公开分享」，查看器没有「删除此媒体」           | 不变                                                                                 |
| 详情侧栏「采集」        | 添加者（写法同历史）、保存于、采集次数、占用空间、来源、自己的定期更新                                                                 | 多一行添加者                                                                         |
| 历史                    | 每个点写由谁采集：本人写「我」，别人写他现在的昵称（显示时读出，不存下当时的），删除了的用户写「已删除的用户」，维护写「系统」（Q131） | 同样                                                                                 |
| 「采集」页              | 自己的记录                                                                                                                             | 页上的切换改为全站的记录，带发起者（Q140、Q147）                                     |
| 设置 → 采集账号         | 公共账号只能选用；个人账号可以添加、检查、删除。添加时写明「用它采集到的内容，所有用户都能看到」                                       | 添加时可选公共或个人，与现在相同                                                     |
| 设置 → 定期更新         | 自己的，标出「已用 n / 20」                                                                                                            | 自己的，不受上限；「全站」切换，全站视图中可以暂停、修改、删除任何人的（Q134、Q147） |
| 设置 → 采集账号（公共） | 列出公共账号的名称和用户名（Q143），只能选用                                                                                           | 不变                                                                                 |
| 「用户」页              | —                                                                                                                                      | 角色写「用户」；不显示用量（Q121）                                                   |

### 10.9 删除、撤销与删除用户

- 用户不能删除内容（Q128）：从池中删除、删除媒体、删除所有视频、开发模式的删除全部都仍是 `adminSession`。用户能删的只有自己的整理（标签、收藏夹、清空备注）、自己的定期更新和个人账号，它们不是池中的内容。
- 管理员从池中删除一条内容，`collection_tags`、`notes`、指向它的 `watches` 随之删除，包括其他用户的；用户不会收到说明。「同时删除关联的动态」的保留规则 `annotated` 算所有用户的标签和备注（Q139）：管理员能看出「有人整理过」这一条，看不到是什么。第 1 步已经这样实现。
- 池的回收不变：没有任何 `library` 行再引用的内容记下 `unreferenced_at`，由维护删除。
- **撤销用户**：与 A 相同，另外停用这个用户的定期更新（Q134），撤销其个人账号（已实现）。标签、备注、收藏夹留下。
- **删除用户**：另外删除这个用户的标签、备注、收藏夹、定期更新（外键级联），个人账号撤销。其采集进池的内容、记录和版本留下，添加者与发起者显示为「已删除的用户」。

### 10.10 分享、Bot 与通知

- **分享**：只有管理员（Q123）。公开页编译收藏夹时用所有者（管理员）的命名空间（10.4），回答与现在相同。
- **Bot**：
  - 绑定了 Telegram 的用户（`telegram_bindings`）可以把链接发给 Bot，或转发频道的动态，以自己为发起者采集（`commands.ts` 现在对非管理员的 `save` 答「不支持」，改为允许）；完成时 Bot 在本人的聊天中回复，与现在给管理员的相同（`telegram_deliveries` 按聊天投递）。
  - 群组中与管理员现在相同（Q142）：@Bot 并带上链接，或回复一条带链接的消息并提到 Bot，以自己为发起者采集，结果回复在群组中。
  - 消息上的按钮（停止、采集整个频道）作用于本人发起的采集。转发频道动态后的「每天更新这个频道」按钮已对所有人去掉，定期更新只在网页中设置。
  - 未绑定的人照旧不回答。
- **通知**：不加定期更新的通知（现在也没有）。存储提醒、部署等运维通知仍只发给管理员。

### 10.11 贡献者扩展（#30）与采集节点（#81）

贡献者扩展：

- 令牌加第三种权限 `ingest`，绑定用户，只能调用 ingest 接口（如 `POST /ingest/v1/x/graphql`），提交网页加载到的原始 GraphQL 响应。
- 服务端用 X 平台的代码解析，走同一条采集链路，来源为 `extension`。
- 存储之前去掉与贡献者本人有关的字段：贡献者自己的 `favorited`、`bookmarked`、`following`、`followed_by` 等。
- 内容进入池，发起者和添加者是贡献者（Q125），没有「贡献者自己的收藏库」。另记下令牌（`captures.token_id`），需要时可以按贡献者或令牌回退：删除他的抓取，以及只由这些抓取产生的版本；共享的版本保留。

采集节点：

- 节点是单独的主体（`nodes` 表，可以属于某个用户），不是用户。节点只执行任务：任务的发起者仍是提交它的用户，执行它的节点另记在 `captures.node_id`。节点自己找来的内容，发起者是节点所属的用户。
- 节点用 `collect` 权限的令牌租用任务、提交结果。
- 媒体用预签名的 PUT 直接传到 R2（键是内容哈希），服务端先用 HEAD 核对大小和哈希，再记下。
- 会话放在节点本地还是集中存放，即已有的 Q27。

### 10.12 上线步骤

分三步（Q126、Q130）。每个提交都能单独通过测试、单独部署。

**第 1 步：数据模型与迁移**。对管理员行为不变，查看者仍只读。

- 范围：10.3 的迁移；标签、备注、收藏夹的读写都按主体的命名空间（`notes` 代替 `library.note`，`tags`、`folders` 按 `user_id`；列表的 `tag=`、`not_tag=` 中别人的 id 当作不存在）；`systemFor(userId)` 代替以 `SYSTEM` 编译收藏夹，`SYSTEM` 本身不属于任何用户；读备注记下读谁的；各入口写下发起者（`submissions`、`captures`、`updates`、`identity_requests`、`watches`）和添加者，继承规则按 10.2；`selectedConnection` 收到发起者；分享、更新、定期更新只接受自己的收藏夹。顶层的请求没有给出发起者时算管理员（现在只有他采集），第 2 步去掉这个默认，让每个入口都必须给出。
- 路由与守卫：不变，路由扫描的表不变。查看者在这一步仍只读，`sees`、`writes`、`abilities` 不变。
- 网页：不变。只有管理员一个人采集，添加者和「由谁采集」等第 2 步再显示。
- 测试：
  - 迁移（`migratedBefore`）：已有的标签、备注、收藏夹、定期更新都归管理员，id 不变，引用它们的行（`collection_tags`、收藏夹的定期更新与它们开始的更新、`folder_counts`）都在；添加者和发起者都是管理员；备注的搜索与索引与迁移前一致，触发器跟着 `notes`；
  - 两个用户之间的金丝雀（`http/user-namespaces.test.ts`）：给第二个用户建同名的标签和收藏夹、自己的标签、备注和收藏夹（带独特字符串）。管理员的网页接口和 Agent API（列表、计数、补全、收藏夹、标签、整理、条目、聚合）不含它们，`tag:<同名>` 只选中管理员的；以第二个用户读（按名称的读取、列表、补全），也不含管理员的；别人的标签和收藏夹在 `tag:`、`folder:`、`tag=`、`folder=` 中与不存在的回答相同，改名、删除、打标签、分享、更新、定期更新都答 404；一方的写入不动另一方的；同一条件交替以两人读，计数各自正确；
  - 发起者的继承：成员、续页、关联展开、按用户名的识别、更新的每一项、定期更新；加入进行中的抓取不改 `captures.user_id`；添加者在后来的采集中不变；
  - 现有的测试全部通过。
- 风险：大表填 `user_id` 的用时（10.3）；`note_search` 和它的触发器重建后，备注的搜索要与迁移前一致；漏传发起者的入口会默认成管理员，第 1 步这就是对的，第 2 步去掉默认值，由路由的测试检查每个入口记下的发起者；删除 `tags`、`folders` 重建时会级联删除引用它们的行，迁移先把这些行移开再放回，迁移测试逐张表核对。

**第 2 步：用户采集**。

- 范围：一个迁移（`viewer` 改为 `user`，`watches_collection` 按用户唯一，`jobs.user_id`，列出自己记录的索引，`library(added_by, …)` 的索引）；`by:me`（10.4）；查看者「只看公开中的收藏夹」去掉（Q132）；队列中普通用户最多 2 个采集任务（Q136）；停止只撤出自己的提交（Q141）；管理员的记录与定期更新的全站视图和「后台任务」的发起者（Q140、Q147）和管理员管理任何人的定期更新（Q134）；顶层请求必须给出发起者（去掉第 1 步的默认）；`sees`、`writes`、`abilities` 的新映射和改名的路由标记（10.7）；自己的行之外答 404；采集账号的范围（用户只能添加个人账号）；刷新来源的规则（10.5）；定期更新的上限（只对普通用户）、去重（`recent`，进行中的算、失败的不算）（10.6）；Bot 的 `save` 与转发对绑定的用户开放（10.10）；撤销用户时停用定期更新；`docs/agent.md` 和架构文档的「认证」「采集账号」「Telegram Bot」「Agent API」。
- 网页：10.8。
- 测试：
  - **路由扫描**（`viewers.test.ts` 改为用户）：表中给每个路由标出管理员与用户的分类（允许、自己的、拒绝）；以用户的会话请求 `/v1` 的每个路由，表外的答 403 且没有写入；删除类、分享、管理员面板都在表外；
  - **两个用户之间的金丝雀**（扩展 `viewer-leaks.test.ts`）：用户 A 的标签名、备注、收藏夹名与查询、定期更新、记录 id、个人账号的名称和 id 都是金丝雀；以用户 B 的会话和令牌按第 8.2 节的各组参数请求表内的每个路由，回答中不出现任何一个。还要断言：A 的标签名或 id、A 的收藏夹，对 B 的回答与不存在的相同；`note:` 加 A 备注里的词对 B 什么也找不到；反过来，管理员的回答也不含用户的整理；
  - **缓存**：A、B 各有一个同名标签，依次以 A、B、A 的身份请求同一个 `tag:` 查询和 `by:me` 的列表与计数，每次的回答都与单独请求时相同；
  - **采集**：用户的采集用本人的选择；刷新一条由别人的个人账号保存的内容不用那个账号；受保护的内容没有能用的账号时跳过而不是匿名抓取；用户添加公共账号答 403；
  - **定期更新**：普通用户的第 21 个、短于 1 小时的答 400，管理员的不答；10 分钟内被别人（包括管理员）抓取过或正在抓取的项在定期更新中跳过，原因 `recent`，失败过的不跳过；手动更新同样的项不跳过；`scope=all` 只给管理员，列出所有人的，他能暂停、修改、删除别人的，别人的收藏夹没有名称，用户调用答 403；
  - **队列**：一个普通用户的第 3 个采集任务等到他的前两个结束，期间别人的任务照常运行；管理员的不受限；
  - **停止**：两个用户的提交在同一个抓取上，一人停止后抓取照常为另一人进行；
  - **记录**：只有自己的；管理员的 `scope=all` 是全站的，带发起者，别人的收藏夹更新没有名称，用户调用答 403；「后台任务」的任务带发起者；
  - **收藏夹**：用户的 `/v1/folders`、`folder=`、`folder:` 都没有管理员公开中的收藏夹，与不存在的相同；
  - **Bot**：绑定的用户发链接、转发频道动态，发起者是本人，完成后回复到本人的聊天；在群组中 @Bot 带链接，以本人采集，结果回复在群组中；运维通知只发给管理员；
  - **删除**：用户调用每个删除类路由都答 403；管理员删除内容后，用户在它上面的标签和备注随之消失，不报错；
  - **撤销与删除用户**：撤销后其定期更新不再运行；删除后其整理不在了，其采集的内容和记录还在，显示「已删除的用户」；
  - **网页**（Playwright）：用户的 `/v1/session` 下有「采集」，没有删除和分享；设置中有「采集账号」「定期更新」；管理员的「采集」页和定期更新有「全站」切换，用户的没有；历史中「我」与别人的昵称。
- 风险：见第 11.1 节第 13 到 18 项。

提交顺序与 A 的写法相同，大致是：守卫与路由；采集账号与刷新来源；队列；定期更新；Bot；网页；文档。按惯例合并成一两次推送。

**第 3 步：用户的令牌写入**（Q130，在第 2 步之后，时间由协调者定）。

- 范围：用户的令牌可以是 `rw`（`POST /v1/tokens` 不再对用户答 403），在 Agent API 上采集、更新、打标签、写备注、建收藏夹、设定期更新，与网页会话的规则相同（自己的、上限、去重、队列）；用户的令牌也能用于 `/v1`（去掉 Q80 的限制）。删除类仍只给管理员的网页会话，令牌的管理仍只给网页会话。
- 守卫：`writes(principal)` 对用户的 `rw` 令牌为真；「查看者的令牌只在 `/agent/v1` 有效」的检查去掉；读取线程的 `viewer` 通道改名为用户的通道，每人 1 个、共 2 个不变。
- 文档：`docs/agent.md` 的「admin only」只剩删除、分享、管理；架构文档的「API 令牌」。
- 测试：路由扫描再按令牌跑一遍（用户的 `ro`、`rw` 令牌，`/v1` 与 `/agent/v1`）；金丝雀测试加上用户令牌写入后的回答；Agent API 的写入记下的发起者是令牌的用户。

A 中已经为 B 做好、这里直接用的：主体贯穿所有读取（`ReadContext.principal`、按名称的读取）；代码和网页按能力（`sees`、`can`）判断；默认拒绝的路由标记与扫描、金丝雀测试；会话、通行密钥、令牌按用户；角色每个请求从 `users` 读出；读取线程的通道和闸门；采集账号的范围（`connections.user_id`、`account_selections` 按用户）。

### 10.13 以后：多个管理员

若要多个管理员或改角色：去掉 `users_admin` 这个唯一索引，另加 `owner` 标记所有者（Telegram 只属于所有者，所有者不能被降级、撤销或删除），加改角色的接口。角色已经在每个请求中从 `users` 读出，改动会从下一个请求生效。

### 10.14 第 2 步实现时的决定（待所有者审阅）

本文没有写明、实现第 2 步时按最简单且与上文一致的做法定下的，所有者审阅时可以改：

1. **按 id 读别人的记录**：「采集」页全站视图中的一条，管理员要能打开，所以按 id 的读取（`GET /v1/captures/:id`、`…/members`、`GET /v1/jobs/:id`、Agent API 的 `GET /updates/:id`）对管理员不限本人；对记录的操作（重试、停止、暂停、继续、续页）仍只限本人，管理员也一样（10.7 的表）。用户读别人的答 404。
2. **发起者的写法**：全站视图的每条记录带 `by`：`{ id, name }`，`name` 是此刻的昵称；用户已删除时 `name` 为 `null`（网页写「已删除的用户」）；维护的为 `by: null`（「系统」）。自己的列表不带 `by`。
3. **重试与再次开始**：发起者仍是原来的发起者，也就是本人（只有本人能操作）。
4. **`by:me` 的范围**：公开页的访客不能用（与 `saved:` 相同，答 `not_public`）；收藏夹保存的查询中的 `by:me` 指收藏夹的所有者，与标签相同。
5. **`GET /v1/collections/:id/availability`**（能否再次采集）对用户开放：只读平台的注册，不含任何人的数据。
6. **用户添加账号的范围**：不写 `scope` 时管理员和用户都默认个人；用户写 `shared` 答 403。
7. **用户选账号**（Q174、Q175）：匿名、任一公共账号、自己的个人账号都可以选，只写自己的一行；没有给全站的选择。没有可用的选择时用第一个可用项：公共来源，否则列表中第一个可用的账号。别人的个人账号答 404。
8. **检查、移除公共账号**：只有管理员；用户答 403（看得到它，所以不答 404）。别人的个人账号答 404。
9. **受保护的判断**：刷新时不能借用别人的个人账号、自己又没有账号时，按 `catalog.subject_protected`（最近一次看到的）判断是否受保护；受保护的答 `account_required`，更新中跳过（`account`）。
10. **正在抓取的算已更新**（Q138）：不论这次抓取开始了多久，只要还在进行（`queued`、`downloading`），定期更新就跳过这一项；10 分钟的窗口只用于已结束的抓取。
11. **定期更新的限制按操作的人算**：管理员修改用户的定期更新时不受用户的 1 小时限制。
12. **用户的定期更新列表**带 `limit: { max: 20, used }`，网页据此写「已用 n / 20」。
13. **Agent API 的定期更新**只有自己的，没有全站视图；管理员按 id 修改别人的只在网页上。
14. **同时进行的定期更新**仍是全站共 2 个（`MAX_RUNS`），不按用户分。
15. **「采集任务」的范围**：每人 2 个的限制只用于 `capture` 队列（抓取、身份查询、关系列表）；下载、上传、展开等不限，它们跟着已在运行的抓取。
16. **「后台任务」的发起者**：页上本来只有按类型的汇总，没有逐个任务的列表，所以加的是按发起者的汇总（等待、运行、暂停各几个）。Agent API 的 `GET /jobs` 对用户只数他自己的任务。
17. **删除自己的整理的能力**：`can` 加 `tidy`（任何用户的网页会话）：删除自己的收藏夹、标签、定期更新只给网页会话，令牌不能；`delete` 仍只表示从池中删除（管理员会话）。
18. **定期更新的位置**：10.8 写的是「设置 → 定期更新」，现在的网页在「采集 → 定期更新」（`/captures/watches`），保持原位，用户和管理员相同。
19. **管理员修改别人的定期更新**：在全站视图中用同一个面板，按 id 修改（`PATCH`），不新建管理员自己的；别人的收藏夹不读预览，所有选项都显示。
20. **添加者与历史的发起者**：收藏详情（`GET /v1/collections/:id`）多 `added_by`，历史（`…/history`）的每一点多 `by`，写法同记录；公开页的同名接口没有。

## 11. 风险与问题

### 11.1 风险

1. **受保护内容对所有登录用户可见**：所有者已接受，B 中也不做按用户的授权（Q122）。查看者能读到采集账号读到的受保护账号的动态、资料、关注名单。
2. **撤销和删除收不回已经看到的东西**：签名的媒体链接在撤销后仍有效，直到过期（`MediaSigner` 的链接有效 12 到 24 小时）。R2 上原文件和缩略图的公开地址永久有效（键是内容哈希，猜不到）。查看者也可以下载他看到的任何东西。
3. **新路由泄漏**：由默认拒绝和扫描测试防住。剩下的风险在开放路由所复用的代码，由源头过滤和金丝雀测试防住。
4. **收藏夹的条件经查询文本泄漏**：P3.4 之后，收藏夹的查询里写着标签名。`/v1/folders`、agent 的 `folders`、`parsed` 的回显、网页地址都必须不带它（5.3、9.2）。
5. **公开中的收藏夹暴露它选中了什么**：这与公开链接本来给出的相同，但不暴露它的条件。查看者能看出这些内容有某个共同的标准，这一点接受。
6. **读取容量**：查看者的脚本受通道和闸门限制，查看者的网页请求与管理员共用 `web` 通道。两个 agent 通道都占满时，网页只剩 1 个线程（7.2）。
7. **令牌添加通行密钥（已另行修复）**：`/v1/passkeys/options` 和 `POST /v1/passkeys` 曾经不检查会话。一个 `rw` 令牌加上软件实现的认证器，可以给所有者添加通行密钥，再用它登录、获得会话，绕过「令牌不能删除」。已在另一个提交中改为只接受会话。
8. **同步的通行密钥**：已有的通行密钥都用 `midden-owner` 作为 handle，新用户用自己的。管理员在同一个钥匙串里测试时，账号选择器会出现两个通行密钥。撤销或删除之后，认证器里的那一个要手动删除（9.4）。
9. **管理员还能看到的查看者活动**：A 不记录访问和最近活动。现有的机制照旧：「后台任务」的慢查询列出查询文本（不记是谁），会话和令牌的最近使用时间只给各人自己看，「用户」页只显示数量。
10. **退回旧版本**：迁移后旧代码不能建会话，只能连同快照一起退回（9.3）。
11. **查看者滥用**：查看者可以抓取、下载整个收藏库，只有并发限制，没有频率限制。邀请的都是信任的人，这一点接受。
12. **丢失通行密钥的查看者**：没有登录链接，只能撤销或删除后重新邀请，成为一个新用户（4.2）。A 中他没有别的数据，所以不丢东西。

B 新增的：

13. **公共账号的负担**：所有用户的采集都可以经过管理员添加的公共账号，限流的额度大家共用，量大了账号可能被平台限制或封禁；公共账号关注的受保护账号，任何用户都能主动抓进池里。所有者已接受，不另加限制（Q137）。
14. **个人账号的私有内容进入池**：用户的个人账号读到的受保护内容，进入池后所有用户都能看到（Q122）。添加个人账号时网页写明这一点。
15. **「只有本人看得到」只对网页和 API 成立**：管理员掌握数据库和备份；慢查询的记录（「后台任务」）留下查询文本，其中可能有用户的标签名和备注里的词（Q144，接受）；备注的全文索引在所有用户之间共用，排序的统计受别人的备注影响（Q145，接受）。
16. **管理员删除会带走用户的整理**：从池中删除一条内容，所有人在它上面的标签、备注和定期更新都随之删除（10.9）。
17. **计数缓存的失效面变大**：`library_version` 仍是全局的，任何用户打标签都让全部计数和收藏夹的数量失效，收藏夹越多，worker 重新计数越多（10.4）。
18. **刷新来源**：刷新时不能借用别人的个人账号（10.5），只有那个账号读得到的内容，别人的更新会跳过它；漏改一个入口就会用别人的账号去抓，由第 2 步的测试防住。

### 11.2 已决定（A，所有者 2026-11-28）

编号与所有者看到的一致。

- **Q79**：查看者看得到占用空间（每条的占用、全站统计的已用空间、按占用排序）和保存时间。
- **Q80**：查看者的令牌只能用于 `/agent/v1`，不能用于 `/v1`。
- **Q81**：A 中不能改角色，只有一个管理员，就是所有者。
- **Q82**：不做登录链接。多用户暂时只支持一个域名（`WEB_APP_URL` 的），多个域名以后再说。
- **Q83**：查看者打开公开中的收藏夹，在登录后的网页里只读打开，可以在其范围内筛选。
- **Q84**：撤销和删除都支持：撤销保留用户行、显示为已撤销；删除去掉整个用户。
- **Q85**：注册和通行密钥变动不通知所有者；暂时没有访问记录和最近活动。

### 11.3 已决定（B，所有者 2026-12-03）

本文早先的 Q86 到 Q91 与别处的编号重复，所有者回答时用的是下面的编号；括号中是对应的旧编号。

- **Q117**（原 Q86）：A 的查看者成为普通用户，可以采集。
- **Q118**（原 Q87）：用户搜索整个池。
- **Q119**：公共的采集账号（管理员添加的）全体用户都可以用来采集；用户自己的个人账号只归本人。
- **Q120**（原 Q88）：定期更新给每个用户，间隔至少 1 小时，每人最多 20 个；管理员面板列出全站的定期更新（形式见 Q140：列表页上的「全站」切换）。全局去重：定期更新跳过 10 分钟内被任何人（包括管理员）更新过的项；手动更新从不跳过。
- **Q121**：不设额度，也不按用户计算用量。
- **Q122**（原 Q89）：受保护账号的内容对所有用户可见，不做按用户的授权。
- **Q123**（原 Q90）：公开分享仍只归管理员。用户可以把链接发给 Bot 或转发频道的动态，以自己的名义采集，完成后 Bot 在本人的聊天中回复；没有定期更新的通知，也不加；运维通知只发给管理员。
- **Q124**（原 Q87）：没有按用户的收藏库，用户也不能「保存到 / 移出我的收藏库」：只有共享的池，所有人看到、搜索全部内容，不想看的用筛选排除。
- **Q125**（原 Q91）：没有「贡献者自己的收藏库」；贡献者扩展和采集节点的内容进入池，记在贡献者名下。
- **Q126**：分步上线：先数据模型，再开放用户采集。
- **Q127**：标签、备注、收藏夹按用户分开，只有本人看得到。
- **Q128**：只有管理员能删除（池中的内容、媒体、视频，全部）。
- **Q129**：记下每次采集的发起者（手动、定期更新、Bot；关联内容的展开继承发起者）。「添加者」是第一次把这条内容带进池的采集的发起者，之后不变；「我采集的」（`by:me`）按它筛选。历史中每一版显示是谁采集的。已有的数据算管理员的。10 分钟的去重看最近一次抓取的时间，不管发起者是谁。

- **Q130**：用户的 API 令牌可以是 `rw`，在 Agent API 上采集、更新、打标签，也能用于 `/v1`。何时做由协调者定，本文排在第 2 步之后，作为第 3 步。
- **Q131**：没有 `by:<用户>`，只有 `by:me` 和 `-by:me`。昵称可以改，也不唯一，所以界面不在这里列出别的用户；历史写「我」或别人现在的昵称。
- **Q132**：用户看不到管理员公开中的收藏夹，每个用户只看到自己的收藏夹（对用户取代 Q83）。
- **Q133**：每人 20 个、间隔至少 1 小时不约束管理员；10 分钟的去重约束。
- **Q134**：管理员在全站列表中可以暂停、修改、删除任何人的定期更新；用户被撤销或删除时，其定期更新不再运行。
- **Q135**：一次运行不限项数。
- **Q136**：普通用户在队列中同时最多 2 个采集任务，管理员不限。
- **Q137**：公共账号不另加限制（现在有这类限制的只有 Telegram）。
- **Q138**：10 分钟的去重中，进行中的抓取算已更新，失败的不算。
- **Q140**：「采集」页默认是自己的记录，页上（不是设置里）有一个切换，改为看全站的记录，带发起者；定期更新的列表相同。
- **Q141**：几个用户的提交合在一个抓取上时，停止只撤出停止的人自己的提交。
- **Q143**：用户看得到公共账号的名称和平台上的用户名。
- **Q144**：接受：慢查询的记录可能含有用户的标签名和备注里的词。
- **Q145**：接受：备注的全文索引统计在所有用户之间共用。
- **Q139**：保留规则 `annotated` 算所有用户的标签和备注；管理员能看出有人整理过，看不到是什么。
- **Q142**：用户在群组中与管理员现在相同：@Bot 带链接，或回复带链接的消息并提到 Bot，以自己采集，结果回复在群组中。转发频道动态后的「每天更新这个频道」按钮对所有人去掉，定期更新只在网页中设置。
- **Q174**：用户可以选任一公共账号或公共来源作自己的选择。
- **Q175**：没有全站的默认选择，管理员也只有自己的选择；没有选择或选的账号不能用时，用列表中第一个可用项（公共来源，否则第一个可用的账号）。
- **Q147**：「全站」切换（「采集」页与定期更新的列表）只给管理员；管理员的「后台任务」页给每个任务写上发起者。

### 11.4 待定问题（B）

没有。
