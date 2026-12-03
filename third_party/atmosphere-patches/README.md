# Atmosphere 补丁

`third_party/atmosphere` 是 FxEmbed（https://github.com/FxEmbed/FxEmbed ，MIT）的
`packages/atmosphere`：`upstream.json` 固定的提交，按名称顺序应用本目录中的补丁，
仓库的 `LICENSE.md` 作为 `LICENSE`。除 `package.json` 外它不在 git 中：
`scripts/vendor-atmosphere.ts` 在构建之前写出它（本地、CI 的 setup action、镜像的构建阶段），
缺失或过时时 `pnpm build` 失败。`package.json` 提交在仓库中，`pnpm install`（包括 Renovate
不运行这个脚本的 lockfile 更新）只靠它解析这个包；脚本生成时核对它与补丁给出的逐字相同，
`export`、`rebase` 和 `--update-manifest` 写入新的。不手改 `third_party/atmosphere`：改补丁，
再重新生成。它保留
上游的格式，仓库的格式化与 lint 不处理 `third_party/`。

## 原则：补丁只改请求方式，不改数据

api.fxtwitter.com（本服务读 X 的公开途径）运行最新的上游 FxEmbed/Atmosphere，采集账号
途径运行这里打过补丁的一份。两者给出的动态与账号资料必须形状相同，所以补丁只能改变
**怎样发请求**：传输、凭据、超时、transaction id 的初始化、日志；不能改变处理器
**输出什么**。数据的规范化（不可用的媒体、认证类型等）放在 midden 的映射层
（`server/src/platforms/x/` 等），对两个途径一样处理；通用的修正提给上游（见下文
「可以提给上游」）。

核对方法：只有 `0005` 改到处理器所在的文件，它把 `console.*` 调用换成 `void 0`，被换掉的
调用的参数都没有影响输出的副作用（逐个看过有函数调用的 17 处）。另外用 FxEmbed 仓库
`test/mocks` 中的 GraphQL 数据（51 个文件中的 52 个动态节点、79 个用户节点），分别交给
未打补丁的上游和本仓库的 `buildAPITwitterStatus`、`convertToApiUser`，输出逐个相同
（2026-12-04，0d2bc141）。新补丁同样要经得起这样的比较。

## 生成

只需要 Node，不需要 git 和克隆：

1. 下载 `https://codeload.github.com/FxEmbed/FxEmbed/tar.gz/<提交>`（约 5 MB），只读其中
   这个包的目录和 `LICENSE.md`。
2. 与 `upstream.json` 的 `filesSha256` 核对：每个文件一行 `<权限> <sha256> <路径>`
   （权限 644 或 755，路径相对于包，`LICENSE.md` 记作 `LICENSE`），按路径排序，对这份清单
   取 sha256。它只看内容，不看归档的字节（GitHub 不保证归档逐字节不变）。`export` 从这个
   提交的 git 快照记下它，`edit` 同样核对。
3. 在 Node 中应用补丁，比 `git apply` 严格：每个 hunk 必须在它写的位置逐字匹配，每个文件的
   结果必须是补丁 `index` 行上的 blob id，所以结果与 `git am` 相同。
4. 写出文件，最后写 `.vendored`：`upstream.json`、补丁和脚本的哈希。它不变时脚本什么都
   不做。

核对通过的归档保存在 `~/.cache/midden`（`$XDG_CACHE_HOME/midden`，或
`MIDDEN_CACHE_DIR`），各个检出共用，所以改了补丁之后离线也能重新生成。CI 按
`upstream.json` 缓存这个目录。

## 补丁

每个补丁是 `git format-patch` 的文件，说明写在提交信息中：改了什么、为什么。

| 补丁 | 大小 | 内容 |
| --- | --- | --- |
| 0001 build: declare cheerio and domhandler, drop the ESLint setup | +4 −39 | pnpm 隔离的 `node_modules` 需要 transaction.ts 引入的依赖；midden 在根目录运行 lint |
| 0002 twitter: require a request-bound account transport | +10 −292 | `twitterFetch` 只经过 `host.twitterProxy`（一个账号，凭据、截止时间、错误分类都归它）；没有 guest token、重试和账号池 |
| 0003 twitter: transaction ids from a given page, metadata within 10 s | +9 −1 | `ClientTransaction.fromHTML` 读账号自己的 x.com 页面；公开的元数据请求 10 秒超时 |
| 0004 instagram: request-bound authenticated web session | +582 −0 | `InstagramSessionProvider`（`session.ts`、`session.test.ts`）；有会话时私有 API 的辅助函数不用账号池，也不匿名重试 |
| 0005 no payload logging | +181 −311 | 注释以外的每个 `console.*` 调用变为 `void 0`；这是一条规则，由 `strip-logging` 重做 |

去掉的补丁：

- 移到 0d2bc141 时：midden 自己的照片圈人补丁，上游已把 `features.all.tags` 转为
  `APIPhoto.tagged_users`，字段相同（`id`、`name`、`screen_name`，只在有圈人时给出）。
- 2026-12-04，按上面的原则：
  - 类型示例中的合成标识（`raw/vendor/twitter.d.ts` 注释中的 id 与链接）：补丁文件本身就含有
    被换掉的 id，生成的副本也不再提交，这个补丁没有意义。
  - 去掉 X 标为不可用的媒体：改变输出。改在 midden 中处理，两个途径都保留这些媒体并标为
    不可用（见 `docs/architecture.md`「平台媒体」）。
  - 从 `legacy` 读取 `verified_type`、X 没说时不当作未认证：改变输出。改在 midden 的 X
    映射中处理（见 `docs/architecture.md`「X 的认证徽章」）。

midden 的 X 适配器（`server/src/platforms/x/session.ts`）复制了上游固定提交中
`src/constants.ts` 的公开应用 bearer，移动固定的提交时要核对。

## 可以提给上游

还没有提，只是候选：

- **认证类型（`src/providers/twitter/profile.ts` 的 `convertToApiUser`）**：
  `verification.verified_type` 没有时退回 `legacy.verified_type`，机构（`Business`）与政府
  （`Government`）账号就不会变成个人认证；回答中没有 `is_blue_verified`
  （`user.is_blue_verified`、`verification.is_blue_verified` 都没有）时不写
  `verification: { verified: false }`，只在 X 明确给出 `false` 时才写。这样公开接口的
  `verification` 缺失就表示「不知道」，不再与「未认证」混在一起。
- **transaction 元数据的超时（`src/providers/twitter/proxy/transaction/transaction.ts` 的
  `cachedFetch`）**：生成 `x-client-transaction-id` 要先取 x.com 首页和 x-web 的脚本块，这些
  `fetch` 现在没有超时，X 不回答时请求会一直挂着；加上 `AbortSignal.timeout(10000)`，超时后
  照常按取不到元数据处理。
- **媒体的可用性（`src/providers/twitter/processor.ts`）**：请求已带
  `include_ext_media_availability=true`，但转换时不读 `ext_media_availability`，作者删去的
  媒体（`status: 'Unavailable'`）照常列出，文件答 404。可以在媒体对象上带出这个状态（和
  `reason`），让调用方自己决定怎么显示。同一处的 `processMedia` 对没有 `variants` 的视频
  （X 对不可用的视频常常这样给）以没有初始值的 `reduce` 选码率，抛出异常，整条动态都转换
  失败；应当跳过或给出空的视频。midden 现在在转换前给这样的视频补一个空的码流
  （`server/src/platforms/x/availability.ts` 的 `buildableUnavailable`）。

## 命令

```sh
node scripts/vendor-atmosphere.ts           # 写出 third_party/atmosphere，已是最新时不做
node scripts/vendor-atmosphere.ts --force   # 无论如何都写
node scripts/vendor-atmosphere.ts --update-manifest  # 写出，并采用补丁给出的 package.json
node scripts/vendor-atmosphere.ts status    # 不是最新时失败（根目录的 build）
node scripts/vendor-atmosphere.ts prepare   # 是最新时构建，否则提示命令（根目录的 prepare）
node scripts/vendor-atmosphere.ts --check   # 把补丁应用到固定的归档上，列出副本中不同的文件
node scripts/vendor-atmosphere.ts edit      # 把补丁变成 .local/atmosphere-patches 中的提交
node scripts/vendor-atmosphere.ts export    # 把这些提交写回为补丁，再写出副本
node scripts/vendor-atmosphere.ts strip-logging  # 在 .local/atmosphere-patches 中重做不打日志的规则
node scripts/vendor-atmosphere.ts rebase <提交或引用>
```

`--repo <路径>` 从本地的 FxEmbed 克隆（`git archive`）而不是 GitHub 取固定的提交，例如离线
又没有缓存时。`edit`、`rebase`、`export` 在 git 仓库中工作，需要 git；加
`--repo <地址或路径>` 时从另一个克隆取。它们只取固定提交的浅、无 blob 的副本和这个包的
文件。

## 修改补丁

1. `node scripts/vendor-atmosphere.ts edit`。
2. 在 `.local/atmosphere-patches` 中，补丁是 `upstream` 标签之后的提交。修改一个
   （`git rebase -i upstream`，`edit`），或为新的主题加一个提交；提交信息就是补丁的说明。
   先对照上面的原则。
3. `node scripts/vendor-atmosphere.ts export`，它也重写 `third_party/atmosphere`；然后构建、
   测试，提交补丁和 `third_party/atmosphere/package.json`。

## 更新上游

1. 找到修改了这个包的最新 FxEmbed 提交，如
   `gh api 'repos/FxEmbed/FxEmbed/commits?path=packages/atmosphere&per_page=1' --jq '.[0].sha'`，
   看看固定的提交以来改了什么（在克隆中 `git log <固定的提交>..<新提交> -- packages/atmosphere`）。
2. `node scripts/vendor-atmosphere.ts rebase <新提交>`。没有冲突时直接导出，在
   `upstream.json` 中记下新的提交和它的 `filesSha256`，并重写 `package.json`（上游的依赖
   可能变了）。有冲突时在 `.local/atmosphere-patches` 中解决（`git add`、`git rebase --continue`；上游已包含的补丁
   用 `git rebase --skip` 去掉），再 `node scripts/vendor-atmosphere.ts export`。不打日志的
   补丁不逐个解决 hunk：`git reset --hard HEAD`、
   `node scripts/vendor-atmosphere.ts strip-logging`、`git add -A`、
   `git commit -C REBASE_HEAD`、`git rebase --continue`。
3. 比较上游 `src/constants.ts` 中的 bearer 与适配器中的。
4. `pnpm install`（包的依赖可能变了）、`pnpm build`、`pnpm typecheck`、`pnpm test`（含
   Atmosphere 自己的测试）、X 与 Instagram 适配器的测试和 e2e 测试；然后更新上面的表格。
