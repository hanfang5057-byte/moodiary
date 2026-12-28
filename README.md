# 小满日记 · Little Days

小满日记的目标是让用户通过微信小微记录生活，在小程序中回看由个人 Agent 整理的流水账日记。当前在 P0 本地验证件基础上完成了 P1 基础设施与契约：共享 Schema、错误码、日期与排序规则及跨端样例，P1 数据库迁移，账户会话、授权撤销、幂等追加与按月/日/搜索读取接口，以及 Skyline 导航外壳、安全区和视觉变量；数据库迁移与云函数已部署到 EdgeOne Makers。真实 AppID、真机与平台可验证的调用来源、阅读授权和一次性确认仍未验收，相关适配器保持 fail-closed，生产写入继续关闭。

[项目仓库](https://github.com/hanfang5057-byte/moodiary) · 母版基线：[demo-project@v1.3.0](https://github.com/hanfang5057-byte/demo-project/tree/547554786a288c6d191aa85e16ca0857104d94d4)。

产品范围、Skyline 阅读体验、微信小微与服务端接口、数据交付及验收见 [开发文档](docs/development.md)。P0 的验证步骤、现有证据和阻塞项见 [P0 验证记录](docs/p0-verification.md)，P1 的交付物、本地验证证据与剩余平台事项见 [P1 验证记录](docs/p1-verification.md)。

## 本地开发

使用 [Node.js 指定版本](.node-version) 和 [Vite+ CLI](https://viteplus.dev/guide)。

```bash
vp install --frozen-lockfile
vp run verify
vp run verify:guardrails
vp run test:mutation
```

单独执行 `vp run build` 会清理并重建 `dist/`，不会执行迁移、上传或部署。用微信开发者工具导入仓库根目录，[project.config.json](project.config.json) 当前使用隔离测试 AppID，指向构建后的小程序。修改源码后需重新构建。小微真机评测需要具备相应权限的真实 AppID。

## 目录与交付

| 源码                   | 产物                    | 约定                                                                                                                  |
| ---------------------- | ----------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `src/miniprogram/`     | `dist/miniprogram/`     | 微信入口、页面和独立 Skill 分包。各 TypeScript 文件独立打包，静态资源按构建脚本中的清单复制。                         |
| `src/cloud-functions/` | `dist/cloud-functions/` | 仅 `api/` 中的生产 TypeScript 文件作为路由入口。业务模块放在同级 `modules/`，外部适配器放在 `adapters/`，按入口打包。 |
| `src/shared/`          | 随引用方打包            | 两端共享的纯逻辑与契约，不访问平台 API。                                                                              |
| `src/db/migrations/`   | `dist/db/migrations/`   | SQL 原样复制，单独交给迁移工具。                                                                                      |

不要把整个 `dist/` 作为静态站点发布。云函数、迁移和小程序分别交付。当前冒烟验证在本地执行生成的入口，不能代替微信真机或 Makers 平台验收。

## P0 技术验证件

- `pages/index/index`：Skyline 长文样张，200 条记录、四档动态字号/行距、可切换横线、媒体独占块。
- `pages/diag/index`：读取微信/基础库版本，调用账户映射与事务诊断接口。
- `skills/validation`：独立分包中的小微探针，提供 `probeRuntime`、`probeImage`、`probeAccount`，不读写日记。
- `api/p0/identity`：用微信登录 code 计算测试账户指纹并返回观察到的请求头名称；来源证明固定返回 `unverified`。
- `api/p0/transaction`：通过 Makers Data API 调用 SQL 函数，验证提交、强制失败不改变已提交记录、回滚后的计数和清理。

两个云端诊断路由都要求测试环境变量 `P0_DIAGNOSTICS=true`，否则返回 404。迁移在 `src/db/migrations/0001_p0_tx_probe.sql`。这些接口不是生产契约，也不接受日记写入。

## P1 基础设施与契约

- 共享契约：`src/shared/contracts/` 定义会话、账户、授权、追加、日历、按日读取、变化与搜索的 Zod Schema；`src/shared/errors.ts` 维护错误码、HTTP 状态与重试策略；`src/shared/datetime.ts` 维护日期、时间、版本与阅读/搜索排序规则；`src/shared/fixtures/p1.json` 是三端共用的成功与失败样例。
- 云端接口：`/api/v1/session`、`GET /api/v1/account`、`/api/v1/permission`、`/api/v1/entries/append`、`/api/v1/days/month`、`/api/v1/days/read`、`/api/v1/days/changes`、`/api/v1/search`。入口只做装配、鉴权、校验与响应映射；业务规则位于 `src/cloud-functions/modules/`，数据库与微信适配器位于 `src/cloud-functions/adapters/`。
- 数据库：`src/db/migrations/0002_p1_core.sql` 创建账户、会话、登录码消费、授权确认消费、日记、媒体与回执表，并通过 `SECURITY DEFINER` 函数提供登录会话、授权切换、幂等追加及读取查询。公开角色与 `service_role` 均不能直接读取个人表，只能执行受控函数。迁移已在 EdgeOne Makers PostgreSQL 的 `little_days` 数据库（ap-guangzhou）通过 `makers db sql` 应用并重复应用验证，SQL 事务、幂等、媒体归属、读取游标与跨账户隔离均已在该真实数据库上验证。
- 部署：EdgeOne Makers 项目 `little-days` 已创建，数据库 `little_days` 以别名 `MY_PG` 绑定到该项目，`dist/` 中的云函数与 `edgeone.json` 迁移配置已部署并验证线上路由。仅部署了云函数，没有静态首页。`WECHAT_APP_SECRET` 当前是显式占位值，接入真实微信登录前必须替换；`P1_CURSOR_SECRET` 已写入项目环境变量。
- 读端基础：`src/miniprogram/theme.ts` 提供视觉变量与四档字号，`src/miniprogram/layout.ts` 计算状态栏、胶囊避让、底部安全区和内容高度，`src/miniprogram/components/page-shell/` 是 Skyline 导航外壳，已用于技术诊断页；`src/miniprogram/api-client.ts` 用共享 Schema 解析 P1 响应与错误。
- Skill 契约：`src/miniprogram/skills/journal/contract.ts` 使用共享 Schema 校验追加请求并映射服务端失败，暂未注册为可调用工具；真实写入接通属于 P2。

当前证明适配器默认拒绝：`sourceProof`、阅读端授权与一次性授权确认尚无平台可验证凭据，因此 `session` 对未验证请求返回 `SOURCE_UNVERIFIED` 或 `FORBIDDEN`，`permission` 返回 `FORBIDDEN`。本地契约与事务测试使用隔离样例，不代表生产鉴权已放开。

协作约定见 [AGENTS.md](AGENTS.md)，母版设计取舍见 [DESIGN.md](DESIGN.md)。验证命令见 [package.json](package.json)，重要版本后可按需使用 [工程反思技能](.agents/skills/engineering-retrospective/SKILL.md)。
