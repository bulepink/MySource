// 次元城动画（cycani.org）内容源插件，面向 HGhub 插件协议（HPP）1。
//
// 站点为 Vite 单页应用，无可解析 HTML，全部对接 JSON API（基地址 https://www.cycani.org/api）。
// 实测结论（2026-11-29，均带头 Accept/X-App-Name: cyc_web/X-App-Version: cycweb）：
// - POST /auth/login {username,password} → {code:0,data:{token:"Bearer …",expires_at,user}}
//   token 自带 Bearer 前缀，后续请求原样放入 Authorization；/user/me 返回账号资料
// - GET /video-zones → data.list:[{id,name,sort,filters:{categories,areas,languages,years,states}}]
// - GET /videos?zone_id(必填)&page&page_size&tag&area&language&year&q
//   → data:{list:[{video_id,title,description,cover_url,remarks,year,score,total}],pager}
// - GET /videos/{id} → 详情全字段 + play_from:[{code,title,count}]；分集在独立端点
// - GET /videos/{id}/sections?player_code&page&page_size → data:{list:[{id,title}],pager}
// - GET /v2/sections/{id}/play-url（需登录）→ data:{name,url}；MP4 直链带 expires=unix 秒
// - GET /ranks、/ranks/{id}/videos → 排行榜（data.list，条目与列表卡片同形）
// 响应统一为 {code:0,msg,data} 包装；观看 play-url 必须登录。

const API = "https://www.cycani.org/api";
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const TOKEN_KEY = "auth:token";
const PAGE_SIZE = 36;
const SECTION_PAGE_SIZE = 100;

export const meta = {
  id: "cycani",
  name: "次元城动画",
  version: "1.0.0",
  protocol: 1,
  description: "次元城动画番剧源：分类、搜索、详情与在线播放，需登录观看。",
  homepage: "https://www.cycani.org/",
  linkDomains: ["cycani.org"],
  settings: [],
};

export default hg => {
  const fail = (code, message, options) => { throw new hg.PluginError(code, message, options); };

  async function apiGet(path, { query, auth, ctx } = {}) {
    const headers = {
      Accept: "application/json",
      "User-Agent": BROWSER_UA,
      "X-App-Name": "cyc_web",
      "X-App-Version": "cycweb",
    };
    if (auth) {
      const token = await hg.storage.get(TOKEN_KEY);
      if (typeof token !== "string" || !token) fail("AUTH_REQUIRED", "请先在插件页登录次元城动画账号");
      headers.Authorization = token;
    }
    const response = await hg.http.fetch({ url: API + path, query, headers, responseType: "json", signal: ctx.signal });
    if (response.status === 401) {
      await hg.storage.delete(TOKEN_KEY);
      fail(auth ? "AUTH_EXPIRED" : "UPSTREAM_ERROR", auth ? "登录已过期，请重新登录" : "来源暂时不可用");
    }
    if (!response.ok) fail("UPSTREAM_ERROR", `来源暂时不可用（HTTP ${response.status}）`);
    const payload = response.data;
    if (!payload || typeof payload !== "object" || typeof payload.code !== "number") {
      fail("UPSTREAM_CHANGED", "接口返回结构已变化，请检查插件更新");
    }
    if (payload.code !== 0) {
      if (payload.code === 401) {
        await hg.storage.delete(TOKEN_KEY);
        fail("AUTH_EXPIRED", "登录已过期，请重新登录");
      }
      fail("UPSTREAM_ERROR", payload.msg?.trim() || "接口请求失败");
    }
    return payload.data;
  }

  async function login(username, password) {
    const response = await hg.http.fetch({
      url: `${API}/auth/login`,
      method: "POST",
      headers: {
        Accept: "application/json", "Content-Type": "application/json",
        "User-Agent": BROWSER_UA, "X-App-Name": "cyc_web", "X-App-Version": "cycweb",
      },
      body: { json: { username, password } },
      responseType: "json",
    });
    if (!response.ok) fail("AUTH_INVALID", `登录失败（HTTP ${response.status}）`);
    const payload = response.data;
    const data = payload && payload.data;
    if (!payload || payload.code !== 0 || !data || typeof data.token !== "string" || !data.token) {
      fail("AUTH_INVALID", (payload && payload.msg?.trim()) || "用户名或密码错误");
    }
    return data;
  }

  async function fetchZones(ctx) {
    const zones = await apiGet("/video-zones", { ctx });
    const list = Array.isArray(zones) ? zones : zones?.list || [];
    return list.filter(z => z && z.id != null);
  }

  // data.list 与 data.videos 等形状统一取列表
  function listOf(data) {
    if (Array.isArray(data)) return data;
    return data?.list || data?.items || data?.videos || data?.sections || [];
  }

  function cardOf(row) {
    if (!row || row.video_id == null) return null;
    const title = typeof row.title === "string" ? row.title.trim() : "";
    if (!title) return null;
    const item = { id: String(row.video_id), title, type: "anime" };
    if (row.cover_url) item.cover = row.cover_url;
    const score = Number(row.score);
    if (Number.isFinite(score) && score > 0) item.score = score;
    const total = Number(row.total);
    if (Number.isInteger(total) && total > 0) {
      item.totalEpisodes = total;
      item.status = row.completed ? "finished" : "ongoing";
    }
    const remarks = typeof row.remarks === "string" ? row.remarks.trim() : "";
    if (remarks && [...remarks].length <= 8) item.badge = remarks;
    const year = Number(row.year);
    if (Number.isInteger(year) && year > 1990) item.year = year;
    return item;
  }

  function cardsOf(data) {
    return listOf(data).map(cardOf).filter(Boolean);
  }

  function detailOf(d, id) {
    const title = typeof d.title === "string" ? d.title.trim() : "";
    if (!title) fail("UPSTREAM_CHANGED", "详情数据不完整，请检查插件更新");
    const item = { id: String(id), title, type: "anime" };
    if (d.cover_url) item.cover = d.cover_url;
    const description = typeof d.description === "string" ? d.description.trim() : "";
    if (description) item.description = description;
    const tags = Array.isArray(d.tags) ? d.tags.filter(t => typeof t === "string" && t).slice(0, 20) : [];
    if (tags.length) item.tags = tags;
    const score = Number(d.score);
    if (Number.isFinite(score) && score > 0) item.score = score;
    const year = Number(d.year);
    if (Number.isInteger(year) && year > 1990) item.year = year;
    if (d.completed) item.status = "finished";
    else if (Number(d.total) > 0) item.status = "ongoing";
    const remarks = typeof d.remarks === "string" ? d.remarks.trim() : "";
    if (remarks && [...remarks].length <= 8) item.badge = remarks;

    const people = [];
    for (const name of Array.isArray(d.director) ? d.director : []) {
      if (typeof name === "string" && name.trim()) people.push({ name: name.trim(), role: "导演" });
    }
    for (const name of (Array.isArray(d.actor) ? d.actor : []).slice(0, 12)) {
      if (typeof name === "string" && name.trim()) people.push({ name: name.trim(), role: "演员" });
    }
    if (people.length) item.people = people;

    return item;
  }

  // 单个播放线路的分集（sections 端点按 player_code 分页）
  async function fetchEpisodes(videoId, playerCode, page, ctx) {
    const data = await apiGet(`/videos/${videoId}/sections`, {
      query: { player_code: playerCode, page, page_size: SECTION_PAGE_SIZE },
      ctx,
    });
    const list = listOf(data).map(s => {
      if (s == null || s.id == null) return null;
      const label = typeof s.title === "string" ? s.title.trim() : "";
      return {
        id: String(s.id),
        index: 0, // 调用方按最终顺序编号
        ...(label ? { label } : {}),
      };
    }).filter(Boolean).map((e, i) => ({ ...e, index: i + 1 }));
    const pager = data?.pager;
    const total = Number(pager?.total);
    const hasNext = Number.isFinite(total) && page * SECTION_PAGE_SIZE < total;
    return { episodes: list, next: hasNext ? String(page + 1) : null };
  }

  function playFormat(url) {
    return /\.m3u8([?#]|$)/i.test(url) ? "hls" : "progressive";
  }

  function parseExpiry(url) {
    const expires = new URL(url).searchParams.get("expires");
    const seconds = Number(expires);
    if (Number.isFinite(seconds) && seconds > 0) return seconds * 1000;
    return undefined;
  }

  return {
    auth: {
      async getMethods() {
        return {
          methods: [{
            id: "password",
            label: "账号登录",
            form: {
              title: "登录次元城动画",
              fields: [
                { key: "username", type: "text", label: "用户名", required: true },
                { key: "password", type: "password", label: "密码", required: true },
              ],
              submitLabel: "登录",
            },
          }],
        };
      },

      async submit(params, ctx) {
        const username = typeof params.values.username === "string" ? params.values.username.trim() : "";
        const password = typeof params.values.password === "string" ? params.values.password : "";
        if (!username || !password) fail("AUTH_INVALID", "请输入用户名和密码");
        void ctx;
        const data = await login(username, password);
        await hg.storage.set(TOKEN_KEY, data.token);
        const user = data.user || {};
        return {
          status: "ok",
          user: {
            id: String(user.id ?? username),
            name: (typeof user.nickname === "string" && user.nickname) || username,
            ...(user.avatar_url ? { avatar: user.avatar_url } : {}),
          },
        };
      },

      async getProfile(params, ctx) {
        const token = await hg.storage.get(TOKEN_KEY);
        if (typeof token !== "string" || !token) return null;
        const me = await apiGet("/user/me", { auth: true, ctx });
        return {
          id: String(me.id ?? me.username ?? "me"),
          name: (typeof me.nickname === "string" && me.nickname) || me.username || "已登录",
          ...(me.avatar_url ? { avatar: me.avatar_url } : {}),
        };
      },

      async logout() {
        // 站点未公开登出端点，按协议完成本地清理
        await hg.storage.delete(TOKEN_KEY);
      },
    },

    home: {
      async getSections(params, ctx) {
        const ranks = await apiGet("/ranks", { ctx });
        const sections = [];
        for (const rank of listOf(ranks).slice(0, 2)) {
          if (!rank?.id) continue;
          const data = await apiGet(`/ranks/${rank.id}/videos`, { ctx });
          const items = cardsOf(data);
          if (!items.length) continue;
          sections.push({
            id: `rank-${rank.id}`,
            title: rank.name || "排行榜",
            layout: "row",
            items: items.slice(0, 30),
          });
        }
        return { items: sections, next: null };
      },
    },

    catalog: {
      async getCategories(params, ctx) {
        const zones = await fetchZones(ctx);
        return zones.map(z => ({ id: String(z.id), label: z.name || `分区 ${z.id}` }));
      },

      async getFilters(params, ctx) {
        const zones = await fetchZones(ctx);
        const zone = zones.find(z => String(z.id) === String(params.categoryId));
        const filters = zone?.filters;
        if (!filters) return {};
        const build = (label, values) => {
          const options = (Array.isArray(values) ? values : []).filter(v => typeof v === "string" && v).map(v => ({ id: v, label: v }));
          return options.length ? { id: label, label, options } : null;
        };
        return {
          filters: [
            build("类型", filters.categories),
            build("地区", filters.areas),
            build("语言", filters.languages),
            build("年份", filters.years),
            build("状态", filters.states),
          ].filter(Boolean),
        };
      },

      async list(params, ctx) {
        const page = parsePage(params.cursor);
        const picked = key => (Array.isArray(params.filters?.[key]) && params.filters[key][0]) || undefined;
        const year = picked("年份");
        const data = await apiGet("/videos", {
          query: {
            zone_id: params.categoryId,
            page,
            page_size: PAGE_SIZE,
            ...(picked("类型") ? { tag: picked("类型") } : {}),
            ...(picked("地区") ? { area: picked("地区") } : {}),
            ...(picked("语言") ? { language: picked("语言") } : {}),
            ...(year && Number.isFinite(Number(year)) ? { year: Number(year) } : {}),
          },
          ctx,
        });
        const items = cardsOf(data);
        if (!items.length) {
          const marker = "分区无可展示内容";
          hg.log.info(`catalog ${params.categoryId} p${page}: ${marker}`);
        }
        const pager = data?.pager;
        const total = Number(pager?.total);
        const hasNext = Number.isFinite(total) && page * PAGE_SIZE < total;
        return { items, next: hasNext && items.length ? String(page + 1) : null };
      },
    },

    search: {
      async search(params, ctx) {
        const query = params.query.trim();
        if (!query) return { items: [], next: null };
        // 站点无独立搜索端点，/videos 的 q 检索必须带 zone_id，因此逐分区查询后合并
        const zones = await fetchZones(ctx);
        const merged = [];
        const seen = new Set();
        for (const zone of zones.slice(0, 3)) {
          const data = await apiGet("/videos", {
            query: { zone_id: zone.id, q: query, page: 1, page_size: 20 },
            ctx,
          });
          for (const item of cardsOf(data)) {
            if (seen.has(item.id)) continue;
            seen.add(item.id);
            merged.push(item);
          }
        }
        return { items: merged, next: null };
      },
    },

    media: {
      async getDetail({ id }, ctx) {
        const data = await apiGet(`/videos/${id}`, { ctx });
        const item = detailOf(data, id);
        const sources = Array.isArray(data.play_from) ? data.play_from : [];
        const playlists = [];
        for (const source of sources) {
          if (!source?.code) continue;
          const { episodes, next } = await fetchEpisodes(id, source.code, 1, ctx);
          if (!episodes.length) continue;
          playlists.push({
            id: String(source.code),
            label: (typeof source.title === "string" && source.title.trim()) || undefined,
            episodes,
            ...(next ? { next } : {}),
          });
        }
        if (!playlists.length) fail("CONTENT_LOCKED", "该番剧暂无可播放线路");
        return { ...item, playlists };
      },

      async listEpisodes(params, ctx) {
        const page = parsePage(params.cursor);
        const { episodes, next } = await fetchEpisodes(params.mediaId, params.playlistId, page, ctx);
        return { items: episodes, next: next && episodes.length ? next : null };
      },

      async resolvePlayback(params, ctx) {
        const data = await apiGet(`/v2/sections/${params.episodeId}/play-url`, { auth: true, ctx });
        if (!data || typeof data.url !== "string" || !/^https:\/\//.test(data.url)) {
          fail("UPSTREAM_CHANGED", "接口未返回可播放地址");
        }
        const expiresAt = parseExpiry(data.url);
        return {
          streams: [{ url: data.url, format: playFormat(data.url) }],
          ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
        };
      },

      matchUrl({ url }) {
        let parsed;
        try { parsed = new URL(url); } catch { return null; }
        const host = parsed.hostname.toLowerCase();
        if (host !== "www.cycani.org" && !host.endsWith(".cycani.org")) return null;
        const anime = parsed.pathname.match(/^\/anime\/(\d+)$/);
        if (anime) return { mediaId: anime[1] };
        return null;
      },
    },
  };
};

function parsePage(cursor) {
  const page = Number(cursor);
  return Number.isInteger(page) && page > 0 ? page : 1;
}
