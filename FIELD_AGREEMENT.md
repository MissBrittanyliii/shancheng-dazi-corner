# 山城·搭子角 — 邀约字段约定（给罗苑萍）

> 用途：邀约已接入 WorkBuddy 云数据库，前后端按下面这份字段对齐。
> 当前实现差异：`image` 字段存的是压缩后的 dataURL 文本（上限 20 万字符），不是 https URL；对象存储需要登录态，留待后续接入。
> 前端代码：`app.js` 里的 `invitationApi` 是数据层门面，统一返回 `{ data, error: { code, message } }`；`mapCloudRow()` 负责云端行 ↔ 页面结构转换。
> 服务端校验：数据库 CHECK + 触发器强校验 `type/school/location/time/tags/description/nickname/max/image_data/joined/comments`，前端 F12 改不动这些规则。

---

## 1. 一条邀约的完整字段

| 字段名 | 类型 | 是否必填 | 示例 | 说明 |
|---|---|---|---|---|
| `id` | string | 是（响应里必须有） | `"inv_8b3f9e5377e2a24f0094f2e1f5859b68"` | 唯一标识。当前由数据库触发器生成 `inv_<md5>`，返回给前端仍是字符串。 |
| `type` | string 枚举 | 是 | `"吃饭"` | 只能是 `吃饭` / `出行` / `看展` 三选一。 |
| `school` | string | 否 | `"重庆大学"` | 可为空字符串 `""`。前端下拉固定 9 个选项，见下方枚举。 |
| `location` | string | 是 | `"沙坪坝区 · 三峡广场"` | 最长 40 字。 |
| `time` | string | 是 | `"2026-12-08T18:30"` | 格式 `YYYY-MM-DDTHH:mm`，表示**重庆本地时间**（不带时区后缀）。入库请按 `Asia/Shanghai` 解析成 timestamptz。 |
| `tags` | string[] | 是（至少 1 个） | `["AA制","火锅"]` | 前端把逗号/中文逗号/顿号分隔的输入切成数组，并去掉开头的 `#`。 |
| `description` | string | 是 | `"想吃一顿热乎乎的火锅。"` | 最长 80 字。 |
| `nickname` | string | 是 | `"山城小面"` | 最长 16 字。只是昵称，**不要填真名、手机号、微信号**。 |
| `max` | number | 是 | `4` | 人数上限，前端只给 `2 / 3 / 4 / 6` 四个选项，默认 `2`。 |
| `image` | string | 否 | `"data:image/jpeg;base64,..."` | 配图。当前实现：压缩后以 dataURL 文本存入 `image_data`（约 60–120KB，上限 20 万字符），不是 https URL；对象存储需要登录态且平台不提供公开 URL，暂未接入。没有图时是空字符串 `""`。 |
| `joined` | string[] | 否（默认 `[]`） | `["黄桷坪"]` | 已加入者的昵称列表。长度不超过 `max`；加入/退出由 `invitationApi.updateJoined(id, joined)` 更新，数据库触发器只允许修改这一个字段，其他字段的 UPDATE 会被拒（`ONLY_JOINED_MUTABLE`）。 |
| `comments` | object[] | 否（默认 `[]`） | `[{"nick":"黄桷坪","text":"几点到？"}]` | 公开留言。每项固定 `nick`（string）、`text`（string，最长 80）。说明：`invitations.comments` 现在只保留云端演示数据；**用户新写的留言走 `messages` 表**（`thread_id = "cmt::邀约id"`、`sender = nick`、`receiver = ""`、`text`、`invite_id`），由前端合并展示。签约时两边都要能读到。 |
| `createdAt` | number | 是（排序用） | `1765043200000` | Unix 毫秒时间戳。当前由数据库触发器生成，前端不传；列表按它倒序。 |

### 枚举值

- `type`：`吃饭` / `出行` / `看展`
- `school`：`重庆大学` / `西南大学` / `重庆邮电大学` / `四川美术学院` / `重庆师范大学` / `重庆医科大学` / `重庆交通大学` / `重庆移通学院` / `其他` / `""`

---

## 2. 一条真实形状的例子

```json
{
  "id": "inv_8b3f9e5377e2a24f0094f2e1f5859b68",
  "type": "吃饭",
  "school": "重庆大学",
  "location": "沙坪坝区 · 三峡广场",
  "time": "2026-12-08T18:30",
  "tags": ["AA制", "火锅", "能吃辣"],
  "description": "想找能吃辣的搭子，一起去吃一顿热乎乎的重庆火锅。",
  "nickname": "山城小面",
  "max": 4,
  "image": "",
  "joined": ["黄桷坪"],
  "comments": [{ "nick": "黄桷坪", "text": "我超能吃辣，几点到？" }],
  "createdAt": 1765043200000
}
```

---

## 3. 当前实际调用方式（数据层 API 门面）

| 动作 | 实际代码 | 请求数据 | 返回 |
|---|---|---|---|
| 拉列表 | `invitationApi.list()` | 无 | `{ data: 云端行数组, error: null | { code, message } }`，行由 `mapCloudRow()` 转成页面结构 |
| 发邀约 | `invitationApi.create(payload)` | `type/school/location/event_time_local/tags/description/nickname/max_people/image_data` | `{ data: 新建完整行, error: null | { code, message } }` |

所有失败统一为 `{ error: { code, message } }`，例如：

```json
{ "error": { "code": "INVALID_INPUT", "message": "学校不在可选范围内" } }
```

平台只提供 database / auth / storage / llm，不提供自定义云函数，因此没有 `GET /api/invitations`、`POST /api/invitations` 这类 HTTP REST 路径，也没有 HTTP 状态码；业务 `code` 已覆盖同等语义。若后续接入自建服务端，前端列表已有骨架屏和重试 UI，只需替换门面内部实现。

---

## 4. 两个容易踩坑的地方

1. **时间**：数据库用 `timestamptz` 存，但前端表单给的是重庆本地的 `YYYY-MM-DDTHH:mm`。转换时区要按 `Asia/Shanghai`，不要按服务器所在时区。
2. **图片**：前端上传前已把图压到最长边 1000px、JPEG 质量 0.72。当前实际是把 dataURL 文本存进 `image_data`（上限 20 万字符），**未使用对象存储**；后续接对象存储时改为返回 https URL，只把 URL 放进 `image` 字段。

---

## 5. 私信表 `messages`（已接入云端）

| 字段名 | 类型 | 说明 |
|---|---|---|
| `id` | string | 数据库生成 `msg_<md5>` |
| `thread_id` | string | 会话 id = 双方昵称排序后用 `::` 拼起来，再拼邀约 id，例如 `"小面::阿May::inv_xxx"`，保证收发双方算出同一个值 |
| `sender` | string | 发送者昵称，1–16 字 |
| `receiver` | string | 接收者昵称，1–16 字 |
| `text` | string | 消息正文，1–200 字 |
| `invite_id` | string | 关联的邀约 id，可为空 |
| `invite_title` | string | 邀约地点，用于会话列表预览，可为空 |
| `created_at` | number | Unix 毫秒时间戳，数据库生成，列表按它升序 |

数据层门面 `messageApi.list()` / `messageApi.send(payload)`，错误格式同为 `{ error: { code, message } }`。RLS 只允许 `SELECT` + `INSERT`，前端不能改删消息。

**同步方式**：平台无 WebSocket 服务，采用轮询——页面在前台时每 4 秒拉一次全表，前端按昵称过滤出与自己有关的消息；切回页面时立即拉取。因此对方发消息后最多约 4 秒可见，无需手动刷新。

**身份与隐私**：无登录，身份即昵称（自由文本）。别人填相同昵称可查看对应会话，无法做到「只有你俩看得见」。要真正私密需加登录并给消息行加归属校验（`owner_id = auth.uid()` + RLS）。

---

## 6. 加入 / 退出（已接入云端 + 实时同步）

`invitationApi.updateJoined(id, joined)` 对 `invitations` 执行 `UPDATE joined`，返回完整行，错误格式 `{ error: { code, message } }`。RLS 已开放 `UPDATE`，但触发器 `invitations_guard_join_update_trigger` 强制：

- 除 `joined` 外任何字段变化 → `ONLY_JOINED_MUTABLE`（F12 改标题/描述/时间等全部被拒）
- 加入人数超过 `max_people` → `JOINED_EXCEEDS_MAX`
- 昵称空或超 16 字 → `INVALID_JOINED_NICK`；重复昵称 → `DUPLICATE_JOINED`
- 一次 UPDATE 只能加或减 1 人 → `JOINED_DELTA_INVALID`

因此前端即使被 F12 篡改，也只能合法地加入或退出一人，改不了别人的邀约内容。同步方式与私信相同：前台每 4 秒轮询，加入人数和状态几秒内自动更新，无需刷新。身份仍是昵称，别人填相同昵称可冒名加入/退出，属开放演示取舍。
