# JSON API v0.2

Express 路由前缀 `/api`；成功 `{data: ...}`，失败 `{error:{message,code}}`。时间以 ISO 8601 UTC 传输。回收预约详情和预约履历按北京时间显示。写入 JSON，附件上传为原始二进制。会话由 HttpOnly Cookie 承载，当前账号启用状态每次请求检查。

业务写入可携带 `Idempotency-Key`（或 requestKey，8–80 字符）；相同用户、路由、键及内容重试返回首次成功结果，不重复写业务。相同键不同内容拒绝。前端每个操作表单生成稳定键，修改校验失败不会丢弃输入。

## 身份与基础

网页使用 `/w/<32位小写十六进制窗口标识>/api` 访问同一组接口。会话 Cookie 为 `jxy_window_session`，Path 限于该窗口的 API 目录。旧客户端和外部身份接口仍可使用 `/api` 与 `jxy_session`。附件返回值保存为 `/api/files/...`，网页预览、下载和上传时使用当前窗口的前缀。

| 方法与路径       | 说明                                                                                          |
| ---------------- | --------------------------------------------------------------------------------------------- |
| GET /health      | 无需登录，真实 MySQL 就绪、版本及演示标志                                                     |
| POST /register   | username/password/name/campus；只能注册 member                                                |
| POST /login      | username/password；设置会话 Cookie                                                            |
| POST /logout     | 结束当前会话，登录/退出留时间日志                                                             |
| POST /password   | oldPassword/password；校验旧密码，使该用户全部会话失效                                        |
| PUT /profile     | name/campus/contact；拒绝 role 等自行提权字段                                                 |
| GET /bootstrap   | 当前账号、角色、类别校区、规则、积分及概览                                                    |
| GET /updates     | 业务事件版本和当前账号的 unreadNotifications；前端每 3 秒检查                                 |
| GET /notifications | member/collector；仅本人的 `{unread,items}`，未读优先，最多 50 条                        |
| POST /notifications/:id/read | 标记本人通知已读，返回 `{donationId,unread}`，可重复调用                      |
| POST /files      | 原始 PNG/JPEG/WebP/PDF，Content-Type、X-File-Name（URI 编码）；≤10MB，返回 url/name/mime/size |
| GET /files/:uuid | 逐业务授权读取；PDF 作为附件下载；无公共上传目录                                              |

附件字段是上述返回对象组成的数组，也兼容已验证旧版图片 data URL 迁移；业务最多 5 个。旧物原照片与交接照片合计最多 5 张。证明可用 PDF，交接及物品照片只接受图片。

## 回收与点位

| 路径                                   | 角色和主要参数                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------- |
| GET /donations                         | 按本人/分配/所属点位/机构/学校授权；学校可传 from/to/institutionId                  |
| GET /donations/:id                     | 同列表权限的详情；`available_actions` 为当前角色及状态允许的操作                    |
| POST /donations                        | member；draft 可选，title/category/quantity/description/preference/photos/campus    |
| POST /donations/:id/save 或 submit     | 本人草稿；保存或完整校验后提交                                                      |
| POST /donations/:id/book               | 本人；method、appointment、campus、contact；上门 location；定点 pointId             |
| POST /donations/:id/reschedule         | 用户/已接单回收员；新安排及 reason；已接单生成待对方确认提案                        |
| POST /donations/:id/decide-change      | 提案另一方；accept=true/false                                                       |
| POST /donations/:id/cancel             | 本人；reason；交接完成前                                                            |
| POST /donations/:id/assign             | school；collectorId；仅上门                                                         |
| POST /donations/:id/claim 或 decline   | 分配回收员；拒单 reason                                                             |
| POST /donations/:id/handover           | 负责回收员；quantity/weight/photos/note；至少一张图，数量差异写 note                |
| POST /donations/:id/confirm 或 dispute | 本人；异议 reason，确认后才算交接完成                                               |
| POST /donations/:id/classify           | 回收员；classification；双方交接后按有效规则计一次积分                              |
| POST /donations/:id/issue              | 回收员；reason/photos，暂缓交接                                                     |
| POST /donations/:id/photos             | 本人；调整交接确认前的旧物照片                                                      |
| POST /donations/:id/void               | school；reason，未合批可核实撤销，留积分冲回记录                                    |
| GET /donations/:id/timeline            | 相关人员履历                                                                        |
| GET /locations                         | 相关角色点位；成员只见开放点                                                        |
| POST /locations、PUT /locations/:id    | school；name/campus/location/contact/openTime/closeTime/categories/staffIds/enabled |
| GET /handover-issues                   | 回收员本人或学校                                                                    |
| POST /handover-issues/:id/resolve      | school；decision=continue/terminate、response                                       |

### 注册

- GET /health 的 `registration` 字段：允许注册的邮箱域名（domains）、是否配置了发信（mail）、核验方式（mode：`review` 人工核验，`code` 邮箱验证码）。
- POST /register 需要 `username`、`password`、`name`、`studentId`（学号或工号，5–12 位数字或字母）和 `email`（域名必须在允许范围内）。邮箱或学号已被使用返回 409。
  - mode 为 `review`：创建待核验账号，返回 `pending: true`。核验通过前登录返回 403“正在等待学校核验”。
  - mode 为 `code`：还需要 `code`。POST /register/code `{email}` 向邮箱发 6 位验证码，10 分钟有效，同一邮箱 60 秒内只发一次，输错 5 次作废。验证通过后账号立即可用，返回 `pending: false`。
- GET /registrations：school、admin 查看待核验的申请（姓名、账号、校区、student_id、email、申请时间）。
- POST /registrations/:id/review `{approve, reason}`：school、admin。通过后账号可以登录；不通过必须写原因，账号停用并释放邮箱和学号，申请人登录时看到原因。已处理的申请返回 409。

### 草稿

- 草稿只对提交者本人可见：其他角色的列表、详情、履历、附件、统计和审计列表里都不出现；提交之后才进入业务流程。
- 草稿的数量可以留空；填写时必须是 1–500 的整数，小数会被拒绝（不再被数据库四舍五入）。
- 保存或提交草稿时可带 `baseRevision`（列表和详情里的 `revision`）：如果这份草稿在别处已经保存过，返回 409，不覆盖新内容。也接受 `baseUpdatedAt`。
- 草稿保存时不再包含的照片，如果没有别处引用，会从服务器上删除。
- POST /donations/:id/delete：member 删除本人的草稿，随草稿上传且没有别处引用的照片一并删除。已提交的记录不能删除。
- POST /reservations/redeem 的 `code` 会先去掉空格和短横线并转为大写，可以直接粘贴页面上四位一组的凭证。

### 地图与上门行程

坐标一律是 WGS-84，`lat`/`lng` 两项同时给出或同时留空（留空表示没有在地图上标记）。

- GET /map：不需要登录。返回底图配置（tiles、subdomains、coords、attribution、campuses）和启用中的回收点（不含联系人与工作人员）。GET /bootstrap 的 `map` 字段是同一份配置。
- POST/PUT /locations、POST /donations/:id/book|reschedule、POST/PUT /listings 都接受可选的 `lat`/`lng`。定点回收的预约坐标取自所选点位，传入的值会被忽略。机构看不到提交者的坐标。
- POST /donations/:id/depart：回收员对本人已接单的上门任务登记出发，可附当前位置；提交者收到通知。POST /donations/:id/arrive：登记到达。
- POST /position：回收员上报 `{lat,lng}`。没有进行中的行程时返回 `{tracking:false}` 且不保存。
- GET /donations/:id/track：member（本人）、collector（本人任务）、school。返回 status、departed_at、arrived_at、destination、collector。回收员位置只在“已出发、尚未登记交接”期间提供，并且只取本次出发之后上报的。
- GET /donations/:id/track 的 `collector` 带 `stale`：位置超过 2 分钟没有更新时为 true；满 30 分钟不再返回坐标（collector 为 null），改由 `position_expired: true` 和 `last_seen_at` 说明最后更新时间。
- GET /places?q=&campus=：登录后可用的地址搜索，优先返回所选校区附近的结果；GET /places?lat=&lng=：按坐标查地名。两者都由服务器代为请求地理编码服务（默认 OpenStreetMap Nominatim），带缓存和限速；`GEOCODER_URL=none` 时返回 `{enabled:false,items:[]}`。bootstrap 的 `map.search` 表示是否可用。
- POST /donations/:id/assign 新增一种情况：交接已确认、尚未分类，而原回收员已停用或转岗时，学校可改派他人完成分类（状态保持 collected）。

### 其他校验

- 所有日期时间按年月日逐项核对，不存在的日期（如 2 月 30 日）返回 400，不会被换算成别的日子。
- 机构登记处理结果时，处理时间早于批次接收时间返回 400。
- 领取期限已过的物品：普通用户的列表里不再出现；学校和发布机构看到的 `status` 为 `ended`。
- 带 Idempotency-Key 的重试只要内容相同就返回原结果，与字段顺序无关。
- 地址搜索的上游服务出错或返回非数据内容时，统一返回 502，并提示可以直接在地图上选点。

## 批次与审核

学校统计接口 `GET /stats` 返回 `overdue` 和 `overdueBatches`。全校超期清单独立于回收记录筛选，按确认接收时间排序。每条含批次 ID、名称、所属机构、`received_at`、已停留整天数 `elapsedDays` 和最近一次处理结果的审核状态。

| 路径                                       | 角色和参数                                                                                                                  |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| GET /batches                               | 学校全部，机构本人及开放批次，回收员相关来源                                                                                |
| POST /batches                              | school；title/route/requirements/donationIds，route=公益/维修/材料回收                                                      |
| POST /batches/:id/edit                     | school；未认领时修改分组、去向和资料                                                                                        |
| POST /batches/:id/publish 或 withdraw      | school；撤回 reason，释放来源                                                                                               |
| POST /batches/:id/claim                    | 有效合作机构；类别匹配、互斥                                                                                                |
| POST /batches/:id/release                  | school；reason，未接收时重新开放认领                                                                                        |
| POST /batches/:id/receive 或 receipt-issue | 本机构；quantity/note，或差异 reason                                                                                        |
| POST /batches/:id/resolve-receipt          | school；decision、reason；继续后机构重新核对                                                                                |
| POST /batches/:id/process                  | 本机构；progress=processing/completed、quantity、processTime、method、result、proofs、stockState、usable、inventoryQuantity |
| POST /batches/:id/supplement               | 本机构；已审核结果补 note/proofs，仍生成待审修订                                                                            |
| GET /batches/:id/results                   | school/本机构；全部修订                                                                                                     |
| POST /process-results/:id/review           | school；status=approved/rejected、reason                                                                                    |

stockState 取 in_stock/donated/repairing/recycled。只有 completed + approved + in_stock + usable 才可申请公益物品，且 inventoryQuantity 足够。

## 公益、积分与投诉

| 路径                                  | 说明                                                                                                                                                             |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET /listings                         | 普通用户已审核；机构另见本人；学校全部                                                                                                                           |
| POST /listings                        | 有效机构；batchId/title/category/description/photos/quantity/points/campus/pickup/condition/pickupStart/pickupEnd/perPersonLimit/stockState=in_stock/usable=true |
| PUT /listings/:id                     | 本机构退回后修改重交，留原版本                                                                                                                                   |
| POST /listings/:id/review 或 withdraw | school；status/reason 或撤回 reason                                                                                                                              |
| GET /reservations                     | 本人或学校；学校可传日期筛选                                                                                                                                     |
| POST /reservations                    | member；listingId/quantity；冻结积分和预留库存                                                                                                                   |
| POST /reservations/:id/cancel         | 本人领取前取消；到期后台自动释放                                                                                                                                 |
| POST /reservations/redeem             | 仅 school；code，正式扣积分及实物库存                                                                                                                            |
| GET /ledger                           | total/frozen/balance（可用）/entries/holds                                                                                                                       |
| GET /certificate                      | 本人课程参与记录，非官方认证                                                                                                                                     |
| GET/POST /activity-records            | 本人查看、school 核实登记活动奖励；扩展保留功能                                                                                                                  |
| POST /activity-records/:id/void       | school 核实撤销，reason                                                                                                                                          |
| GET/POST /complaints                  | 权限内查看/本人关联记录提交；targetType/targetId/problemType/subject/content/expected/evidence                                                                   |
| POST /complaints/:id/supplement       | 本人/授权人员；content/photos                                                                                                                                    |
| POST /complaints/:id/authorize        | school；userId，必须是相关人员                                                                                                                                   |
| POST /complaints/:id/resolve          | school；reason/response；转等待用户确认                                                                                                                          |
| POST /complaints/:id/appeal           | 本人；reason，一次复核，保留原答复                                                                                                                               |
| POST /complaints/:id/confirm          | 本人确认结案                                                                                                                                                     |
| POST /complaints/:id/adjust-points    | school；delta/reason/operationId，关联用户及工单、防重复更正                                                                                                     |

## 管理与扩展

GET /users、POST /users、PATCH /users/:id：系统管理员维护账号；学校只读工作人员目录。GET /institutions、PUT /institutions/:id：学校维护 name/contact/categories/qualification/proofs/approved/active；暂停合作仍可查历史。GET/PUT /settings：学校改 reservationHours/complaintDays 和六类 rules=[{category,basis:quantity或weight,rate}]；GET /point-rule-history 保留历史。

GET /stats?from=&to=&institutionId=：school；筛选内 records/donations/categories，附全局 routes/claims/complaints/overdue。GET /audit：school/admin 最近 200 条业务审计。GET /storage：admin 上传卷可用容量。POST /identity-mappings：admin issuer/subject/userId。

POST /integrations/:kind 默认关闭，需要 INTEGRATION_KEY。请求头：X-Jxy-Time（13 位毫秒）、X-Jxy-Nonce（8–80 位字母数字/_/-）、X-Jxy-Signature（小写 SHA256 十六进制）。签名内容为 `time + '.' + nonce + '.' + 原始JSON字节`，HMAC-SHA256；允许 ±5 分钟且 nonce 不重复。

- identity：issuer/subject 映射有效本地用户，返回本地会话，不接受外部角色。
- weighing：donationId/deviceId/weight，仅存建议读数，requiresHumanConfirmation=true。
- partner-event：batchId/institutionId/message，核对归属后保存待核实回执，不更改接收、审核或库存。

真实校方认证/设备/机构协议未接入；维护者以可信适配器调用这些预留接口，不接受上传执行脚本。
