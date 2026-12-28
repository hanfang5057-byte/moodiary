# P1 基础设施与契约验证记录

更新于 2026-12-28。**当前状态：P1 代码、共享契约、数据库迁移与本地自动验证已完成；迁移已部署到 EdgeOne Makers PostgreSQL 并完成真实数据库/Data API 验证；云函数已部署到 EdgeOne Makers 并完成线上路由验证。真实 AppID 凭据、证明能力与真机验收未完成。** 认证证明适配器保持 fail-closed，生产写入继续关闭。

## 交付内容

| 范围         | 交付物                                                                                                                                                                     | 位置                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 共享契约     | 错误码、HTTP 状态与重试策略；日期、时间、版本和排序规则；会话、账户、授权、追加、日历、按日读取、变化与搜索 Schema；三端共用样例                                           | `src/shared/errors.ts`、`src/shared/datetime.ts`、`src/shared/contracts/`、`src/shared/fixtures/p1.json`                           |
| 数据库迁移   | 账户、登录码消费、会话、授权确认消费、`entries`、`media`、`receipts`；RLS 与权限收紧；会话、授权、追加、日历、窗口、变化和搜索原子函数；已应用到 EdgeOne Makers PostgreSQL | `src/db/migrations/0002_p1_core.sql`                                                                                               |
| 服务端模块   | `identity`、`consent`、`journal`、`reading` 用例与最小端口                                                                                                                 | `src/cloud-functions/modules/`                                                                                                     |
| 服务端适配器 | 微信登录交换、Makers Data API RPC、令牌/摘要、HMAC 游标、系统时钟、fail-closed 证明适配器                                                                                  | `src/cloud-functions/adapters/`                                                                                                    |
| HTTP 接口    | `session`、`GET account`、`permission`、`entries/append`、`days/month`、`days/read`、`days/changes`、`search`                                                              | `src/cloud-functions/api/v1/`                                                                                                      |
| 读端基础     | Skyline 页面外壳、胶囊与安全区布局、视觉变量与四档字号、共享 Schema HTTP 客户端                                                                                            | `src/miniprogram/components/page-shell/`、`src/miniprogram/layout.ts`、`src/miniprogram/theme.ts`、`src/miniprogram/api-client.ts` |
| Skill 契约   | 追加请求校验与服务端失败映射，暂未注册为生产工具                                                                                                                           | `src/miniprogram/skills/journal/contract.ts`                                                                                       |

### 已冻结的契约约定

- 成功响应为 200，追加成功为 201；错误响应统一为 `{ error: { code, retryable }, requestId }`，响应头带 `X-Request-Id`，所有响应 `Cache-Control: no-store`。
- 错误码沿用开发文档，并保留 P0 已使用的 `WECHAT_LOGIN_FAILED`（502，不重试）；仅 `RATE_LIMITED` 与 `UNAVAILABLE` 标记为可重试。
- `day` 为真实公历 `YYYY-MM-DD`，`time` 为 `HH:mm` 或 `null`；阅读顺序为已知时间升序、未知时间最后、同刻按提交序号升序；搜索按日期降序、日内阅读顺序逆序。
- 追加日期不得晚于账户时区下的今天；正文去首尾空白后为 1–5000 个 Unicode 码点，媒体 0–9 个且不可重复；幂等键必填并限制 1–128 个码点。相同键相同规范化输入旋转原回执，不同输入返回 `KEY_CONFLICT`。
- 游标使用 HMAC 签名，绑定账户、筛选条件、方向、快照版本和最后排序键；搜索条件只保存密钥哈希，不暴露原文。锚点定位必须包含目标，目标不存在返回 `NOT_FOUND`。
- 写会话绑定签发时的账户修订号；关闭授权使旧写会话失效，并发出新修订号，重新开启后旧写会话仍不可用。授权确认哈希在数据库中只能消费一次。
- 媒体校验在追加事务内完成：非本人、不存在或不是合法服务端 ID 格式的媒体返回 `NOT_FOUND`，过期返回 `EXPIRED`，操作键不一致或已绑定返回 `KEY_CONFLICT`；失败不产生日记或部分绑定。空日携带 `anchorId` 返回 `NOT_FOUND`。共享样例中的账户、条目与媒体标识均为 UUID，可直接传给真实 SQL 函数。

## 本地验证证据

- `vp run verify`：格式、Lint、类型检查、架构、忽略指令检查、测试与每文件 100% 覆盖率、构建和产物冒烟全部通过。测试覆盖共享契约样例、服务端模块、适配器、HTTP 接口、读端客户端、页面外壳与 Skill 契约映射。
- `vp run verify:guardrails`：35/35 个反向探针通过，合法代码未被误拦截。
- `vp run test:mutation`：共享规则与业务服务变异分数 98.48%（582/591 杀死，阈值 95），服务端四个模块均为 100%；剩余 9 个存活为日期比较与月份格式校验中的等价分支。
- 构建产物冒烟确认独立页面、P1 页面外壳组件与脚本、八个 `/api/v1` 云函数入口以及两份 SQL 迁移均进入产物，且不含测试文件或 TypeScript 源文件。
- 真实 EdgeOne Makers PostgreSQL 验证：在工作空间创建 `little_days` 数据库（`ap-guangzhou`），通过 `makers db sql` 应用 `0001_p0_tx_probe.sql` 与 `0002_p1_core.sql` 并重复应用成功；随后通过 Makers Data API 以服务密钥调用真实 RPC，验证登录码单次消费与失败回滚、会话查询、授权开启/关闭/重开与修订号冲突、确认凭据重复消费拒绝、追加未来日期拒绝、共享 UUID 样例通过真实追加函数、幂等重放与键冲突、同文新键两条记录、未知时间排序、窗口前后游标、空日锚点 `NOT_FOUND`、日历、变化、搜索分页、跨账户媒体与读取拒绝、媒体过期与已绑定拒绝。另验证公开密钥和服务密钥直接访问个人表均被拒绝、公开密钥不能执行受控 RPC。验证结束后已清理全部测试行与临时探针函数，核心表计数归零。
- EdgeOne SQL 网关约束：网关对函数体内的 CTE、子查询、PL/pgSQL `INSERT`/`SELECT INTO` 以及部分表达式组合返回 HTTP 566。迁移使用受控的 `p1_helper_*` SQL 函数与循环实现等价事务语义，避免在函数体使用上述写法；helper 函数执行权限已从所有 API 角色撤销，仅由 `SECURITY DEFINER` 业务函数调用。
- EdgeOne Makers 云函数部署：创建 direct upload 项目 `little-days`（`makers-jmub22mwitlb`），将数据库 `little_days` 以别名 `MY_PG` 绑定到项目（注入 `MY_PG_URL`、`MY_PG_PUBLISHABLE_KEY`、`MY_PG_SECRET_KEY` 等变量），配置 `WECHAT_APP_ID`、随机生成的 `P1_CURSOR_SECRET` 和占位 `WECHAT_APP_SECRET`，然后部署包含 `cloud-functions/`、`db/migrations/` 与 `edgeone.json` 的 `dist/`。部署路由包含 `/api/health`、两个 P0 诊断路由与八个 `/api/v1` 路由。使用完整签名预览地址激活后验证：`/api/health` 返回 204；`POST /api/v1/session` 的 writer 返回 403 `SOURCE_UNVERIFIED`、reader 返回 403 `FORBIDDEN`；`GET /api/v1/account` 带无效 Bearer 返回 401 `SESSION_EXPIRED`（说明数据库绑定与运行时配置已注入并可用）；`POST /api/p0/identity` 返回 404 `P0_DIAGNOSTICS_DISABLED`。当前仅部署云函数，没有静态首页，因此根路径返回 404；小程序端尚未发布。
- 开发者工具模拟器（Pixel 9 Android，微信 8.0.81，基础库 3.18.1）：重新编译后 `pages/diag/index` 与 `components/page-shell/index` 的 WXML、WXSS 编译通过；打开诊断页可见自定义导航、返回入口、右上胶囊避让、底部安全区与纸面/绿色主题变量。截图：[P1 导航外壳模拟器结果](p1-evidence/diag-shell.jpg)。这只是模拟器结果，不是双端真机验收。

### 隔离测试说明

TypeScript 测试用假微信响应、假 Data API 响应、假时钟和预置会话证明代码分支；真实数据库与 Data API 验证使用隔离测试数据和服务密钥，没有真实分发写令牌或读令牌。`unverifiedProofVerifier` 与 `unverifiedConfirmationVerifier` 对一切证明返回未验证，因此未替换为平台验证实现前，生产 `session` 与 `permission` 均不会放行。

## 仍需真实环境完成

- **调用来源与阅读授权证明未解决**：需要平台可验证的调用来源证据、阅读端授权证据，以及与账户/目标值/修订号绑定的一次性确认凭据；不能在证明未验证前把客户端声明或界面弹窗当作依据。
- **真实微信凭据与端到端验收**：项目环境中的 `WECHAT_APP_SECRET` 仍是占位值，接入真实微信登录前必须替换；来源证明、阅读授权与一次性确认适配器仍未实现可验证凭据，生产 `session`/`permission` 继续 fail-closed。还需要真实 AppID、平台小程序发布、网关超时/请求体大小和时区默认值的端到端核对。
- **真实 AppID 与双端真机**：验证 P1 `page-shell` 在 Skyline 下的胶囊避让、底部安全区、CSS 变量与诊断页回归；P1 截图与 P0 的设备/性能证据仍是模拟器结果，不替代真机验收。
- **未进入 P1 的能力**：媒体上传/文件读取（P4）、导出（P5）、反馈与设置页（P5）、Skill 工具注册与真实长文/查询接通（P2/P3）尚未实现或开放。
