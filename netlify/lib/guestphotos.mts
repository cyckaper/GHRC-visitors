import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { readFile } from "node:fs/promises";
import { getStore } from "./store.mts";
import { isMock } from "./data.mts";
import { isHeifBytes, randomId } from "./http.mts";
import { sniffImage } from "./files.mts";
import { posterPeople, samePerson } from "../../public/lib/poster.mjs";
import type { GuestPhotoCandidates, Visit } from "./types.mts";

/**
 * 歡迎海報上的主賓照片（2026-12-08 明確要求：「收集分析參訪者的背景的時候要同時抓取他們的照片放到海報中去製作」）。
 *
 * 訪前功課（research-background）查網路時，請 AI 記下主賓在**所屬單位官方網站**上的個人頁（people[].profile_url）；
 * 查完由這裡去讀那一頁、挑出像大頭照的那幾張（`findPortraits`）、下載存進媒體庫（`guestphotos/…`，**不公開**），
 * 列在第 3 步給主辦端挑——**按了「用這張」才上海報**（同名同姓認錯人的話，A1 印出去就收不回來）。
 * 只找海報上印的那幾位主賓（`posterPeople`），不找隨行的人；只讀 AI 認定是本人的官方個人頁，不讀社群網站。
 *
 * 讀別人的網頁是伺服器在連：只連公開的網址（`isPublicHost`：內部網路、本機的位址一律不連，轉址的每一站都檢查），
 * 每一次最多等 8 秒、網頁最多 1.5 MB、照片最多 6 MB。
 */

export const PHOTO_KEY = /^guestphotos\/[\w-]+\/[\w.-]+$/;
const MAX_PAGE = 1_500_000;
const MAX_IMAGE = 6 * 1024 * 1024;
const TIMEOUT_MS = 8000;
const UA = "Mozilla/5.0 (compatible; GHRC-Visit/1.0; +https://visit.healsdesign.org/privacy)";
/** 一位主賓最多給幾張候選、最多下載幾張來挑。 */
const KEEP = 3;
const TRY = 6;
/** 還沒存成一場就查的：候選先放在這個資料夾，挑了才複製到那一場底下；沒人要的三天後清掉（sweepTmpGuestPhotos）。 */
export const tmpScope = (now = Date.now()) => `tmp-${now.toString(36)}-${randomId(6)}`;
const TMP_MAX_AGE = 3 * 86400e3;

// ───────── 照片的寬高（只讀檔頭）─────────

/** JPEG／PNG／WebP／GIF 的寬高；讀不出來回 null。JPEG 帶 EXIF 轉 90 度的照片，寬高照轉過之後的算。 */
export function imageSize(bytes: Uint8Array): { w: number; h: number } | null {
  const b = bytes;
  if (!b || b.length < 24) return null;
  const u16 = (i: number) => (b[i] << 8) | b[i + 1];
  const u32 = (i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le16 = (i: number) => b[i] | (b[i + 1] << 8);
  const le24 = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { w: u32(16), h: u32(20) };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { w: le16(6), h: le16(8) };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b.length >= 30) {
    const chunk = String.fromCharCode(b[12], b[13], b[14], b[15]);
    if (chunk === "VP8 ") return { w: le16(26) & 0x3fff, h: le16(28) & 0x3fff };
    if (chunk === "VP8L") return { w: 1 + (((b[22] & 0x3f) << 8) | b[21]), h: 1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6)) };
    if (chunk === "VP8X") return { w: 1 + le24(24), h: 1 + le24(27) };
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let turned = false;
    for (let i = 2; i + 9 <= b.length; ) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) { i++; continue; }
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) { i += 2; continue; }
      if (marker === 0xe1 && String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]) === "Exif") turned = exifTurned(b, i + 10);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        const w = u16(i + 7), h = u16(i + 5);
        return turned ? { w: h, h: w } : { w, h };
      }
      if (marker === 0xda) return null;
      i += 2 + u16(i + 2);
    }
  }
  return null;
}
/** EXIF 的方向是 5–8（轉了 90 度）。 */
function exifTurned(b: Uint8Array, tiff: number): boolean {
  if (tiff + 8 > b.length) return false;
  const le = b[tiff] === 0x49;
  const u16 = (i: number) => (le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1]);
  const u32 = (i: number) => (le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0 : ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0);
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > b.length) return false;
  for (let k = 0, n = u16(ifd); k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 10 > b.length) break;
    if (u16(e) === 0x0112) return u16(e + 8) >= 5 && u16(e + 8) <= 8;
  }
  return false;
}

// ───────── 只連公開的網址 ─────────

/** 這個 IP 是公開網路上的（不是本機、內部網路、保留位址）。 */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b2] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 100 && b2 >= 64 && b2 <= 127) return false; // 電信業者的 NAT
    if (a === 169 && b2 === 254) return false; // 雲端主機的設定服務就在這一段
    if (a === 172 && b2 >= 16 && b2 <= 31) return false;
    if (a === 192 && (b2 === 168 || b2 === 0)) return false;
    if (a === 198 && (b2 === 18 || b2 === 19)) return false;
    return true;
  }
  if (v === 6) {
    const s = ip.toLowerCase();
    if (s === "::" || s === "::1") return false;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
    if (mapped) return isPublicAddress(mapped[1]);
    if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || /^ff/.test(s)) return false; // 私有、link-local、群播
    return true;
  }
  return false;
}

async function isPublicHost(host: string): Promise<boolean> {
  const h = host.replace(/^\[|\]$/g, "");
  if (isIP(h)) return isPublicAddress(h);
  if (!h.includes(".") || /\.(local|internal|localhost)$/i.test(h) || /^localhost$/i.test(h)) return false;
  try {
    const all = await lookup(h, { all: true });
    return all.length > 0 && all.every((a) => isPublicAddress(a.address));
  } catch {
    return false;
  }
}

/** 測試（AI_MOCK）用的假網站：https://fixture.invalid/<檔名> → test/fixtures/web/<檔名>，不連網路。 */
async function fixture(u: URL): Promise<{ bytes: Uint8Array; type: string; url: string } | null> {
  const name = u.pathname.replace(/^\/+/, "");
  if (!/^[\w.-]+$/.test(name)) return null;
  try {
    const bytes = new Uint8Array(await readFile(new URL(`../../test/fixtures/web/${name}`, import.meta.url)));
    const type = /\.html?$/.test(name) ? "text/html; charset=utf-8" : /\.png$/.test(name) ? "image/png" : /\.webp$/.test(name) ? "image/webp" : "image/jpeg";
    return { bytes, type, url: u.href };
  } catch {
    return null;
  }
}

/**
 * 連一個公開的網址，讀回最多 max 個位元組（超過就不要）。轉址自己跟（最多三次），每一站都檢查是不是公開的位址。
 * 失敗一律回 null（讀不到就是沒有照片，不讓整份訪前功課跟著失敗）。
 */
export async function fetchPublic(url: string, opts: { max: number; accept: string; referer?: string }): Promise<{ bytes: Uint8Array; type: string; url: string } | null> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      return null;
    }
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.username || u.password) return null;
    if (isMock() && u.hostname === "fixture.invalid") return fixture(u);
    if (!(await isPublicHost(u.hostname))) return null;
    let res: Response;
    try {
      res = await fetch(u, {
        redirect: "manual",
        headers: { "user-agent": UA, accept: opts.accept, "accept-language": "en,zh-TW;q=0.8,ko;q=0.6,ja;q=0.5", ...(opts.referer ? { referer: opts.referer } : {}) },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return null;
    }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      await res.body?.cancel().catch(() => {});
      if (!loc) return null;
      current = new URL(loc, u).href;
      continue;
    }
    if (!res.ok || !res.body) return null;
    if (Number(res.headers.get("content-length") || 0) > opts.max) {
      await res.body.cancel().catch(() => {});
      return null;
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.length;
        if (size > opts.max) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } catch {
      return null;
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) {
      bytes.set(c, at);
      at += c.length;
    }
    return { bytes, type: res.headers.get("content-type") || "", url: u.href };
  }
  return null;
}

// ───────── 從個人頁挑出像大頭照的圖 ─────────

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
const ATTR = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.slice(tag.indexOf(" ")).matchAll(ATTR)) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? "");
  return out;
}
/** srcset 裡最大的那一張（「a.jpg 300w, b.jpg 800w」→ b.jpg）。 */
function largestOf(srcset: string): string {
  let best = "", bestW = -1;
  for (const part of srcset.split(/,(?=\s*\S)/)) {
    const [u, d] = part.trim().split(/\s+/);
    if (!u) continue;
    const w = d ? parseFloat(d) * (/x$/i.test(d) ? 1000 : 1) : 0;
    if (w > bestW) {
      best = u;
      bestW = w;
    }
  }
  return best;
}
const plain = (html: string) => decode(html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ");
const compact = (s: string) => String(s || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
const HONORIFIC = new Set(["prof", "professor", "dr", "mr", "mrs", "ms", "miss", "dean", "president", "director", "minister", "sir", "hon"]);
/** 名字裡要比對的字：拉丁字母的名字拆開（敬稱不算），中日韓的名字整個比。 */
function nameKeys(name: string): string[] {
  const words = String(name || "").normalize("NFKC").toLowerCase().split(/[\s,·・()（）/]+/).map((w) => w.replace(/[^\p{L}\p{N}]+/gu, "")).filter((w) => w.length >= 2 && !HONORIFIC.has(w));
  if (words.length > 1) return words;
  const whole = compact(name);
  return whole.length >= 2 ? [whole] : words;
}
/** 名字有幾成出現在這一段字裡（0–1）。 */
function nameShare(hay: string, keys: string[]): number {
  if (!keys.length) return 0;
  const h = compact(hay);
  return keys.filter((k) => h.includes(k)).length / keys.length;
}
// 明顯不是人像的：標誌、圖示、橫幅、社群按鈕、QR……看**檔名、路徑與 alt**
const NOT_A_FACE = /(^|[^a-z])(logo|logos|icon|icons|favicon|sprite|banner|banners|arrow|btn|button|bg|background|header|footer|social|facebook|fb|twitter|instagram|youtube|linkedin|wechat|kakao|line|qr|qrcode|placeholder|blank|spacer|loading|loader|emblem|seal|flag|badge|advert|ads|menu|nav|search|share|print|rss|map|captcha|pixel|tracking|signature)([^a-z]|$)/i;
// class、id 只擋這幾種：「profile-header__photo」這種 class 很常見，header、bg 之類的字不能拿來擋
const NOT_A_FACE_CLASS = /(^|[^a-z])(logo|icon|sprite|social|qr|qrcode|badge|flag|emblem|seal|share|advert|ads)([^a-z]|$)/i;
// 像人像的：個人頁、照片、大頭照、教師、成員（多種語言）
const FACE_HINT = /(profile|portrait|avatar|headshot|photo|faculty|member|people|person|staff|teacher|professor|researcher|bio|team|교수|사진|교원|인물|연구원|人物|照片|相片|老師|教師|教授|研究員|職員|プロフィール|写真|教員)/i;

/**
 * 從一位主賓的官方個人頁（HTML）挑出像大頭照的圖，分數高的在前（還沒下載，只看標籤）。純函式。
 * 看的是：圖的 alt、title、檔名有沒有他的名字（最重要），旁邊的字有沒有他的名字，class 或路徑像不像人像，
 * 是不是這一頁的分享圖（og:image）；標誌、圖示、橫幅、社群按鈕不要；SVG、GIF、data: 不要。
 */
export function findPortraits(html: string, pageUrl: string, name: string): { src: string; score: number }[] {
  const keys = nameKeys(name);
  const baseHref = /<base\b[^>]*href\s*=\s*["']?([^"'\s>]+)/i.exec(html)?.[1];
  let base: URL;
  try {
    base = new URL(baseHref ? decode(baseHref) : pageUrl, pageUrl);
  } catch {
    return [];
  }
  const found = new Map<string, { src: string; score: number; order: number }>();
  let order = 0;
  // alt：圖的說明；cls：class 與 id（擋的字少一點，見 NOT_A_FACE_CLASS）
  const add = (raw: string, score: number, alt: string, cls = "") => {
    const s = String(raw || "").trim();
    if (!s || /^(data|blob|javascript):/i.test(s)) return;
    let abs: URL;
    try {
      abs = new URL(s, base);
    } catch {
      return;
    }
    if (abs.protocol !== "https:" && abs.protocol !== "http:") return;
    if (/\.(svg|gif|ico|bmp)(\?|#|$)/i.test(abs.pathname)) return;
    if (NOT_A_FACE.test(`${alt} ${decodeURIComponentSafe(abs.pathname)}`) || NOT_A_FACE_CLASS.test(cls)) return;
    abs.hash = "";
    const prev = found.get(abs.href);
    if (!prev || prev.score < score) found.set(abs.href, { src: abs.href, score, order: prev?.order ?? order++ });
  };

  // 這一頁的分享圖：個人頁的分享圖常常就是那張大頭照（也常常是學校的標誌——上面那一關會擋掉檔名寫著 logo 的）
  for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    const prop = (a.property || a.name || "").toLowerCase();
    if (prop === "og:image" || prop === "og:image:url" || prop === "og:image:secure_url" || prop === "twitter:image") add(a.content || "", 1.5 + 4 * nameShare(decodeURIComponentSafe(a.content || "").split("/").pop() || "", keys), "");
  }
  // 一般的圖：<img>（含延遲載入的 data-src 與 srcset）
  for (const m of html.matchAll(/<img\b[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    const src = largestOf(a["data-srcset"] || a.srcset || "") || a["data-src"] || a["data-original"] || a["data-lazy-src"] || a.src || "";
    if (!src) continue;
    const w = parseInt(a.width || "", 10), h = parseInt(a.height || "", 10);
    if ((w && w < 80) || (h && h < 80)) continue; // 小圖示、追蹤用的一個像素
    const at = m.index ?? 0;
    const around = plain(html.slice(Math.max(0, at - 500), at + m[0].length + 500));
    const file = decodeURIComponentSafe(src.split(/[?#]/)[0].split("/").pop() || "");
    const alt = `${a.alt || ""} ${a.title || ""}`;
    const cls = `${a.class || ""} ${a.id || ""}`;
    let score = 0.5; // 一張普通的內容圖：沒有別的線索時照出現的先後
    score += 5 * nameShare(`${alt} ${file}`, keys);
    score += 1.5 * nameShare(around, keys);
    if (FACE_HINT.test(`${alt} ${cls} ${src}`)) score += 2;
    if (w && h && h >= w * 0.9) score += 0.5; // 直的或方的
    add(src, score, alt, cls);
  }
  // 用 CSS 背景放的照片（有些個人頁這樣排）：class 要像人像才算
  for (const m of html.matchAll(/<(?:div|span|figure|a|section)\b[^>]*style\s*=\s*["'][^"']*background(?:-image)?\s*:[^"']*url\(\s*(?:&quot;|["'])?([^"')&]+)[^>]*>/gi)) {
    const a = attrsOf(m[0]);
    const cls = `${a.class || ""} ${a.id || ""}`;
    if (!FACE_HINT.test(`${cls} ${a.title || ""}`)) continue;
    add(decode(m[1]), 1 + 5 * nameShare(`${a.title || ""} ${m[1]}`, keys), a.title || "", cls);
  }
  return [...found.values()].sort((x, y) => y.score - x.score || x.order - y.order).map(({ src, score }) => ({ src, score }));
}
function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// ───────── 下載、存起來 ─────────

const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

/**
 * 下載一張照片，檢查是不是一張「看得出是一個人」的照片：JPEG／PNG／WebP、短邊至少 120 像素、
 * 不是很扁的橫幅（高至少是寬的七成）也不是細長條。不合格回 { error }（主辦端貼網址時，這一句就是畫面上的說明）。
 */
export async function downloadImage(url: string, referer?: string): Promise<{ bytes: Uint8Array; type: string; ext: string; w: number; h: number; url: string } | { error: string }> {
  const got = await fetchPublic(url, { max: MAX_IMAGE, accept: "image/avif,image/webp,image/jpeg,image/png,image/*;q=0.8", referer });
  if (!got) return { error: "讀不到這張照片（網址打不開、太大，或不是公開的網址）" };
  if (isHeifBytes(got.bytes)) return { error: "這是 HEIC 照片：請存成 JPEG 再上傳" };
  const type = sniffImage(got.bytes);
  if (!EXT[type]) return { error: "這個網址不是照片（要 JPEG、PNG 或 WebP）" };
  const size = imageSize(got.bytes);
  if (!size || !size.w || !size.h) return { error: "讀不出這張照片的大小" };
  if (Math.min(size.w, size.h) < 120) return { error: `這張照片太小（${size.w}×${size.h} 像素），印在海報上會糊` };
  const ratio = size.h / size.w;
  if (ratio < 0.7 || ratio > 2.4) return { error: "這張看起來不是人像（太扁或太長）" };
  return { bytes: got.bytes, type, ext: EXT[type], w: size.w, h: size.h, url: got.url };
}

/** 網頁的文字：照 content-type 或 <meta charset> 解碼（韓國、日本的學校網站常常還是 EUC-KR、Shift_JIS）。 */
function htmlText(bytes: Uint8Array, contentType: string): string {
  const head = new TextDecoder("latin1").decode(bytes.slice(0, 4096));
  const label = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1] || /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] || "utf-8";
  try {
    return new TextDecoder(label.toLowerCase()).decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

/** AI 給的個人頁網址：只收 http(s)，去掉頭尾空白與括號。 */
function cleanUrl(u: unknown): string {
  const s = String(u || "").trim().replace(/^[<(（「]+|[>)）」。,，]+$/g, "");
  return /^https?:\/\/[^\s]+$/i.test(s) ? s : "";
}

/**
 * 訪前功課查完之後：海報上那幾位主賓，各自從 AI 記下的官方個人頁找候選照片（最多三張），存進媒體庫
 * `guestphotos/<scope>/`（scope＝visit_id；還沒存成一場的是 tmp-…）。找不到就是空的候選，不算失敗。
 */
export async function findGuestPhotos(visit: Visit, people: { name: string; profile_url?: string }[], scope: string): Promise<GuestPhotoCandidates[]> {
  const store = getStore();
  const targets = posterPeople(visit.guests || []) as Visit["guests"];
  return Promise.all(
    targets.map(async (g): Promise<GuestPhotoCandidates> => {
      const page = cleanUrl((people || []).find((p) => samePerson(p.name, g.name))?.profile_url);
      const none = { name: g.name, page, candidates: [] };
      if (!page) return none;
      try {
        const got = await fetchPublic(page, { max: MAX_PAGE, accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5" });
        if (!got || !/html|xml/i.test(got.type)) return none;
        const picks = findPortraits(htmlText(got.bytes, got.type), got.url, g.name).slice(0, TRY);
        const downloaded = await Promise.all(picks.map((p) => downloadImage(p.src, got.url).then((d) => ({ ...p, d }))));
        const candidates: GuestPhotoCandidates["candidates"] = [];
        for (const { src, d } of downloaded) {
          if ("error" in d || candidates.length >= KEEP) continue;
          const key = `guestphotos/${scope}/found-${createHash("sha1").update(d.url).digest("hex").slice(0, 12)}.${d.ext}`;
          if (candidates.some((c) => c.key === key)) continue; // 兩個網址轉到同一張
          await store.putMedia(key, d.bytes, d.type, `${g.name}.${d.ext}`);
          candidates.push({ key, src, w: d.w, h: d.h });
        }
        return { name: g.name, page: got.url, candidates };
      } catch {
        return none;
      }
    }),
  );
}

/**
 * 還沒存成一場就查的候選照片（`guestphotos/tmp-…`）：放超過三天、又沒有任何一場還用著的就刪
 * （extract-sweep-cron 每小時順便看一次）。用著＝那一場的訪前功課還列著它，或已經選它上海報。
 */
export async function sweepTmpGuestPhotos(now = Date.now(), maxAge = TMP_MAX_AGE): Promise<string[]> {
  const store = getStore();
  const old = (await store.listMedia("guestphotos/tmp-")).filter((k) => {
    const m = /^guestphotos\/tmp-([0-9a-z]+)-/.exec(k);
    return !!m && now - parseInt(m[1], 36) > maxAge;
  });
  if (!old.length) return [];
  const used = new Set<string>();
  for (const v of await store.listVisits()) {
    for (const p of ((v as any).background?.photos || []) as GuestPhotoCandidates[]) for (const c of p?.candidates || []) used.add(c.key);
    for (const p of ((v as any).guest_photos || []) as { key: string }[]) used.add(p?.key);
  }
  const gone = old.filter((k) => !used.has(k));
  await Promise.allSettled(gone.map((k) => store.deleteMedia(k)));
  return gone;
}
