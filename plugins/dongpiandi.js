// 懂片帝（dongpian24.com）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 Vite SPA，全部对接 JSON API（同源 /v1/*，实测 2026-11-29）：
// - 所有 /v1/ 请求必须带请求签名头（前端 movie-card-runtime 中的算法，已在插件内复现）：
//   x-ai-movie-timestamp = Date.now() 字符串
//   x-ai-movie-nonce     = 16 字节随机数的 hex
//   x-ai-movie-signature = HMAC-SHA256(密钥, "METHOD\npath?query\ntimestamp\nnonce") 的 hex
// - 首次访问需 POST /v1/users/anonymous {anonymous_id} 建立匿名会话（Cookie 由宿主自动保存）；
//   会话失效（401）时重新建立并重试一次
// - GET /v1/feed/home?scope=public&mode=page&sections=3&cards=12&cursor= → 首页分区流
// - GET /v1/browse/catalog?kind=&q=&page=&limit= → 目录/搜索（data.cards + pagination）
// - GET /v1/catalog/{variantId} → 详情（poster/backdrop/genres/actors/seasons 等）
// - GET /v1/catalog/{variantId}/episodes?offset=&limit= → 分集（data.episodes + episode_pagination）
// - 取流接口被站点的登录/额度机制保护，匿名与插件环境均拿不到直链；
//   播放按协议以 kind:"external" 交给浏览器打开站点自带播放页 /player/{episodeToken}
// - 分集稳定标识为 episode.key（"episode:yj:哈希"），播放时按 key 在线路分集中定位 token

const ORIGIN = "https://dongpian24.com";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const SIGN_SECRET = "8b9a908a05eac640e1ee06f52acaa741bfe4ba9e004eeffdbeb635e532e06666";
const FEED_PARAMS = "scope=public&mode=page&sections=3&cards=12";
const PAGE_SIZE = 36;
const KINDS = [
  { id: "latest", label: "最新" },
  { id: "movie", label: "电影" },
  { id: "series", label: "剧集" },
  { id: "short_drama", label: "短剧" },
  { id: "anime", label: "动漫" },
  { id: "variety", label: "综艺" },
  { id: "documentary", label: "纪录片" },
];
const TYPE_BY_KIND = {
  movie: "movie", series: "series", short_drama: "short", anime: "anime",
  variety: "variety", documentary: "documentary",
};

export const meta = {
  id: "dongpiandi",
  name: "懂片帝",
  version: "1.0.0",
  protocol: 1,
  description: "懂片帝影视源：首页流、分类、搜索与详情；播放经确认后在浏览器打开站点播放页。",
  homepage: "https://dongpian24.com/",
  linkDomains: ["dongpian24.com", "dongpiandi.ai"],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };
  let sessionReady = false;

  function signHeaders(method, pathWithQuery) {
    const nonce = hg.codec.hexEncode(hg.crypto.randomBytes(16));
    const timestamp = String(Date.now());
    const message = [method, pathWithQuery, timestamp, nonce].join("\n");
    const signature = hg.codec.hexEncode(hg.crypto.hmac("sha256", SIGN_SECRET, message));
    return {
      "x-ai-movie-timestamp": timestamp,
      "x-ai-movie-nonce": nonce,
      "x-ai-movie-signature": signature,
    };
  }

  async function ensureSession(ctx) {
    if (sessionReady) return;
    await hg.http.fetch({
      url: `${ORIGIN}/v1/users/anonymous`,
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": BROWSER_UA, ...signHeaders("POST", "/v1/users/anonymous") },
      body: { json: { anonymous_id: hg.crypto.randomUUID() } },
      responseType: "json",
      signal: ctx.signal,
    });
    sessionReady = true;
  }

  async function apiCall(method, pathWithQuery, ctx) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      await ensureSession(ctx);
      const response = await hg.http.fetch({
        url: ORIGIN + pathWithQuery,
        headers: { Accept: "application/json", "User-Agent": BROWSER_UA, ...signHeaders(method, pathWithQuery) },
        responseType: "json",
        signal: ctx.signal,
      });
      if (response.status === 401) {
        // 匿名会话失效：重建后重试一次
        sessionReady = false;
        if (attempt === 1) continue;
        fail("UPSTREAM_ERROR", "站点会话失效，请稍后重试");
      }
      if (!response.ok) fail("UPSTREAM_ERROR", `来源暂时不可用（HTTP ${response.status}）`);
      const data = response.data;
      if (!data || typeof data !== "object") fail("UPSTREAM_CHANGED", "接口返回结构已变化，请检查插件更新");
      return data;
    }
  }

  function cardOf(card) {
    if (!card || !card.id || !card.title) return null;
    const kind = typeof card.content_kind === "string" ? card.content_kind : "";
    const item = {
      id: String(card.id),
      title: card.title.trim(),
      ...(TYPE_BY_KIND[kind] ? { type: TYPE_BY_KIND[kind] } : {}),
    };
    if (card.poster_url) item.cover = card.poster_url;
    if (card.backdrop_url) item.backdrop = card.backdrop_url;
    const year = Number(card.year);
    if (Number.isInteger(year) && year > 1990) item.year = year;
    const tags = Array.isArray(card.genres) ? card.genres.filter(t => typeof t === "string" && t).slice(0, 20) : [];
    if (tags.length) item.tags = tags;
    const seasonCount = Array.isArray(card.seasons) ? card.seasons.length : 0;
    if (seasonCount > 1) item.badge = `${seasonCount}季`;
    return item;
  }

  async function fetchEpisodes(variantId, offset, ctx) {
    const data = await apiCall("GET", `/v1/catalog/${encodeURIComponent(variantId)}/episodes?offset=${offset}&limit=100`, ctx);
    const episodes = Array.isArray(data?.episodes) ? data.episodes : [];
    const pagination = data?.episode_pagination;
    const totalCount = Number(pagination?.total_count);
    const nextOffset = offset + episodes.length;
    const hasMore = pagination?.has_more === true && Number.isFinite(totalCount) && nextOffset < totalCount;
    return { episodes, hasMore, nextOffset };
  }

  // 在某个线路（variant）的分集中按稳定 key 定位分集，返回其播放页 token
  async function locateEpisodeToken(variantId, episodeKey, ctx) {
    let offset = 0;
    for (let page = 0; page < 20; page++) {
      const { episodes, hasMore, nextOffset } = await fetchEpisodes(variantId, offset, ctx);
      const found = episodes.find(e => e.key === episodeKey || e.id === episodeKey);
      if (found) return found.token || null;
      if (!hasMore || episodes.length === 0) return null;
      offset = nextOffset;
    }
    return null;
  }

  async function variantEpisodes(variantId, ctx) {
    const { episodes } = await fetchEpisodes(variantId, 0, ctx);
    return episodes.map((e, i) => {
      const key = typeof e.key === "string" && e.key ? e.key : String(e.id ?? i + 1);
      const label = (typeof e.title === "string" && e.title.trim()) || `第 ${i + 1} 集`;
      return { id: key, index: i + 1, label };
    });
  }

  return {
    home: {
      async getSections(params, ctx) {
        const cursor = typeof params.cursor === "string" && params.cursor ? `&cursor=${encodeURIComponent(params.cursor)}` : "";
        const data = await apiCall("GET", `/v1/feed/home?${FEED_PARAMS}${cursor}`, ctx);
        const sections = Array.isArray(data?.sections) ? data.sections : [];
        const items = [];
        for (const section of sections) {
          if (!section?.title) continue;
          const cards = (Array.isArray(section.cards) ? section.cards : []).map(cardOf).filter(Boolean);
          if (!cards.length) continue;
          items.push({ id: `feed-${items.length}-${section.title}`, title: section.title, layout: "row", items: cards });
        }
        return { items, next: data?.next_cursor || null };
      },
    },

    catalog: {
      getCategories() {
        return KINDS.map(k => ({ id: k.id, label: k.label }));
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const kind = params.categoryId && params.categoryId !== "latest" ? `kind=${encodeURIComponent(params.categoryId)}&` : "";
        const data = await apiCall("GET", `/v1/browse/catalog?${kind}page=${page}&limit=${PAGE_SIZE}`, ctx);
        const items = (Array.isArray(data?.cards) ? data.cards : []).map(cardOf).filter(Boolean);
        const hasMore = data?.pagination?.has_more === true;
        return { items, next: hasMore && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = params.query.trim();
        if (!query) return { items: [], next: null };
        const data = await apiCall("GET", `/v1/browse/catalog?q=${encodeURIComponent(query)}&page=1&limit=20`, ctx);
        const items = (Array.isArray(data?.cards) ? data.cards : []).map(cardOf).filter(Boolean);
        return { items, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const data = await apiCall("GET", `/v1/catalog/${encodeURIComponent(id)}`, ctx);
        if (!data?.title) fail("NOT_FOUND", "内容不存在或已下架");
        const kind = typeof data.content_kind === "string" ? data.content_kind : "";
        const item = {
          id: String(data.variant_id || id),
          title: data.title.trim(),
          ...(TYPE_BY_KIND[kind] ? { type: TYPE_BY_KIND[kind] } : {}),
        };
        if (data.poster_url) item.cover = data.poster_url;
        if (data.backdrop_url) item.backdrop = data.backdrop_url;
        const description = typeof data.description === "string" ? data.description.trim() : "";
        if (description) item.description = description;
        const tags = Array.isArray(data.genres) ? data.genres.filter(t => typeof t === "string" && t).slice(0, 20) : [];
        if (tags.length) item.tags = tags;
        const year = Number(data.year);
        if (Number.isInteger(year) && year > 1990) item.year = year;
        if (data.is_completed === true) item.status = "finished";
        else if (Number(data.episode_count) > 0) item.status = "ongoing";
        const remarks = typeof data.remarks === "string" ? data.remarks.trim() : "";
        if (remarks && [...remarks].length <= 8) item.badge = remarks;
        const people = [];
        for (const name of Array.isArray(data.directors) ? data.directors : []) {
          if (typeof name === "string" && name.trim()) people.push({ name: name.trim(), role: "导演" });
        }
        for (const name of (Array.isArray(data.actors) ? data.actors : []).slice(0, 12)) {
          if (typeof name === "string" && name.trim()) people.push({ name: name.trim(), role: "演员" });
        }
        if (people.length) item.people = people;

        // 每个季（variant）一个播放列表；先当前季，再多出的其他季
        const playlists = [];
        const variantIds = [data.variant_id || id, ...(Array.isArray(data.variants) ? data.variants.slice(0, 3).map(v => v.variant_id || v.id) : [])];
        const seenVariants = new Set();
        for (const variantId of variantIds) {
          if (!variantId || seenVariants.has(variantId)) continue;
          seenVariants.add(variantId);
          const episodes = await variantEpisodes(variantId, ctx);
          if (!episodes.length) continue;
          const season = (Array.isArray(data.variants) ? data.variants : []).find(v => (v.variant_id || v.id) === variantId);
          const label = season?.title || undefined;
          playlists.push({ id: variantId, label, episodes });
          if (playlists.length >= 4) break;
        }
        if (!playlists.length) fail("CONTENT_LOCKED", "该内容暂无可播放分集");
        if (playlists.length > 1) playlists.forEach((p, i) => { if (!p.label) p.label = `线路 ${i + 1}`; });
        return { ...item, playlists };
      },

      async listEpisodes(params, ctx) {
        const offset = parseOffset(params.cursor);
        const { episodes, hasMore, nextOffset } = await fetchEpisodes(params.playlistId, offset, ctx);
        const items = episodes.map((e, i) => {
          const key = typeof e.key === "string" && e.key ? e.key : String(e.id ?? offset + i + 1);
          const label = (typeof e.title === "string" && e.title.trim()) || `第 ${offset + i + 1} 集`;
          return { id: key, index: offset + i + 1, label };
        });
        return { items, next: hasMore && items.length ? String(nextOffset) : null };
      },

      async resolvePlayback(params, ctx) {
        const token = await locateEpisodeToken(params.playlistId || params.mediaId, params.episodeId, ctx);
        if (!token) fail("NOT_FOUND", "分集不存在或已下架");
        const playerUrl = `${ORIGIN}/player/${encodeURIComponent(token)}`;
        return {
          streams: [{
            kind: "external",
            url: playerUrl,
            external: { app: "浏览器" },
          }],
        };
      },

      matchUrl() {
        // 播放页 /player/{token} 以分集 token 为准，无法反查条目，不认领链接
        return null;
      },
    },
  };
};

function parsePage(cursor) {
  const page = Number(cursor);
  return Number.isInteger(page) && page > 0 ? page : 1;
}

function parseOffset(cursor) {
  const offset = Number(cursor);
  return Number.isInteger(offset) && offset > 0 ? offset : 0;
}
