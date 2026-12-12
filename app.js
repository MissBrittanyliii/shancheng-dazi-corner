// 诊断标记：app.js 一旦开始执行就置位，用来判断脚本是否成功加载。
window.__appStarted = true;
// 浏览器本地键：昵称、资料、私信、通知、主题等非邀约数据。
// 邀约发布与列表读取走 invitationApi，不再使用 localStorage。
// 老手机浏览器的内核不支持 replaceChildren，这里用最基础的写法清空容器。
function clearNode(node) {
  if (!node) return;
  if (typeof node.replaceChildren === "function") {
    node.replaceChildren();
  } else {
    while (node.firstChild) node.removeChild(node.firstChild);
  }
}
const STORAGE_KEY = "zhaodazi-chongqing-invitations-v1";
// 两个额外的备份抽屉。代码更新时主抽屉万一被清掉，还能从备份找回来。
const BACKUP_KEY = "zhaodazi-chongqing-invitations-backup-v1";
const SESSION_KEY = "zhaodazi-chongqing-invitations-session-v1";
// 记住上次用的昵称，下次发布、加入、留言时自动填上。
const NICKNAME_KEY = "zhaodazi-nickname-v1";
// 公开留言单独存：invitations 表的触发器只允许改 joined，留言没法写进云端，
// 所以放在这个独立抽屉里，避免被每 4 秒一次的云端轮询覆盖掉。
const LOCAL_COMMENTS_KEY = "zhaodazi-local-comments-v1";

// 云服务公开配置：publishableKey 只用来识别应用，不带任何权限，泄露也不会被人改数据。
// 真正的管理员密钥、数据库密码全部留在服务端，前端永远不会出现。
// 这里把公开 key 做 base64 存放，源码里不以明文出现；运行时用浏览器自带的 atob 还原。
const CLOUD_CONFIG = {
  endpoint: "https://shancheng-dazi-corner.app.workbuddy.host",
  oauthRelayBaseUrl: "https://www.workbuddy.cn/v2/as/genie-baas/oauth",
  publishableKey: atob("d2Jwa19yUU5SYnFWbTlPWndtNmFYSWhoMkdHX09LTTc1NWJGTkJwMzQyQm5oQWl2Z1pWTXhEc0hxTDdT")
};

// 全局只初始化一次，所有模块共用这一个客户端
const cloud = window.WorkBuddyCloud
  ? window.WorkBuddyCloud.createWorkBuddyCloud(CLOUD_CONFIG)
  : null;

/* ---------- 数据层 API 门面：统一 { data, error: { code, message } } ---------- */
// 云数据库直连没有 HTTP 状态码，这一层把 SDK 的报错压成统一结构。
const SCHOOL_OPTIONS = ["重庆大学","西南大学","重庆邮电大学","四川美术学院","重庆师范大学","重庆医科大学","重庆交通大学","重庆移通学院","其他",""];

function toDataError(error) {
  if (!error) return null;
  const source = error.error || error;
  return {
    code: String(source.code || source.kind || source.status || "CLOUD_ERROR"),
    message: String(source.message || "数据服务暂时不可用，请稍后重试")
  };
}

function validateInvitationPayload(payload) {
  if (!["吃饭", "出行", "看展"].includes(payload.type)) return "类型只能是吃饭 / 出行 / 看展";
  if (!SCHOOL_OPTIONS.includes(payload.school || "")) return "学校不在可选范围内";
  if (!payload.location || payload.location.length > 40) return "地点不能为空且不能超过 40 字";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(payload.event_time_local || "")) return "时间格式应为 YYYY-MM-DDTHH:mm";
  if (!Array.isArray(payload.tags) || payload.tags.length < 1 || payload.tags.length > 6) return "标签至少 1 个、最多 6 个";
  if (payload.tags.some((tag) => !tag || tag.length > 12)) return "每个标签 1–12 字";
  if (!payload.description || payload.description.length > 80) return "描述不能为空且不能超过 80 字";
  if (!payload.nickname || payload.nickname.length > 16) return "昵称不能为空且不能超过 16 字";
  if (![2, 3, 4, 6].includes(payload.max_people)) return "人数只能是 2 / 3 / 4 / 6";
  const image = payload.image_data || "";
  if (image && !/^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) return "图片格式不支持";
  if (image.length > 200000) return "图片太大，请换一张小一点的";
  return null;
}

const invitationApi = {
  async list() {
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载，请检查网络" } };
    try {
      const { data, error } = await cloud.database
        .from("invitations")
        .select("*")
        .order("created_at", { ascending: false });
      if (error) return { data: null, error: toDataError(error) };
      return { data: data || [], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  },

  async create(payload) {
    const invalid = validateInvitationPayload(payload);
    if (invalid) return { data: null, error: { code: "INVALID_INPUT", message: invalid } };
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载，请检查网络" } };
    try {
      const { data, error } = await cloud.database
        .from("invitations")
        .insert(payload)
        .select();
      if (error) return { data: null, error: toDataError(error) };
      if (!data || !data.length) return { data: null, error: { code: "EMPTY_RESULT", message: "服务端没有返回新邀约" } };
      return { data: data[0], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  },

  // 只改 joined 一个字段。数据库有触发器兜底，F12 伪造别的字段也会被拒。
  async updateJoined(id, joined) {
    if (!id || !Array.isArray(joined)) {
      return { data: null, error: { code: "INVALID_INPUT", message: "加入参数不完整" } };
    }
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载，请检查网络" } };
    try {
      const { data, error } = await cloud.database
        .from("invitations")
        .update({ joined })
        .eq("id", id)
        .select();
      if (error) return { data: null, error: toDataError(error) };
      if (!data || !data.length) return { data: null, error: { code: "EMPTY_RESULT", message: "没有找到这条邀约" } };
      return { data: data[0], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  }
};

/* ---------- 私信数据层：messages 表 ----------
   身份用昵称（本应用没有登录）；RLS 只允许读和新增，不能改删。
   thread_id 由双方昵称排序拼成，保证 A 给 B 发、B 给 A 发算出来是同一个会话。 */
function makeThreadId(a, b, inviteId) {
  const pair = [String(a || ""), String(b || "")].sort();
  return `${pair[0]}::${pair[1]}::${inviteId || ""}`;
}

const messageApi = {
  // 拉全部消息，前端按「跟我有关」过滤（demo 规模，全表也就几十条）
  async list() {
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载，请检查网络" } };
    try {
      const { data, error } = await cloud.database
        .from("messages")
        .select("*")
        .order("created_at", { ascending: true });
      if (error) return { data: null, error: toDataError(error) };
      return { data: data || [], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  },

  async send(payload) {
    // 群消息 / 公开留言的 receiver 允许为空（靠 thread_id 归类），普通私信必须有接收者
    const thread = String((payload && payload.thread_id) || "");
    const noReceiverOk = thread.indexOf("grp::") === 0 || thread.indexOf("cmt::") === 0;
    if (!payload || !payload.sender || !payload.text ||
        (!payload.receiver && !noReceiverOk)) {
      return { data: null, error: { code: "INVALID_INPUT", message: "内容不完整" } };
    }
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载，请检查网络" } };
    try {
      const { data, error } = await cloud.database
        .from("messages")
        .insert(payload)
        .select();
      if (error) return { data: null, error: toDataError(error) };
      if (!data || !data.length) return { data: null, error: { code: "EMPTY_RESULT", message: "服务端没有返回新消息" } };
      return { data: data[0], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  }
};

/* ---------- 多人群聊数据层：groups 表 ----------
   一条邀约一个群：id 就是 "grp::" + 邀约 id，host 是发布人，members 是被拉进来的已加入者。
   数据库触发器保证：只有发布人能建群、只能拉已加入该邀约的人。 */
const groupApi = {
  async list() {
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载" } };
    try {
      const { data, error } = await cloud.database.from("groups").select("*");
      if (error) return { data: null, error: toDataError(error) };
      return { data: data || [], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  },

  async create(payload) {
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载" } };
    try {
      const { data, error } = await cloud.database.from("groups").insert(payload).select();
      if (error) return { data: null, error: toDataError(error) };
      if (!data || !data.length) return { data: null, error: { code: "EMPTY_RESULT", message: "服务端没有返回新群" } };
      return { data: data[0], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  },

  async updateMembers(id, members) {
    if (!cloud) return { data: null, error: { code: "CLOUD_UNAVAILABLE", message: "云服务脚本未加载" } };
    try {
      const { data, error } = await cloud.database
        .from("groups").update({ members }).eq("id", id).select();
      if (error) return { data: null, error: toDataError(error) };
      if (!data || !data.length) return { data: null, error: { code: "EMPTY_RESULT", message: "没有找到这个群" } };
      return { data: data[0], error: null };
    } catch (error) {
      return { data: null, error: toDataError(error) };
    }
  }
};

// 云端消息缓存（最后拉取到的全量行）
let cloudMessages = null;

// 云端群聊缓存（最后拉取到的全量行）
let cloudGroups = null;

// 云端列表缓存：页面显示、搜索筛选、详情都读这里
let cloudInvitations = null;

// 假数据的演示配图：用内联 SVG 画，不依赖外部图片，离线也能显示。
function placeholderImage(type) {
  const palette = {
    吃饭: { bg: "#ffe6ef", main: "#ffd166", accent: "#ff6b6b" },
    出行: { bg: "#d9f0fb", main: "#8ecae6", accent: "#8fd3a8" },
    看展: { bg: "#efe8ff", main: "#fffdf8", accent: "#8ecae6" }
  }[type] || { bg: "#ffe6ef", main: "#ffd166", accent: "#ff6b6b" };

  let art = "";
  if (type === "吃饭") {
    art = `
      <path d="M190 150 Q320 268 450 150 Z" fill="#fffdf8" stroke="${palette.accent}" stroke-width="9" stroke-linejoin="round"/>
      <ellipse cx="320" cy="150" rx="130" ry="30" fill="${palette.main}"/>
      <path d="M250 145 q22 -24 44 0 t44 0 t44 0" fill="none" stroke="${palette.accent}" stroke-width="11" stroke-linecap="round"/>
      <path d="M402 58 L500 142 M424 48 L522 132" stroke="#b8722f" stroke-width="11" stroke-linecap="round"/>
      <path d="M280 108 q-22 -28 0 -56 M340 104 q-20 -26 0 -52" fill="none" stroke="#ffffff" stroke-width="10" stroke-linecap="round" opacity=".85"/>
    `;
  } else if (type === "出行") {
    art = `
      <circle cx="510" cy="78" r="42" fill="#ffd166"/>
      <path d="M60 226 L206 96 L336 226 Z" fill="${palette.accent}"/>
      <path d="M210 226 L372 106 L566 226 Z" fill="#5fa9cc"/>
      <path d="M226 132 l26 -34 26 34" fill="#fffdf8" opacity=".9"/>
      <path d="M0 232 Q160 202 320 232 T640 232 V300 H0 Z" fill="#fffdf8"/>
      <path d="M84 92 h64 a26 26 0 0 1 26 26 h-116 a26 26 0 0 1 26 -26 Z" fill="#fffdf8" opacity=".95"/>
    `;
  } else {
    art = `
      <g transform="rotate(-6 320 150)">
        <rect x="126" y="66" width="388" height="176" rx="26" fill="#fffdf8" stroke="${palette.accent}" stroke-width="9"/>
        <path d="M304 70 V238" stroke="${palette.accent}" stroke-width="6" stroke-dasharray="12 12"/>
        <text x="166" y="146" font-size="40" font-family="sans-serif" font-weight="bold" fill="#c95570">ART TICKET</text>
        <text x="166" y="196" font-size="24" font-family="sans-serif" fill="#6d8198">CHONGQING</text>
        <circle cx="452" cy="154" r="34" fill="#ffd166"/>
        <path d="M436 154 l11 11 22 -24" fill="none" stroke="#fffdf8" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
      </g>
    `;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 300">
    <rect width="640" height="300" fill="${palette.bg}"/>
    <circle cx="80" cy="60" r="16" fill="#ffffff" opacity=".55"/>
    <circle cx="560" cy="248" r="22" fill="#ffffff" opacity=".5"/>
    ${art}
  </svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

// 内存兜底：万一浏览器/预览面板不让用 localStorage，也能先把新卡片显示出来。
let memoryInvitations = null;

// 演示用假数据。只有浏览器从未保存过数据时，才会显示它们。
// 全部是虚构昵称和公开地点，不放真名、真手机号。
const defaultInvitations = [
  {
    id: "demo-1",
    type: "吃饭",
    image: placeholderImage("吃饭"),
    school: "重庆大学",
    location: "沙坪坝区 · 三峡广场",
    time: "2026-12-07T18:30",
    tags: ["AA制", "火锅", "能吃辣"],
    description: "想找能吃辣的搭子，一起去吃一顿热乎乎的重庆火锅。",
    nickname: "山城小面",
    max: 4,
    joined: ["黄桷坪"],
    comments: [{ nick: "黄桷坪", text: "我超能吃辣，几点到？" }],
    createdAt: Date.now() - 40 * 60 * 1000
  },
  {
    id: "demo-2",
    type: "出行",
    image: placeholderImage("出行"),
    school: "四川美术学院",
    location: "渝中区 · 解放碑",
    time: "2026-12-08T10:00",
    tags: ["周末", "拍照", "轻松逛"],
    description: "周末在解放碑附近逛逛，顺便找个搭子互相拍照。",
    nickname: "轻轨穿楼",
    max: 3,
    joined: ["南山的风", "小面三两"],
    comments: [],
    createdAt: Date.now() - 3 * 3600 * 1000
  },
  {
    id: "demo-3",
    type: "看展",
    image: placeholderImage("看展"),
    school: "四川美术学院",
    location: "九龙坡区 · 四川美术学院美术馆",
    time: "2026-12-09T15:00",
    tags: ["看展", "大学生", "慢慢逛"],
    description: "想找个也喜欢看展的同学，看完还可以一起聊聊作品。",
    nickname: "黄桷坪",
    max: 2,
    joined: [],
    comments: [],
    createdAt: Date.now() - 8 * 3600 * 1000
  },
  {
    id: "demo-4",
    type: "吃饭",
    image: placeholderImage("吃饭"),
    school: "重庆移通学院",
    location: "南岸区 · 弹子石老街",
    time: "2026-12-10T12:00",
    tags: ["小面", "不赶时间", "女生优先"],
    description: "中午想吃碗豌杂面，一个人排队太亏了，找个人一起。",
    nickname: "冬瓜",
    max: 2,
    joined: [],
    comments: [],
    createdAt: Date.now() - 26 * 3600 * 1000
  },
  {
    id: "demo-5",
    type: "出行",
    image: placeholderImage("出行"),
    school: "重庆邮电大学",
    location: "沙坪坝区 · 磁器口",
    time: "2026-12-12T09:30",
    tags: ["扫街", "拍照", "走两小时"],
    description: "去磁器口扫街拍照，路线随缘，走累了就找家店坐着。",
    nickname: "阿May",
    max: 3,
    joined: ["轻轨穿楼"],
    comments: [],
    createdAt: Date.now() - 30 * 3600 * 1000
  },
  {
    id: "demo-6",
    type: "看展",
    image: placeholderImage("看展"),
    school: "重庆师范大学",
    location: "渝中区 · 重庆美术馆",
    time: "2026-12-13T14:00",
    tags: ["免费", "油画", "安静"],
    description: "重庆美术馆有个油画展，想找个同样喜欢画画的一起看。",
    nickname: "十七",
    max: 2,
    joined: [],
    comments: [],
    createdAt: Date.now() - 52 * 3600 * 1000
  }
];

// 把常用的页面元素集中放在这里，后面直接用名字取，少写很多重复代码。
const dom = {
  openButton: document.getElementById("openFormBtn"),
  closeButton: document.getElementById("closeFormBtn"),
  cancelButton: document.getElementById("cancelFormBtn"),
  modal: document.getElementById("modal"),
  backdrop: document.querySelector("#modal .modal-backdrop"),
  form: document.getElementById("inviteForm"),
  list: document.getElementById("invitationList"),
  typeInput: document.getElementById("type"),
  toast: document.getElementById("toast"),
  themeToggle: document.getElementById("themeToggle"),

  // 新增：搜索、筛选、详情
  searchInput: document.getElementById("searchInput"),
  typeFilters: document.getElementById("typeFilters"),
  schoolFilters: document.getElementById("schoolFilters"),
  sortGroup: document.querySelector(".sort-group"),
  detailModal: document.getElementById("detailModal"),
  detailBadge: document.getElementById("detailBadge"),
  detailTitle: document.getElementById("detailTitle"),
  detailInfo: document.getElementById("detailInfo"),
  detailDesc: document.getElementById("detailDesc"),
  detailPhoto: document.getElementById("detailPhoto"),
  detailPhotoImg: document.getElementById("detailPhotoImg"),
  joinBox: document.getElementById("joinBox"),
  groupBox: document.getElementById("groupBox"),
  groupModal: document.getElementById("groupModal"),
  groupModalTitle: document.getElementById("groupModalTitle"),
  groupModalHint: document.getElementById("groupModalHint"),
  groupMemberList: document.getElementById("groupMemberList"),
  confirmGroupBtn: document.getElementById("confirmGroupBtn"),
  cancelGroupBtn: document.getElementById("cancelGroupBtn"),
  closeGroupBtn: document.getElementById("closeGroupBtn"),
  commentList: document.getElementById("commentList"),
  commentForm: document.getElementById("commentForm"),
  commentNick: document.getElementById("commentNick"),
  commentText: document.getElementById("commentText"),
  closeDetailBtn: document.getElementById("closeDetailBtn"),

  // 私信 + 我的资料 + 手机底部导航
  dmBtn: document.getElementById("dmBtn"),
  dmModal: document.getElementById("dmModal"),
  dmList: document.getElementById("dmList"),
  dmThread: document.getElementById("dmThread"),
  dmTitle: document.getElementById("dmTitle"),
  dmMessages: document.getElementById("dmMessages"),
  dmForm: document.getElementById("dmForm"),
  dmInput: document.getElementById("dmInput"),
  dmBackBtn: document.getElementById("dmBackBtn"),
  closeDmBtn: document.getElementById("closeDmBtn"),
  dmToHostBtn: document.getElementById("dmToHostBtn"),
  notifyList: document.getElementById("notifyList"),
  msgTabs: document.getElementById("msgTabs"),
  notifyCount: document.getElementById("notifyCount"),
  dmCount: document.getElementById("dmCount"),
  dmDot: document.getElementById("dmDot"),
  profileBtn: document.getElementById("profileBtn"),
  profileModal: document.getElementById("profileModal"),
  profileForm: document.getElementById("profileForm"),
  pNick: document.getElementById("pNick"),
  pSchool: document.getElementById("pSchool"),
  pIntro: document.getElementById("pIntro"),
  pContact: document.getElementById("pContact"),
  avatarPicker: document.getElementById("avatarPicker"),
  closeProfileBtn: document.getElementById("closeProfileBtn"),
  cancelProfileBtn: document.getElementById("cancelProfileBtn"),
  meAvatar: document.getElementById("meAvatar"),
  meName: document.getElementById("meName"),
  mobileNav: document.querySelector(".mobile-nav"),

  // 邀约配图
  photoInput: document.getElementById("photoInput"),
  photoPickBtn: document.getElementById("photoPickBtn"),
  photoPreview: document.getElementById("photoPreview"),
  photoPreviewImg: document.getElementById("photoPreviewImg"),
  photoClearBtn: document.getElementById("photoClearBtn")
};

// 当前列表状态：类型 + 学校 + 关键词，三者同时生效；排序单独一个开关。
let activeType = "全部";
let activeSchool = "全部学校";
let keyword = "";
let activeSort = "new";
// 当前打开的那条邀约的 id。
let currentId = null;
// 发布表单里已经选好的那张图（压缩后的 dataURL），没选就是空字符串。
let pendingPhoto = "";

// 小工具：创建一个元素，并可同时设置样式类和文字。
function createElement(tagName, className, text) {
  const element = document.createElement(tagName);
  if (className) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

// 把 "2026-12-08T18:30" 变成 "12月8日 18:30"，卡片上更好读。
// 时间字符串不带时区，按字段约定当北京时间解析，再按北京时间显示，避免设备时区不同导致错乱。
function formatTime(value) {
  if (!value) return "时间待定";
  const date = parseEventTime(value);
  if (date === null) return value;

  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(new Date(date));
}

// 不同类型的徽章用不同颜色。
function getTypeClass(type) {
  if (type === "出行") return "type-trip";
  if (type === "看展") return "type-exhibit";
  return "type-food";
}

// 标签可能来自表单字符串，也可能来自数组；统一整理成数组。
function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags || "").split(/[,，、\s]+/);
  return list
    .map((tag) => String(tag).trim().replace(/^#/, ""))
    .filter(Boolean);
}

// 读取本机留言抽屉：结构是 { [邀约id]: [{ nick, text }] }。
function readLocalComments() {
  try {
    const raw = localStorage.getItem(LOCAL_COMMENTS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (error) {
    return {};
  }
}

// 把某人本机写的留言合并进这条邀约，和云端自带的演示留言拼在一起，且本机留言排后面。
// 这样每 4 秒的云端轮询刷新掉 comments 后，本机留言依然会被重新拼回来，不会消失。
function withMergedComments(item, base) {
  const local = readLocalComments()[item.id] || [];
  const merged = base.concat(local.filter(Boolean));
  // 同一条留言可能因为多次经过 withDefaults 被拼进来好几遍，按 nick+text 去重。
  const seen = new Set();
  return merged.filter((comment) => {
    const key = `${comment && comment.nick}|${comment && comment.text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// 老数据只有最基本字段，这里补齐学校、人数和留言，避免读旧帖子时报错。
function withDefaults(item) {
  const base = {
    id: item.id || `item-${Math.random().toString(16).slice(2)}`,
    type: item.type || "吃饭",
    // 老帖子没有学校字段，就留空，界面上不显示这一枚小标签
    school: item.school || "",
    location: item.location || "地点待定",
    time: item.time || "",
    tags: normalizeTags(item.tags),
    description: item.description || "暂无描述",
    nickname: item.nickname || "匿名搭子",
    max: Number(item.max) > 0 ? Number(item.max) : 2,
    // 配图存的是压缩后的 dataURL；老帖子没有就空字符串，界面当没图处理
    image: typeof item.image === "string" ? item.image : "",
    joined: Array.isArray(item.joined) ? item.joined.filter(Boolean) : [],
    comments: Array.isArray(item.comments) ? item.comments.filter(Boolean) : [],
    // 老帖子没有 created 时间，就从 id 里的时间戳猜一个
    createdAt: Number(item.createdAt) || timestampFromId(item.id) || 0
  };
  base.comments = withMergedComments(item, base.comments);
  return base;
}

// 把云数据库的一行，转成页面一直在用的邀约结构
function mapCloudRow(row) {
  return withDefaults({
    id: row.id,
    type: row.type,
    school: row.school || "",
    location: row.location,
    time: row.event_time_local || "",
    tags: Array.isArray(row.tags) ? row.tags : [],
    description: row.description,
    nickname: row.nickname,
    max: row.max_people,
    image: row.image_data || "",
    joined: Array.isArray(row.joined) ? row.joined : [],
    comments: Array.isArray(row.comments) ? row.comments : [],
    createdAt: Number(row.created_at) || 0
  });
}

// 我们的帖子 id 形如 user-1733456789000，可以从中取出发布时间。
function timestampFromId(id) {
  const match = String(id || "").match(/(\d{13})/);
  return match ? Number(match[1]) : 0;
}

// 云端缓存优先；下面的本地读取只作为程序内部兜底路径。
// 正式数据来自 invitationApi.list()。
function readInvitations() {
  if (cloudInvitations) return cloudInvitations.map(withDefaults);

  const keys = [STORAGE_KEY, BACKUP_KEY];

  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryInvitations = parsed;
        return parsed.map(withDefaults);
      }
    } catch (error) {
      // 这个抽屉坏了就继续找下一个。
    }
  }

  try {
    const raw = sessionStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        memoryInvitations = parsed;
        return parsed.map(withDefaults);
      }
    }
  } catch (error) {
    // sessionStorage 也不能用就继续往下。
  }

  return (memoryInvitations ? [...memoryInvitations] : [...defaultInvitations]).map(withDefaults);
}

// 本地写入只用于加入 / 留言等演示态；邀约发布走 invitationApi.create()。
function saveInvitations(invitations) {
  memoryInvitations = invitations;
  const json = JSON.stringify(invitations);
  let persisted = false;

  try {
    localStorage.setItem(STORAGE_KEY, json);
    persisted = true;
  } catch (error) {}

  try {
    localStorage.setItem(BACKUP_KEY, json);
    persisted = true;
  } catch (error) {}

  try {
    sessionStorage.setItem(SESSION_KEY, json);
    
  } catch (error) {}

  return persisted;
}

// 老用户第一次打开时，把主抽屉的内容补一份到备份抽屉。
function syncStorageBackup() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw && !localStorage.getItem(BACKUP_KEY)) {
      localStorage.setItem(BACKUP_KEY, raw);
    }
  } catch (error) {
    // 不让用 localStorage 就跳过。
  }
}

// 记住 / 读取昵称，省得每次重复输入。
function getSavedNickname() {
  try {
    return localStorage.getItem(NICKNAME_KEY) || "";
  } catch (error) {
    return "";
  }
}

function saveNickname(nickname) {
  try {
    localStorage.setItem(NICKNAME_KEY, nickname);
  } catch (error) {
    // 不让写就算了，不影响使用。
  }
  // 双向同步：资料里也显示同一个昵称，避免两处各存一份对不上。
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (raw) {
      const saved = JSON.parse(raw) || {};
      saved.nick = nickname;
      localStorage.setItem(PROFILE_KEY, JSON.stringify(saved));
    }
  } catch (error) {
    // 资料还没建、或读不出来，跳过即可。
  }
}

// 在页面底部弹一条短提示，让“发布成功”看得见。
function showToast(message) {
  if (!dom.toast) return;
  dom.toast.textContent = message;
  dom.toast.classList.add("show");

  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => {
    dom.toast.classList.remove("show");
  }, 3200);
}

/* ---------- 筛选条 ---------- */

const TYPES = ["全部", "吃饭", "出行", "看展"];

function renderFilters() {
  const all = readInvitations();
  const counts = { 全部: all.length, 吃饭: 0, 出行: 0, 看展: 0 };
  all.forEach((item) => {
    counts[item.type] = (counts[item.type] || 0) + 1;
  });

  clearNode(dom.typeFilters);
  TYPES.forEach((type) => {
    const button = createElement("button", "chip", type);
    button.type = "button";
    if (type === activeType) button.classList.add("active");
    button.dataset.type = type;
    button.append(createElement("span", "count", String(counts[type] || 0)));
    dom.typeFilters.append(button);
  });
}

// 按「类型 + 学校 + 关键词」过滤，三者同时生效；最后按当前排序规则排一遍。
function visibleInvitations() {
  const q = keyword.trim().toLowerCase();
  const list = readInvitations().filter((item) => {
    if (activeType !== "全部" && item.type !== activeType) return false;
    if (activeSchool !== "全部学校" && item.school !== activeSchool) return false;
    if (!q) return true;
    const haystack = [item.location, item.description, item.nickname, item.type, item.school, item.tags.join(" ")]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  return sortInvitations(list, activeSort);
}

// 排序：new = 最新发布（按发布时间倒序）；soon = 即将开始（按活动时间正序，过期的排最后）。
function sortInvitations(list, mode) {
  const copy = [...list];

  if (mode === "soon") {
    const now = Date.now();
    return copy.sort((a, b) => {
      const ta = parseEventTime(a.time);
      const tb = parseEventTime(b.time);
      // 时间填得看不懂的，一律排到最后
      if (ta === null && tb === null) return 0;
      if (ta === null) return 1;
      if (tb === null) return -1;
      const pa = ta >= now ? 0 : 1;
      const pb = tb >= now ? 0 : 1;
      if (pa !== pb) return pa - pb;      // 还没开始的全排在已经过去的上面
      return ta - tb;                     // 同组内按时间先后
    });
  }

  return copy.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
}

// 把 "2026-12-08T18:30" 按北京时间（重庆用的时区）解析成时间戳；解析不出来返回 null。
// 表单给的时间不带时区后缀，字段约定要求按 Asia/Shanghai 解释，不能交给设备本地时区。
function parseEventTime(value) {
  if (!value) return null;
  const text = String(value).trim();
  // 只处理 "YYYY-MM-DDTHH:mm" 这种无时区格式；带 Z / ±HH:mm 的交给原生解析。
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) {
    const date = new Date(`${text}:00+08:00`);
    return Number.isNaN(date.getTime()) ? null : date.getTime();
  }
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

// 学校筛选条：只列出当前数据里出现过的学校，避免一排 0 条的按钮。
function renderSchoolFilters() {
  const counts = new Map();
  readInvitations().forEach((item) => {
    if (!item.school) return;
    counts.set(item.school, (counts.get(item.school) || 0) + 1);
  });

  const schools = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name);

  clearNode(dom.schoolFilters);
  if (schools.length === 0) {
    dom.schoolFilters.hidden = true;
    return;
  }
  dom.schoolFilters.hidden = false;

  [
    { name: "全部学校", count: readInvitations().filter((item) => item.school).length },
    ...schools.map((name) => ({ name, count: counts.get(name) }))
  ].forEach(({ name, count }) => {
    const button = createElement("button", "chip", name);
    button.type = "button";
    button.dataset.school = name;
    if (name === activeSchool) button.classList.add("active");
    button.append(createElement("span", "count", String(count)));
    dom.schoolFilters.append(button);
  });
}

/* ---------- 卡片列表 ---------- */

/* ---------- 智能层：列表模式切换（新增，不碰原有筛选/排序） ---------- */
let recommendMode = "normal"; // "normal" = 原逻辑；"smart" = 推荐打分

// renderInvitations 唯一的数据入口：
// 普通模式 → 原样返回 visibleInvitations()（搜索/类型/学校/排序全部保留）
// 推荐模式 → 在已筛选结果之上叠加 getRecommendList 打分排序
function getVisibleItems() {
  const base = visibleInvitations();
  if (recommendMode !== "smart" || !window.Recommend) return base;

  const profile = getProfile() || {};
  const profileForMatch = {
    ...profile,
    // 从「全部邀约」推导历史标签，避免被当前筛选切掉
    tags: window.Recommend.deriveUserTags(profile, readInvitations())
  };
  return window.Recommend.getRecommendList(profileForMatch, base);
}

// 切换按钮：只重绘列表，不动任何筛选状态
const recommendToggle = document.getElementById("recommendToggle");
const recommendHint = document.getElementById("recommendHint");
if (recommendToggle) {
  recommendToggle.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-mode]");
    if (!button) return;
    recommendMode = button.dataset.mode;
    recommendToggle.querySelectorAll("button[data-mode]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === recommendMode);
    });
    if (recommendHint) {
      recommendHint.textContent = recommendMode === "smart"
        ? "按共同标签和同校优先排序，搜索与筛选仍然生效。"
        : "默认按发布时间倒序，和原来一样。";
    }
    renderInvitations();
  });
}


/* ---------- 列表的加载 / 失败状态 ---------- */

// 首屏先显示骨架卡片，云端数据到了再换成真卡片。
let listState = "loading";

function renderSkeleton() {
  clearNode(dom.list);
  dom.list.setAttribute("aria-busy", "true");
  const wrap = createElement("div", "skeleton-list");
  for (let i = 0; i < 3; i += 1) {
    const card = createElement("div", "skeleton-card");
    card.append(
      createElement("span", "sk-line sk-badge"),
      createElement("span", "sk-line sk-title"),
      createElement("span", "sk-line sk-text"),
      createElement("span", "sk-line sk-text short")
    );
    wrap.append(card);
  }
  dom.list.append(wrap);
}

function renderErrorState(error) {
  clearNode(dom.list);
  dom.list.setAttribute("aria-busy", "false");
  const box = createElement("div", "empty-state error-state");
  const detail = error && error.error ? error.error : null;
  box.append(
    createElement("div", "emoji", "😵"),
    createElement("p", "", detail
      ? `加载失败（${detail.code}）：${detail.message}`
      : "加载失败，点这里重试。邀约没加载出来，可能是网断了，也可能只是卡了一下。")
  );
  const retry = createElement("button", "primary-btn", "点这里重试");
  retry.type = "button";
  retry.addEventListener("click", bootList);
  box.append(retry);
  dom.list.append(box);
}

// 数据入口：从云端数据库读取；用 ?demoError 打开会先失败一次，方便演示重试。
let demoErrorUsed = false;

async function loadInvitations() {
  const shouldFail = window.location.search.indexOf("demoError") >= 0 && !demoErrorUsed;
  if (shouldFail) {
    demoErrorUsed = true;
    throw { error: { code: "DEMO_ERROR", message: "模拟出来的加载失败" } };
  }

  const { data, error } = await invitationApi.list();
  if (error) throw error;

  cloudInvitations = (data || []).map(mapCloudRow);
  memoryInvitations = cloudInvitations;
  return cloudInvitations;
}

function bootList() {
  listState = "loading";
  renderSkeleton();
  loadInvitations()
    .then(() => {
      listState = "ready";
      renderInvitations();
    })
    .catch((error) => {
      const detail = error && error.error ? error : { error: toDataError(error) };
      console.warn("列表加载失败：", detail.error.code, detail.error.message);
      listState = "error";
      renderErrorState(detail);
    });
}

function renderInvitations() {
  listState = "ready";
  dom.list.setAttribute("aria-busy", "false");
    const items = getVisibleItems();
  clearNode(dom.list);

  if (items.length === 0) {
    const empty = createElement("div", "empty-state");
    empty.append(
      createElement("div", "emoji", "🍜"),
      createElement("p", "", keyword || activeType !== "全部" ? "没找到符合条件的邀约，换个词试试。" : "这里还没有邀约，来发第一条吧。")
    );
    const button = createElement("button", "primary-btn", "发布邀约");
    button.type = "button";
    button.addEventListener("click", openModal);
    empty.append(button);
    dom.list.append(empty);
    return;
  }

  items.forEach((item) => {
    const card = createElement("article", "card");
    card.dataset.id = item.id;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `查看 ${item.location} 的邀约详情`);

    const cardTop = createElement("div", "card-top");
    const badgeRow = createElement("div", "badge-row");
    const badge = createElement("span", `type-badge ${getTypeClass(item.type)}`, item.type || "未分类");
    badgeRow.append(badge);
    // 有学校才显示这枚小标签，老帖子没有就不显示，不会出现空格子
    if (item.school) {
      badgeRow.append(createElement("span", "school-chip", item.school));
    }
    const time = createElement("time", "event-time", formatTime(item.time));
    if (item.time) time.dateTime = item.time;
    cardTop.append(badgeRow, time);

    const location = createElement("h3", "location", item.location || "地点待定");
    const description = createElement("p", "description", item.description || "暂无描述");

    const tags = createElement("div", "tags");
    normalizeTags(item.tags).forEach((tag) => {
      tags.append(createElement("span", "tag", `#${tag}`));
    });

    const footer = createElement("div", "card-footer");
    const nickname = item.nickname || "匿名搭子";
    footer.append(
      createElement("span", "avatar", String(nickname).slice(0, 1)),
      createElement("span", "publisher", `发布人：`),
      createElement("strong", "", nickname)
    );

    // 人数进度：已加入 / 最多几人
    const joinedCount = item.joined.length;
    const isFull = joinedCount >= item.max;
    const slots = createElement("span", isFull ? "slots full" : "slots");
    const bar = createElement("span", "slot-bar");
    const fill = createElement("i");
    fill.style.width = `${Math.min(100, Math.round((joinedCount / item.max) * 100))}%`;
    bar.append(fill);
    slots.append(document.createTextNode(isFull ? "人已满" : `已加入 ${joinedCount}/${item.max}`), bar);
    footer.append(slots);

    card.append(cardTop);

    // 有配图的帖子，卡片上方多一条图
    if (item.image) {
      const photo = createElement("div", "card-photo");
      const image = document.createElement("img");
      image.src = item.image;
      image.alt = `${item.location || "邀约"}的配图`;
      image.loading = "lazy";
      photo.append(image);
      card.append(photo);
    }

    card.append(location, description, tags, footer);

    // 点卡片看详情（键盘回车也能打开）
    card.addEventListener("click", () => openDetail(item.id));
    card.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openDetail(item.id);
      }
    });

    dom.list.append(card);
  });
}

/* ---------- 发布弹窗 ---------- */

function openModal() {
  dom.form.reset();
  pendingPhoto = "";
  paintPhotoPreview();
  // 自动填上次用过的昵称和学校，省得每次重填
  const profile = getProfile();
  if (profile.nick) document.getElementById("nickname").value = profile.nick;
  if (profile.school) document.getElementById("school").value = profile.school;
  dom.modal.hidden = false;
  lockBody();
  dom.typeInput.focus();
}

function closeModal() {
  dom.modal.hidden = true;
  lockBody();
  resetNav();
}

dom.openButton.addEventListener("click", openModal);
dom.closeButton.addEventListener("click", closeModal);
dom.cancelButton.addEventListener("click", closeModal);
dom.backdrop.addEventListener("click", closeModal);

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (!dom.modal.hidden) closeModal();
  if (!dom.detailModal.hidden) closeDetail();
});

dom.form.addEventListener("submit", async (event) => {
  event.preventDefault();

  try {
    const type = document.getElementById("type").value;
    const school = document.getElementById("school").value || "";
    const location = document.getElementById("location").value.trim();
    const time = document.getElementById("time").value;
    const description = document.getElementById("description").value.trim();
    const nickname = document.getElementById("nickname").value.trim();
    const tags = normalizeTags(document.getElementById("tags").value);
    const max = Number(document.getElementById("maxPeople").value) || 2;

    if (!type || !location || !time || !description || !nickname || tags.length === 0) {
      showToast("请把表单填写完整，标签至少写一个。");
      dom.form.reportValidity();
      return;
    }

    const payload = {
      type,
      school,
      location,
      event_time_local: time,
      tags,
      description,
      nickname,
      max_people: max,
      image_data: pendingPhoto || ""
    };

    const { data, error } = await invitationApi.create(payload);
    if (error) throw error;

    const created = mapCloudRow(data);
    cloudInvitations = [created, ...(cloudInvitations || [])];
    memoryInvitations = cloudInvitations;

    pendingPhoto = "";
    paintPhotoPreview();

    saveNickname(nickname);
    activeType = "全部";
    activeSchool = "全部学校";
    activeSort = "new";
    keyword = "";
    dom.searchInput.value = "";
    syncSortButtons();
    renderFilters();
    renderSchoolFilters();
    renderInvitations();
    updateBadges();
    closeModal();
    showToast("发布成功，邀约已保存到云端，换设备也能看到。");

    if (dom.list.firstElementChild) dom.list.firstElementChild.scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (error) {
    const detail = error && error.error ? error : { error: toDataError(error) };
    console.error("发布失败：", detail.error.code, detail.error.message);
    showToast(`发布失败（${detail.error.code}）：${detail.error.message}`);
  }
});

/* ---------- 邀约配图 ---------- */

// 选好的图暂存在这个变量里，点「保存」时才写进邀约
function paintPhotoPreview() {
  if (!dom.photoPreview) return;
  if (pendingPhoto) {
    dom.photoPreviewImg.src = pendingPhoto;
    dom.photoPreview.hidden = false;
    dom.photoPickBtn.hidden = true;
  } else {
    dom.photoPreviewImg.removeAttribute("src");
    dom.photoPreview.hidden = true;
    dom.photoPickBtn.hidden = false;
  }
}

// 把用户选的图缩到最长边 1000px、转成 jpg，一张大约 60 到 120KB，够存在浏览器里
function compressImage(file) {
  return new Promise((resolve, reject) => {
    if (!file || !/^image\//.test(file.type)) {
      reject(new Error("不是图片文件"));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读不出来"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片坏了"));
      img.onload = () => {
        const limit = 1000;
        const scale = Math.min(1, limit / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const context = canvas.getContext("2d");
        // 先铺白底，png 的透明区域转 jpg 才不会变黑
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.72));
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

dom.photoPickBtn.addEventListener("click", () => dom.photoInput.click());

dom.photoInput.addEventListener("change", () => {
  const file = dom.photoInput.files && dom.photoInput.files[0];
  if (!file) return;
  showToast("图片处理中…");
  compressImage(file)
    .then((dataUrl) => {
      pendingPhoto = dataUrl;
      paintPhotoPreview();
      showToast("图已经加上了，保存后就能看到。");
    })
    .catch(() => {
      showToast("这张图读不出来，换一张试试（jpg / png 都行）。");
    });
  dom.photoInput.value = "";
});

dom.photoClearBtn.addEventListener("click", () => {
  pendingPhoto = "";
  paintPhotoPreview();
});

/* ---------- 搜索和筛选 ---------- */

dom.searchInput.addEventListener("input", (event) => {
  keyword = event.target.value;
  renderInvitations();
});

dom.typeFilters.addEventListener("click", (event) => {
  const button = event.target.closest(".chip");
  if (!button) return;
  activeType = button.dataset.type;
  renderFilters();
  renderInvitations();
});

dom.schoolFilters.addEventListener("click", (event) => {
  const button = event.target.closest(".chip");
  if (!button) return;
  activeSchool = button.dataset.school;
  renderSchoolFilters();
  renderInvitations();
});

// 排序开关：切换后重排列表，按钮的选中态跟着变
function syncSortButtons() {
  dom.sortGroup.querySelectorAll(".sort-btn").forEach((button) => {
    button.classList.toggle("active", button.dataset.sort === activeSort);
  });
}

dom.sortGroup.addEventListener("click", (event) => {
  const button = event.target.closest(".sort-btn");
  if (!button) return;
  activeSort = button.dataset.sort;
  syncSortButtons();
  renderInvitations();
});

/* ---------- 详情弹窗 ---------- */

function openDetail(id) {
  const item = readInvitations().find((entry) => entry.id === id);
  if (!item) return;

  currentId = id;
  dom.detailBadge.className = `type-badge ${getTypeClass(item.type)}`;
  dom.detailBadge.textContent = item.type;
  dom.detailTitle.textContent = item.location;
  dom.detailDesc.textContent = item.description;

  // 有配图就显示大图，没有就整块隐藏，不留空白
  if (item.image) {
    dom.detailPhotoImg.src = item.image;
    dom.detailPhotoImg.alt = `${item.location || "邀约"}的配图`;
    dom.detailPhoto.hidden = false;
  } else {
    dom.detailPhotoImg.removeAttribute("src");
    dom.detailPhoto.hidden = true;
  }

  clearNode(dom.detailInfo);
  const cells = [
    ["时间", formatTime(item.time)],
    ["发布人", item.nickname],
    ["人数", `${item.joined.length} / ${item.max} 人`]
  ];
  if (item.school) cells.push(["学校", item.school]);
  cells.push(["标签", item.tags.length ? item.tags.map((tag) => `#${tag}`).join(" ") : "无", true]);

  cells.forEach(([label, value, wide]) => {
    const cell = createElement("div", wide ? "detail-cell wide" : "detail-cell");
    cell.append(createElement("b", "", label), createElement("span", "", value));
    dom.detailInfo.append(cell);
  });

  renderJoinBox(item);
  renderGroupBox(item);
  renderComments(item);

  const saved = getSavedNickname();
  dom.commentNick.value = saved;

  dom.detailModal.hidden = false;
  lockBody();
}

function closeDetail() {
  dom.detailModal.hidden = true;
  lockBody();
  resetNav();
}

dom.closeDetailBtn.addEventListener("click", closeDetail);
document.querySelector("[data-close-detail]").addEventListener("click", closeDetail);

// 加入 / 退出，三种状态都在这里决定
function renderJoinBox(item) {
  clearNode(dom.joinBox);
  const myNick = getSavedNickname();
  const joined = item.joined;
  const isIn = myNick && joined.includes(myNick);

  if (isIn) {
    const text = createElement("div", "join-text");
    text.append(createElement("b", "", "你已经在里面了"));
    text.append(createElement("small", "", "到时候主动打个招呼，别迟到。"));
    const button = createElement("button", "secondary-btn", "退出");
    button.type = "button";
    button.addEventListener("click", () => quitInvitation(item.id, myNick));
    dom.joinBox.append(text, button);
    return;
  }

  if (joined.length >= item.max) {
    const text = createElement("div", "join-text");
    text.append(createElement("b", "", "人已满"));
    text.append(createElement("small", "", "再看看别的邀约吧。"));
    dom.joinBox.append(text, createElement("span", "join-done", `${joined.length} / ${item.max}`));
    return;
  }

  const text = createElement("div", "join-text");
  text.append(createElement("b", "", `还差 ${item.max - joined.length} 人`));
  text.append(createElement("small", "", "加入后可以在下面留言约具体位置。"));

  if (myNick) {
    const button = createElement("button", "primary-btn", "我要加入");
    button.type = "button";
    button.addEventListener("click", () => joinInvitation(item.id, myNick));
    dom.joinBox.append(text, button);
    return;
  }

  // 还没昵称：就地起一个，不用弹系统对话框
  const input = createElement("input", "join-nick");
  input.type = "text";
  input.maxLength = 16;
  input.placeholder = "起个昵称";
  const button = createElement("button", "primary-btn", "加入");
  button.type = "button";
  button.addEventListener("click", () => {
    const nick = input.value.trim();
    if (!nick) {
      showToast("先起个昵称吧，别写真名。");
      input.focus();
      return;
    }
    saveNickname(nick);
    dom.commentNick.value = nick;
    joinInvitation(item.id, nick);
  });
  dom.joinBox.append(text, input, button);
}

// 多人群聊入口：只有这条邀约的发布人能看到。
function renderGroupBox(item) {
  if (!dom.groupBox) return;
  clearNode(dom.groupBox);
  const myNick = getSavedNickname();
  if (!myNick || myNick !== item.nickname) return; // 非发布人：不显示任何入口

  const group = findGroupByInvite(item.id);

  if (!group) {
    const text = createElement("div", "join-text");
    text.append(createElement("b", "", "多人一起聊？"));
    text.append(createElement("small", "",
      item.joined.length
        ? `已加入 ${item.joined.length} 人，你可以建个群把大家拉进来。`
        : "有人加入后，就能建群把大家拉进来。"));
    const button = createElement("button", "secondary-btn", "开启群聊");
    button.type = "button";
    button.addEventListener("click", () => openGroupModal(item, null));
    dom.groupBox.append(text, button);
    return;
  }

  const text = createElement("div", "join-text");
  const memberCount = group.members.length + 1; // 发布人自己
  text.append(createElement("b", "", "多人群聊已开启"));
  text.append(createElement("small", "", `群里 ${memberCount} 人（含你）· 可在消息中心进入`));
  const enter = createElement("button", "primary-btn", "进入群聊");
  enter.type = "button";
  enter.addEventListener("click", () => openGroupThread(group.id));
  const manage = createElement("button", "secondary-btn", "管理成员");
  manage.type = "button";
  manage.addEventListener("click", () => openGroupModal(item, group));
  dom.groupBox.append(text, enter, manage);
}

function updateInvitation(id, updater) {
  const list = readInvitations();
  const next = list.map((item) => (item.id === id ? updater(item) : item));
  saveInvitations(next);
  renderFilters();
  renderInvitations();
  updateBadges();
  const updated = next.find((item) => item.id === id);
  if (updated) {
    renderJoinBox(updated);
    renderComments(updated);
  }
}

// 用服务端返回的云端行替换本地缓存里的同一条，然后重绘列表和详情。
function applyJoinedResult(cloudRow) {
  if (!cloudInvitations) return;
  const updated = mapCloudRow(cloudRow);
  cloudInvitations = cloudInvitations.map((item) => (item.id === updated.id ? updated : item));
  memoryInvitations = cloudInvitations;
  renderFilters();
  renderInvitations();
  updateBadges();
  if (currentId === updated.id) {
    renderJoinBox(updated);
    renderGroupBox(updated);
    renderComments(updated);
  }
}

// 加入 / 退出都写云端：成功后用服务端返回的 joined 覆盖本地，
// 其他人靠列表轮询在几秒内同步看到，不用手动刷新。
async function changeJoin(id, nickname, mode) {
  const item = readInvitations().find((entry) => entry.id === id);
  if (!item) return;
  const inList = item.joined.includes(nickname);
  if (mode === "join" && inList) {
    showToast("你已经在这条邀约里了。");
    return;
  }
  if (mode === "join" && item.joined.length >= item.max) {
    showToast("这条邀约已经满人了。");
    return;
  }
  if (mode === "quit" && !inList) return;

  const nextJoined = mode === "join"
    ? [...item.joined, nickname]
    : item.joined.filter((name) => name !== nickname);

  const button = dom.joinBox && dom.joinBox.querySelector("button");
  if (button) button.disabled = true;
  const { data, error } = await invitationApi.updateJoined(id, nextJoined);
  if (button) button.disabled = false;

  if (error) {
    showToast(`操作失败：${error.code} ${error.message}`);
    return;
  }
  applyJoinedResult(data);
  showToast(mode === "join" ? "加入成功，别人几秒内就能看到。" : "已退出，别人几秒内就能看到。");
}

function joinInvitation(id, nickname) {
  changeJoin(id, nickname, "join");
}

function quitInvitation(id, nickname) {
  changeJoin(id, nickname, "quit");
}

/* ---------- 公开留言（云端共享，所有人可见） ---------- */

// 公开留言的 thread_id 用 cmt:: 前缀，和普通私信、群聊彻底分开
function makeCommentThreadId(inviteId) {
  return `cmt::${inviteId}`;
}

// 从云端消息里挑出某条邀约的公开留言，按时间正序
function commentsFromCloud(inviteId) {
  if (!Array.isArray(cloudMessages)) return [];
  const thread = makeCommentThreadId(inviteId);
  return cloudMessages
    .filter((row) => row.thread_id === thread)
    .map((row) => ({
      nick: row.sender || "匿名",
      text: row.text,
      at: Number(row.created_at) || 0,
      id: row.id
    }))
    .sort((a, b) => a.at - b.at);
}

function renderComments(item) {
  clearNode(dom.commentList);
  // 云端留言 + 邀约自带的留言（含老的本机数据），按昵称+内容去重
  const cloud = commentsFromCloud(item.id);
  const merged = [];
  const seen = new Set();
  cloud.concat(Array.isArray(item.comments) ? item.comments : []).forEach((comment) => {
    if (!comment) return;
    const key = `${comment.nick}|${comment.text}`;
    if (seen.has(key)) return;
    seen.add(key);
    merged.push(comment);
  });
  if (!merged.length) {
    dom.commentList.append(createElement("p", "comment-empty", "还没有留言，可以先打个招呼。"));
    return;
  }
  merged.forEach((comment) => {
    const row = createElement("div", "comment-item");
    row.append(createElement("b", "", comment.nick), document.createTextNode(comment.text));
    dom.commentList.append(row);
  });
}

dom.commentForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!currentId) return;

  const nick = dom.commentNick.value.trim();
  const text = dom.commentText.value.trim();
  if (!nick || !text) {
    showToast("昵称和内容都要填。");
    return;
  }

  saveNickname(nick);

  const inviteId = currentId;
  const item = readInvitations().find((entry) => entry.id === inviteId);
  const submitBtn = dom.commentForm.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  // 留言写进云端 messages 表（thread_id = cmt::邀约id），所有人都能读到
  const { data, error } = await messageApi.send({
    thread_id: makeCommentThreadId(inviteId),
    sender: nick,
    receiver: "",
    text,
    invite_id: inviteId,
    invite_title: item ? (item.location || item.type || "邀约") : "邀约"
  });

  if (submitBtn) submitBtn.disabled = false;
  if (error) {
    showToast(`留言失败（${error.code}）：${error.message}`);
    return;
  }

  dom.commentText.value = "";
  // 用服务端返回的行更新缓存，立刻显示；随后轮询会拉全量历史
  if (!Array.isArray(cloudMessages)) cloudMessages = [];
  cloudMessages.push(data);
  if (item) renderComments(item);
  showToast("留言成功，所有人都能看到。");
});

/* ---------- 白天 / 夜晚主题 ---------- */

// 按北京时间（重庆用的也是北京时间）取小时，避免预览环境时区不同导致白天/晚上判断反了。
// 早上 6 点到 18 点算白天，其余时间算晚上。
function getThemeByTime() {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    hourCycle: "h23"
  }).formatToParts(new Date());
  const hourPart = parts.find((part) => part.type === "hour");
  const hour = Number((hourPart && hourPart.value) || "0");
  return hour >= 6 && hour < 18 ? "day" : "night";
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  // 按钮上写的是“点下去会变成什么”，避免误以为是当前状态。
  dom.themeToggle.textContent = theme === "day" ? "切到夜晚" : "切到白天";
  dom.themeToggle.setAttribute(
    "aria-label",
    theme === "day" ? "切换到夜晚主题" : "切换到白天主题"
  );
}

// 主题偏好：auto = 跟着北京时间走；manual = 用户手动选过，记住它。
const THEME_KEY = "zhaodazi-theme-v2";

function readThemePref() {
  try {
    const raw = localStorage.getItem(THEME_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    if (saved && (saved.mode === "auto" || saved.mode === "manual")) return saved;
  } catch (error) {
    // 读不出来就当没有偏好。
  }
  return null;
}

function writeThemePref(pref) {
  try {
    localStorage.setItem(THEME_KEY, JSON.stringify(pref));
  } catch (error) {
    // 预览面板不让存也不影响本次使用。
  }
}

function initTheme() {
  // 清掉早期版本遗留的旧键。
  try {
    localStorage.removeItem("zhaodazi-theme-v1");
  } catch (error) {
    // 忽略
  }

  const pref = readThemePref();
  // 默认自动跟随时间；只有用户手动切换过才用记住的主题。
  const theme = pref && pref.mode === "manual" && (pref.theme === "day" || pref.theme === "night")
    ? pref.theme
    : getThemeByTime();
  applyTheme(theme);
}

dom.themeToggle.addEventListener("click", () => {
  const current = document.documentElement.dataset.theme;
  const next = current === "day" ? "night" : "day";
  applyTheme(next);
  // 手动切换后写入偏好，下次打开沿用；想恢复自动跟随，把 THEME_KEY 清掉即可。
  writeThemePref({ mode: "manual", theme: next });
});

// 页面一打开，先同步备份、设置主题，再画筛选条和列表。
syncStorageBackup();
initTheme();
renderFilters();
renderSchoolFilters();
// 先画骨架，再等数据（本地是瞬间，接了后端这里就是真的加载）
bootList();

/* ==========================================================
   我的资料 + 私信（本地版）
   ----------------------------------------------------------
   说明：这是纯前端项目，没有服务器。所以
   · 资料存在浏览器 localStorage 里
   · 私信也只能存在本机，对方不会真的收到
   以后接了后端，把 saveDms / readDms 换成接口请求就行。
   ========================================================== */

const PROFILE_KEY = "zhaodazi-profile-v1";
const DM_KEY = "zhaodazi-dms-v1";

// 头像：一个 emoji + 一套配色，随选取变化
const AVATARS = [
  { emoji: "🙂", bg: "#ffe3ec", fg: "#c95570" },
  { emoji: "🍜", bg: "#fff2c9", fg: "#a97a25" },
  { emoji: "🎨", bg: "#dff1fb", fg: "#4b86ad" },
  { emoji: "🌙", bg: "#e6e2ff", fg: "#6d63b8" },
  { emoji: "🐱", bg: "#ffe9d6", fg: "#b8722f" },
  { emoji: "🍀", bg: "#e0f5e7", fg: "#3f8a5e" },
  { emoji: "🚋", bg: "#d9f0fb", fg: "#3d6c88" },
  { emoji: "🎬", bg: "#ffe0ea", fg: "#b8456a" }
];

let pickedAvatar = 0;

// 弹窗可以同时叠两层（详情 + 私信），所以统一判断「还有没有开着的」，再决定锁不锁页面滚动
function lockBody() {
  const anyOpen = [dom.modal, dom.detailModal, dom.dmModal, dom.profileModal, dom.groupModal].some(
    (panel) => panel && !panel.hidden
  );
  document.body.classList.toggle("modal-open", anyOpen);
}

/* ---------- 我的资料 ---------- */

function getProfile() {
  // 昵称只有 NICKNAME_KEY 一个来源：发布、加入、留言三处写的都是这个键。
  // 这样只在发布表单填过昵称、从没进过「我的资料」的人，也能正常收发私信和通知。
  const nickname = getSavedNickname();
  const fallback = { nick: nickname, school: "", intro: "", contact: "", avatar: 0 };
  try {
    const raw = localStorage.getItem(PROFILE_KEY);
    if (!raw) return fallback;
    const saved = JSON.parse(raw) || {};
    return {
      nick: nickname || saved.nick || "",
      school: saved.school || "",
      intro: saved.intro || "",
      contact: saved.contact || "",
      avatar: Number.isInteger(saved.avatar) && saved.avatar >= 0 && saved.avatar < AVATARS.length
        ? saved.avatar
        : 0
    };
  } catch (error) {
    return fallback;
  }
}

function saveProfileToDisk(profile) {
  try {
    localStorage.setItem(PROFILE_KEY, JSON.stringify(profile));
  } catch (error) {
    // 不让写就算了，本次仍然生效
  }
  if (profile.nick) saveNickname(profile.nick);
}

// 把头像 emoji 和配色套到任意元素上
function paintAvatar(element, index) {
  const meta = AVATARS[index] || AVATARS[0];
  element.textContent = meta.emoji;
  element.style.background = meta.bg;
  element.style.color = meta.fg;
  element.style.borderColor = "#ffffff";
}

function buildAvatarPicker() {
  clearNode(dom.avatarPicker);
  AVATARS.forEach((meta, index) => {
    const button = createElement("button", "avatar-opt", meta.emoji);
    button.type = "button";
    button.dataset.index = String(index);
    button.setAttribute("aria-label", `头像 ${index + 1}`);
    button.style.color = meta.fg;
    button.addEventListener("click", () => selectAvatar(index));
    dom.avatarPicker.append(button);
  });
}

function selectAvatar(index) {
  pickedAvatar = index;
  [...dom.avatarPicker.children].forEach((button, i) => {
    button.classList.toggle("active", i === index);
    button.style.background = i === index ? AVATARS[i].bg : "#ffffff";
  });
}

// 顶栏「我的」按钮显示当前头像和昵称
function applyProfileToUI() {
  const profile = getProfile();
  paintAvatar(dom.meAvatar, profile.avatar);
  dom.meName.textContent = profile.nick ? profile.nick : "我的";
}

function openProfile() {
  const profile = getProfile();
  dom.pNick.value = profile.nick || "";
  dom.pSchool.value = profile.school || "";
  dom.pIntro.value = profile.intro || "";
  dom.pContact.value = profile.contact || "";
  selectAvatar(profile.avatar);
  dom.profileModal.hidden = false;
  lockBody();
  dom.pNick.focus();
}

function closeProfile() {
  dom.profileModal.hidden = true;
  lockBody();
  resetNav();
}

buildAvatarPicker();

dom.profileBtn.addEventListener("click", openProfile);
dom.closeProfileBtn.addEventListener("click", closeProfile);
dom.cancelProfileBtn.addEventListener("click", closeProfile);
document.querySelector("[data-close-profile]").addEventListener("click", closeProfile);

dom.profileForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const nick = dom.pNick.value.trim();
  if (!nick) {
    showToast("昵称总得有一个吧。");
    dom.pNick.focus();
    return;
  }
  saveProfileToDisk({
    nick,
    school: dom.pSchool.value,
    intro: dom.pIntro.value.trim(),
    contact: dom.pContact.value.trim(),
    avatar: pickedAvatar
  });
  applyProfileToUI();
  // 如果详情页正开着，按新昵称重算一次「我要加入」的状态
  if (currentId && dom.detailModal && !dom.detailModal.hidden) {
    const opened = readInvitations().find((item) => item.id === currentId);
    if (opened) renderJoinBox(opened);
  }
  updateBadges();
  closeProfile();
  // 昵称是私信身份，改了要重新按新昵称过滤消息
  refreshMessages();
  showToast("资料已保存，发布邀约时会自动填上。");
});

/* ---------- 多人群聊：辅助函数 ---------- */

function makeGroupId(inviteId) {
  return `grp::${inviteId}`;
}

// 云端群行 -> 前端结构
function mapGroupRow(row) {
  return {
    id: row.id,
    inviteId: row.invite_id,
    host: row.host,
    members: Array.isArray(row.members) ? row.members.filter(Boolean) : [],
    title: row.title || "群聊",
    createdAt: Number(row.created_at) || 0
  };
}

function findGroupByInvite(inviteId) {
  if (!Array.isArray(cloudGroups)) return null;
  return cloudGroups.find((entry) => entry.inviteId === inviteId) || null;
}

// 群成员 = 发布人 + 被拉进来的人
function isGroupMember(group, nick) {
  if (!group || !nick) return false;
  return group.host === nick || group.members.includes(nick);
}

// 打开建群/管理弹窗：列出已加入的人供勾选（发布人自己默认在群里，不用勾）
let groupModalInviteId = null;
let groupModalExisting = null;

function openGroupModal(item, group) {
  groupModalInviteId = item.id;
  groupModalExisting = group;
  dom.groupModalTitle.textContent = group ? "管理群成员" : "创建群聊";
  dom.groupModalHint.textContent = group
    ? "勾选要留在群里的成员，取消勾选即可移出。发布人（你）始终在群里。"
    : "勾选要把谁拉进群。只有加入这条邀约的人才能被拉进来，发布人（你）自动在群里。";

  const preselected = group ? group.members : item.joined;
  const candidates = item.joined.filter((nick) => nick && nick !== item.nickname);
  clearNode(dom.groupMemberList);

  if (!candidates.length) {
    dom.groupMemberList.append(
      createElement("p", "group-member-empty", "还没有其他人加入这条邀约，暂时没人可拉。等有人加入后再来建群吧。")
    );
  } else {
    candidates.forEach((nick) => {
      const label = createElement("label", "group-member-item");
      const checkbox = createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = nick;
      checkbox.checked = preselected.includes(nick);
      label.append(checkbox, createElement("span", "", nick));
      dom.groupMemberList.append(label);
    });
  }

  dom.confirmGroupBtn.textContent = group ? "保存成员" : "创建群聊";
  dom.confirmGroupBtn.disabled = candidates.length === 0;
  dom.groupModal.hidden = false;
  lockBody();
}

function closeGroupModal() {
  dom.groupModal.hidden = true;
  groupModalInviteId = null;
  groupModalExisting = null;
  lockBody();
}

async function confirmGroup() {
  if (!groupModalInviteId) return;
  const item = readInvitations().find((entry) => entry.id === groupModalInviteId);
  if (!item) return;
  const myNick = getSavedNickname();
  if (!myNick || myNick !== item.nickname) {
    showToast("只有这条邀约的发布人能建群。");
    return;
  }

  const members = [...dom.groupMemberList.querySelectorAll("input[type=checkbox]:checked")]
    .map((box) => box.value)
    .filter((nick) => item.joined.includes(nick)); // 再过滤一次，防止拉到已退出的人

  dom.confirmGroupBtn.disabled = true;
  let result;
  if (groupModalExisting) {
    result = await groupApi.updateMembers(groupModalExisting.id, members);
  } else {
    result = await groupApi.create({
      id: makeGroupId(item.id),
      invite_id: item.id,
      host: myNick,
      members,
      title: item.location || "群聊"
    });
  }
  dom.confirmGroupBtn.disabled = false;

  if (result.error) {
    showToast(`操作失败（${result.error.code}）：${result.error.message}`);
    return;
  }

  // 更新缓存
  const mapped = mapGroupRow(result.data);
  if (!Array.isArray(cloudGroups)) cloudGroups = [];
  const idx = cloudGroups.findIndex((entry) => entry.id === mapped.id);
  if (idx >= 0) cloudGroups[idx] = mapped; else cloudGroups.push(mapped);

  closeGroupModal();
  renderGroupBox(item);
  refreshMessages();
  showToast(groupModalExisting ? "群成员已更新。" : "群聊已创建，大家可以在消息中心进入了。");
}

dom.closeGroupBtn.addEventListener("click", closeGroupModal);
dom.cancelGroupBtn.addEventListener("click", closeGroupModal);
document.querySelector("[data-close-group]").addEventListener("click", closeGroupModal);
dom.confirmGroupBtn.addEventListener("click", confirmGroup);

// 从消息列表/详情页直接进入某个群聊
function openGroupThread(groupId) {
  const conv = readDms().find((entry) => entry.id === groupId);
  if (!conv || !conv.isGroup) {
    showToast("你已不在这个群里。");
    return;
  }
  dom.dmModal.hidden = false;
  lockBody();
  showDmThread(groupId);
  refreshMessages();
}

/* ---------- 私信 ---------- */

let dmThreadId = null;

function readLocalDms() {
  try {
    const raw = localStorage.getItem(DM_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (error) {
    return [];
  }
}

// 把云端消息行转成现有会话结构：按 thread_id 分组，每条消息标出「我发的 / 对方发的」
function dmsFromCloud() {
  if (!Array.isArray(cloudMessages) || cloudMessages.length === 0) return null;
  const me = getProfile().nick;
  if (!me) return null;

  const map = new Map();
  cloudMessages.forEach((row) => {
    // 公开留言用 cmt:: 前缀，只在详情页展示，绝不能串进私信列表
    if (String(row.thread_id || "").indexOf("cmt::") === 0) return;
    const id = row.thread_id || makeThreadId(row.sender, row.receiver, row.invite_id);
    const isGroupThread = id.indexOf("grp::") === 0;

    if (isGroupThread) {
      // 群消息：只有我在群里（是发布人或被拉进来的成员）才看得到
      const group = Array.isArray(cloudGroups)
        ? cloudGroups.find((entry) => entry.id === id)
        : null;
      if (!group || !isGroupMember(group, me)) return;
      if (!map.has(id)) {
        map.set(id, {
          id,
          peer: group.title || "群聊",
          isGroup: true,
          group,
          inviteId: group.inviteId,
          inviteTitle: group.title || "群聊",
          messages: [],
          updatedAt: 0
        });
      }
      const conv = map.get(id);
      const at = Number(row.created_at) || 0;
      conv.messages.push({
        from: row.sender === me ? "me" : "peer",
        nick: row.sender || "群友",
        text: row.text,
        at,
        id: row.id
      });
      if (at > conv.updatedAt) conv.updatedAt = at;
      return;
    }

    // 普通私信：只看跟我有关的
    const isMine = row.sender === me;
    const isTheirs = row.receiver === me;
    if (!isMine && !isTheirs) return;
    const peer = isMine ? row.receiver : row.sender;
    if (!map.has(id)) {
      map.set(id, {
        id,
        peer,
        inviteId: row.invite_id || "",
        inviteTitle: row.invite_title || "邀约",
        messages: [],
        updatedAt: 0
      });
    }
    const conv = map.get(id);
    const at = Number(row.created_at) || 0;
    conv.messages.push({
      from: isMine ? "me" : "peer",
      // 每条消息都记住真正的发送者昵称，气泡上就能标出是谁发的
      nick: row.sender || peer,
      text: row.text,
      at,
      id: row.id
    });
    if (at > conv.updatedAt) conv.updatedAt = at;
  });

  return [...map.values()].sort((a, b) => b.updatedAt - a.updatedAt);
}

function readDms() {
  const fromCloud = dmsFromCloud() || [];
  const local = readLocalDms();
  const me = getProfile().nick;
  const result = [...fromCloud];
  const ids = new Set(result.map((entry) => entry.id));

  // 空群（还没人发言）不会出现在消息里，单独补进来，成员才能找到入口
  if (Array.isArray(cloudGroups)) {
    cloudGroups.forEach((group) => {
      if (isGroupMember(group, me) && !ids.has(group.id)) {
        result.push({
          id: group.id,
          peer: group.title || "群聊",
          isGroup: true,
          group,
          inviteId: group.inviteId,
          inviteTitle: group.title || "群聊",
          messages: [],
          updatedAt: group.createdAt || 0
        });
        ids.add(group.id);
      }
    });
  }

  // 云端消息还没产生的会话（比如刚点「私信发布人」新建的草稿），
  // 云端是查不到的。必须把本地草稿补进来，否则 showDmThread 找不到它，
  // 界面就会停留在上一个会话——看起来像「给新人发消息却打开了旧对话」。
  local.forEach((entry) => {
    if (!entry || !entry.id || ids.has(entry.id)) return;
    // 本地缓存里的群会话：只有现在仍是成员的才补进来，
    // 否则被移出群的人换昵称后还能从本机缓存看到群。
    if (entry.isGroup) {
      const group = Array.isArray(cloudGroups)
        ? cloudGroups.find((g) => g.id === entry.id)
        : null;
      if (!group || !isGroupMember(group, me)) return;
    }
    result.push(entry);
    ids.add(entry.id);
  });

  return result.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function saveDms(list) {
  try {
    localStorage.setItem(DM_KEY, JSON.stringify(list));
  } catch (error) {
    showToast("这个浏览器不让保存私信，刷新后会丢。");
  }
}

// 拉取云端消息和群聊；成功则刷新缓存并重绘当前可见的私信界面
async function refreshMessages() {
  // 公开留言属于所有人可见，所以拉取消息不再依赖昵称。
  // 私信/群聊仍需昵称才能过滤，相关处理放在后面有昵称的分支里。
  const [{ data, error }, groupsResult] = await Promise.all([
    messageApi.list(),
    groupApi.list()
  ]);
  if (error) return; // 静默失败，下次轮询再试
  cloudMessages = data;
  if (!groupsResult.error && Array.isArray(groupsResult.data)) {
    cloudGroups = groupsResult.data.map(mapGroupRow);
  }

  // 详情弹窗开着时，重绘公开留言，让别人刚发的留言 4 秒内出现
  if (dom.detailModal && !dom.detailModal.hidden && currentId) {
    const liveItem = readInvitations().find((entry) => entry.id === currentId);
    if (liveItem) renderComments(liveItem);
  }

  // 以下都是私信/群聊相关：没有昵称就到这里为止，但仍要更新角标
  if (!getProfile().nick) {
    updateBadges();
    return;
  }
  saveDms(readDms()); // 同步一份到本地做缓存

  // 只重绘已经打开的私信相关界面，不影响列表页
  if (!dom.dmModal || dom.dmModal.hidden) {
    updateBadges();
    return;
  }
  if (!dom.dmThread.hidden && dmThreadId) {
    const conv = readDms().find((entry) => entry.id === dmThreadId);
    if (conv) renderDmMessages(conv);
  } else {
    renderDmList();
  }
  updateBadges();
}

function formatStamp(timestamp) {
  if (!timestamp) return "";
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat("zh-CN", {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  }).format(date);
}

// 打开消息中心：默认停在有未读的那个 tab
function openMessages() {
  dmThreadId = null;
  dom.dmThread.hidden = true;
  dom.dmBackBtn.hidden = true;
  dom.dmModal.hidden = false;
  lockBody();

  const unreadNotify = computeNotifications().filter(
    (item) => !isSeen(item.id) && item.id.indexOf("dm:") !== 0
  ).length;
  switchMsgTab(unreadNotify > 0 ? "notify" : "dm");
}

// 通知 / 私信 两个 tab 的切换
function switchMsgTab(tab) {
  dom.dmTitle.textContent = "消息";
  dom.msgTabs.hidden = false;
  dom.dmThread.hidden = true;

  dom.msgTabs.querySelectorAll(".msg-tab").forEach((button) => {
    button.classList.toggle("active", button.dataset.tab === tab);
  });

  dom.notifyList.hidden = tab !== "notify";
  dom.dmList.hidden = tab !== "dm";

  if (tab === "notify") {
    renderNotifyList();
    // 看到通知列表就算读过这一类通知（私信要进对话才算读）
    markSeen(
      computeNotifications()
        .filter((item) => item.id.indexOf("dm:") !== 0)
        .map((item) => item.id)
    );
  } else {
    renderDmList();
  }

  updateBadges();
}

function renderDmList() {
  const list = readDms();
  clearNode(dom.dmList);

  if (list.length === 0) {
    const empty = createElement("div", "dm-empty");
    empty.append(
      createElement("span", "emoji", "💬"),
      document.createTextNode("还没有私信。在邀约详情里点「私信发布人」，就能单独聊。")
    );
    dom.dmList.append(empty);
    return;
  }

  [...list]
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    .forEach((conversation) => {
      const row = createElement("button", "dm-convo");
      row.type = "button";

      const avatar = createElement("span", "avatar", conversation.isGroup ? "群" : String(conversation.peer || "?").slice(0, 1));
      const main = createElement("div", "dm-convo-main");
      const title = createElement("b", "", conversation.peer || "对方");
      if (conversation.isGroup) title.append(createElement("span", "group-tag", "多人群聊"));
      main.append(title);

      const last = conversation.messages[conversation.messages.length - 1];
      const preview = last ? `${last.nick || (last.from === "me" ? "我" : "")}：${last.text}` : "还没有消息，说句你好吧";
      main.append(createElement("small", "", `${conversation.inviteTitle || "邀约"} · ${preview}`));

      row.append(avatar, main, createElement("span", "dm-convo-time", formatStamp(conversation.updatedAt)));
      row.addEventListener("click", () => showDmThread(conversation.id));
      dom.dmList.append(row);
    });
}

function showDmThread(id) {
  const conversation = readDms().find((entry) => entry.id === id);
  if (!conversation) return;
  dmThreadId = id;
  dom.dmTitle.textContent = conversation.isGroup ? `群聊 · ${conversation.peer}` : conversation.peer;
  dom.msgTabs.hidden = true;
  dom.notifyList.hidden = true;
  dom.dmList.hidden = true;
  dom.dmThread.hidden = false;
  dom.dmBackBtn.hidden = false;
  renderDmMessages(conversation);

  // 进到这个对话，就算把这人的私信都读过了
  markSeen(conversation.messages.map((message, index) => message.id ? `dm:${message.id}` : `dm:${conversation.id}:${index}`));
  dom.dmInput.focus();
}

function renderDmMessages(conversation) {
  clearNode(dom.dmMessages);

  if (!conversation.messages.length) {
    dom.dmMessages.append(
      createElement("p", "comment-empty", conversation.isGroup
        ? "群里还没人说话，先打个招呼吧，大家都能看到。"
        : `跟「${conversation.peer}」打个招呼，问问几点、在哪儿集合。`)
    );
    return;
  }

  conversation.messages.forEach((message) => {
    const mine = message.from === "me";
    // 每条消息外面包一层，昵称放在气泡正上方，多人对话时一眼看清是谁发的
    const wrap = createElement("div", `dm-msg ${mine ? "me" : "peer"}`);
    wrap.append(createElement("span", "dm-msg-nick", message.nick || (mine ? "我" : conversation.peer)));
    const bubble = createElement("div", `bubble ${mine ? "me" : "peer"}`, message.text);
    bubble.append(createElement("time", "", formatStamp(message.at)));
    wrap.append(bubble);
    dom.dmMessages.append(wrap);
  });

  dom.dmMessages.scrollTop = dom.dmMessages.scrollHeight;
}

// 从详情页点「私信发布人」：没有这个人的会话就新建一个
function openDmWith(peerName, invite) {
  const profile = getProfile();
  if (!profile.nick) {
    showToast("先填个昵称，别人才知道是谁在跟你聊。");
    openProfile();
    return;
  }
  if (peerName === profile.nick) {
    showToast("这条是你自己发的，不用私信自己啦。");
    return;
  }

  const id = makeThreadId(profile.nick, peerName, invite.id);
  const list = readDms();
  if (!list.some((entry) => entry.id === id)) {
    list.push({
      id,
      peer: peerName,
      inviteId: invite.id,
      inviteTitle: invite.location,
      messages: [],
      updatedAt: Date.now()
    });
    saveDms(list);
  }

  dom.dmModal.hidden = false;
  lockBody();
  renderDmList();
  showDmThread(id);
  // 打开会话时立刻拉一次云端历史，对方发的消息不刷新也能看到
  refreshMessages();
}

function closeDm() {
  dom.dmModal.hidden = true;
  dmThreadId = null;
  lockBody();
  resetNav();
}

dom.dmBtn.addEventListener("click", openMessages);
dom.closeDmBtn.addEventListener("click", closeDm);
document.querySelector("[data-close-dm]").addEventListener("click", closeDm);
dom.dmBackBtn.addEventListener("click", () => {
  dmThreadId = null;
  dom.dmThread.hidden = true;
  dom.dmBackBtn.hidden = true;
  switchMsgTab("dm");
});

dom.msgTabs.addEventListener("click", (event) => {
  const button = event.target.closest(".msg-tab");
  if (!button) return;
  switchMsgTab(button.dataset.tab);
});

dom.dmToHostBtn.addEventListener("click", () => {
  const item = readInvitations().find((entry) => entry.id === currentId);
  if (!item) return;
  openDmWith(item.nickname, { id: item.id, location: item.location });
});

dom.dmForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!dmThreadId) return;

  const text = dom.dmInput.value.trim();
  if (!text) return;

  const me = getProfile().nick;
  const conversation = readDms().find((entry) => entry.id === dmThreadId);
  if (!me || !conversation) return;

  const submitBtn = dom.dmForm.querySelector('button[type="submit"]');
  if (submitBtn) submitBtn.disabled = true;

  const payload = {
    thread_id: conversation.id,
    sender: me,
    // 群消息没有单一接收者，receiver 留空；靠 thread_id 归到同一个群
    receiver: conversation.isGroup ? "" : conversation.peer,
    text,
    invite_id: conversation.inviteId || "",
    invite_title: conversation.inviteTitle || ""
  };
  const { data, error } = await messageApi.send(payload);

  if (submitBtn) submitBtn.disabled = false;
  if (error) {
    showToast(`发送失败（${error.code}）：${error.message}`);
    return;
  }

  dom.dmInput.value = "";
  // 用服务端返回的行更新缓存，立刻显示；随后轮询会填上完整历史
  if (!Array.isArray(cloudMessages)) cloudMessages = [];
  cloudMessages.push(data);
  const fresh = readDms().find((entry) => entry.id === dmThreadId);
  if (fresh) renderDmMessages(fresh);
  refreshMessages();
});

/* ==========================================================
   消息通知 + 未读红点
   ----------------------------------------------------------
   通知是「现算」出来的，不另存一份：
   · 我的邀约被人加入
   · 有人在我的邀约下留言
   · 收到的私信
   已读状态单独存一个列表，红点数字 = 这些通知里没读过的条数。
   ========================================================== */

const NOTIFY_SEEN_KEY = "zhaodazi-notify-seen-v1";

function readSeen() {
  try {
    const raw = localStorage.getItem(NOTIFY_SEEN_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch (error) {
    return [];
  }
}

function isSeen(id) {
  return readSeen().includes(id);
}

function markSeen(ids) {
  if (!ids || !ids.length) return;
  const merged = [...new Set([...readSeen(), ...ids])].slice(-400);
  try {
    localStorage.setItem(NOTIFY_SEEN_KEY, JSON.stringify(merged));
  } catch (error) {
    // 不让写就算了，刷新后红点会再出现一次
  }
  updateBadges();
}

function computeNotifications() {
  const me = getProfile().nick;
  if (!me) return [];

  const list = [];

  readInvitations().forEach((item) => {
    if (item.nickname !== me) return;

    item.joined.forEach((nick) => {
      if (!nick || nick === me) return;
      list.push({
        id: `join:${item.id}:${nick}`,
        icon: "🤝",
        at: item.createdAt || 0,
        text: `${nick} 加入了你的「${item.location}」`,
        action: { type: "detail", inviteId: item.id }
      });
    });

    // 合并云端公开留言（cmt::）和邀约自带的演示留言，别人留言也能进通知
    const allComments = (item.comments || []).concat(commentsFromCloud(item.id));
    const seenComment = new Set();
    allComments.forEach((comment, index) => {
      if (!comment || comment.nick === me) return;
      const key = `${comment.nick}|${comment.text}`;
      if (seenComment.has(key)) return;
      seenComment.add(key);
      list.push({
        id: `comment:${item.id}:${index}:${comment.nick}`,
        icon: "💬",
        at: item.createdAt || 0,
        text: `${comment.nick} 在你的「${item.location}」下留言：${comment.text}`,
        action: { type: "detail", inviteId: item.id }
      });
    });
  });

  readDms().forEach((conversation) => {
    conversation.messages.forEach((message, index) => {
      if (message.from !== "peer") return;
      list.push({
        id: message.id ? `dm:${message.id}` : `dm:${conversation.id}:${index}`,
        icon: "✉️",
        at: message.at || 0,
        text: `${conversation.peer} 私信你：${message.text}`,
        action: { type: "dm", convId: conversation.id }
      });
    });
  });

  return list.sort((a, b) => (b.at || 0) - (a.at || 0));
}

function unreadNotifications() {
  return computeNotifications().filter((item) => !isSeen(item.id));
}

function renderNotifyList() {
  // 私信那一类放在「私信」tab 里，这里只放加入 / 留言这类通知，避免同一条出现两次
  const list = computeNotifications().filter((item) => item.id.indexOf("dm:") !== 0);
  clearNode(dom.notifyList);

  if (!list.length) {
    const empty = createElement("div", "dm-empty");
    empty.append(createElement("span", "emoji", "🔔"));

    const me = getProfile().nick;
    empty.append(
      document.createTextNode(
        me
          ? "还没有新消息。有人加入你的邀约、给你留言或私信你，都会出现在这里。"
          : "先在「我的」里填个昵称，系统才知道哪些通知是发给你的。"
      )
    );

    const refresh = createElement("button", "secondary-btn", "刷新消息");
    refresh.type = "button";
    refresh.style.marginTop = "16px";
    refresh.addEventListener("click", () => {
      refreshMessages().then(() => renderNotifyList());
    });
    empty.append(refresh);

    dom.notifyList.append(empty);
    return;
  }

  list.forEach((item) => {
    const unread = !isSeen(item.id);
    const row = createElement("button", unread ? "notify-item unread" : "notify-item");
    row.type = "button";

    const main = createElement("div", "notify-main");
    main.append(createElement("p", "", item.text));
    if (item.at) main.append(createElement("time", "", formatStamp(item.at)));

    row.append(createElement("span", "notify-icon", item.icon), main);
    if (unread) row.append(createElement("span", "notify-dot"));

    row.addEventListener("click", () => openNotification(item));
    dom.notifyList.append(row);
  });
}

// 点通知：私信就进对话，其他都是回到那条邀约详情
function openNotification(item) {
  markSeen([item.id]);

  if (item.action.type === "dm") {
    switchMsgTab("dm");
    showDmThread(item.action.convId);
    return;
  }

  const invite = readInvitations().find((entry) => entry.id === item.action.inviteId);
  if (!invite) {
    showToast("这条邀约已经不在了。");
    renderNotifyList();
    return;
  }

  closeDm();
  openDetail(invite.id);
}

// 顶栏「消息」、底部导航、两个 tab 上的数字都从这里刷新
function updateBadges() {
  const list = computeNotifications();
  const unread = list.filter((item) => !isSeen(item.id));
  const label = unread.length > 99 ? "99+" : String(unread.length);

  if (dom.dmDot) {
    dom.dmDot.hidden = unread.length === 0;
    dom.dmDot.textContent = label;
  }

  const dmUnread = unread.filter((item) => item.id.indexOf("dm:") === 0).length;
  const notifyUnread = unread.length - dmUnread;

  if (dom.notifyCount) {
    dom.notifyCount.hidden = notifyUnread === 0;
    dom.notifyCount.textContent = notifyUnread > 99 ? "99+" : String(notifyUnread);
  }

  if (dom.dmCount) {
    dom.dmCount.hidden = dmUnread === 0;
    dom.dmCount.textContent = dmUnread > 99 ? "99+" : String(dmUnread);
  }

  if (dom.mobileNav) {
    const navDm = dom.mobileNav.querySelector('button[data-nav="dm"]');
    if (navDm) {
      let badge = navDm.querySelector(".badge-dot");
      if (unread.length > 0) {
        if (!badge) {
          badge = createElement("span", "badge-dot");
          navDm.append(badge);
        }
        badge.hidden = false;
        badge.textContent = label;
      } else if (badge) {
        badge.remove();
      }
    }
  }
}

/* ---------- 实时同步：轮询 ----------
   本应用没有 WebSocket 服务，用每 4 秒拉一次云端数据代替：
   消息 + 邀约（含加入人数）都同步。页面切到后台时跳过，省流量。
   别人发消息、加入或退出邀约，最多等 4 秒就能看到，不用手动刷新。 */
let messagePollTimer = null;

// 拉云端邀约列表，更新缓存并重绘；详情页只刷新加入区和人数，
// 且避开用户正在输入昵称或按钮提交中的情况，不打断打字。
async function refreshInvitationsFromCloud() {
  if (!cloud) return;
  const { data, error } = await invitationApi.list();
  if (error) return; // 静默失败，下次轮询再试
  cloudInvitations = data.map(mapCloudRow);
  memoryInvitations = cloudInvitations;
  saveInvitations(cloudInvitations);

  renderFilters();
  renderInvitations();
  updateBadges();

  if (dom.detailModal && !dom.detailModal.hidden && currentId) {
    const live = cloudInvitations.find((item) => item.id === currentId);
    if (!live) return;
    const busy = dom.joinBox.querySelector("input") || dom.joinBox.querySelector("button:disabled");
    if (!busy) renderJoinBox(live);
    dom.detailInfo.querySelectorAll(".detail-cell").forEach((cell) => {
      const label = cell.querySelector("b");
      if (label && label.textContent === "人数") {
        const span = cell.querySelector("span");
        if (span) span.textContent = `${live.joined.length} / ${live.max} 人`;
      }
    });
  }
}

function pollOnce() {
  if (document.hidden) return;
  refreshMessages();
  refreshInvitationsFromCloud();
}

function startMessagePolling() {
  if (messagePollTimer) return;
  messagePollTimer = window.setInterval(pollOnce, 4000);
  // 切回页面时立刻拉一次
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pollOnce();
  });
}

/* ---------- 手机底部导航 ---------- */

function setActiveNav(name) {
  if (!dom.mobileNav) return;
  dom.mobileNav.querySelectorAll("button[data-nav]").forEach((button) => {
    button.classList.toggle("active", button.dataset.nav === name);
  });
}

if (dom.mobileNav) {
  dom.mobileNav.addEventListener("click", (event) => {
    const button = event.target.closest("button[data-nav]");
    if (!button) return;
    const nav = button.dataset.nav;
    setActiveNav(nav === "list" ? "list" : nav);

    if (nav === "list") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    } else if (nav === "post") {
      openModal();
    } else if (nav === "dm") {
      openMessages();
    } else if (nav === "me") {
      openProfile();
    }
  });
  setActiveNav("list");
}

// 关掉弹窗后，底部导航回到「邀约」高亮
function resetNav() {
  setActiveNav("list");
}

/* ---------- 键盘 Esc 关闭 ---------- */

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (dom.dmModal && !dom.dmModal.hidden) {
    if (dom.dmThread && !dom.dmThread.hidden) {
      dom.dmBackBtn.click();
    } else {
      closeDm();
    }
    return;
  }
  if (dom.profileModal && !dom.profileModal.hidden) closeProfile();
  if (dom.groupModal && !dom.groupModal.hidden) closeGroupModal();
});

applyProfileToUI();
updateBadges();
// 无条件拉一次消息：公开留言所有人可见，不设昵称也要能看到
refreshMessages();
startMessagePolling();

/* ---------- 触摸兜底：兼容 QQ 内置浏览器不派发 click 的问题 ----------
   原理：手指点按钮时先记下来，若 400ms 内没有收到正常的 click，就补一次点击。
   在微信/系统浏览器里，正常 click 会先到达，这里不会重复触发，完全无影响。 */
(function () {
  var pending = [];
  document.addEventListener('touchend', function (e) {
    var t = e.target;
    var target = null;
    while (t && t.nodeType === 1) {
      var tag = t.tagName;
      var cls = typeof t.className === 'string' ? t.className : '';
      if (tag === 'BUTTON' || tag === 'A' || t.hasAttribute('data-nav') ||
          cls.indexOf('card') >= 0 || cls.indexOf('chip') >= 0) {
        target = t;
        break;
      }
      t = t.parentNode;
    }
    if (!target) return;
    var rec = { el: target, gotClick: false };
    pending.push(rec);
    rec.timer = window.setTimeout(function () {
      if (!rec.gotClick) {
        try { target.click(); } catch (err) {}
      }
      var idx = pending.indexOf(rec);
      if (idx >= 0) pending.splice(idx, 1);
    }, 400);
  }, false);

  document.addEventListener('click', function (e) {
    for (var i = 0; i < pending.length; i++) {
      var rec = pending[i];
      if (rec.el === e.target || (rec.el.contains && rec.el.contains(e.target))) {
        rec.gotClick = true;
      }
    }
  }, true);
})();
