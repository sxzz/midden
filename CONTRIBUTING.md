# 开发指南

## 环境

工具链由 mise 按根目录 `mise.toml` 提供（`mise trust && mise install`）：Node.js 与 pnpm 的版本只写在 `package.json` 的 `devEngines` 中，由 mise 读取。Node.js 写的是范围，同一主版本中不低于它的版本都可以。不用 mise 时需自备 pnpm 和符合范围的 Node.js：版本不符时 pnpm 报错，不会自动下载。不需要其他程序：缩略图从平台下载，服务端不运行外部程序。

```sh
node scripts/vendor-atmosphere.ts   # 生成 third_party/atmosphere（见下文「Atmosphere」）
pnpm install
pnpm build          # 构建 Atmosphere 与网页
SECRET_KEY=$(openssl rand -base64 48) pnpm dev   # 启动服务端，数据在 server/data
pnpm --filter @midden/web dev                     # 网页开发服务器（不是文件的路径都回到网页），代理 /v1 与 /media 到 8080
```

`pnpm dev` 在一个进程中运行全部（`MIDDEN_ROLE` 默认 `all`），测试也是这样。生产环境分成网页进程和 worker 两个进程（见 `docs/architecture.md`「进程」），本地要试时在两个终端分别运行 `MIDDEN_ROLE=web pnpm dev` 与 `MIDDEN_ROLE=worker pnpm dev`，数据目录相同；worker 的健康检查端口是 `WORKER_HEALTH_PORT`（默认 8082）。

服务端不编译：Node 直接运行 `.ts`，因此只能使用可擦除的 TypeScript 语法（不能用 enum、参数属性）。包内导入使用 `#` 子路径，如 `#db/client.ts`。

## 检查

提交前运行：

```sh
pnpm lint
pnpm typecheck
pnpm test
```

`pnpm install` 会通过 simple-git-hooks 安装 pre-commit 钩子（命令在根目录 `package.json` 的 `simple-git-hooks` 字段）：每次提交前对暂存的文件运行 lint，并对整个仓库运行 typecheck（测试不在其中）。确需跳过时用 `git commit --no-verify`。

lint 在根目录对整个仓库运行，只有一份配置；`third_party/` 是上游代码，`server/drizzle/` 是生成的迁移，均不参与，Prettier 也不格式化 `third_party/`。`scripts/` 下的脚本使用 `.ts`。e2e 测试：`pnpm --filter @midden/web test:e2e`。

e2e 默认由 Playwright 启动自己的 Vite，端口由当前工作目录路径的哈希决定（20000–39999），不同 worktree 同时运行互不干扰；端口已被占用时直接报错，不会复用。可用 `E2E_PORT` 指定端口。要对手动启动的服务器运行，设置 `E2E_REUSE_SERVER=1` 并让 `E2E_PORT` 指向它（服务器需在 `/` 提供网页），此时需自行确认它来自当前 worktree。CI 不受影响。

Playwright 自带的浏览器在某些环境中启动不了（如缺少系统库）时，可以连接一个已在运行、开放了 CDP 的 Chromium：`E2E_CDP=http://localhost:9222 pnpm --filter @midden/web test:e2e`。测试在其中各自新建上下文，结束后只断开连接，不关闭这个浏览器。它要能访问 e2e 的 Vite 所在的 `127.0.0.1:<端口>`。不设置时照常启动 Playwright 自己的浏览器，CI 不设置。没有 WebGL2 的浏览器中关系图谱与关系对比的测试会失败。

## Atmosphere

`third_party/atmosphere` 是 FxEmbed 的 `packages/atmosphere`，除 `package.json` 外不在仓库中：`node scripts/vendor-atmosphere.ts` 把它写到这里（git 忽略这个目录中的其他文件），来源是 `third_party/atmosphere-patches/upstream.json` 固定的上游提交加同一目录中按名称顺序排列的补丁，保留上游的格式。脚本只用 Node，不需要 git 和克隆：下载 GitHub 上这个提交的归档，只取这个包和 `LICENSE.md`，与 `upstream.json` 记录的 `filesSha256` 核对后打补丁。

- 每个检出（worktree）在构建之前运行一次；补丁或固定的提交变了（如拉取之后）再运行一次。`package.json` 是生成的结果之一，但提交在仓库中：`pnpm install` 只靠它就能解析这个包和 lockfile，不需要源码（Renovate 更新 lockfile 时不运行这个脚本）。脚本生成时核对它与补丁给出的相同，不同时报错，`export`、`rebase` 和 `--update-manifest` 写入新的。源码缺失或过时（与 `upstream.json`、补丁和脚本本身不一致）时，`pnpm install` 照常完成，只是 `prepare` 不构建 Atmosphere 并给出这条命令；`pnpm build` 则失败并给出这条命令。
- 归档按提交缓存在 `~/.cache/midden`（`XDG_CACHE_HOME` 或 `MIDDEN_CACHE_DIR` 可改），所有 worktree 共用，之后离线也能生成；输入没变时脚本什么都不做，`--force` 强制重写。离线又没有缓存时，`--repo <本地 FxEmbed 克隆>` 从本地克隆取同一个提交。
- 不手改这个目录：改动写成补丁。`node scripts/vendor-atmosphere.ts --check` 把补丁重新应用到固定的归档上（补丁必须在原位置逐字匹配，结果与补丁记录的 blob 一致），并列出副本中与结果不同的文件。
- 修改补丁、更新上游的步骤见 `third_party/atmosphere-patches/README.md`。

## 数据库

表结构在 `server/src/db/schema.ts`。修改后生成迁移：

```sh
pnpm --filter @midden/server db:generate --name <说明>
```

Drizzle 使用 Node 内置的 `node:sqlite`，查询与事务都是同步的，事务回调中不能 `await`。原生 `sql` 表达式返回的整数是 BigInt，需要 `.mapWith(Number)`。

## 测试

采集相关测试使用 `server/src/testing/` 中的内存数据库上下文与假平台（`fake.test`），通过真实的任务队列驱动抓取，不访问网络。Telegram 测试使用记录调用的假 API。

负载测试：`server/scripts/bench-load.ts` 在数据库副本上做一次大批更新（假平台每页 100 条动态，每条有图片、一成有视频，媒体上传到假的 R2，原始响应移到假的存储桶，每个媒体另下载一个缩略图），同时从外面每 100 毫秒请求 `/healthz`、每 500 毫秒请求一页收藏、每秒改一次备注，最后给出各自的 p50 / p95 / p99 / 最长、`database is locked` 的次数等，存在数据目录的 `bench/result.json`。可以一并运行 Litestream（`litestream=<可执行文件>`，复制到本地目录，用 `litestream.yml` 的检查点设置）和一个持续若干秒的读事务（`pin=60`，模拟备份）：

```sh
cp server/data/midden.db /tmp/bench/ && cd server
node scripts/bench-load.ts /tmp/bench split profiles=10 count=300 litestream=/path/to/litestream pin=60
```

`split` 是两个进程，`all` 是一个进程；`entry=<文件>` 运行另一个版本的单进程入口（它要接受 `scripts/bench-load/fakes.ts` 的假对象），用来和旧版本比较。

WAL 的写入量：`all wal=1` 关闭检查点，记下每个写事务提交后 WAL 的长度和开始它的代码（`scripts/bench-load/wal-meter.ts`），更新及其留下的任务（上传、缩略图、原始响应）全部做完后读 WAL 的每一帧，按代码和按表或索引（`dbstat`，运行中每 5 秒记一次各页面属于谁）汇总，写到 `bench/wal.txt`：总量、每次抓取多少 KiB、每 10 秒窗口内不同的页面（Litestream 的 L0 文件大致就是这些）。`rounds=2` 先做一次不计入的更新，计入的那次再抓取已保存、内容未变的动态，接近生产环境中的更新：

```sh
node scripts/bench-load.ts /tmp/bench all wal=1 profiles=10 count=300 rounds=2
```

`scripts/` 的测试（`scripts/*.test.ts`）用 Node 自带的 `node --test` 运行，`pnpm test` 包含它们。`deploy.test.ts` 与 `maintain.test.ts` 用记录调用的假命令代替 docker、git 与 curl，数据目录是临时目录。

## 文档

- `README.md`：部署与使用。
- `docs/architecture.md`：已实现的结构。
- `docs/operations.md`：运维。
- `.ai/`：旧实现的行为规格，供开发参考。
- `AGENTS.md`：给编码 agent 的约定（语言、提交、公开仓库）。
