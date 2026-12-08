import { createHash } from "node:crypto";
import { fail, isHeifBytes, json, nowISO, randomId, readJSON, requireAdmin } from "../lib/http.mts";
import { getStore } from "../lib/store.mts";
import { sniffImage } from "../lib/files.mts";
import { downloadImage, imageSize, PHOTO_KEY } from "../lib/guestphotos.mts";
import { isValidVisitId, staleOutputs } from "../../lib/visit.mjs";
import { samePerson } from "../../public/lib/poster.mjs";
import type { GuestPhoto, GuestPhotoCandidates, Visit } from "../lib/types.mts";

/**
 * 歡迎海報上的主賓照片：**主辦端確認過才上海報**（2026-12-08 明確要求：「收集分析參訪者的背景的時候要同時抓取他們的照片
 * 放到海報中去製作」——找照片是訪前功課順便做的，見 netlify/lib/guestphotos.mts；同名同姓認錯人的話，A1 印出去就收不回來，
 * 所以要人按一下）。
 *
 * POST {visit_id, name, key}            → 用這張：第 3 步列出來的候選（還沒存成一場就查的那一份在暫存資料夾，這裡複製過來）
 * POST {visit_id, name, url}            → 用這個網址的照片（主辦端自己找到的：伺服器下載、存一份，不連別人的網站）
 * POST multipart {visit_id, name, file} → 上傳一張（對方提供的；後台先縮好、HEIC 先轉 JPEG）
 * POST {visit_id, name, key: ""}        → 不要照片
 * name 要是名單上的人（照名字對，見 public/lib/poster.mjs samePerson）。
 *
 * 寫 `visit.guest_photos`，**只有這一支在寫**（visits.mts 的 KEPT：一般存檔帶了也不算），寫法一律 `store.updateVisit`。
 * 回 {guest_photos, stale}：印過有照片的海報之後換了照片，stale 就多一筆「需要重印」。
 */
const MAX_BYTES = 4.5 * 1024 * 1024;
const EXT: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export default async (req: Request) => {
  const denied = requireAdmin(req);
  if (denied) return denied;
  if (req.method !== "POST") return fail(405, "method not allowed");
  const store = getStore();

  let visitId = "", name = "", key: unknown = undefined, url = "";
  let file: File | null = null;
  if ((req.headers.get("content-type") || "").includes("multipart/form-data")) {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      return fail(400, "照片沒有傳完整，請再試一次");
    }
    visitId = String(form.get("visit_id") || "");
    name = String(form.get("name") || "");
    const f = form.get("file");
    if (!f || typeof f === "string") return fail(400, "沒有收到照片");
    file = f as File;
  } else {
    const body = await readJSON<{ visit_id?: string; name?: string; key?: unknown; url?: string }>(req);
    if (!body) return fail(400, "需要 JSON body");
    visitId = String(body.visit_id || "");
    name = String(body.name || "");
    key = body.key;
    url = String(body.url || "").trim();
  }
  if (!isValidVisitId(visitId)) return fail(400, "visit_id 格式不對");
  const visit = await store.getVisit(visitId);
  if (!visit) return fail(404, "找不到這次參訪");
  const guest = (visit.guests || []).find((g) => g?.name && samePerson(g.name, name));
  if (!guest) return fail(400, "名單上找不到這個人（名字剛改過的話，等自動存檔存好再試一次）");

  let entry: GuestPhoto | null = null;
  if (file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (!bytes.length) return fail(400, "這張照片是空的");
    if (bytes.length > MAX_BYTES) return fail(413, "這張照片太大（超過 4.5 MB）：請重新整理後台再選一次（會自動縮小）");
    if (isHeifBytes(bytes)) return fail(415, "這張照片是 HEIC，沒有先在瀏覽器裡轉成 JPEG：請重新整理後台再選一次（後台會自動轉）");
    const type = sniffImage(bytes);
    if (!EXT[type]) return fail(415, "只收照片（JPEG、PNG、WebP）");
    const size = imageSize(bytes);
    if (!size) return fail(415, "讀不出這張照片的大小");
    const k = `guestphotos/${visitId}/up-${Date.now().toString(36)}${randomId(4)}.${EXT[type]}`;
    await store.putMedia(k, bytes, type, `${guest.name}.${EXT[type]}`);
    entry = { name: guest.name, key: k, w: size.w, h: size.h, by: "upload", at: nowISO() };
  } else if (url) {
    const got = await downloadImage(url);
    if ("error" in got) return fail(400, got.error);
    const k = `guestphotos/${visitId}/link-${createHash("sha1").update(got.url).digest("hex").slice(0, 12)}.${got.ext}`;
    await store.putMedia(k, got.bytes, got.type, `${guest.name}.${got.ext}`);
    entry = { name: guest.name, key: k, src: got.url, w: got.w, h: got.h, by: "link", at: nowISO() };
  } else if (typeof key === "string" && key) {
    if (!PHOTO_KEY.test(key)) return fail(400, "key 不對");
    // 只收這一場查到的候選：這一場的資料夾、還沒存成一場時查的暫存資料夾，或這一場的訪前功課列著的
    // （查完之後才改網址代碼的，候選還在舊網址的資料夾底下）。別場的不收
    const from = (((visit as any).background?.photos || []) as GuestPhotoCandidates[]).find((p) => (p?.candidates || []).some((c) => c.key === key));
    const own = key.startsWith(`guestphotos/${visitId}/`);
    if (!own && !from && !key.startsWith("guestphotos/tmp-")) return fail(400, "這張不是這一場查到的照片");
    const m = await store.getMedia(key);
    if (!m) return fail(404, "這張候選照片已經不在了：請再按一次「AI 查訪客背景」，或自己上傳一張");
    const size = imageSize(m.bytes);
    if (!size) return fail(415, "讀不出這張照片的大小");
    let finalKey = key;
    if (!own) {
      // 不在這一場的資料夾底下（暫存的、改網址之前的）：複製一份過來，刪這一場時才清得到、暫存的也不會被清掉
      finalKey = `guestphotos/${visitId}/${key.split("/").pop()}`;
      await store.putMedia(finalKey, m.bytes, m.contentType, m.name);
    }
    const cand = from?.candidates.find((c) => c.key === key);
    entry = { name: guest.name, key: finalKey, page: from?.page || "", src: cand?.src || "", w: size.w, h: size.h, by: "found", at: nowISO() };
  } else if (key === "" || key === null) {
    entry = null; // 不要照片
  } else return fail(400, "要選一張候選照片、上傳一張，或貼一個圖片網址");

  let replaced: GuestPhoto[] = [];
  const saved = await store.updateVisit(visitId, (v: Visit) => {
    const list = (((v as any).guest_photos || []) as GuestPhoto[]).filter((p) => p && p.key);
    replaced = list.filter((p) => samePerson(p.name, guest.name));
    if (!entry && !replaced.length) return false;
    (v as any).guest_photos = [...list.filter((p) => !samePerson(p.name, guest.name)), ...(entry ? [entry] : [])];
    v.updated_at = nowISO();
  });
  if (!saved) return fail(404, "找不到這次參訪");
  // 換掉的那一張是上傳或貼網址存下來的：刪掉（官網找到的候選留著，還列在第 3 步那一排裡）
  for (const p of replaced) if (p.key !== entry?.key && p.by !== "found") await store.deleteMedia(p.key).catch(() => {});
  return json({ ok: true, guest_photos: (saved as any).guest_photos || [], stale: staleOutputs(saved) });
};
