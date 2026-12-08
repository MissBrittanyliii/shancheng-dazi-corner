/* ==========================================================
   recommend.js — 山城·搭子角 智能层
   规则式匹配：每 1 个共同标签 +10 分；学校完全相同 +5 分
   纯 JS 工具函数：不操作 DOM、不发请求、不依赖任何外部库。
   ========================================================== */

const TAG_POOL = ["干饭", "自习", "运动", "看展", "逛街", "短途出游", "剧本杀", "电影", "探店"];

const MATCH_WEIGHT = {
  TAG: 10,
  SCHOOL: 5
};

// 标签归一化：去空白、去掉开头的 #、去重。
function normalizeMatchTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const result = [];
  tags.forEach((tag) => {
    const value = String(tag == null ? "" : tag).trim().replace(/^#/, "");
    if (value && !seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  });
  return result;
}

// MVP 无用户标签字段：从「我发布过 / 我参与过」的邀约里提取临时标签。
function deriveUserTags(userProfile, allInviteList) {
  const profile = userProfile || {};
  const myNick = String(profile.nick || "").trim();
  if (!myNick || !Array.isArray(allInviteList)) return [];

  const collected = [];
  allInviteList.forEach((invite) => {
    if (!invite) return;
    const publishedByMe = String(invite.nickname || "").trim() === myNick;
    const joinedByMe = Array.isArray(invite.joined) &&
      invite.joined.some((name) => String(name || "").trim() === myNick);
    if (publishedByMe || joinedByMe) {
      normalizeMatchTags(invite.tags).forEach((tag) => collected.push(tag));
    }
  });
  return normalizeMatchTags(collected);
}

// 单条邀约匹配分。
function calcMatchScore(userProfile, inviteItem) {
  const profile = userProfile || {};
  const invite = inviteItem || {};
  const userTags = normalizeMatchTags(profile.tags);
  const inviteTags = normalizeMatchTags(invite.tags);

  let score = 0;
  userTags.forEach((tag) => {
    if (inviteTags.includes(tag)) score += MATCH_WEIGHT.TAG;
  });

  const mySchool = String(profile.school || "").trim();
  const inviteSchool = String(invite.school || "").trim();
  if (mySchool && inviteSchool && mySchool === inviteSchool) {
    score += MATCH_WEIGHT.SCHOOL;
  }
  return score;
}

function compareByCreatedAtDesc(a, b) {
  return (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0);
}

// 推荐主入口：rawInviteList 应当是「已经筛选过」的列表。
function getRecommendList(userProfile, rawInviteList) {
  const list = Array.isArray(rawInviteList) ? rawInviteList : [];
  const profile = { ...(userProfile || {}) };

  if (!Array.isArray(profile.tags) || profile.tags.length === 0) {
    profile.tags = deriveUserTags(userProfile, list);
  }

  // 冷启动：无历史标签 → 时间倒序，不打分。
  if (profile.tags.length === 0) {
    return list.slice()
      .sort(compareByCreatedAtDesc)
      .map((item) => ({ ...item, match_score: 0 }));
  }

  return list
    .map((item) => ({ ...item, match_score: calcMatchScore(profile, item) }))
    .sort((a, b) => {
      if (b.match_score !== a.match_score) return b.match_score - a.match_score;
      return compareByCreatedAtDesc(a, b);
    });
}

if (typeof window !== "undefined") {
  window.Recommend = {
    TAG_POOL,
    MATCH_WEIGHT,
    normalizeMatchTags,
    deriveUserTags,
    calcMatchScore,
    getRecommendList
  };
}
