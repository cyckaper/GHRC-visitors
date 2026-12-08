/** visits 資料的共用小工具（Netlify function、CLI、測試共用，純 JS 無相依）。 */
// 海報上印哪幾位、哪一張照片是誰的：海報頁（瀏覽器）也要用，所以放在 public/lib/poster.mjs，這裡借來用（海報指紋）
import { photoFor, posterPeople } from "../public/lib/poster.mjs";

export const ROOMS = ["301", "302", "303", "304", "305"];
/** 動線的固定第一步：總體介紹（總體簡報）。room 欄位用 "briefing" 標記，不是實驗室。 */
export const BRIEFING = "briefing";
export const ROUTE = [BRIEFING, ...ROOMS];
export const DEFAULT_BRIEFING_MINUTES = 20;
/**
 * 總體介紹的地點（造園館三樓 301；可在後台改）。2026-11-13 起從 302 改到 301（明確指示：「在整個訪客的流程開始簡報改在301，
 * 簡報完之後直接接著301的介紹，302交給林寶秀老師介紹他們的研究」）：總體介紹完就在同一間接著 301 的介紹，不必換教室；
 * 動線本來就是 301 → 302 → …，所以 302 是林寶秀老師自己介紹研究的那一站，不再是總體介紹的地方。
 * `public/lib/poster.mjs`、`public/admin.html` 各有一份同樣的值（瀏覽器讀不到這個檔），`npm test` 對過三邊一樣。
 */
export const DEFAULT_BRIEFING_LOCATION = "301";
/** 改之前的預設（2026-11-13 以前建的每一場都存著它）：還沒開始的那幾場一次換成新的，見 `briefingMoveTargets`。 */
export const OLD_BRIEFING_LOCATION = "302";
export const DEFAULT_ROOM_MINUTES = 20;
export const DEFAULT_PHOTO_MINUTES = 5;
export const MIN_DISCUSSION_MINUTES = 10;
export const DEFAULT_DURATION_MINUTES = 150; // 20 ＋ 5×20 ＋ 綜合討論 25 ＋ 合照 5
/** 來訪方自己的報告（今日流程裡 kind="guest" 那一段）：信裡沒說多久就先排這麼久，並列進「需要確認」。 */
export const DEFAULT_GUEST_MINUTES = 15;
export const GUEST_TITLES = { title_en: "Guest presentation", title_2nd: "來賓報告" };
/** 特殊狀況（主辦端寫給 AI 看的說明）最多幾個字。 */
export const SPECIAL_NOTES_MAX = 2000;

/**
 * 今日流程的時間分配規則：總體介紹 20 分、每間研究室 20 分、合照 5 分，
 * 前面扣掉之後剩下的時間全部給綜合討論。總時間不夠時才依序縮短：先研究室（每間至少 5 分）、再總體介紹（至少 10 分），
 * 綜合討論至少留 10 分。
 * @returns {{briefing:number, perRoom:number, rooms:number[], discussion:number, photo:number}}
 */
export function allocateProgramme(totalMinutes, roomCount, { briefing = DEFAULT_BRIEFING_MINUTES, perRoom = DEFAULT_ROOM_MINUTES, photo = DEFAULT_PHOTO_MINUTES } = {}) {
  const total = Math.max(0, Number(totalMinutes) || 0);
  const n = Math.max(0, roomCount | 0);
  let photoMin = total >= 60 ? photo : 0;
  let brief = briefing;
  let room = perRoom;
  let discussion = total - brief - n * room - photoMin;
  if (discussion < MIN_DISCUSSION_MINUTES) {
    discussion = MIN_DISCUSSION_MINUTES;
    const forRooms = total - discussion - brief - photoMin;
    room = n ? Math.max(5, Math.floor(forRooms / n)) : 0;
    if (brief + n * room + photoMin + discussion > total) brief = Math.max(10, total - discussion - n * room - photoMin);
    discussion = Math.max(0, total - brief - n * room - photoMin);
  }
  return { briefing: brief, perRoom: room, rooms: Array.from({ length: n }, () => room), discussion, photo: photoMin };
}
export const LANGUAGES = ["en", "zh", "ko", "ja"];
export const ORG_TYPES = ["government", "university", "enterprise", "school", "ngo", "other"];

/**
 * 這個單位叫什麼（清單、標題、資料夾名稱、地圖、信件裡用的那一個）：英文名稱，沒有就用當地語名稱。
 * **只有當地語名稱的單位也是一場**——國內的高中、公所、參訪團常常沒有英文正式名稱，讀信時 AI 也不替它編一個，
 * 就把「高中教師參訪團」放在當地語那一格。以前只認英文名稱：自動存檔一直不存，停在「新的一場」的草稿，
 * 按「AI 擬通告」只得到「請先選一場參訪」（實際回報：「都已經 AI 提取了還沒建新案」）。
 */
export function orgLabel(org) {
  return String(org?.name || "").trim() || String(org?.name_local || "").trim();
}
/** 「英文名稱（當地語名稱）」；只有一種就只寫那一種（不會只剩一對空括號）。 */
export function orgFullName(org) {
  const name = String(org?.name || "").trim(), local = String(org?.name_local || "").trim();
  if (!name) return local;
  return local && local !== name ? `${name}（${local}）` : name;
}

/**
 * visit_id：YYYY-MM-DD-代碼，例如 2026-10-07-uwa。代碼照英文名稱的第一個字；
 * 名稱裡沒有英文字母（只有中文名稱的單位）就是 visit，同一天撞到別的單位由 `/api/visits` 接 -2、-3。
 */
export function makeVisitId(date, orgName, code) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(date || "") ? date : new Date().toISOString().slice(0, 10);
  let slug = (code || "").trim().toLowerCase();
  if (!slug) {
    const ascii = String(orgName || "")
      .normalize("NFKD")
      .replace(/[^\x00-\x7F]/g, " ")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w && !["the", "of", "and", "university", "college", "department", "national"].includes(w));
    slug = ascii[0] || "visit";
  }
  slug = slug.replace(/[^a-z0-9-]/g, "").slice(0, 24) || "visit";
  return `${d}-${slug}`;
}

/**
 * 讀信抽出來的日期。AI 給的 date，沒有就用第一個候選日期；**都沒有就留空，絕不補「今天」**——
 * 實際踩過：信裡寫「請問您下週 10/5（一）有空嗎？……10/5 週一早上 9:00 到中心」，AI 當成還沒確認、
 * 只放進候選日期，程式把空的日期補成當天（10/3），真正的 10/5 埋在底下的「候選日期」那一行。
 * 回傳的 notes 放進「需要確認的事項」：用了候選的就說一聲，沒有日期就說填上才會存。
 */
export function extractedDate(date, candidates = []) {
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
  const all = (Array.isArray(candidates) ? candidates : []).map((d) => String(d || "").trim()).filter(Boolean);
  const dated = all.filter(isDate);
  const vague = all.filter((d) => !isDate(d)).map((d) => `候選日期：${d}`); // 「十月初」這種，照列給人看
  const given = String(date || "").trim();
  if (isDate(given)) return { date: given, notes: [...dated.filter((d) => d !== given).map((d) => `另一個候選日期：${d}`), ...vague] };
  if (dated.length) return { date: dated[0], notes: [`日期先填了信裡提的 ${dated[0]}，還要跟對方確認`, ...dated.slice(1).map((d) => `另一個候選日期：${d}`), ...vague] };
  return { date: "", notes: ["信裡沒有寫哪一天：填上日期才會存", ...vague] };
}

export function isValidVisitId(id) {
  return /^\d{4}-\d{2}-\d{2}-[a-z0-9-]{1,32}$/.test(String(id || ""));
}

/** 專屬頁面的「當天資料」空值。 */
export function emptyMaterials() {
  return { deck_pdf: "", photos: [], links: [] };
}

/** 媒體庫裡「當天資料」的 key（materials/<visit_id>/<file>）。 */
export const isMaterialKey = (x) => /^materials\/[\w-]+\/[\w.-]+$/.test(String(x || ""));

/**
 * 整理 visit.materials：deck_pdf 與 photos 是媒體庫 key（materials/<visit_id>/<file>）或 https 連結。
 * links 是**答應提供給對方的資料**（明確指示：「要加入答應提供給對方的資料，如檔案網頁等等」「能夠接受不同格式的檔案圖片或是檔案連結」）：
 * {title, url}，url 是網址，或是上傳的檔案（媒體庫 key，`name` 是原本的檔名，下載時就叫這個名字）。
 * 不合格的一律丟掉，不補、不猜。
 */
export function sanitizeMaterials(m) {
  const src = m && typeof m === "object" ? m : {};
  const isKey = isMaterialKey;
  const isUrl = (x) => /^https?:\/\/\S+$/i.test(x);
  const str = (x, n) => String(x == null ? "" : x).trim().slice(0, n);
  const deck = str(src.deck_pdf, 500);
  return {
    deck_pdf: isKey(deck) || isUrl(deck) ? deck : "",
    photos: (Array.isArray(src.photos) ? src.photos : []).map((x) => str(x, 500)).filter((x) => isKey(x) || isUrl(x)).slice(0, 30),
    links: (Array.isArray(src.links) ? src.links : [])
      .map((l) => ({ title: str(l && l.title, 160), url: str(l && l.url, 500), name: str(l && l.name, 160) }))
      // 網址打在「名稱」那一格、網址那一格空著（實際發生過：iPad 上點「＋ 連結」，游標在名稱那一格）：那就是網址
      .map((l) => (!l.url && isUrl(l.title) ? { ...l, title: "", url: l.title.slice(0, 500) } : l))
      .filter((l) => isUrl(l.url) || isKey(l.url))
      .map((l) =>
        isKey(l.url)
          ? { title: l.title || l.name.replace(/\.[^.]+$/, "") || l.url.split("/").pop(), url: l.url, ...(l.name ? { name: l.name } : {}) }
          : { title: l.title || l.url.replace(/^https?:\/\//, "").slice(0, 80), url: l.url },
      )
      .slice(0, 30),
  };
}

/**
 * **研究室照片**（2026-11-02 明確要求：「要加一個不同人各個研究室拍的照片可以上傳的方法，作為資料庫可以後續使用」）。
 * 研究室的人從 `/photos` 上傳（跟支援人力表同一把鑰匙，從 LINE 點開就能傳，不必登入）：哪一場、哪一間、誰拍的。
 * 清單存在 `visit.lab_photos`，**只有 `/api/labphotos` 在寫**（`visits.mts` 的 KEPT：一般存檔帶了也不算）；
 * 照片本身在媒體庫 `labphotos/<visit_id>/<房號>-<id>.jpg`（縮圖 `…-t.jpg`），**不公開**——只有主辦端看得到，
 * 主辦端挑的那幾張才另外複製一份到當天資料（materials.photos），放上來賓專頁、附進感謝信。
 * 一筆：{id, room, by（誰拍的）, name（原本的檔名）, key, thumb, type, bytes, w, h, at（上傳時間）, taken（拍攝時間，EXIF）, device, published?}
 * `device` 是那一台手機自己產的亂數：只用來讓他刪自己傳錯的那幾張、看自己傳過的縮圖，不給別人看。
 */
export const LAB_PHOTO_ROOMS = ["301", "302", "303", "304", "305", "center"];
export const LAB_PHOTO_MAX = 600; // 一場最多幾張（一張一兩百 KB 的紀錄，再多這一場的資料就太大了）
export const isLabPhotoKey = (x) => /^labphotos\/[\w-]+\/[\w.-]+$/.test(String(x || ""));

/** 房號的名稱（畫面、Drive 的資料夾名）：301–305 照房號；center＝不屬於哪一間的（總體介紹、大合照）。 */
export function labPhotoRoomLabel(room, lang = "zh") {
  if (room === "center") return lang === "en" ? "Centre (overview, group photos)" : "中心（總體介紹、合照）";
  return String(room || "");
}

/** 整理一場的研究室照片清單：key 不對、房號不對的丟掉，欄位照規格。 */
export function sanitizeLabPhotos(list) {
  const str = (x, n) => String(x == null ? "" : x).trim().slice(0, n);
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && isLabPhotoKey(p.key) && LAB_PHOTO_ROOMS.includes(String(p.room)) && /^[a-z0-9]{6,40}$/.test(String(p.id || "")))
    .map((p) => ({
      id: String(p.id),
      room: String(p.room),
      by: str(p.by, 40),
      name: str(p.name, 120),
      key: String(p.key),
      thumb: isLabPhotoKey(p.thumb) ? String(p.thumb) : "",
      type: str(p.type, 40),
      bytes: Math.max(0, Number(p.bytes) || 0),
      w: Math.max(0, Math.round(Number(p.w) || 0)),
      h: Math.max(0, Math.round(Number(p.h) || 0)),
      at: str(p.at, 40),
      taken: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(String(p.taken || "")) ? String(p.taken) : "",
      device: str(p.device, 64),
      ...(isMaterialKey(p.published) ? { published: String(p.published) } : {}),
    }))
    .slice(0, LAB_PHOTO_MAX);
}

/** 一場收到幾張：每一間幾張、誰傳了幾張（上傳頁與後台那一行講的是同一份數字）。 */
export function labPhotoStats(list) {
  const rooms = {};
  const by = new Map();
  for (const p of Array.isArray(list) ? list : []) {
    rooms[p.room] = (rooms[p.room] || 0) + 1;
    const who = String(p.by || "").trim();
    by.set(who, (by.get(who) || 0) + 1);
  }
  return { total: Array.isArray(list) ? list.length : 0, rooms, by: [...by].map(([name, n]) => ({ name, n })).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name)) };
}

/** 還沒備份到 Drive 的那幾張（照片傳上來就不會再變，備份過的不再傳一次；記在 visit.drive.lab_done）。 */
export function labPhotosPending(visit) {
  const done = new Set(Array.isArray(visit?.drive?.lab_done) ? visit.drive.lab_done.map(String) : []);
  return sanitizeLabPhotos(visit?.lab_photos).filter((p) => !done.has(p.id));
}

/** Drive 上的檔名：「誰拍的_原本的檔名」（同名的由備份那一段加序號）。路徑字元換掉。 */
export function labPhotoFileName(p) {
  const clean = (x) => String(x || "").replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim();
  const ext = (/\.([a-z0-9]{2,5})$/i.exec(String(p?.key || ""))?.[1] || "jpg").toLowerCase();
  const stem = clean(String(p?.name || "").replace(/\.[a-z0-9]{1,5}$/i, "")) || String(p?.id || "photo");
  const who = clean(p?.by);
  return `${who ? `${who}_` : ""}${stem}.${ext}`.slice(-150);
}

/**
 * 上傳頁的「哪一場」：已經到了的場次（日期是今天或以前的），新的在前。預設停在**今天這一場**——
 * 今天有好幾場就挑正在進行的那一場，再不然挑開始時間最近的；今天沒有就是最近過去的那一場。
 * 還沒到的不列：照片是當天拍的，列出來只會選錯。
 */
export function photoVisitChoices(visits, now = new Date()) {
  const today = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  const rows = (Array.isArray(visits) ? visits : [])
    .filter((v) => v && v.visit_id && /^\d{4}-\d{2}-\d{2}$/.test(String(v.date || "")) && v.date <= today)
    .sort((a, b) => `${b.date}${b.start_time || ""}`.localeCompare(`${a.date}${a.start_time || ""}`));
  const todays = rows.filter((v) => v.date === today);
  const t = now.getTime();
  const running = todays.find((v) => visitStartAt(v).getTime() <= t && t <= visitEndAt(v).getTime());
  const nearest = [...todays].sort((a, b) => Math.abs(visitStartAt(a).getTime() - t) - Math.abs(visitStartAt(b).getTime() - t))[0];
  const pick = running || nearest || rows[0] || null;
  return {
    today,
    default: pick ? pick.visit_id : "",
    visits: rows.map((v) => ({ visit_id: v.visit_id, date: v.date, start_time: v.start_time || "", org: orgLabel(v.org), org_local: v.org?.name_local || "", today: v.date === today, photos: Array.isArray(v.lab_photos) ? v.lab_photos.length : 0 })),
  };
}

/**
 * 感謝信裡逐項列出的「答應提供給對方的資料」：名稱＋點得開的網址（上傳的檔案換成站台上的網址）。
 * 信寄出去之後對方是在自己的信箱裡點，所以一律是完整的網址。
 */
export function promisedItems(visit, site = "") {
  const base = String(site || "").replace(/\/$/, "");
  return sanitizeMaterials(visit && visit.materials).links.map((l) => ({
    title: l.title,
    url: isMaterialKey(l.url) ? `${base}/api/media?key=${l.url}` : l.url,
    file: isMaterialKey(l.url),
  }));
}

const IMAGE_FILE = /\.(jpe?g|png|webp|gif|hei[cf])$/i;
/**
 * 照片檔名的主幹（`materials/<id>/<時間>-IMG_8466.jpeg` → `img_8466`）：看「答應提供的資料」裡的一張照片是不是合照裡的同一張。
 * 沒有檔名可比的（中文檔名轉成的 photo、貼上的 image、只有一兩位數字的）回空字串——不然每一張叫 photo 的都會被當成同一張。
 */
export function photoStem(key) {
  if (!isMaterialKey(key)) return "";
  const stem = String(key).split("/").pop().replace(/^\d{10,}-/, "").replace(/\.[^.]+$/, "").toLowerCase();
  return /^(photo|file|image|img|picture|pic|slides)?[-_]?\d{0,3}$/.test(stem) ? "" : stem;
}
/** 「答應提供的資料」裡這一項是不是合照裡已經有的那一張（同一個檔名主幹的圖片）。後台標出來、感謝信不另外列。 */
export function isPhotoDuplicate(link, photos = []) {
  const url = String(link?.url || "");
  if (!isMaterialKey(url) || !IMAGE_FILE.test(url)) return false;
  const stem = photoStem(url);
  return !!stem && (photos || []).some((p) => photoStem(p) === stem);
}
/** 兩個網址是不是同一個：主機不分大小寫與 www、路徑結尾的斜線不算、`ui=` 只是介面語言。 */
export function sameUrl(u) {
  const s = String(u || "").trim();
  try {
    const x = new URL(s);
    x.searchParams.delete("ui");
    const q = x.searchParams.toString();
    return `${x.hostname.replace(/^www\./i, "").toLowerCase()}${x.pathname.replace(/\/+$/, "")}${q ? `?${q}` : ""}${x.hash}`;
  } catch {
    return s;
  }
}

/**
 * 感謝信**自動帶入**的連結（明確指示：「在後續的回信，要自動帶入，1.當天的簡報，2.拍的照片，3. 參訪提到的事，到感謝信中」）。
 * 前兩樣在這裡，跟答應提供的資料排在一起、一項一行；第三樣是 AI 照主持人的重點寫的一段話（`talkedAbout`、ai.mts）。
 * - **當天的簡報**：動作四放上的簡報 PDF（或貼的連結）；沒有就是網頁版簡報 `/deck`（每一場同一份；`webDeck`＝建好了才有）。
 * - **現場合照**：來賓專頁上的相簿（`<專頁>#photos`），**一個連結就好**——十張照片排十行網址不精簡。
 *   用 Gmail 寄的，照片也直接附在信裡（明確指示：「讓照片直接附在信裡」；`attached`＝附得上去的張數，名稱照實寫）。
 * - 接著是**答應提供給對方的資料**。跟上面重複的不再列：同一個網址（又把 /deck 加進來），或合照裡已經有的那一張
 *   （以前信裡不帶合照，只好一張一張加進答應提供的資料；`isPhotoDuplicate`）。
 * @param {object} visit
 * @param {string} site  站台網址
 * @param {{lang?: string, webDeck?: boolean, attached?: number}} [opts]  lang：信的語言（zh 用中文名稱，其他用英文）；
 *   webDeck：網頁版簡報建好了沒；attached：寄出時直接附在信裡的合照張數
 * @returns {Array<{kind: "deck"|"photos"|"file"|"link", title: string, url: string, file: boolean, count?: number, attached?: number}>}
 */
export function thanksItems(visit, site = "", opts = {}) {
  const v = visit || {};
  const base = String(site || "").replace(/\/$/, "");
  const zh = opts.lang === "zh";
  const m = sanitizeMaterials(v.materials);
  const at = (x) => (isMaterialKey(x) ? `${base}/api/media?key=${x}` : x);
  const items = [];
  const deck = m.deck_pdf ? at(m.deck_pdf) : opts.webDeck && !(v.deck && v.deck.skip) ? `${base}/deck` : "";
  if (deck) items.push({ kind: "deck", title: zh ? "當天的簡報" : "Slides from the day", url: deck, file: isMaterialKey(m.deck_pdf) });
  if (m.photos.length) {
    const page = String(v.page_url || `${base}/${v.visit_id || ""}`).replace(/#.*$/, "");
    const n = m.photos.length;
    const a = Math.max(0, Math.min(n, Number(opts.attached) || 0));
    const note = !a ? "" : a === n ? (zh ? "，也附在這封信裡" : ", also attached to this email") : zh ? `，其中 ${a} 張附在這封信裡` : `, ${a} of them attached to this email`;
    items.push({ kind: "photos", title: zh ? `現場合照（${n} 張${note}）` : `Photos from the visit (${n}${note})`, url: `${page}#photos`, file: false, count: n, ...(a ? { attached: a } : {}) });
  }
  const seen = new Set(items.map((i) => sameUrl(i.url)));
  for (const l of m.links) {
    const url = at(l.url);
    if (seen.has(sameUrl(url)) || isPhotoDuplicate(l, m.photos)) continue;
    seen.add(sameUrl(url));
    items.push({ kind: isMaterialKey(l.url) ? "file" : "link", title: l.title, url, file: isMaterialKey(l.url) });
  }
  return items;
}

/**
 * 感謝信裡「參訪時談到的事」的材料：主持人訪後一項一項記下的重點（後續的動作三）。
 * 只給交流重點、來賓提問、合作意願、後續事項——「誰來」「最想看哪一間」不給（那是主持人的觀察，不是當天談到的事）。
 * 一項都沒有就回 null（信裡整段省略）。
 */
export function talkedAbout(visit) {
  const d = sanitizeDictation(visit && visit.dictation && visit.dictation.extracted);
  const out = { notes: d.notes, questions: d.questions, cooperation: d.cooperation, follow_ups: d.follow_ups };
  return Object.values(out).some((x) => x.length) ? out : null;
}

/**
 * 把名片上讀到的人併進參訪名單：email 相同（不分大小寫）或「姓名＋單位」相同就當同一個人，
 * 只有電話的（簡訊、LINE 來的聯絡人）就比電話的數字；
 * 只補空欄位，**不覆寫已經確認過的資料**；主賓身分不會被名片改掉。
 * @returns {{guests: Array, added: number, merged: number}}
 */
export function mergeGuests(existing = [], incoming = []) {
  const str = (x, n = 200) => String(x == null ? "" : x).trim().slice(0, n);
  const digits = (x) => str(x, 60).replace(/^\+886/, "0").replace(/\D/g, "");
  const keyOf = (g) => str(g.email).toLowerCase() || (str(g.name) ? `${str(g.name).toLowerCase()}|${str(g.affiliation).toLowerCase()}` : `tel:${digits(g.phone)}`);
  const guests = (Array.isArray(existing) ? existing : []).map((g) => ({ ...g }));
  const seen = new Map(guests.map((g) => [keyOf(g), g]));
  // 同一支電話也是同一個人：簡訊裡只有電話的那一位，之後拍到他的名片，就補上姓名，不要多出一個人。
  // 但名片上的電話常常是單位的總機——**姓名或 email 對不上就是另一個人**（兩邊都有、而且不一樣才算對不上）。
  const tel = (g) => (digits(g.phone).length >= 8 ? digits(g.phone) : "");
  const nameKey = (x) => str(x).toLowerCase().replace(/\s+/g, "");
  const agrees = (a, b) => (!a.email || !b.email || str(a.email).toLowerCase() === str(b.email).toLowerCase()) && (!nameKey(a.name) || !nameKey(b.name) || nameKey(a.name) === nameKey(b.name));
  const byPhone = new Map();
  const addPhone = (g) => tel(g) && byPhone.set(tel(g), [...(byPhone.get(tel(g)) || []), g]);
  guests.forEach(addPhone);
  let added = 0;
  let merged = 0;
  for (const raw of Array.isArray(incoming) ? incoming : []) {
    const g = {
      name: str(raw && raw.name, 120),
      title: str(raw && raw.title, 160),
      email: str(raw && raw.email, 200).toLowerCase(),
      affiliation: str(raw && raw.affiliation, 200),
      phone: str(raw && raw.phone, 60),
      role: "member",
      contact: false,
    };
    if (!g.name && !g.email && !tel(g)) continue;
    const hit = seen.get(keyOf(g)) || (tel(g) ? (byPhone.get(tel(g)) || []).find((h) => agrees(h, g)) : undefined);
    if (hit) {
      let touched = false;
      for (const f of ["name", "title", "email", "affiliation", "phone"]) {
        if (!hit[f] && g[f]) {
          hit[f] = g[f];
          touched = true;
        }
      }
      if (touched) merged += 1;
    } else {
      guests.push(g);
      seen.set(keyOf(g), g);
      addPhone(g);
      added += 1;
    }
  }
  return { guests, added, merged };
}

/**
 * 感謝信的稱呼：名單上每一位來賓的**姓名與頭銜**（明確指示：「感謝參訪的回覆信件裡面，應該要把參訪者名字頭銜加進去」）。
 * 主賓排第一，其餘照名單的順序；沒有名字的（只留了 email）不列。最多六位，再多就寫「and colleagues」／「及各位貴賓」——
 * 信是寄給名單上每一個人的，稱呼點得出名字就好，二十個人的名字排成一長串反而不精簡。
 * @returns {{ people: Array<{name:string, title:string}>, more: number }}
 */
export const SALUTATION_MAX = 6;
export function salutationPeople(visit) {
  const guests = (visit?.guests || []).filter((g) => String(g?.name || "").trim());
  const ordered = [...guests.filter((g) => g.role === "lead"), ...guests.filter((g) => g.role !== "lead")];
  const people = ordered.slice(0, SALUTATION_MAX).map((g) => ({ name: String(g.name).trim(), title: String(g.title || "").trim() }));
  return { people, more: ordered.length - people.length };
}

/**
 * 照名單排好的稱呼（AI_MOCK 用這一行；AI 漏掉名字時也換成這一行）。頭銜照名單上的職稱寫，不猜敬稱：
 * 英文「Simon Kilbane (Head of School)」、中文「王大明 院長」（職稱長就放括號裡）。名單上沒有人就是通用的稱呼。
 */
export function salutationLine(visit, lang = "en") {
  const { people, more } = salutationPeople(visit);
  if (lang === "zh") {
    if (!people.length) return "各位貴賓您好：";
    const one = (p) => (!p.title ? p.name : p.title.length <= 6 ? `${p.name} ${p.title}` : `${p.name}（${p.title}）`);
    return `${people.map(one).join("、")}${more ? "及各位貴賓" : ""}　您好：`;
  }
  if (!people.length) return "Dear colleagues,";
  const list = people.map((p) => (p.title ? `${p.name} (${p.title})` : p.name));
  const joined = more ? `${list.join(", ")} and colleagues` : list.length > 1 ? `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}` : list[0];
  return `Dear ${joined},`;
}

/** AI 寫的信裡少了哪一位來賓的名字，就把稱呼換成照名單排好的那一行（第一行是稱呼就換掉，不是就加在最前面）。 */
export function settleSalutation(body, visit, lang = "en") {
  const text = String(body || "");
  const { people } = salutationPeople(visit);
  if (!people.length || people.every((p) => text.includes(p.name))) return text;
  const lines = text.replace(/^\s+/, "").split("\n");
  const first = (lines[0] || "").trim();
  const line = salutationLine(visit, lang === "zh" ? "zh" : "en");
  if (/^dear\b/i.test(first) || /^各位/.test(first) || /(您好|你好)[：:，,]?$/.test(first)) lines[0] = line;
  else lines.unshift(line, "");
  return lines.join("\n");
}

/**
 * 訪客地圖上**這個單位在哪裡**（明確指示：「點要能縮小到學校或公司，不要佔了整個國家」）。
 * 位置由 AI 查（`/api/geo`，背景工作），存在 `visit.geo`；`key` 記著查的是哪一個單位——
 * 單位名稱或國家改了，key 就對不上，要重查（不然會把新的單位畫在舊單位的地方）。
 */
const geoNorm = (x) => String(x || "").trim().toLowerCase().replace(/\s+/g, " ");
export function geoKey(visit) {
  const o = visit?.org || {};
  return [geoNorm(o.name), geoNorm(o.name_local), geoNorm(o.country)].join("|");
}
/** 這一場的單位還沒查過位置，或查的是改名之前的那一個。沒有單位名稱的不查（只有當地語名稱的照查）。 */
export function needsGeo(visit) {
  return !!geoNorm(orgLabel(visit?.org)) && (!visit?.geo || visit.geo.key !== geoKey(visit));
}
const GEO_PRECISION = ["site", "city", "region", "country"];
/**
 * 只留認得的欄位。座標不合理（超出範圍、或 0,0 那個「查不到」的慣用值）就當作沒查到：
 * lat／lon 留空、精度退回 country——地圖上點錯地方比放在國家的位置更糟。
 */
export function sanitizeGeo(g) {
  if (!g || typeof g !== "object") return undefined;
  const lat = Number(g.lat);
  const lon = Number(g.lon);
  const ok = g.lat != null && g.lon != null && Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 && !(lat === 0 && lon === 0);
  return {
    key: String(g.key || "").slice(0, 400),
    lat: ok ? Math.round(lat * 1e4) / 1e4 : null,
    lon: ok ? Math.round(lon * 1e4) / 1e4 : null,
    place: String(g.place || "").slice(0, 80),
    precision: ok && GEO_PRECISION.includes(g.precision) ? g.precision : "country",
    at: String(g.at || "").slice(0, 40),
  };
}

/**
 * **哪幾場是同一個單位**（地圖上一個點、來訪紀錄上算一個單位）：中文（在地）名稱一樣，或英文名稱去掉空白與標點之後一樣
 * （國家也一樣）。讀信、匯入時英文名稱的拼法常常不一樣——只比英文名稱，同一家公司就被算成兩個單位、地圖上多一顆點
 * （實際發生過：惇陽工程一場寫「Dun Yang Engineering Consultants」、一場寫「Dunyang Engineering Consultants」）。
 * 中文名稱一樣就不看國家（國名的寫法也常常不一樣：Taiwan／臺灣）；只有英文名稱一樣的，國家要一樣才算。
 * 「臺／台」當同一個字、英文開頭的 The 不算。
 * 一路串下去：A、B 中文一樣，B、C 英文一樣，三場就是同一個單位。
 *
 * 回傳 visit_id → 單位代碼（同一個單位的每一場都一樣；沒有名稱的是空字串）。代碼是正規化過的名稱，**不是 visit_id**——
 * 公開頁也用它（visit_id 是來賓專頁的網址，不公開）；所以公開頁**只拿要公開的那幾場來算**，
 * 不然還沒來的那一場會從代碼裡透出它的名稱。
 */
export const instToken = (s) => String(s || "").normalize("NFKC").toLowerCase().trim().replace(/^the\s+/, "").replace(/臺/g, "台").replace(/[^\p{L}\p{N}]+/gu, "");
const CJK_NAME = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const instKeysOf = (v) => {
  const country = instToken(v.org?.country);
  // 中日韓文的名稱夠特定，不看國家；英文（拉丁字母）的要國家也一樣。看的是字，不是欄位：
  // 英文名稱那一格寫的是中文（讀信時常見）也照中文名稱比
  const keys = [v.org?.name_local, v.org?.name].map(instToken).filter(Boolean).map((t) => (CJK_NAME.test(t) ? `l|${t}` : `e|${country}|${t}`));
  return [...new Set(keys)];
};
export function institutionKeys(visits) {
  const list = (visits || []).filter((v) => v && v.visit_id);
  const parent = new Map(list.map((v) => [v.visit_id, v.visit_id]));
  const find = (x) => {
    while (parent.get(x) !== x) {
      parent.set(x, parent.get(parent.get(x)));
      x = parent.get(x);
    }
    return x;
  };
  const first = new Map(); // 名稱 → 第一個用這個名稱的那一場
  for (const v of list) {
    for (const k of instKeysOf(v)) {
      if (!first.has(k)) { first.set(k, v.visit_id); continue; }
      const a = find(first.get(k));
      const b = find(v.visit_id);
      if (a !== b) parent.set(b, a);
    }
  }
  // 代碼取這個單位所有名稱裡排最前面的那一個：跟資料的先後順序無關，每次算都一樣
  const label = new Map();
  for (const v of list) {
    const root = find(v.visit_id);
    for (const k of instKeysOf(v)) if (!label.has(root) || k < label.get(root)) label.set(root, k);
  }
  return new Map(list.map((v) => [v.visit_id, label.get(find(v.visit_id)) || ""]));
}

/**
 * 兩筆寫的是不是同一個單位（跟地圖上的「同一個單位」同一套：中文名稱一樣，或英文名稱去掉空白、標點後一樣、國家也一樣）。
 * 新的一場存檔時，網址撞到已經有的那一場就靠它分：同一個單位（上一次存檔其實建好了、只是回應沒回來）照舊是那一場；
 * 另一個單位就不能寫進去（見 `/api/visits`）。
 */
export function sameOrg(a, b) {
  const mine = new Set(instKeysOf({ org: a }));
  return instKeysOf({ org: b }).some((k) => mine.has(k));
}

/**
 * 公開頁上的說明（中心首頁的地圖與 `/visits` 來訪紀錄頁；明確要求：「參訪者多，把這些參訪另外作一頁連過去詳細說明」）。
 * **只放主辦端願意公開的字**：匯入的舊紀錄帶原表的「來訪人員」「交流重點／成果」（那是中心自己簡報上的內容，中英兩份）；
 * 系統裡排的一場預設是空的——公開頁只有日期、單位、國家、去了哪幾間，說明要主辦端在後台「資料」分頁寫。
 * `hidden`：這一場整個不公開（地圖上也不畫）。名單、email、來訪目的、背景研判、摘要、回覆一律不在這裡。
 */
export function sanitizePublic(p) {
  if (!p || typeof p !== "object") return undefined;
  const str = (x, n) => String(x ?? "").replace(/\r\n?/g, "\n").trim().slice(0, n);
  const out = { people_zh: str(p.people_zh, 600), people_en: str(p.people_en, 600), note_zh: str(p.note_zh, 3000), note_en: str(p.note_en, 3000), hidden: p.hidden === true };
  return Object.values(out).some(Boolean) ? out : undefined;
}

/**
 * 公開的來訪紀錄（`/api/visit-log`）：**已經來過的**（結束時間已過，跟首頁地圖同一條規矩）、沒有標「不公開」的，
 * 一場一筆、新的在前。匯入的舊紀錄裡原表同一列拆成好幾個單位的（研討會的幾位講者）合成同一場。
 * 每一筆只給公開頁用得到的：日期、各單位（名稱、在地名稱、國家、查到的位置、類型）、公開的說明、去了哪幾間。
 * `id` 是頁面上的錨點（日期＋當天第幾場），**不是** visit_id——visit_id 就是來賓專頁的網址，不公開。
 */
export function visitLogEntries(visits, now = new Date()) {
  const groups = new Map();
  for (const v of visits || []) {
    const name = orgLabel(v?.org); // 只有中文名稱的單位也列（英文那一格空著）
    const end = visitEndAt(v).getTime();
    if (!name || !Number.isFinite(end) || end > now.getTime()) continue;
    const key = v.imported?.group || v.visit_id;
    groups.set(key, [...(groups.get(key) || []), v]);
  }
  for (const [key, list] of groups) if (list.some((v) => v.public?.hidden)) groups.delete(key);
  // 同一個單位：只拿這一頁會列出來的那幾場來算（還沒來的、不公開的不能從單位代碼裡透出來）
  const inst = institutionKeys([...groups.values()].flat());
  const entries = [];
  for (const list of groups.values()) {
    list.sort((a, b) => String(a.visit_id).localeCompare(String(b.visit_id)));
    const pub = list.map((v) => sanitizePublic(v.public) || {});
    const join = (field, sep) => [...new Set(pub.map((p) => p[field] || "").filter(Boolean))].join(sep);
    const rooms = [...new Set(list.flatMap((v) => (v.itinerary || []).filter((s) => String(s.room) !== BRIEFING && Number(s.minutes) > 0).map((s) => String(s.room))))].sort();
    entries.push({
      date: list[0].date,
      orgs: list.map((v) => {
        const g = v.geo && !needsGeo(v) ? { lat: v.geo.lat ?? null, lon: v.geo.lon ?? null, place: String(v.geo.place || ""), precision: v.geo.precision || "country" } : null;
        // inst：同一個單位的每一場都一樣（institutionKeys），頁面上地圖的點與「只看這個單位」靠它，不靠英文名稱的拼法
        return { name: orgLabel(v.org), local: String(v.org.name_local || "").trim(), country: String(v.org.country || "").trim(), type: v.org.type || "other", geo: g, inst: inst.get(v.visit_id) || "" };
      }),
      people: { zh: join("people_zh", "、"), en: join("people_en", "; ") },
      note: { zh: join("note_zh", "\n"), en: join("note_en", "\n") },
      rooms,
    });
  }
  entries.sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.orgs[0].name.localeCompare(b.orgs[0].name));
  const perDay = new Map();
  for (const e of [...entries].reverse()) {
    const n = (perDay.get(e.date) || 0) + 1;
    perDay.set(e.date, n);
    e.id = `${e.date}-${n}`;
  }
  return entries;
}

/** 來賓端可見的子集：不含 email、信件、逐字稿、摘要。 */
export function publicVisit(v) {
  if (!v) return null;
  return {
    visit_id: v.visit_id,
    date: v.date,
    start_time: v.start_time,
    duration_minutes: v.duration_minutes,
    end_time: endTimeOf(v),
    org: v.org ? { name: v.org.name, name_local: v.org.name_local, country: v.org.country } : null,
    headcount: v.headcount,
    contact_teacher: v.contact_teacher,
    language: v.language || "en",
    // 座談的場次（不參觀研究室）：來賓專頁的老師卡片不標動線順序、總體介紹那一張說「接著與中心老師座談」
    format: isForum(v) ? "forum" : "tour",
    // 名單上每一位都已經有 email：來賓專頁就不再問 email（只給是或否，名單與 email 一律不出後台）
    emails_on_file: emailsOnFile(v),
    programme: v.programme || [],
    itinerary: v.itinerary || [],
    materials: sanitizeMaterials(v.materials),
    status: v.status,
  };
}

/** 空白 visit 物件（後台新建時的預設值）。 */
export function emptyVisit() {
  const today = new Date().toISOString().slice(0, 10);
  return {
    visit_id: "",
    date: today,
    start_time: "10:00",
    end_time: minutesToHHMM(10 * 60 + DEFAULT_DURATION_MINUTES),
    duration_minutes: DEFAULT_DURATION_MINUTES,
    org: { name: "", name_local: "", type: "university", country: "" },
    guests: [],
    headcount: 0,
    contact_teacher: "張俊彥",
    purpose: "",
    interests: [],
    language: "en",
    format: "tour",
    special_notes: "",
    programme: [],
    itinerary: [{ room: BRIEFING, minutes: DEFAULT_BRIEFING_MINUTES, location: DEFAULT_BRIEFING_LOCATION }, ...ROOMS.map((room) => ({ room, minutes: DEFAULT_ROOM_MINUTES }))],
    slides: [],
    text_edits: [],
    page_url: "",
    materials: emptyMaterials(),
    deck: {},
    signbook: {},
    dictation: {},
    letters: {},
    wrapup: { na: [] },
    summary: "",
    status: "draft",
    created_at: "",
    updated_at: "",
  };
}

/**
 * **座談的場次**（明確指示：「有一些單位參訪是跟老師們座談，不用介紹各研究室」）：`visit.format === "forum"`。
 * 不參觀研究室——今日流程是「總體介紹 → 座談」，動線上只有總體介紹；各研究室照樣收到通告，
 * 支援人力表上每一間只填「出席座談的老師」（`presenters`），不問分鐘（明確選的）。
 */
export const isForum = (visit) => visit?.format === "forum";
/** 座談那一段的標題（跟綜合討論一樣是流程上的一個區塊，kind="forum"）。 */
export const FORUM_TITLES = { title_en: "Roundtable with the faculty", title_2nd: "與中心老師座談" };

/** 一段的長度（分鐘）；算不出來回 0。 */
const blockLength = (b) => {
  const len = (hhmmToMinutes(b?.end) ?? NaN) - (hhmmToMinutes(b?.start) ?? NaN);
  return Number.isFinite(len) && len > 0 ? len : 0;
};
/** 算不出長度的那一段用多久：合照 5、來賓報告 15、其他 20。 */
const fallbackLength = (b) => (b?.kind === "photo" ? DEFAULT_PHOTO_MINUTES : b?.kind === "guest" ? DEFAULT_GUEST_MINUTES : DEFAULT_ROOM_MINUTES);

/**
 * **特殊狀況**（`visit.special_notes`；明確指示：「在行程要加入一個特殊狀況，說明像是有時候要併團，有時候有特別的要求，
 * 有時候是主辦方要強調特別貴賓的這種要求，來指導後面 AI 的回覆」）：主辦端在訪前第 5 步寫的幾行字，
 * 通告、回報、確認信、感謝信、參訪紀錄、一頁摘要的 AI 都照著寫。讀信時 AI 先把信裡提到的填進來（`special_notes`）。
 * 只給主辦端與 AI 看：不進來賓專頁（`publicVisit` 是白名單）。
 * 純文字、換行統一成 \n、太長截掉；**不去頭尾空白**——存回來的要跟送出去的一樣，正在打字的那一格才不會被換掉。
 */
export function sanitizeSpecialNotes(s) {
  return String(s == null ? "" : s).replace(/\r\n?/g, "\n").slice(0, SPECIAL_NOTES_MAX);
}

/**
 * **來訪方自己的報告**（明確指示：「AI 的回覆要注意到對方來信有提到他們要報告，但是這個報告的時間 AI 沒有排入時間表」）。
 * 讀信時 AI 讀到對方也要報告（`guest_talk`）就用這一支：今日流程多一段 kind="guest"（後台接在總體介紹後面），
 * 信裡說了多久就排多久，沒說就先排 15 分鐘、列進「需要確認」；特殊狀況也寫一行，後面每一則 AI 寫的東西都看得到。
 * @param {{requested?:boolean, minutes?:number, presenter?:string, topic?:string}} gt
 * @returns {null | {block:{minutes:number, title_en:string, title_2nd:string}, note:string, uncertainty:string}}
 */
export function guestTalkPlan(gt) {
  if (!gt || !gt.requested) return null;
  const said = Math.round(Number(gt.minutes) || 0);
  const minutes = said > 0 ? Math.min(120, said) : DEFAULT_GUEST_MINUTES;
  const presenter = String(gt.presenter || "").trim().slice(0, 80);
  const topic = String(gt.topic || "").trim().slice(0, 120);
  return {
    block: {
      minutes,
      title_en: presenter ? `Presentation by ${presenter}` : GUEST_TITLES.title_en,
      title_2nd: presenter ? `${GUEST_TITLES.title_2nd}：${presenter}` : GUEST_TITLES.title_2nd,
    },
    note: `來賓要報告：${[presenter, topic, said > 0 ? `約 ${said} 分鐘` : ""].filter(Boolean).join("，") || "來信提到對方也要報告"}`,
    uncertainty: said > 0 ? "" : `對方要報告，但信裡沒說多久：先排了 ${DEFAULT_GUEST_MINUTES} 分鐘，請確認`,
  };
}

/** 今日流程裡的來賓報告（kind="guest"）：通告、確認信、感謝信、參訪紀錄都要寫到。 */
export function guestTalks(visit) {
  return (Array.isArray(visit?.programme) ? visit.programme : [])
    .filter((b) => b && b.kind === "guest")
    .map((b) => ({ start: String(b.start || ""), end: String(b.end || ""), minutes: blockLength(b), title_en: String(b.title_en || "").trim(), title_2nd: String(b.title_2nd || "").trim() }));
}

/** 來賓報告那一段的中文名稱（通告與參訪紀錄用）：主辦端寫的中文標題優先，不然「來賓報告（英文標題）」。 */
export function guestTalkZh(b) {
  const zh = String(b?.title_2nd || "").trim();
  if (/[㐀-鿿]/.test(zh)) return zh;
  const en = String(b?.title_en || "").trim();
  return en && en !== GUEST_TITLES.title_en ? `${GUEST_TITLES.title_2nd}（${en}）` : GUEST_TITLES.title_2nd;
}

/** 照每一段原本的長度，從 start 往後重排時間。 */
function lineUp(blocks, start) {
  let cur = hhmmToMinutes(start) ?? hhmmToMinutes(blocks[0]?.start) ?? 10 * 60;
  return blocks.map(({ minutes, ...b }) => {
    const s = minutesToHHMM(cur);
    cur += minutes;
    return { ...b, start: s, end: minutesToHHMM(cur) };
  });
}

/**
 * 把一份流程換成座談的樣子：拿掉「研究室參訪」那一段，**那一段的時間給座談**（結束時間不變）。
 * 原本的綜合討論就是座談（座談完再一段綜合討論是重複的）；兩個都沒有就在總體介紹後面補一段。
 * 其他區塊（總體介紹、合照、主辦端自己加的）照舊。後台勾「這場是座談」與伺服器存檔時都用這一支。
 */
export function toForumProgramme(programme, start) {
  const blocks = (Array.isArray(programme) ? programme : []).filter(Boolean).map((b) => ({ ...b, minutes: blockLength(b) || fallbackLength(b) }));
  const freed = blocks.filter((b) => b.kind === "tour").reduce((n, b) => n + b.minutes, 0);
  const out = blocks.filter((b) => b.kind !== "tour");
  const forum = out.find((b) => b.kind === "forum") || out.find((b) => b.kind === "discussion");
  if (forum) {
    if (forum.kind === "discussion") Object.assign(forum, { kind: "forum", ...FORUM_TITLES });
    forum.minutes += freed;
    forum.rooms = [];
  } else {
    const at = out.findIndex((b) => b.kind === "briefing") + 1;
    out.splice(at, 0, { kind: "forum", ...FORUM_TITLES, minutes: freed || DEFAULT_DURATION_MINUTES - DEFAULT_BRIEFING_MINUTES, slides_range: "", rooms: [] });
  }
  return lineUp(out, start);
}

/**
 * 這一場的預設今日流程：總體簡報 → 研究室參訪 → 綜合討論（時間照 allocateProgramme 算）。
 * 新建一場時後台就照這個把表填滿——**一張空表看不出要填什麼**，有預設值才有東西可以改。
 * 合照要不要留給人自己加（不是每一場都拍）。座談的場次是總體介紹 → 座談（剩下的時間全給座談，至少 10 分）。
 * @param {{start_time?:string, duration_minutes?:number, itinerary?:Array, format?:string}} visit
 */
export function defaultProgramme(visit) {
  const v = visit || {};
  if (isForum(v)) {
    const total = Number(v.duration_minutes) || DEFAULT_DURATION_MINUTES;
    const briefing = Math.max(0, Math.min(DEFAULT_BRIEFING_MINUTES, total - MIN_DISCUSSION_MINUTES));
    const blocks = [
      ...(briefing ? [{ kind: "briefing", minutes: briefing, title_en: "Welcome and centre overview", title_2nd: "歡迎與中心總體介紹", slides_range: "", rooms: [] }] : []),
      { kind: "forum", minutes: total - briefing, ...FORUM_TITLES, slides_range: "", rooms: [] },
    ];
    return lineUp(blocks, v.start_time);
  }
  const rooms = (Array.isArray(v.itinerary) ? v.itinerary : []).filter((s) => String(s.room) !== BRIEFING && (Number(s.minutes) || 0) > 0).length || ROOMS.length;
  const alloc = allocateProgramme(Number(v.duration_minutes) || DEFAULT_DURATION_MINUTES, rooms);
  let cur = hhmmToMinutes(v.start_time) ?? 10 * 60;
  const blocks = [
    { kind: "briefing", minutes: alloc.briefing, title_en: "Welcome and centre overview", title_2nd: "歡迎與中心總體介紹" },
    { kind: "tour", minutes: rooms * alloc.perRoom, title_en: "Laboratory visits", title_2nd: "研究室參訪" },
    { kind: "discussion", minutes: alloc.discussion, title_en: "General discussion", title_2nd: "綜合討論" },
  ];
  return blocks.map((b) => {
    const start = minutesToHHMM(cur);
    cur += b.minutes;
    return { start, end: minutesToHHMM(cur), kind: b.kind, title_en: b.title_en, title_2nd: b.title_2nd, slides_range: "", rooms: [] };
  });
}

/**
 * 研究室動線一定先一場總體介紹：把 briefing 步驟放到第一位（沒有就補上），地點沒填就是 301（`DEFAULT_BRIEFING_LOCATION`）。
 * @param {Array<{room:string, minutes:number, location?:string}>} itinerary
 * @param {number} defaultMinutes 沒有 briefing 步驟時用的分鐘數（通常取今日流程 briefing 區塊的長度）
 */
export function ensureBriefingFirst(itinerary, defaultMinutes = DEFAULT_BRIEFING_MINUTES) {
  const steps = Array.isArray(itinerary) ? itinerary.map((s) => ({ ...s, room: String(s.room) })) : [];
  const existing = steps.find((s) => s.room === BRIEFING);
  const rest = steps.filter((s) => s.room !== BRIEFING);
  const briefing = existing
    ? { ...existing, minutes: Number(existing.minutes) || defaultMinutes, location: String(existing.location || "").trim() || DEFAULT_BRIEFING_LOCATION }
    : { room: BRIEFING, minutes: defaultMinutes, location: DEFAULT_BRIEFING_LOCATION };
  return [briefing, ...rest];
}

/**
 * 總體介紹從 302 改到 301 那一天（2026-11-13），**還沒開始**、總體介紹還寫著舊的預設 302 的那幾場：要換成 301 的 visit_id。
 * 以前建的每一場都把 302 存進去了（`emptyVisit` 寫的是明確的值，不是空白），只改預設的話，已經排好的下一場還是 302。
 * 已經開始或過去的不動——那幾場當天就是在 302。在那之前沒有人會特地選 302（它就是預設），所以寫著 302 的都是預設留下來的。
 * 只做一次（`netlify/lib/migrations.mts`）：之後有人特地改回 302，就照他的。
 * @returns {string[]}
 */
export function briefingMoveTargets(visits, now = Date.now()) {
  const at = now instanceof Date ? now.getTime() : Number(now);
  return (Array.isArray(visits) ? visits : [])
    .filter((v) => {
      const brief = (Array.isArray(v?.itinerary) ? v.itinerary : []).find((s) => String(s?.room) === BRIEFING);
      return !!brief && String(brief.location || "").trim() === OLD_BRIEFING_LOCATION && visitStartAt(v).getTime() > at;
    })
    .map((v) => v.visit_id);
}

/** 今日流程裡 briefing 區塊的長度（分鐘），沒有就回 null。 */
export function briefingBlockMinutes(programme) {
  const b = (programme || []).find((x) => x && x.kind === "briefing" && x.start && x.end);
  if (!b) return null;
  const [sh, sm] = b.start.split(":").map(Number);
  const [eh, em] = b.end.split(":").map(Number);
  const mins = eh * 60 + em - (sh * 60 + sm);
  return mins > 0 ? mins : null;
}

/**
 * 把「時間分配預設」套到 AI 排好的流程上：**AI 決定哪幾間、順序與重點，分鐘數一律照規則重算**
 * （總體介紹 20、每間研究室 20、合照 5，剩下給綜合討論；時間不夠才依序縮短，見 allocateProgramme）。
 * 不這樣做的話每一場的長度都由 AI 隨手決定，同樣 150 分鐘的兩場會排出不一樣的每間時間。
 * @returns {{programme: Array, itinerary: Array, alloc: {briefing:number, perRoom:number, rooms:number[], discussion:number, photo:number}, changed: boolean}}
 */
export function applyProgrammeTimes(visit) {
  const toMin = (t) => {
    const [h, m] = String(t || "").split(":").map(Number);
    return Number.isFinite(h) && Number.isFinite(m) ? h * 60 + m : null;
  };
  const fmt = (mins) => `${String(Math.floor(mins / 60) % 24).padStart(2, "0")}:${String(((mins % 60) + 60) % 60).padStart(2, "0")}`;
  const blockMinutes = (b) => {
    const s = toMin(b && b.start);
    const e = toMin(b && b.end);
    return s != null && e != null && e > s ? e - s : 0;
  };
  const steps = Array.isArray(visit.itinerary) ? visit.itinerary : [];
  const briefingStep = steps.find((s) => String(s.room) === BRIEFING) || {};
  const rooms = steps.filter((s) => String(s.room) !== BRIEFING && (Number(s.minutes) || 0) > 0);
  const alloc = allocateProgramme(visit.duration_minutes, rooms.length);
  const blocks = Array.isArray(visit.programme) ? visit.programme : [];
  // 主辦端自己加的區塊與來賓報告維持原本的長度，從綜合討論扣
  const otherTotal = blocks.filter((b) => b && (b.kind === "other" || b.kind === "guest")).reduce((n, b) => n + blockMinutes(b), 0);
  const discussion = Math.max(MIN_DISCUSSION_MINUTES, alloc.discussion - otherTotal);
  let cur = toMin(visit.start_time) ?? toMin("10:00");
  const programme = blocks.map((b) => {
    const kind = b && b.kind;
    const len =
      kind === "briefing" ? alloc.briefing
      : kind === "tour" ? rooms.length * alloc.perRoom
      : kind === "discussion" ? discussion
      : kind === "photo" ? alloc.photo || blockMinutes(b)
      : blockMinutes(b);
    const start = fmt(cur);
    cur += len;
    return { ...b, start, end: fmt(cur) };
  });
  const itinerary = [
    { ...briefingStep, room: BRIEFING, minutes: alloc.briefing },
    ...rooms.map((s) => ({ ...s, room: String(s.room), minutes: alloc.perRoom })),
  ];
  const changed = rooms.some((s) => (Number(s.minutes) || 0) !== alloc.perRoom) || (Number(briefingStep.minutes) || 0) !== alloc.briefing;
  return { programme, itinerary, alloc, changed };
}

/**
 * 這一場**動線上的研究室**：房號、老師、幾點到幾點、幾分鐘。
 * 行前通告要告訴各研究室的就是這個，一頁摘要與提示詞也用同一份。
 * 起訖時間由今日流程的「研究室參訪」那一段往後推算（動線的分鐘數是唯一的來源）。
 * @param {object} visit
 * @param {{labs?: Array}} labs public/data/labs.json
 * @returns {Array<{room:string, minutes:number, name_zh:string, name_en:string, lead:string, start:string, end:string}>}
 */
export function labStops(visit, labs) {
  const all = (labs && labs.labs) || [];
  if (isForum(visit)) return []; // 座談不參觀研究室
  const steps = (visit?.itinerary || []).filter((s) => String(s.room) !== BRIEFING && (Number(s.minutes) || 0) > 0);
  const tour = (visit?.programme || []).find((b) => b && b.kind === "tour");
  let cur = hhmmToMinutes(tour?.start);
  if (cur == null) {
    // 沒有流程表就從「開始時間 ＋ 總體介紹」接下去
    const brief = (visit?.itinerary || []).find((s) => String(s.room) === BRIEFING);
    cur = (hhmmToMinutes(visit?.start_time) ?? 10 * 60) + (Number(brief?.minutes) || DEFAULT_BRIEFING_MINUTES);
  }
  return steps.map((s) => {
    const room = String(s.room);
    const minutes = Number(s.minutes) || 0;
    const lab = all.find((l) => String(l.room) === room);
    const start = minutesToHHMM(cur);
    cur += minutes;
    return {
      room,
      minutes,
      name_zh: lab?.name_zh || "",
      name_en: lab?.name_en || "",
      lead: [lab?.lead?.name_zh, lab?.lead?.name_en].filter(Boolean).join(" "),
      start,
      end: minutesToHHMM(cur),
    };
  });
}

/**
 * **研究室在支援人力表上填的「共需幾分鐘」自動排進行程**（明確指示：各研究室填的時間要能自動回填到
 * 訪前的行程與來賓專頁的參訪流程）：那一間在動線上的分鐘數改成研究室填的；動線上還沒有那一間，
 * 就照房號插進去（301、302…的順序，不插在總體介紹前面）。回傳新的一份，不改原本的。
 */
export function withLabMinutes(itinerary, room, minutes) {
  const steps = (Array.isArray(itinerary) ? itinerary : []).map((s) => ({ ...s, room: String(s.room) }));
  const r = String(room);
  const i = steps.findIndex((s) => s.room === r);
  if (i >= 0) steps[i] = { ...steps[i], minutes };
  else {
    const at = steps.findIndex((s) => s.room !== BRIEFING && Number(s.room) > Number(r));
    steps.splice(at < 0 ? steps.length : at, 0, { room: r, minutes, focus: "", location: "" });
  }
  return steps;
}

/**
 * 今日流程**從開始時間往後重推一次**——跟後台行程表的 `retimeProgramme()` 同一套：
 * 「研究室參訪」那一段的長度＝動線上各間分鐘的合計、那一段的 `rooms`＝動線；其他區塊維持原本的長度。
 * 研究室填了分鐘、伺服器自己排進行程時用（後台開著的話，行程表自己會做同一件事）。
 * 這一場還沒有流程就先照預設排一份（`defaultProgramme`），不然來賓專頁上什麼都看不到。
 */
export function retimeProgramme(visit) {
  const route = (visit?.itinerary || []).filter((s) => String(s.room) !== BRIEFING && (Number(s.minutes) || 0) > 0);
  const tour = route.reduce((n, s) => n + (Number(s.minutes) || 0), 0);
  const blocks = Array.isArray(visit?.programme) && visit.programme.length ? visit.programme : defaultProgramme(visit);
  let cur = hhmmToMinutes(visit?.start_time) ?? hhmmToMinutes(blocks[0]?.start) ?? 10 * 60;
  return blocks.map((b) => {
    const had = (hhmmToMinutes(b?.end) ?? NaN) - (hhmmToMinutes(b?.start) ?? NaN);
    const len = b?.kind === "tour" ? tour : had > 0 ? had : fallbackLength(b);
    const start = minutesToHHMM(cur);
    cur += len;
    return { ...b, start, end: minutesToHHMM(cur), ...(b?.kind === "tour" ? { rooms: route.map((s) => String(s.room)) } : {}) };
  });
}

/**
 * 支援人力表上**這一場列哪幾間**。
 * - 主辦端（或 AI 排行程）已經把研究室排進動線：列動線上那幾間，再加上已經填過東西的（填過的不能看不見）。
 * - 還沒排：**五間都列**，還沒填的才看得出來（明確指示）。研究室自己填分鐘會自動排進動線，
 *   所以「排了沒」不能只看動線——**研究室自己填進來的那幾間（`visit.lab_added`）不算主辦端排的**，
 *   不然第一間一填，其他四間就看不到格子了。反過來，主辦端排了 301、303、兩間也都填了，
 *   仍然是「排好了」：其他三間是免填，不是未填。
 * @returns {{rooms: string[], planned: boolean}}
 */
export function rotaRooms(visit, labs) {
  const all = ((labs && labs.labs) || []).map((l) => String(l.room));
  // 座談：五間都問「哪位老師出席」（不問分鐘、沒有「免填」——座談是跟各研究室的老師談）
  if (isForum(visit)) return { rooms: all.length ? all : [...ROOMS], planned: true, forum: true };
  const answered = (room) => visit?.lab_minutes?.[room] != null || !!visit?.presenters?.[room];
  const route = labStops(visit, labs).map((s) => String(s.room));
  const added = new Set((visit?.lab_added || []).map(String));
  if (!route.some((room) => !added.has(room))) return { rooms: all.length ? all : [...ROOMS], planned: false };
  const extra = (all.length ? all : ROOMS).filter((room) => !route.includes(room) && answered(room));
  return { rooms: [...route, ...extra], planned: true };
}

/**
 * 訪後信寄送清單：名單上每一個人 ＋ 在專頁回覆時具名留了 email 的人（以前還有專頁上「留信箱」那一格留的；去重、去空）。
 *
 * 每一筆多帶一個 `contact`（是不是這一場的**主要聯絡人**）。**協調參訪的人不一定等於參加參訪的人**：
 * 日期還在往返時，通常只跟對方承辦人講，把還沒定案的行程寄給全團只會造成困擾；
 * 所以確認信預設只寄 `contact`，感謝信才寄全部。名單上一個都沒標時 `contact` 全是 false，
 * 由畫面自己退回「全選」——寧可多寄，也不要按下寄出卻一個人都沒寄到。
 */
export function recipientList(visit, responses = []) {
  const seen = new Set();
  const out = [];
  const push = (name, email, from, contact = false) => {
    const e = String(email || "").trim().toLowerCase();
    if (!e || !e.includes("@") || seen.has(e)) return;
    seen.add(e);
    out.push({ name: name || "", email: e, from, contact: !!contact });
  };
  for (const g of visit?.guests || []) push(g.name, g.email, "list", g.contact);
  for (const r of responses) if (r.visit_id === visit?.visit_id && !r.anonymous) push(r.name, r.email, r.source || "onsite");
  return out;
}

/** 名單上算一個人的那幾列：姓名、email、電話有一個就算（跟存檔時的標準一樣）。 */
const listedPeople = (visit) => (visit?.guests || []).filter((g) => g && [g.name, g.email, g.phone].some((x) => String(x || "").trim()));
/** 寄得出去的 email（跟 recipientList 同一個標準：感謝信寄得到的才算）。 */
const hasEmail = (g) => String(g?.email || "").trim().includes("@");

/**
 * 我們是不是已經有每一位來賓的 email（明確指示：「都已經有email 了不要再問，直接填入」）。
 * 是的話訪後三個回應項目就不問 email，具名的只寫名字，伺服器照名字直接填入（`guestEmailFor`）。
 * 以前來賓專頁的「留信箱」那一格也看它，那一格之後整格拿掉了（2026-10-23，「我看這一塊就全部拿掉」）。
 * 名單是空的、有人只有電話或只有名字（簡訊、LINE 來的申請常常這樣）、或人數比名單多（有人不在名單上），就還是要問。
 */
export function emailsOnFile(visit) {
  const people = listedPeople(visit);
  if (!people.length || !people.every(hasEmail)) return false;
  return !(Number(visit?.headcount) > people.length);
}

/**
 * 具名回覆沒寫 email：名單上同名（大小寫、空白、句點不算）的那一位已經有 email，就直接填入（明確指示：「直接填入」）。
 * 同名的對到兩個不同的 email 就不填——寧可空著，也不要記到別人頭上。
 * **不具名的回覆不經過這裡**（真匿名：後端不得補回身分；呼叫的地方先擋）。
 */
export function guestEmailFor(visit, name) {
  const key = (x) => String(x || "").toLowerCase().replace(/[\s.,·・]+/g, "");
  const k = key(name);
  if (!k) return "";
  const emails = [...new Set(listedPeople(visit).filter((g) => hasEmail(g) && key(g.name) === k).map((g) => String(g.email).trim().toLowerCase()))];
  return emails.length === 1 ? emails[0] : "";
}

/** 把一筆回覆整理成可落庫的樣子。不具名時姓名／email 一律清空，時間只留日期。 */
export function sanitizeResponse(input, now = new Date()) {
  const anonymous = input.anonymous === true || input.anonymous === "true" || input.anonymous === 1;
  const row = {
    visit_id: String(input.visit_id || ""),
    source: String(input.source || "letter"),
    anonymous,
    name: anonymous ? "" : String(input.name || "").trim().slice(0, 200),
    email: anonymous ? "" : String(input.email || "").trim().toLowerCase().slice(0, 200),
    most_wanted_rooms: normRooms(input.most_wanted_rooms),
    cooperate_rooms: normRooms(input.cooperate_rooms),
    next_actions: Array.isArray(input.next_actions) ? input.next_actions.map(String).slice(0, 10) : [],
    next_other: String(input.next_other || "").trim().slice(0, 2000),
    signbook_text: String(input.signbook_text || "").trim().slice(0, 4000),
    suggestion: String(input.suggestion || "").trim().slice(0, 4000),
    note: String(input.note || "").trim().slice(0, 2000),
    submitted_at: anonymous ? now.toISOString().slice(0, 10) : now.toISOString(),
  };
  return row;
}

function normRooms(x) {
  const arr = Array.isArray(x) ? x : typeof x === "string" && x ? x.split(/[,\s]+/) : [];
  return [...new Set(arr.map(String).filter((r) => ROOMS.includes(r)))];
}

export function toCSV(rows, columns) {
  if (!rows.length) return "";
  const cols = columns || [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const esc = (v) => {
    const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [cols.join(","), ...rows.map((r) => cols.map((c) => esc(r[c])).join(","))].join("\n");
}

/**
 * 選頁以「區塊」為單位（後台只勾區塊、不勾單頁）：某一區只要有一頁被挑到，整個區塊就算選上；
 * 必選頁（always）永遠在。這樣主辦端要決定的是「這一場要不要講 302 規劃室」，
 * 而不是二十幾個核取方塊；母簡報改版時比對的也是區塊，不是頁碼。
 *
 * **回傳的頁序照 `slides.json` 的區塊順序**，不是母簡報的頁碼順序——產檔就照這個順序排
 * （`buildDeck` 以 `spec.slides` 的順序決定輸出頁序）。母簡報的實體頁序跟講述順序本來就不一樣
 * （例如 Lab 304 的 49–53 要排在 Lab 305 的 43–48 前面），要改講述順序就調 `slides.json` 的區塊順序，
 * 不必動母簡報。同一區塊裡面仍照頁碼由小到大。
 */
export function snapSlidesToGroups(slides, slidesIndex) {
  const all = slidesIndex?.slides || [];
  const groups = slidesIndex?.groups || [];
  if (!groups.length) return [...new Set((slides || []).map(Number))].sort((a, b) => a - b);
  const want = new Set((slides || []).map(Number));
  const always = new Set(all.filter((s) => s.always).map((s) => s.n));
  const out = [];
  const seen = new Set();
  const push = (n) => { if (!seen.has(n)) { seen.add(n); out.push(n); } };
  for (const g of groups) {
    if (!g.required && !g.slides.some((n) => want.has(n) || always.has(n))) continue;
    for (const n of [...g.slides].sort((a, b) => a - b)) push(n);
  }
  for (const n of [...always].sort((a, b) => a - b)) push(n); // 沒被任何區塊收的必選頁（理論上不該有）
  return out;
}

/** 開始時間（台北）。 */
export function visitStartAt(visit) {
  return new Date(`${visit?.date}T${visit?.start_time || "10:00"}:00+08:00`);
}

const HHMM = /^\d{1,2}:\d{2}$/;
/** "10:30" → 630；不是時間就回 null。 */
export function hhmmToMinutes(t) {
  const s = String(t == null ? "" : t).trim();
  if (!HHMM.test(s)) return null;
  const [h, m] = s.split(":").map(Number);
  if (h > 23 || m > 59) return null;
  return h * 60 + m;
}
/** 630 → "10:30"。 */
export const minutesToHHMM = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/**
 * 開始到結束有幾分鐘。**主辦端填的是幾點開始、幾點結束**（總分鐘不是他在意的東西），
 * 中心不辦跨午夜的參訪，所以結束早於開始一律當填錯，回 null 讓上層沿用原本的長度。
 */
export function minutesBetween(start, end) {
  const a = hhmmToMinutes(start), b = hhmmToMinutes(end);
  if (a == null || b == null || b <= a) return null;
  return b - a;
}
/** 這一場幾點結束：有填就用填的，沒填就用「開始 ＋ 總分鐘」算。 */
export function endTimeOf(visit) {
  const given = hhmmToMinutes(visit?.end_time);
  if (given != null) return minutesToHHMM(given);
  const start = hhmmToMinutes(visit?.start_time) ?? 10 * 60;
  return minutesToHHMM(start + (Number(visit?.duration_minutes) || DEFAULT_DURATION_MINUTES));
}

/**
 * 結束時間（台北）：今日流程最後一個區塊的結束時間、與「開始 ＋ 總分鐘」，**取晚的那一個**。
 * 「依議程結束時間提醒」就是靠這一個。取晚的是刻意的：流程表被刪掉幾列（只剩前面兩段）也不會
 * 算出比實際早的時間——提醒早到會在來賓還在的時候響，晚幾分鐘無所謂。
 */
export function visitEndAt(visit) {
  const start = visitStartAt(visit);
  const mins = minutesBetween(visit?.start_time, visit?.end_time) || Number(visit?.duration_minutes) || 90;
  const byDuration = new Date(start.getTime() + mins * 60000);
  const ends = (visit?.programme || []).map((b) => String(b?.end || "")).filter((t) => /^\d{1,2}:\d{2}$/.test(t)).sort();
  const last = ends[ends.length - 1];
  if (!last) return byDuration;
  const byProgramme = new Date(`${visit.date}T${last.padStart(5, "0")}:00+08:00`);
  return byProgramme > byDuration ? byProgramme : byDuration;
}

/** 後續那四件事各自做了沒（提醒信與進度線講的是同一份清單）。 */
export function wrapupTodo(visit) {
  const m = visit?.materials || {};
  const cards = (visit?.cards || []).length;
  const na = new Set(wrapupNA(visit));
  const items = [
    { key: "signbook", label: "拍一張簽名簿（AI 把手寫字讀成留言）", done: !!visit?.signbook?.photo_key, detail: "" },
    { key: "cards", label: "拍名片（現場拿到的名片變成名單上的人）", done: cards > 0, detail: cards ? `已經讀了 ${cards} 張` : "" },
    { key: "dictation", label: "三十秒口述或打重點（誰來、最想看哪一間、問了什麼），AI 寫成完整紀錄", done: hasDictation(visit?.dictation), detail: "" },
    { key: "materials", label: "當天資料放上專頁（PDF、合照）", done: !!(m.deck_pdf || (m.photos || []).length || (m.links || []).length), detail: "" },
  ];
  return items.map((t) => ({ ...t, na: !t.done && na.has(t.key) }));
}

/**
 * 這一場**本來就不會有**的那幾件（`visit.wrapup.na`）。沒有簽名簿、沒交換名片、沒錄口述，
 * 參訪一樣走完了，感謝信一樣該寄——標了「本次沒有」就不算未完成：進度線顯示「本次沒有」，
 * 後續提醒也不再為它寄信。做到了就以做到的為準（`done` 優先），所以先標了又補上去不會互相打架。
 */
export function wrapupNA(visit) {
  const keys = ["signbook", "cards", "dictation", "materials"];
  const raw = visit?.wrapup?.na;
  return keys.filter((k) => (Array.isArray(raw) ? raw : []).includes(k));
}

/** 後續那四件事是不是都處理完了（做到了，或標明本次沒有）。 */
export const wrapupSettled = (visit) => wrapupTodo(visit).every((t) => t.done || t.na);

/**
 * 行程指紋：**已經交出去的東西會不會過期，只看這幾個欄位有沒有變**。
 * 網頁改了會跟著更新，但已經寄出的確認信與下載的 .pptx 不會——所以產檔與寄信時把指紋存起來，
 * 之後對不上就在畫面上說一句，而不是繼續顯示一個綠勾。
 */
export function scheduleFingerprint(visit) {
  const v = visit || {};
  const blocks = (Array.isArray(v.programme) ? v.programme : []).map((b) => [b?.start, b?.end, b?.kind, b?.title_en, b?.title_2nd, b?.slides_range].join("~"));
  const steps = (Array.isArray(v.itinerary) ? v.itinerary : []).map((s) => `${s?.room}:${Number(s?.minutes) || 0}${s?.location ? `@${s.location}` : ""}`);
  return JSON.stringify([v.date || "", v.start_time || "", endTimeOf(v), blocks, steps]);
}

/** 簡報指紋＝行程 ＋ 選了哪幾頁 ＋ 第二語言 ＋ 封面會寫的單位名稱。 */
export function deckFingerprint(visit) {
  const v = visit || {};
  return JSON.stringify([scheduleFingerprint(v), (Array.isArray(v.slides) ? v.slides : []).join(","), v.language || "", v.org?.name || ""]);
}

/**
 * 歡迎海報指紋＝海報上印的那幾樣：日期、單位（英文與當地語）、第二語言、主賓（姓名與職稱）；
 * 印了流程的再加上行程（`scheduleFingerprint`）。輸出海報時由伺服器蓋（`action:"poster"`），
 * 之後對不上就說「需要重印」——A1 印出去就改不了，議程常常到最後一刻還在調。
 * 網址不在裡面：印了 QR 的海報算「網址用出去了」（visits.mts isUnused），之後就不會再換。
 * 印了主賓照片的再加上那幾張照片（換了一張照片也要重印）。**沒印照片的照舊**——以前印的那幾張海報的指紋不能跟著變，
 * 不然每一張都會突然變成「需要重印」。
 */
export function posterFingerprint(visit, withProgramme = false, withPhotos = false) {
  const v = visit || {};
  const leads = (Array.isArray(v.guests) ? v.guests : []).filter((g) => g?.role === "lead").map((g) => `${String(g?.name || "").trim()}|${String(g?.title || "").trim()}`);
  const parts = [v.date || "", v.org?.name || "", v.org?.name_local || "", v.language || "", leads, withProgramme ? scheduleFingerprint(v) : ""];
  if (withPhotos) parts.push(posterPeople(v.guests).map((g) => photoFor(g.name, v.guest_photos)?.key || ""));
  return JSON.stringify(parts);
}

/**
 * 已經交出去、但底下的行程又改過的東西。回傳給畫面用：一句話說清楚哪一份是舊的、為什麼。
 * @returns {Array<{key:string, label:string, why:string}>}
 */
export function staleOutputs(visit) {
  const v = visit || {};
  const out = [];
  // 簡報不在這裡：現在是每一場同一份的網頁版（/deck），沒有哪一場手上拿著一份會過期的 .pptx。
  // 以前產過的那幾場還留著 deck.fingerprint（deckFingerprint），不再拿來比
  const conf = v.letters?.confirmation || {};
  if (conf.sent_at && conf.fingerprint && conf.fingerprint !== scheduleFingerprint(v)) out.push({ key: "confirmation", label: "確認信", why: "寄出之後行程又改過，對方手上的時間是舊的" });
  const poster = v.poster || {};
  if (poster.printed_at && poster.fingerprint && poster.fingerprint !== posterFingerprint(v, !!poster.programme, !!poster.photos)) {
    const what = ["名稱", "日期", ...(poster.programme ? ["流程"] : []), ...(poster.photos ? ["照片"] : [])];
    out.push({ key: "poster", label: "歡迎海報", why: `輸出之後${what.slice(0, -1).join("、")}或${what[what.length - 1]}又改過，若已送印需要重印` });
  }
  return out;
}

/**
 * 這一場該不該（重新）產一頁摘要。摘要是 Drive 備份與跨場次彙整的來源，但沒有人會記得回來按，
 * 所以每晚掃一次自己產：**參訪過完了、有東西可寫、而且比最新的回覆舊**才做。
 */
export function needsSummary(visit, responses = [], now = new Date()) {
  if (!visit?.date) return false;
  if (visitEndAt(visit) > now) return false; // 還沒結束
  const mine = responses.filter((r) => r.visit_id === visit.visit_id);
  const material = mine.length > 0 || hasDictation(visit.dictation) || !!(visit.signbook?.entries || []).length;
  if (!material) return false; // 沒有回饋就沒什麼可寫，等有了再說
  if (!visit.summary || !visit.summary_at) return true;
  const at = Date.parse(visit.summary_at) || 0;
  // 回覆的時間戳：不具名那一筆只有日期（真匿名的代價），當天最後一刻算
  const newest = Math.max(0, ...mine.map((r) => Date.parse(/T/.test(String(r.submitted_at)) ? r.submitted_at : `${r.submitted_at}T23:59:59+08:00`) || 0));
  // 主持人的重點也算：存入的時間比摘要新，就照新的重點重寫一份
  const noted = Date.parse(visit.dictation?.saved_at || "") || 0;
  return Math.max(newest, noted) > at;
}

/**
 * 主持人訪後記下的**重點**（`visit.dictation.extracted`）：一項一項（明確指示：「輸入簡要說明要分項次，之後由 AI 產生出完整紀錄」）。
 * 錄音轉出來的、打字抽出來的、直接一項一項打的，都整理成這個樣子：
 * who_came 一句；most_wanted_rooms 房號；notes 交流重點、questions 來賓提問、cooperation 合作意願、follow_ups 後續事項——後四個都是一項一項的。
 * 以前合作意願是一句話、「其他」是一格字串：讀舊資料時照這裡的規則轉過來。
 * 每一項自己打的編號（「1.」「(2)」「一、」「-」）拿掉——編號由畫面與紀錄自己排，不然會變成「1. 1. 生態 app」。
 */
const ITEM_NO = /^\s*(?:[(（]?\s*(?:\d{1,3}|[一二三四五六七八九十]{1,3})\s*[)）.．、:：](?!\d)|[-–—•‧·*＊])\s*/;
export function splitItems(x, max = 30) {
  const list = Array.isArray(x) ? x : String(x == null ? "" : x).split(/\r?\n/);
  return list
    .map((s) => String(s == null ? "" : s).replace(ITEM_NO, "").trim().slice(0, 500))
    .filter(Boolean)
    .slice(0, max);
}
export function sanitizeDictation(x) {
  const src = x && typeof x === "object" ? x : {};
  const rawRooms = Array.isArray(src.most_wanted_rooms) ? src.most_wanted_rooms : String(src.most_wanted_rooms || "").split(/[,，、\s]+/);
  const notes = splitItems(src.notes);
  // 舊資料的「其他」是一格字串（AI_MOCK 的範例字不算）
  const other = typeof src.other === "string" && src.other.trim() !== "（AI_MOCK）" ? splitItems(src.other) : [];
  return {
    who_came: String(src.who_came || "").trim().slice(0, 500),
    most_wanted_rooms: [...new Set(rawRooms.map((r) => String(r).trim()).filter((r) => ROOMS.includes(r)))],
    notes: [...notes, ...other.filter((o) => !notes.includes(o))].slice(0, 30),
    questions: splitItems(src.questions),
    cooperation: splitItems(src.cooperation),
    follow_ups: splitItems(src.follow_ups),
  };
}
/** 重點裡有沒有任何一項。 */
export function hasNotes(x) {
  const d = sanitizeDictation(x);
  return !!(d.who_came || d.most_wanted_rooms.length || d.notes.length || d.questions.length || d.cooperation.length || d.follow_ups.length);
}
/** 訪後紀錄做了沒：錄過音（有逐字稿）、打過重點、或已經有完整紀錄，其中之一就算。 */
export function hasDictation(d) {
  return !!(d && (String(d.transcript || "").trim() || hasNotes(d.extracted) || String(d.record?.text || "").trim()));
}

const ZH_DIGIT = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];
/** 一、二、……十、十一（紀錄的大項）。 */
export function zhNumber(n) {
  if (n < 10) return ZH_DIGIT[n];
  const t = Math.floor(n / 10), u = n % 10;
  return `${t === 1 ? "" : ZH_DIGIT[t]}十${u ? ZH_DIGIT[u] : ""}`;
}
/** 2026-10-05 → 2026 年 10 月 5 日（星期一）。照日期字串的年月日算，不經過時區。 */
export function zhDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  if (!m) return String(date || "");
  const wd = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDay();
  return `${+m[1]} 年 ${+m[2]} 月 ${+m[3]} 日（星期${"日一二三四五六"[wd]}）`;
}
const BLOCK_ZH = { briefing: "總體介紹", tour: "研究室參訪", discussion: "綜合討論", forum: "與中心老師座談", photo: "合照" };
const hasCJK = (s) => /[㐀-鿿]/.test(String(s || ""));

/**
 * **完整的參訪紀錄**（純文字，分項次：一、二、三……底下 1. 2. 3.，貼進 Word、公文、LINE 都不會亂）。
 *
 * 事實那幾段（日期、地點、來訪單位與人員、流程與接待）照參訪資料排，**不經過 AI**——時間、人名寫錯比寫得不漂亮更糟。
 * 主持人一項一項打的重點由 AI 寫成完整的句子（`prose`：overview 一段概要，notes／questions／cooperation／follow_ups
 * **一項對一項**）；AI 沒寫成、或回來的項數對不上，那一段就照主持人原本打的排（寧可原話，也不要少一項或多一項）。
 * @param {object} visit
 * @param {{labs?: Array}} labs
 * @param {{overview?: string, notes?: string[], questions?: string[], cooperation?: string[], follow_ups?: string[]} | null} prose
 */
export function visitRecord(visit, labs, prose = null) {
  const v = visit || {};
  const notes = sanitizeDictation(v.dictation && v.dictation.extracted);
  const all = (labs && labs.labs) || [];
  const lab = (room) => all.find((l) => String(l.room) === String(room));
  const labName = (room) => `${room} ${lab(room)?.name_zh || ""}`.trim();
  const lead = (room) => lab(room)?.lead?.name_zh || "";
  const items = (key) => {
    const raw = notes[key];
    const out = prose && Array.isArray(prose[key]) ? prose[key].map((s) => String(s == null ? "" : s).trim()) : null;
    return out && out.length === raw.length && out.every(Boolean) ? out : raw;
  };
  const numbered = (list) => list.map((s, i) => `${i + 1}. ${s}`);

  const org = v.org || {};
  const zhName = hasCJK(org.name_local) ? org.name_local : org.name || org.name_local || "";
  const sections = [];
  const add = (title, body) => {
    const lines = (Array.isArray(body) ? body : [body]).filter((x) => x != null && String(x).trim() !== "");
    if (lines.length) sections.push({ title, lines });
  };

  add("日期", `${zhDate(v.date)}　${v.start_time || ""}–${endTimeOf(v)}`.trim());
  const brief = (v.itinerary || []).find((s) => String(s.room) === BRIEFING);
  add("地點", `臺大園藝系造園館三樓　綠色健康研究中心${brief ? `（總體介紹在 ${brief.location || DEFAULT_BRIEFING_LOCATION}）` : ""}`);
  const orgLine = orgFullName(org);
  add("來訪單位", [orgLine, org.country].filter(Boolean).join("，"));

  const guests = (v.guests || []).filter((g) => g && (g.name || g.title));
  const ordered = [...guests.filter((g) => g.role === "lead"), ...guests.filter((g) => g.role !== "lead")];
  const count = Number(v.headcount) || guests.length;
  if (ordered.length) add(`來訪人員（共 ${Math.max(count, ordered.length)} 位）`, numbered(ordered.map((g) => [g.name, g.title].filter(Boolean).join("　"))));
  else if (notes.who_came) add(count ? `來訪人員（共 ${count} 位）` : "來訪人員", notes.who_came);
  else if (count) add("來訪人員", `共 ${count} 位`);

  add("本中心接待", v.contact_teacher ? `對口老師　${v.contact_teacher}` : "");

  // 流程：今日流程一段一行；研究室參訪底下一間一行（時段、研究室、老師、接待人員）；座談寫出席的老師
  const stops = labStops(v, labs);
  const presenters = v.presenters || {};
  const attendance = v.attendance || {};
  const stopLine = (s) => `　　${s.start}–${s.end}　${labName(s.room)}　${lead(s.room)}${presenters[s.room] ? `（接待：${presenters[s.room]}）` : ""}`;
  const flow = [];
  (v.programme || []).filter(Boolean).forEach((b, i) => {
    // 來賓報告寫出是誰報告（「來賓報告：Kenjiro Kito」）
    const name = b.kind === "guest" ? guestTalkZh(b) : b.kind && b.kind !== "other" && BLOCK_ZH[b.kind] ? BLOCK_ZH[b.kind] : hasCJK(b.title_2nd) ? b.title_2nd : b.title_en || b.title_2nd || "";
    let extra = "";
    if (b.kind === "briefing" && brief) extra = `（${brief.location || DEFAULT_BRIEFING_LOCATION}）`;
    if (b.kind === "forum") {
      const yes = ROOMS.filter((r) => attendance[r] === "yes").map(lead).filter(Boolean);
      if (yes.length) extra = `（出席：${yes.join("、")}）`;
    }
    flow.push(`${i + 1}. ${b.start || ""}–${b.end || ""}　${name}${extra}`);
    if (b.kind === "tour") flow.push(...stops.map(stopLine));
  });
  if (!flow.length && stops.length) flow.push(...stops.map((s, i) => stopLine(s).replace(/^　　/, `${i + 1}. `)));
  add("流程", flow);

  add("概要", prose && prose.overview ? String(prose.overview).trim() : "");
  add("交流重點", numbered(items("notes")));
  add("來賓提問", numbered(items("questions")));
  if (notes.most_wanted_rooms.length) add("來賓最感興趣（主持人記下）", notes.most_wanted_rooms.map(labName).join("、"));
  add("合作意願", numbered(items("cooperation")));
  add("後續事項", numbered(items("follow_ups")));

  const head = [`${zhName ? `${zhName} ` : ""}參訪紀錄`, "臺大生農學院 綠色健康研究中心（GHRC）"];
  const body = sections.map((s, i) => {
    const title = `${zhNumber(i + 1)}、${s.title}`;
    // 只有一行、又不是分項的，就接在標題後面（「一、日期：2026 年…」）
    return s.lines.length === 1 && !/^\d+\. /.test(s.lines[0]) ? `${title}：${s.lines[0]}` : [title, ...s.lines].join("\n");
  });
  return [...head, "", ...body].join("\n").trim() + "\n";
}

/** 產生 ICS（後續提醒）：預定結束時間鬧鈴，附後續頁連結。 */
export function wrapupICS(visit, siteUrl) {
  const start = visitStartAt(visit);
  const end = visitEndAt(visit);
  const fmt = (d) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const url = `${siteUrl.replace(/\/$/, "")}/admin.html#wrapup=${visit.visit_id}`;
  const title = `GHRC 參訪後續：${orgLabel(visit.org) || visit.visit_id}`;
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//GHRC Visit//EN",
    "BEGIN:VEVENT",
    `UID:${visit.visit_id}@visit.healsdesign.org`,
    `DTSTAMP:${fmt(new Date())}`,
    `DTSTART:${fmt(start)}`,
    `DTEND:${fmt(end)}`,
    `SUMMARY:${title}`,
    `DESCRIPTION:來賓離開後：1) 拍一張簽名簿 2) 講三十秒口述。\\n${url}`,
    `URL:${url}`,
    "BEGIN:VALARM",
    "TRIGGER:PT0M",
    "ACTION:DISPLAY",
    `DESCRIPTION:${title}（拍簽名簿、三十秒口述）`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}
