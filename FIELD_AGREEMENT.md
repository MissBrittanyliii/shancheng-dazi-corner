# 山城·搭子角 — 邀约字段约定（给罗苑萍）

> 用途：现在前端把邀约存在浏览器 localStorage；接数据库时，两边按下面这份字段对齐即可。
> 前端代码：`app.js` 里的 `withDefaults()` 定义了默认值，`dom.form` 提交处定义了新邀约结构。

---

## 1. 一条邀约的完整字段

| 字段名 | 类型 | 是否必填 | 示例 | 说明 |
|---|---|---|---|---|
| `id` | string | 是（响应里必须有） | `"user-1765043200000"` | 唯一标识。前端本地用 `user-<毫秒时间戳>`；数据库建议用自增主键或 UUID，返回给前端仍是字符串。 |
| `type` | string 枚举 | 是 | `"吃饭"` | 只能是 `吃饭` / `出行` / `看展` 三选一。 |
| `school` | string | 否 | `"重庆大学"` | 可为空字符串 `""`。前端下拉固定 9 个选项，见下方枚举。 |
| `location` | string | 是 | `"沙坪坝区 · 三峡广场"` | 最长 40 字。 |
| `time` | string | 是 | `"2026-12-08T18:30"` | 格式 `YYYY-MM-DDTHH:mm`，表示**重庆本地时间**（不带时区后缀）。入库请按 `Asia/Shanghai` 解析成 timestamptz。 |
| `tags` | string[] | 是（至少 1 个） | `["AA制","火锅"]` | 前端把逗号/中文逗号/顿号分隔的输入切成数组，并去掉开头的 `#`。 |
| `description` | string | 是 | `"想吃一顿热乎乎的火锅。"` | 最长 80 字。 |
| `nickname` | string | 是 | `"山城小面"` | 最长 16 字。只是昵称，**不要填真名、手机号、微信号**。 |
| `max` | number | 是 | `4` | 人数上限，前端只给 `2 / 3 / 4 / 6` 四个选项，默认 `2`。 |
| `image` | string | 否 | `"data:image/jpeg;base64,..."` 或 `"https://.../xxx.jpg"` | 配图。当前纯前端版存压缩后的 dataURL（约 60–120KB）；**接后端时请改成上传文件后返回 https URL**，前端可以直接把 URL 放进同一字段显示。没有图时是空字符串 `""`。 |
| `joined` | string[] | 否（默认 `[]`） | `["黄桷坪"]` | 已加入者的昵称列表。长度不应超过 `max`。 |
| `comments` | object[] | 否（默认 `[]`） | `[{"nick":"黄桷坪","text":"几点到？"}]` | 公开留言。每项固定 `nick`（string）、`text`（string，最长 80）。 |
| `createdAt` | number | 是（排序用） | `1765043200000` | Unix 毫秒时间戳。前端本地用 `Date.now()` 生成；**数据库 POST 时建议服务端自己生成并覆盖客户端传值**。列表默认按它倒序。 |

### 枚举值

- `type`：`吃饭` / `出行` / `看展`
- `school`：`重庆大学` / `西南大学` / `重庆邮电大学` / `四川美术学院` / `重庆师范大学` / `重庆医科大学` / `重庆交通大学` / `重庆移通学院` / `其他` / `""`

---

## 2. 一条真实形状的例子

```json
{
  "id": "user-1765043200000",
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

## 3. 前端会怎么调用（接接口时只需改 `loadInvitations()`）

| 动作 | 方法 / 路径 | 请求体 | 返回 |
|---|---|---|---|
| 拉列表 | `GET /api/invitations` | 无 | 上面格式的数组，按 `createdAt` 倒序 |
| 发邀约 | `POST /api/invitations` | 除 `id`、`createdAt`、`joined`、`comments` 外的字段；若有图，传 `imageDataUrl` 字符串 | 新建后的完整对象（含服务端生成的 `id`、`createdAt`、`image` URL） |

失败时建议统一返回：

```json
{ "error": { "code": "SERVER_ERROR", "message": "服务器开小差了" } }
```

前端列表已经有「加载中骨架屏」和「加载失败，点这里重试」，接到真实接口后不用改 UI，只要把 `loadInvitations()` 里的本地读取换成 `fetch('/api/invitations')` 即可。

---

## 4. 两个容易踩坑的地方

1. **时间**：数据库用 `timestamptz` 存，但前端表单给的是重庆本地的 `YYYY-MM-DDTHH:mm`。转换时区要按 `Asia/Shanghai`，不要按服务器所在时区。
2. **图片**：localStorage 只有约 5MB，所以前端上传前已把图压到最长边 1000px、JPEG 质量 0.72。数据库不要存 dataURL 全文，应该存文件 URL，只把 URL 放进 `image` 字段。
