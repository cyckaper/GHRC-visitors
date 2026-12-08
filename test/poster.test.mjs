import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { posterContent, posterLang, writtenIn, roomRange, BRIEFING_ROOM, samePerson, posterPeople, photoFor } from "../public/lib/poster.mjs";
import { DEFAULT_BRIEFING_LOCATION, posterFingerprint, staleOutputs } from "../lib/visit.mjs";

const i18n = JSON.parse(readFileSync("public/data/i18n.json", "utf8"));

test("歡迎海報：英文為主、來訪者的語言為輔；英語與中文來賓的第二語言都是中文", () => {
  assert.deepEqual(["en", "zh", "ko", "ja", undefined].map(posterLang), ["zh", "zh", "ko", "ja", "zh"]);
  const c = posterContent({ language: "ko", org: { name: "Rural Development Administration", name_local: "농촌진흥청" }, date: "2026-09-07", page_url: "https://visit.example.test/2026-09-07-rda" }, i18n);
  assert.deepEqual([c.welcome.en, c.welcome.l2], ["Welcome", "환영합니다"]);
  assert.deepEqual([c.org.en, c.org.l2], ["Rural Development Administration", "농촌진흥청"]);
  assert.equal(c.qr_url, "https://visit.example.test/2026-09-07-rda");
  assert.equal(c.caption.l2, i18n.ko.poster_qr);
  assert.deepEqual(c.warnings, []);
  // 固定的字四種語言都有（跟來賓專頁同一份、同一套校對）
  for (const lang of ["en", "zh", "ko", "ja"]) for (const k of ["poster_welcome", "poster_programme", "poster_qr"]) assert.ok(i18n[lang][k], `${lang}.${k}`);
});

test("對方的名稱不翻譯：當地語名稱不是那個語言的字就不印，並說一聲", () => {
  const c = posterContent({ language: "ko", org: { name: "Rural Development Administration", name_local: "韓國農村振興廳" } }, i18n);
  assert.equal(c.org.l2, "", "韓國團的海報不印中文寫的名稱");
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0].zh, /不是韓文/);
  assert.match(c.warnings[0].en, /not in Korean/);
  assert.equal(posterContent({ language: "ja", org: { name: "Awaji Landscape Planning and Horticulture Academy", name_local: "淡路景観園芸学校" } }, i18n).org.l2, "淡路景観園芸学校", "日文的單位名稱可以全是漢字");
  assert.equal(posterContent({ language: "en", org: { name: "University of Western Australia", name_local: "" } }, i18n).org.l2, "", "沒有就不印，也不必說");
  assert.equal(posterContent({ language: "zh", org: { name: "Dun Yang Engineering", name_local: "Dun Yang Engineering" } }, i18n).org.l2, "", "跟英文一樣就不重複");
  // 只有中文名稱（國內的高中、參訪團）：中文名稱就是那一行大字，用中文的字型；不印兩次，說一聲沒有英文
  const local = posterContent({ language: "zh", org: { name: "", name_local: "高中教師參訪團" } }, i18n);
  assert.deepEqual(local.org, { en: "高中教師參訪團", l2: "", lang: "zh-Hant" });
  assert.equal(local.warnings.length, 1);
  assert.match(local.warnings[0].zh, /沒有英文名稱/);
  assert.equal(posterContent({ language: "zh", org: { name: "Dun Yang Engineering", name_local: "惇陽工程" } }, i18n).org.lang, "en", "有英文名稱的照舊是英文那一行");
  assert.ok(writtenIn("西澳大學", "zh") && !writtenIn("농촌진흥청", "zh") && !writtenIn("Western", "zh") && !writtenIn("", "ko"));
});

test("主賓：名單上標主賓的人；四位以上寫前兩位加「and N colleagues」，跟簡報封面同一個寫法", () => {
  const g = (name, role = "lead", title = "") => ({ name, title, role });
  const one = posterContent({ language: "en", guests: [g("Simon Kilbane", "lead", "Programme Director"), g("Jane Doe", "member")] }, i18n);
  assert.deepEqual(one.people, [{ name: "Simon Kilbane", title: "Programme Director", lang: "en", photo: null }], "隨行的人不上海報");
  assert.equal(one.more.count, 0);
  const many = posterContent({ language: "ko", guests: [g("김민수"), g("이서연"), g("박지훈"), g("최유진")] }, i18n);
  assert.equal(many.people.length, 2);
  assert.equal(many.people[0].lang, "ko", "韓文名字用韓文的字形排");
  assert.deepEqual([many.more.count, many.more.en, many.more.l2], [2, "and 2 colleagues", "외 2명"]);
  assert.equal(posterContent({ language: "zh", guests: [g("王大明", "lead", "院長")] }, i18n).people[0].lang, "zh-Hant");
});

test("流程的第二語言：自己寫的那一欄要是那個語言的字；固定的區塊用校過的寫法；自己加的區塊沒有就只印英文", () => {
  const visit = {
    language: "ko",
    itinerary: [{ room: "briefing", minutes: 20, location: "" }, { room: "301", minutes: 20 }, { room: "302", minutes: 20 }, { room: "303", minutes: 0 }, { room: "304", minutes: 20 }],
    programme: [
      { start: "14:00", kind: "briefing", title_en: "Welcome and centre overview", title_2nd: "歡迎與中心總體介紹" },
      { start: "14:20", kind: "tour", title_en: "Laboratory visits", title_2nd: "研究室參訪", rooms: [] },
      { start: "15:20", kind: "other", title_en: "Greenhouse walk", title_2nd: "溫室參觀" },
      { start: "15:40", kind: "photo", title_en: "", title_2nd: "단체 사진" },
    ],
  };
  const c = posterContent(visit, i18n);
  assert.deepEqual(c.programme.map((r) => r.l2), [i18n.ko.kind_briefing, i18n.ko.kind_tour, "", "단체 사진"], "預設那一欄是中文，韓國團不能印中文");
  assert.deepEqual(c.programme.map((r) => r.en), ["Welcome and centre overview", "Laboratory visits", "Greenhouse walk", i18n.en.kind_photo]);
  assert.deepEqual(c.programme.map((r) => r.place_en), ["Room 301", "Rooms 301, 302, 304", "", ""], "總體介紹預設在 301；不去的那一間（0 分）不寫");
  assert.equal(c.programme[0].place_l2, "301호");
  assert.equal(c.programme[0].time, "14:00");
  assert.equal(c.warnings.length, 1);
  assert.match(c.warnings[0].en, /Greenhouse walk/);

  const zh = posterContent({ ...visit, language: "zh" }, i18n);
  assert.deepEqual(zh.programme.map((r) => r.l2), ["歡迎與中心總體介紹", "研究室參訪", "溫室參觀", i18n.zh.kind_photo]);
  assert.equal(zh.programme[1].place_l2, "301, 302, 304 室");
  assert.deepEqual(zh.warnings, []);

  // 日文只認有假名的：只有漢字的多半是預設的中文（「綜合討論」不是日文）
  const ja = posterContent({ language: "ja", programme: [{ start: "10:00", kind: "discussion", title_en: "General discussion", title_2nd: "綜合討論" }] }, i18n);
  assert.equal(ja.programme[0].l2, i18n.ja.kind_discussion);
  // 研究室參訪自己帶著房號的就照它
  const own = posterContent({ language: "en", programme: [{ start: "10:20", kind: "tour", title_en: "Laboratory visits", rooms: ["301", "302", "303", "304", "305"] }] }, i18n);
  assert.deepEqual([own.programme[0].place_en, own.programme[0].place_l2], ["Rooms 301–305", "301–305 室"]);
});

test("房號：連號寫成範圍、不連號逐一列", () => {
  assert.equal(roomRange(["301", "302", "303", "304", "305"]), "301–305");
  assert.equal(roomRange(["304", "301"]), "301, 304");
  assert.equal(roomRange(["302", "302"]), "302");
  assert.equal(roomRange([]), "");
});

test("總體介紹預設在哪一間：海報、後台、伺服器三邊同一個值（瀏覽器讀不到 lib/visit.mjs，各存一份）", () => {
  assert.equal(BRIEFING_ROOM, DEFAULT_BRIEFING_LOCATION);
  const admin = readFileSync("public/admin.html", "utf8");
  assert.equal((admin.match(/const BRIEFING_ROOM = "(\d{3})";/) || [])[1], DEFAULT_BRIEFING_LOCATION);
  assert.ok(!/location: "30\d"/.test(admin), "後台新的一場不寫死房號，一律用 BRIEFING_ROOM");
  assert.ok(admin.includes(`placeholder="地點 ${DEFAULT_BRIEFING_LOCATION}"`) && admin.includes(`空白就是 ${DEFAULT_BRIEFING_LOCATION}`), "表上的提示也跟著寫同一間");
});

test("主賓照片：照名字對人（大小寫、標點、多寫的英文名、敬稱都不算），海報上印哪幾位就只找那幾位", () => {
  assert.ok(samePerson("A-Young (Cindy) Lee", "A-Young Lee"), "多寫了英文名");
  assert.ok(samePerson("Prof. Simon Kilbane", "simon kilbane"), "敬稱、大小寫");
  assert.ok(samePerson("Lee A-Young", "A-Young Lee"), "姓名順序");
  assert.ok(!samePerson("Jane Doe", "John Doe"), "只有姓一樣不算");
  assert.ok(!samePerson("Lee", "A-Young Lee"), "只寫姓不算——太容易撞到別人");
  assert.ok(samePerson("陳惠美", "陳 惠美") && !samePerson("陳惠美", "陳惠"), "中文名字整串比");
  const g = (name, role = "lead") => ({ name, role, title: "" });
  assert.deepEqual(posterPeople([g("A"), g("B", "member"), g("C")]).map((x) => x.name), ["A", "C"], "只有主賓");
  assert.deepEqual(posterPeople([g("A"), g("B"), g("C"), g("D")]).map((x) => x.name), ["A", "B"], "四位以上只印前兩位（照片也只找這兩位）");
  const photos = [{ name: "A-Young Lee", key: "guestphotos/2026-12-16-konkuk/found-abc.jpg", w: 360, h: 480 }];
  assert.equal(photoFor("A-Young (Cindy) Lee", photos)?.key, photos[0].key);
  assert.equal(photoFor("Chia-Ching Wu", photos), null);

  const visit = { language: "ko", guests: [{ ...g("A-Young (Cindy) Lee"), title: "Research Professor" }, g("Chia-Ching Wu", "member")], guest_photos: photos };
  const c = posterContent(visit, i18n);
  assert.deepEqual(c.people.map((p) => p.photo), [{ key: photos[0].key, w: 360, h: 480 }], "確認過的那一張跟著人走");
  assert.equal(posterContent({ ...visit, guest_photos: [] }, i18n).people[0].photo, null);
});

test("海報指紋：印了照片的，換了照片要重印；沒印照片的照舊（以前印的那幾張不會突然變成要重印）", () => {
  const base = { date: "2026-12-16", org: { name: "Konkuk University" }, language: "ko", guests: [{ name: "A-Young Lee", role: "lead", title: "Research Professor" }], guest_photos: [{ name: "A-Young Lee", key: "guestphotos/x/found-1.jpg", w: 300, h: 400 }] };
  const plain = posterFingerprint(base, false);
  assert.equal(plain, posterFingerprint({ ...base, guest_photos: [] }, false), "沒印照片：照片換了不影響");
  assert.equal(plain, JSON.stringify(["2026-12-16", "Konkuk University", "", "ko", ["A-Young Lee|Research Professor"], ""]), "跟以前的寫法一模一樣");
  const printed = { ...base, poster: { printed_at: "2026-12-10T02:00:00Z", photos: true, fingerprint: posterFingerprint(base, false, true) } };
  assert.deepEqual(staleOutputs(printed), []);
  const swapped = { ...printed, guest_photos: [{ name: "A-Young Lee", key: "guestphotos/x/up-2.jpg", w: 900, h: 1200 }] };
  const stale = staleOutputs(swapped);
  assert.equal(stale.length, 1);
  assert.match(stale[0].why, /照片/);
  assert.equal(staleOutputs({ ...swapped, poster: { ...printed.poster, photos: false, fingerprint: plain } }).length, 0, "沒印照片的海報：換照片不必重印");
});
