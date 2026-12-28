# 小满日记 · Little Days

小满日记让个人 Agent 代用户记录生活，用户在小程序里按日回看。小微只提供文字追加工具，小程序只提供阅读与授权管理。双方分别用微信登录，同一账户共享代记设置。测试环境已跑通开启、写入、阅读与撤权。小微尚未开通，真实对话和真机验收待完成。

[项目仓库](https://github.com/hanfang5057-byte/moodiary) · 母版基线：[demo-project@v1.3.0](https://github.com/hanfang5057-byte/demo-project/tree/547554786a288c6d191aa85e16ca0857104d94d4)。

产品范围、Skyline 阅读体验、微信小微与服务端接口、数据交付及验收见 [开发文档](docs/development.md)。P0 的验证步骤、现有证据和阻塞项见 [P0 验证记录](docs/p0-verification.md)，P1 的交付物与平台事项见 [P1 验证记录](docs/p1-verification.md)，P2 的交付物、本地验证证据与真实环境阻塞见 [P2 验证记录](docs/p2-verification.md)。

## 本地开发

使用 [Node.js 指定版本](.node-version) 和 [Vite+ CLI](https://viteplus.dev/guide)。

```bash
vp install --frozen-lockfile
vp run verify
vp run verify:guardrails
vp run test:mutation
```

单独执行 `vp run build` 会清理并重建 `dist/`，不会执行迁移、上传或部署。今天页与 `append_entry` 工具需要构建期注入服务地址：

```bash
LITTLE_DAYS_API_BASE=https://moodiary.hakov.cn vp run build
```

构建时只注入 HTTPS 服务地址。未配置时，页面和工具会提示服务不可用。用微信开发者工具导入仓库根目录，当前配置为测试 AppID。修改源码后重新构建。不要在包内放置服务密钥或会话令牌。

## 目录与交付

| 源码                   | 产物                             | 约定                                                                                                                  |
| ---------------------- | -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/miniprogram/`     | `dist/miniprogram/`              | 微信入口、页面和独立 Skill 分包。各 TypeScript 文件独立打包，静态资源按构建脚本中的清单复制。                         |
| `src/cloud-functions/` | `dist/makers/cloud-functions/`   | 仅 `api/` 中的生产 TypeScript 文件作为路由入口。业务模块放在同级 `modules/`，外部适配器放在 `adapters/`，按入口打包。 |
| `src/shared/`          | 随引用方打包                     | 两端共享的纯逻辑与契约，不访问平台 API。                                                                              |
| `src/db/migrations/`   | `dist/makers/src/db/migrations/` | SQL 原样复制，单独交给迁移工具。                                                                                      |

Makers 关联 GitHub 的 `main`，根目录为仓库根，构建命令 `npm run build:makers`，静态输出只选 `dist/makers/public`。Git 构建不生成小程序，在工作目录根部生成 `cloud-functions/` 供平台识别。不要把整个 `dist/` 作为静态站点发布。云函数、迁移和小程序分别交付。当前冒烟验证在本地执行生成的入口，不能代替微信真机或 Makers 平台验收。

## P0 技术验证件（默认不注册）

- `pages/index/index`：P0 Skyline 长文样张，200 条记录、四档动态字号/行距、可切换横线、媒体独占块。默认入口已切到今天页。
- `pages/diag/index`：读取微信/基础库版本，调用账户映射与事务诊断接口。
- `skills/validation`：独立分包中的小微探针，提供 `probeRuntime`、`probeImage`、`probeAccount`，不读写日记。
- `api/p0/identity`：用微信登录 code 计算测试账户指纹，仅返回指纹和请求头名称。
- `api/p0/transaction`：通过 Makers Data API 调用 SQL 函数，验证提交、强制失败不改变已提交记录、回滚后的计数和清理。

两个云端诊断路由都要求测试环境变量 `P0_DIAGNOSTICS=true`，否则返回 404。迁移在 `src/db/migrations/0001_p0_tx_probe.sql`。这些接口不是生产契约，也不接受日记写入。

## P1 基础设施与契约

- 共享契约：`src/shared/contracts/` 定义会话、账户、授权、追加、日历、按日读取、变化与搜索的 Zod Schema；`src/shared/errors.ts` 维护错误码、HTTP 状态与重试策略；`src/shared/datetime.ts` 维护日期、时间、版本与阅读/搜索排序规则；`src/shared/fixtures/p1.json` 是三端共用的成功与失败样例。
- 云端接口：`/api/v1/session`、`GET /api/v1/account`、`/api/v1/permission`、`/api/v1/entries/append`、`/api/v1/days/month`、`/api/v1/days/read`、`/api/v1/days/changes`、`/api/v1/search`。入口只做装配、鉴权、校验与响应映射；业务规则位于 `src/cloud-functions/modules/`，数据库与微信适配器位于 `src/cloud-functions/adapters/`。
- 数据库按顺序执行 `src/db/migrations/`。0003 仅使早期带角色的令牌失效。保留可空的旧列供 0002 重放，当前会话无角色，重复部署保留账户、日记和当前会话。首次升级需核对数据库和函数版本。
- 服务端配置 `WECHAT_APP_ID`、`WECHAT_APP_SECRET`、`MY_PG_URL`、`MY_PG_SECRET_KEY` 和 `P1_CURSOR_SECRET`，不提交到 Git。
- 读端基础：`src/miniprogram/theme.ts` 提供视觉变量与四档字号，`src/miniprogram/layout.ts` 计算状态栏、胶囊避让、底部安全区和内容高度，`src/miniprogram/components/page-shell/` 是 Skyline 导航外壳，已用于技术诊断页；`src/miniprogram/api-client.ts` 用共享 Schema 解析 P1 响应与错误。
- Skill 契约：`src/miniprogram/skills/journal/contract.ts` 使用共享 Schema 校验追加请求并映射服务端失败；P2 已在该目录注册 `append_entry`，见下节。

两端分别登录，服务端从会话确定账户，不信任请求中自报的身份。入口分工只约束官方客户端。有效用户令牌可调用本账户的接口，应当妥善保护。

## P2 今天与文字日记

- `pages/today/index` 是默认入口：通过 `session` 取得用户会话后读取 `GET account` 与 `days/read`，按账户日渲染条目并用同一阅读器向前/向后续载；`scroll-view` 仅保留一个纵向滚动容器，`entryId` 为稳定键。首次加载为骨架，空日、失败重试互斥；切日或重新进入时按本机保存的 `entryId + 视口偏移` 恢复位置，续载时保留锚点。
- 阅读期间能在前台核对账户与当日变化：`days/changes` 返回新增数量时显示「N 条新记录」并保持原位，点击后用新快照把第一条新增作为目标，不把内容直接拼到旧窗口末尾。页面隐藏后停止轮询，跨日时重新读取账户当天。
- 今天页底部的「小微代记」默认关闭。用户切换时提交目标值和当前修订号。冲突后重读账户，关闭不影响历史阅读。工具每次调用重新登录，服务端在追加事务中检查开关和会话签发时的修订号。
- `skills/journal` 只向模型提供 `append_entry`，成功回执包含归属日、条目标识和可选阅读路径，不返回历史内容。未知时间保持为空。提交结果不明确时不声称成功。

- [测试环境端到端结果](docs/p2-e2e.md) · [模拟器截图](docs/p2-session-e2e.jpg) · [真机待验项](docs/p2-verification.md)

协作约定见 [AGENTS.md](AGENTS.md)，母版设计取舍见 [DESIGN.md](DESIGN.md)。验证命令见 [package.json](package.json)，重要版本后可按需使用 [工程反思技能](.agents/skills/engineering-retrospective/SKILL.md)。
