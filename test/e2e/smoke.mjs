/**
 * 瀏覽器冒煙測試（Playwright + Chromium）：主辦端建一次參訪 → 來賓端頁面 → 回覆。
 * 用 file 後端（暫存目錄）與 AI_MOCK。playwright 優先用專案的，沒有就找全域安裝。
 *   node test/e2e/smoke.mjs
 */
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { execSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

// 網頁版簡報（/deck，每一場同一份）：測試用一份假的 deck.json——跟 repo 裡現在放的是哪一版無關
const FAKE_DECK = {
  version: "test", source: { title: "Test master", slides: 4 }, built_at: "2026-10-05T00:00:00.000Z", width: 1920, height: 1080,
  slides: [
    { n: 1, src: 1, img: "assets/deck/test/s01.webp", thumb: "assets/deck/test/t01.webp", title: "Welcome", text: "Welcome" },
    { n: 2, src: 3, img: "assets/deck/test/s02.webp", thumb: "assets/deck/test/t02.webp", title: "Lab 301", text: "Lab 301", media: [{ type: "video", x: 0.25, y: 0.3, w: 0.5, h: 0.5, src: "assets/deck/test/v1.mp4", poster: "assets/deck/test/p02-0.webp" }] },
    { n: 3, src: 4, img: "assets/deck/test/s03.webp", thumb: "assets/deck/test/t03.webp", title: "Thank you", text: "Thank you" },
  ],
  excluded: [{ src: 2, reason: "今日流程（每一場不一樣，來賓專頁上有）" }],
};
const PNG_1PX = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
async function fakeDeck(target) {
  await target.route((u) => u.pathname === "/data/deck.json", (route) => route.fulfill({ contentType: "application/json", body: JSON.stringify(FAKE_DECK) }));
  await target.route((u) => u.pathname.startsWith("/assets/deck/test/"), (route) => (/\.mp4$/.test(route.request().url()) ? route.fulfill({ status: 404, body: "" }) : route.fulfill({ contentType: "image/png", body: PNG_1PX })));
}

// 西澳大學那一場要在「將來」：日期寫死的話，過了那一天「訪前」那幾項檢查就壞了（2026-10-07 當天踩到）
const VISIT_DATE = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
const VID = `${VISIT_DATE}-uwa`;

async function loadPlaywright() {
  try {
    return await import("playwright");
  } catch {
    const g = execSync("npm root -g").toString().trim();
    return import(pathToFileURL(path.join(g, "playwright", "index.mjs")).href).catch(() => import(pathToFileURL(path.join(g, "playwright", "index.js")).href));
  }
}

const tmp = await mkdtemp(path.join(os.tmpdir(), "ghrc-e2e-"));
process.env.STORE_BACKEND = "file";
process.env.STORE_DIR = tmp;
process.env.AI_MOCK = "1";
process.env.DRIVE_MOCK = "1"; // 參訪名單的 Google 試算表存在媒體庫（備份照舊看真的 Google 設定，不受影響）
process.env.ADMIN_TOKEN = "e2e-token";
const { createServer } = await import("../../scripts/dev-server.mjs");
const server = createServer();
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.SITE_URL = base;

const { chromium } = await loadPlaywright();
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
// 資源載入失敗（被擋的 CDN、登入前的 401）不算頁面錯誤；只抓 script 例外與其他 console error
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/i.test(m.text())) errors.push(`console: ${m.text()}`); });
// CDN 資源在沙箱裡可能抓不到：擋掉外部請求，頁面仍須正常運作
await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
await fakeDeck(page);

const check = (cond, msg) => { if (!cond) throw new Error(`FAIL: ${msg}`); console.log(`ok - ${msg}`); };

try {
  // ── 主辦端 ──
  await page.goto(`${base}/admin.html`);
  // 簡報分頁＝網頁版簡報（每一場同一份）：跟「這一場」無關，還沒登入、還沒有任何參訪也看得到
  await page.click('[data-tab="deck"]');
  await page.waitForFunction(() => document.querySelectorAll("#deckThumbs a").length === 3);
  check(/3 頁/.test(await page.textContent("#deckMeta")) && /1 支影片/.test(await page.textContent("#deckMeta")) && /Test master/.test(await page.textContent("#deckMeta")), "the deck tab shows the one web deck: how many slides and videos, and which master it came from");
  check((await page.getAttribute("#deckOpen", "href")) === "/deck" && (await page.textContent("#deckUrl")) === `${base}/deck`, "…with the link to open it, the same for every visit");
  check((await page.getAttribute("#deckThumbs a:nth-child(2)", "href")) === "/deck#2" && /▶/.test(await page.textContent("#deckThumbs a:nth-child(2)")), "a thumbnail opens the deck at that slide, and the video slide is marked");
  check(/原第 2 頁/.test(await page.textContent("#deckExcluded")) && /今日流程/.test(await page.textContent("#deckExcluded")), "…and it lists the master's slides that were left out, and why");
  check((await page.locator("#slideGrid, #pickBtn, #deckBtn, #noDeck, #masterFile").count()) === 0, "no per-visit slide picking or .pptx building any more");
  await page.click('[data-tab="pre"]');
  await page.fill("#token", "e2e-token");
  await page.click("#tokenSave");
  await page.waitForFunction(() => /場參訪/.test(document.getElementById("backendInfo").textContent));
  check(await page.isHidden("#token") && await page.isVisible("#authOk"), "token field is put away after login");
  check(await page.evaluate(() => { try { return !localStorage.getItem("ghrc-admin-token"); } catch (e) { return true; } }), "the admin token is not left sitting in localStorage");
  // 登入一次就好：重新整理不必再貼一次 token（伺服器發的 cookie 記住了）
  await page.reload();
  await page.waitForFunction(() => /場參訪/.test(document.getElementById("backendInfo").textContent));
  check(await page.isHidden("#token") && await page.isVisible("#authOk"), "still signed in after a reload — nothing to paste again");

  // 「＋ 新的一場」：幾小時前沒填完的那一份不自己填進表單（實際回報：「我選了新的一場，但舊的資料還在」），
  // 只說一聲、問要不要帶回來；一小時內的（重新整理、不小心關掉）才直接擺回去
  // 草稿裡的表單一定帶著日期那一格（readForm 整份讀）；存不成一場的那一份就是日期空著的（讀信讀不到哪一天）
  await page.evaluate(() => localStorage.setItem("ghrc-draft:new", JSON.stringify({ id: "new", saved_at: new Date(Date.now() - 3 * 3600e3).toISOString(), fields: { emailText: "Dear Prof. Chang, an email from this morning", form: { org: { name: "Earlier Draft University" }, date: "" } } })));
  await page.reload();
  await page.waitForFunction(() => /有一份還沒存成一場的草稿/.test(document.getElementById("saveInfo").textContent), null, { timeout: 20000 });
  check((await page.inputValue("#emailText")) === "" && (await page.inputValue("#orgName")) === "" && /Earlier Draft University/.test(await page.textContent("#saveInfo")), "a draft from hours ago is offered, not filled into the new visit by itself");
  await page.click("#draftRestore");
  check((await page.inputValue("#orgName")) === "Earlier Draft University" && /this morning/.test(await page.inputValue("#emailText")), "…and “bring it back” puts it into the form");
  page.once("dialog", (d) => d.accept());
  await page.click("#draftDiscard");
  await page.waitForFunction(() => document.getElementById("orgName").value === "" && document.getElementById("emailText").value === "" && !localStorage.getItem("ghrc-draft:new"), null, { timeout: 15000 });
  check(await page.isHidden("#draftRestore"), "…and “discard” empties the form for good");
  // 只有中文名稱、日期也有的那一份（實際回報：「都已經 AI 提取了還沒建新案」——以前只認英文名稱，一直停在草稿）：
  // 擺回表單就直接存成一場，不必再改一格。（剛剛清過草稿，站台記著清掉的時間；比它舊的那一份會被丟掉，所以這一份是剛剛的）
  {
    const before = await page.locator("#visitSelect option").count();
    await page.evaluate(() => localStorage.setItem("ghrc-draft:new", JSON.stringify({ id: "new", saved_at: new Date().toISOString(), fields: { form: { org: { name: "", name_local: "某某國中教師參訪團", type: "school" }, date: "2026-12-03" } } })));
    await page.reload();
    await page.waitForFunction(() => /^2026-12-03-visit/.test(document.getElementById("preStatus").textContent), null, { timeout: 30000 });
    const restoredId = await page.inputValue("#visitSelect");
    check((await page.locator("#visitSelect option").count()) === before + 1 && (await page.inputValue("#orgLocal")) === "某某國中教師參訪團" && (await page.inputValue("#orgName")) === "", `a draft with only a Chinese organisation name and a date becomes a visit as soon as it is put back (${restoredId})`);
    page.once("dialog", (d) => d.accept());
    await page.click("#deleteBtn");
    await page.waitForFunction((n) => document.querySelectorAll("#visitSelect option").length === n, before, { timeout: 30000 });
  }
  // 還沒存成一場（日期空著）就按「AI 擬通告」：不再說「請先選一場參訪」，而是說缺哪一格、跳過去；填好日期、
  // 自己存成一場之後接著把通告擬出來（實際回報：「都已經在進行參訪的分析了，他怎麼還會要我選一場參訪」——
  // 那天早上讀了三次信、查了兩次背景，日期一直空著，一場都沒建成）
  {
    const before = await page.locator("#visitSelect option").count();
    await page.fill("#date", ""); // 自己打的新的一場預設是今天；讀信讀不到哪一天的那一份是空的
    await page.fill("#orgName", "Undated University");
    await page.waitForFunction(() => /還缺參訪日期/.test(document.getElementById("saveInfo").textContent), null, { timeout: 15000 });
    check(true, "an unsaved visit says in the top bar what is still missing before it can be saved");
    await page.click("#noticeBtn");
    await page.waitForFunction(() => /還缺參訪日期/.test(document.getElementById("flash").textContent), null, { timeout: 15000 });
    check(!/請先選一場參訪/.test(await page.textContent("#flash")) && (await page.evaluate(() => document.activeElement?.id)) === "date", "“AI draft notice” on an unsaved visit says the date is missing and jumps to it — not “choose a visit first”");
    await page.fill("#date", "2099-05-06");
    await page.waitForFunction(() => document.getElementById("noticeBody").value.length > 0, null, { timeout: 60000 });
    check((await page.locator("#visitSelect option").count()) === before + 1 && /^2099-05-06-/.test(await page.inputValue("#visitSelect")), "…and once the date is in, the visit saves itself and the notice is drafted without clicking again");
    page.once("dialog", (d) => d.accept());
    await page.click("#deleteBtn");
    await page.waitForFunction((n) => document.querySelectorAll("#visitSelect option").length === n, before, { timeout: 30000 });
  }

  await page.click('[data-tab="pre"]');
  await page.fill("#emailText", `Dear Prof. Chang,\n\nWe would like to visit on ${VISIT_DATE} at 10:00. My colleague Jane Doe <jane@uwa.edu.au> joins me.\n\nSimon Kilbane, University of Western Australia\nsimon@uwa.edu.au`);
  await page.click("#extractBtn");
  // 讀信也跑在背景（一封長信＋附件常常超過一般函式的 10 秒，會變成 504）：按下去先說在讀，輪詢到結果才填表
  await page.waitForFunction(() => /讀信中/.test(document.getElementById("extractInfo").textContent));
  check(true, "AI 抽取 runs in the background instead of holding the request open");
  await page.waitForFunction(() => document.getElementById("orgName").value.length > 0, null, { timeout: 90000 });
  check((await page.textContent("#extractInfo")) === "", "…and the progress line clears once the form is filled");
  check((await page.inputValue("#date")) === VISIT_DATE, "extract fills the date");
  // 主辦端填的是幾點開始、幾點結束（不是「總分鐘」）；長度由這兩個算出來
  check((await page.$("#duration")) === null, "the form no longer asks for a total in minutes");
  await page.fill("#startTime", "10:00");
  await page.fill("#endTime", "12:30");
  await page.waitForFunction(() => /150/.test(document.getElementById("durationInfo").textContent));
  check(true, "the form works out the length from the two times");
  await page.fill("#endTime", "09:00");
  await page.waitForFunction(() => /晚於|later/.test(document.getElementById("durationInfo").textContent));
  check(true, "…and says so when the end is before the start");
  await page.fill("#endTime", "12:30");
  check((await page.locator("#guestTable tbody tr").count()) === 2, "extract lists both guests");
  // 存檔不是一個動作：抽取完就自己建好一場，改網址代碼就跟著改網址（還沒用出去之前）
  await page.waitForSelector("#afterSave:not([hidden])", { timeout: 30000 });
  check((await page.$("#saveBtn")) === null, "no save button — the extracted visit is created by itself");
  await page.fill("#orgCountry", "Australia"); // 英文來信抽不出國家；地圖靠這一欄
  await page.fill("#code", "uwa");
  await page.waitForFunction((v) => document.getElementById("pageLink").textContent.endsWith(v), VID, { timeout: 30000 });
  check(/已存/.test(await page.textContent("#saveInfo")), "it says when it last saved");
  check((await page.locator("#visitSelect option").count()) === 2, "changing the code renames the visit instead of leaving a stray one behind");

  // 名單刪掉一列也要自己存：以前刪一列不會冒 input 事件，畫面刪了、伺服器沒刪，
  // 重新整理或下一次「AI 查訪客背景」那個人又回來（畫面上的「名單 N 人」來自伺服器存完回傳的那一筆）
  await page.click("#addGuest");
  await page.fill("#guestTable tbody tr:last-child td:nth-child(1) input", "Temp Person");
  await page.waitForFunction(() => /名單 3 人/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
  await page.click("#guestTable tbody tr:last-child [data-del-row]");
  await page.waitForFunction(() => /名單 2 人/.test(document.getElementById("progress").textContent), null, { timeout: 30000 });
  check(true, "deleting someone from the guest list saves by itself — they do not come back");

  // 今日流程是自動排的（各研究室在支援人力表上填的分鐘會自己排進來）：訪前不再有「AI 排行程」，
  // 平常只看一份排好的流程；可以改的那張表收在「要改再點開」裡
  check((await page.$("#planBtn")) === null, "the pre-visit tab has no AI scheduling button any more — the labs' own minutes fill the schedule");
  check((await page.locator("#slideGrid").count()) === 0, "there is no slide picker anywhere — every visit uses the same web deck");
  check(/綜合討論/.test(await page.textContent("#programmeView")) && (await page.locator("#programmeView .room").count()) === 5, "the schedule is already laid out to look at: 綜合討論 included, a line per lab under the tour");
  check(!(await page.$eval("#programmeEdit", (d) => d.open)) && !(await page.isVisible("#programmeTable")), "the editable table stays folded away until it is needed");
  await page.click("#programmeEdit summary");
  // 行程只有一張表：每一間幾分鐘就長在「研究室參訪」那一列底下，總體介紹的地點在 briefing 那一列
  check((await page.locator("#programmeTable tr[data-rooms-row]").count()) === 1, "the lab minutes live inside the one schedule table");
  check((await page.inputValue("#programmeTable [data-briefing-location]")) === "301", "briefing room defaults to 301 (the 301 introduction follows right there), on the briefing row itself");
  check((await page.locator("#itinerary input[data-room]").count()) === 5, "one minutes box per lab");
  check(/五間合計 \d+ 分/.test(await page.textContent("#roomsTotal")), "it adds the lab minutes up");
  check((await page.locator("#programmeTable thead th").allTextContents()).every((t) => t !== "頁碼"), "nobody is asked to type slide numbers — the deck works them out");
  {
    // 分鐘一改，後面各段的時間就跟著往後推——**時間是算出來的，不是第二個要填的欄位**
    const before = await page.inputValue("#programmeTable tbody tr:last-child input[type=time]");
    const box = page.locator('#itinerary input[data-room="301"]');
    const minutes = (Number(await box.inputValue()) || 0) + 30;
    await box.fill(String(minutes));
    await page.waitForFunction((was) => document.querySelector("#programmeTable tbody tr:last-child input[type=time]").value !== was, before, { timeout: 15000 });
    check(/流程排了 \d+ 分/.test(await page.textContent("#programmeTotal")), "and says how long the whole thing runs");
    check(await page.evaluate((m) => [...document.querySelectorAll("#programmeView .room")].some((el) => el.textContent === "301" && el.parentElement.textContent.includes(`${m} 分`)), minutes), "the schedule you look at follows the table");
    // 開始時間一改，整排跟著往後推（以前流程停在舊的時間，要一列一列自己改）
    const start = await page.inputValue("#startTime");
    await page.fill("#startTime", "10:30");
    await page.waitForFunction(() => /^10:30–/.test(document.querySelector("#programmeView span").textContent), null, { timeout: 15000 });
    check((await page.inputValue("#programmeTable tbody tr:first-child input[type=time]")) === "10:30", "moving the start time moves the whole programme with it");
    await page.fill("#startTime", start);
    await page.waitForFunction((s) => document.querySelector("#programmeView span").textContent.startsWith(`${s}–`), start, { timeout: 15000 });
  }
  // 進度線：這一場到哪一步了，點一格跳到該做那件事的分頁
  check(/名單 2 人/.test(await page.textContent("#progress")), "the progress line counts the guest list");
  check(/·\s*感謝信/.test(await page.textContent("#progress")), "…and shows what has not been done yet");
  await page.click('#progress [data-go="wrapup"]');
  check(!(await page.isHidden("#tab-wrapup")), "clicking a step jumps to the tab where that step happens");
  await page.click('[data-tab="pre"]');

  const link = await page.textContent("#pageLink");
  check(link === `${base}/${VID}`, `saved visit has page url ${link}`);
  check((await page.$("#deckState")) === null && (await page.locator('#progress [data-go="deck"]').count()) === 0, "the progress line has no deck step: every visit uses the same web deck");

  // 訪前功課：查網路跑在背景（一般函式 10 秒不夠），觸發後輪詢，查完自己出現，不必再按一次
  await page.click("#researchBtn");
  await page.waitForFunction(() => /查資料中/.test(document.getElementById("background").textContent));
  check(true, "researching the visitors runs in the background instead of holding the request open");
  await page.waitForFunction(() => document.querySelectorAll("#background li").length > 0, null, { timeout: 90000 });
  check((await page.textContent("#background")).includes("可能的參訪目的"), "the background card lists the likely purposes of the visit once it finishes");
  // 查背景時順便到主賓的官網個人頁找照片（AI_MOCK 指到 test/fixtures/web 的假網站）：列在第 3 步，按「用這張」才上海報
  await page.waitForFunction(() => document.querySelectorAll("#guestPhotos [data-photo-use]").length === 2, null, { timeout: 30000 });
  check(await page.isVisible("#guestPhotosBox") && /fixture\.invalid/.test(await page.textContent("#guestPhotos")), "background research also finds the principal guest's photos on their official page, and says where they came from");
  check(/還沒有/.test(await page.textContent("#posterPhotos")), "…and the poster step says the photo is still missing until one is confirmed");
  await page.click("#guestPhotos [data-photo-use]");
  await page.waitForFunction(() => document.querySelectorAll("#guestPhotos .gp-pick img").length === 1, null, { timeout: 20000 });
  const withPhoto = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit;
  check(withPhoto.guest_photos?.length === 1 && withPhoto.guest_photos[0].by === "found" && withPhoto.guest_photos[0].w === 360, "“use this one” puts that photo on the visit for the poster");
  check(/都有了/.test(await page.textContent("#posterPhotos")), "…and step 7 says every principal guest has a photo");
  check(!/跑在背景|背景函式/.test(await page.textContent("#tab-pre")), "the pre-visit tab explains waits in plain words, not in terms of how the server is built");

  // 顏色：研究室用那一間的顏色，值來自 public/data/labs.json（不是抄在頁面裡的第二份）
  const hexToRgb = (h) => `rgb(${parseInt(h.slice(1, 3), 16)}, ${parseInt(h.slice(3, 5), 16)}, ${parseInt(h.slice(5, 7), 16)})`;
  const labColor = Object.fromEntries(JSON.parse(await readFile("public/data/labs.json", "utf8")).labs.map((l) => [l.room, hexToRgb(l.color)]));
  const leftEdge = (sel) => page.$eval(sel, (el) => getComputedStyle(el).borderLeftColor);
  check((await page.locator("#subLinks").count()) === 0, "the pre-visit block does not carry the two interaction links");
  // 確認信在「訪前」（寄出去的那封信裡就有來賓專頁網址），感謝信在「後續」；沒有單獨的「信件」分頁
  check((await page.locator("#tab-pre #confirmLetterBtn").count()) === 1, "the confirmation letter lives on the pre-visit tab");
  check((await page.locator("#tab-wrapup #thanksBtn").count()) === 1, "the thank-you letter lives on the wrap-up tab");
  check((await page.locator('[data-tab="post"]').count()) === 0, "there is no separate letters tab any more");
  await page.click('#progress [data-go="pre"]');
  check(!(await page.isHidden("#tab-pre")), "the progress line's 確認信 cell stays on the pre-visit tab");
  await page.click("#confirmLetterBtn");
  // 草擬信件也跑在背景（Claude 寫一整封雙語信同樣超過 10 秒）
  await page.waitForFunction(() => /草擬中/.test(document.getElementById("confirmLetterInfo").textContent));
  await page.waitForFunction(() => document.getElementById("confirmBody").value.length > 0, null, { timeout: 60000 });
  check(true, "confirmation letter drafted in the background");
  check(await page.isVisible("#confirmDue"), "before the visit, the confirmation letter is the one flagged as due");
  check((await page.locator("#confirmRecipients input").count()) === 2, "the confirmation letter has the list in front of it");

  // 暫存：手改過還沒寄出的信、貼進來的那封 email，關掉網頁再打開都還在（以前一關就沒了）
  const draftSaved = page.waitForResponse((r) => r.url().includes("/api/draft") && r.request().method() === "POST", { timeout: 20000 });
  const visitSaved = page.waitForResponse((r) => r.url().endsWith("/api/visits") && r.request().method() === "POST", { timeout: 20000 });
  await page.fill("#confirmBody", (await page.inputValue("#confirmBody")) + "\n\nP.S. 停車請走側門。");
  await draftSaved;
  // 確認信那一格在訪前分頁裡：打字也會觸發這一場的自動存檔。那一次存檔不能把伺服器上剛草擬好的信洗掉
  // （以前會：送回去的是草擬之前的那一份，重新整理之後只有手改過的內文從暫存回來，主旨不見了）
  await visitSaved;
  const drafted = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit.letters?.confirmation;
  check(!!drafted?.subject && !!drafted?.body, "typing into the letter autosaves the visit, and that save leaves the drafted letter on the server");
  await page.reload();
  await page.waitForFunction(() => document.getElementById("emailText").value.includes("Simon Kilbane"), null, { timeout: 30000 });
  check(true, "the pasted email is still there after closing the page — and it followed the visit when the url was renamed");
  check(await page.isVisible("#emailDraftNote"), "…and it says why that text is sitting there");
  await page.waitForFunction(() => document.querySelectorAll("#confirmRecipients input").length === 2);
  await page.waitForFunction(() => /停車請走側門/.test(document.getElementById("confirmBody").value), null, { timeout: 30000 });
  check(true, "a hand-edited letter that was never sent comes back instead of being lost");
  check(await page.isVisible("#confirmDraftNote"), "…and it says so next to the letter");

  // 確認信寄出去之後，**開著舊資料的後台（另一個分頁、另一台電腦）改一個字自動存檔，不能把寄出紀錄洗掉**。
  // 以前會：readForm() 把手上那一份整個送回去，那一份是寄出之前的樣子——寄出紀錄一洗掉，網址又能改名，
  // 寄出去的那個連結就失效。（MAIL_MOCK：不真的打 Gmail，信寫進媒體庫）
  {
    const auth = { authorization: "Bearer e2e-token" };
    const visitOf = async () => (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: auth })).json()).visit;
    const until = async (fn, what) => {
      for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)); }
      throw new Error(`FAIL: timed out waiting for ${what}`);
    };
    const staleCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await staleCtx.addCookies(await page.context().cookies()); // 同一個登入
    const stale = await staleCtx.newPage();
    stale.on("pageerror", (e) => errors.push(`pageerror (stale tab): ${e.message}`));
    await stale.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await stale.goto(`${base}/admin.html`);
    await stale.waitForSelector("#authOk:not([hidden])");
    await stale.selectOption("#visitSelect", VID);
    await stale.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });

    process.env.MAIL_MOCK = "1";
    try {
      page.once("dialog", (d) => d.accept());
      await page.click("#confirmSendBtn");
      // 「已寄給 N 人」一下子就會被重新載入的「已於 … 寄給 N 人」換掉，兩種都算
      await page.waitForFunction(() => /寄給 \d+ 人/.test(document.getElementById("confirmSendInfo").textContent), null, { timeout: 60000 });
    } finally {
      delete process.env.MAIL_MOCK;
    }
    const sent = await visitOf();
    check(!!sent.letters.confirmation?.sent_at && sent.status === "confirmed", "the confirmation letter goes out and the visit records it");
    await page.waitForFunction(() => /✓ 確認信 已寄/.test(document.getElementById("progress").textContent), null, { timeout: 15000 });
    check(true, "…and the progress line ticks it off straight away, not at the next save");

    await stale.focus("#purpose");
    await stale.keyboard.press("End");
    await stale.keyboard.type(" ");
    await until(async () => (await visitOf()).updated_at !== sent.updated_at, "the stale admin tab to autosave");
    const after = await visitOf();
    check(after.letters.confirmation?.sent_at === sent.letters.confirmation.sent_at && after.status === "confirmed", "an autosave from an admin tab opened before the letter went out does not erase the send record");
    await stale.waitForFunction(() => /✓ 確認信 已寄/.test(document.getElementById("progress").textContent), null, { timeout: 15000 });
    check(await stale.isDisabled("#code"), "…and once that tab has saved it shows the letter as sent and the guest-page url as fixed");
    await staleCtx.close();
  }

  // 後續分頁：用打字的逐字稿
  await page.click('[data-tab="wrapup"]');
  await page.selectOption("#visitSelect", VID);
  await page.waitForFunction(() => /名單目前/.test(document.getElementById("cardStatus").textContent)); // 等這一頁載完再打字
  await page.fill("#transcript", "今天校長來，最想看 303 的模擬，問了能不能合作。");
  await page.click("#extractDictationBtn");
  await page.waitForFunction(() => document.getElementById("dRooms").value === "303", null, { timeout: 60000 });
  check(true, "dictation extraction finds room 303");
  // 重點一項一項（明確指示：「輸入簡要說明要分項次，之後由 AI 產生出完整紀錄」）：每一項一個框、前面是項次
  const items = (id) => page.locator(`ol.items[data-for="${id}"] textarea`);
  check((await items("dQuestions").count()) === 1 && (await page.textContent('ol.items[data-for="dQuestions"] .no')) === "1.", "extracted questions show up as numbered items");
  await items("dNotes").first().fill("Homework：思考如何量測接觸不同野生物種");
  await items("dNotes").first().press("End");
  await items("dNotes").first().press("Enter");
  await page.keyboard.type("在生態 app 中加入 ESG");
  check((await items("dNotes").count()) === 2 && (await page.locator('ol.items[data-for="dNotes"] .no').nth(1).textContent()) === "2.", "Enter starts the next numbered item");
  await page.locator('ol.items[data-for="dNotes"] + textarea + button').click(); // ＋ 一項
  check((await items("dNotes").count()) === 3, "＋ 一項 adds an empty item at the end");
  await page.keyboard.press("Backspace"); // 空的那一項按退格就刪掉
  check((await items("dNotes").count()) === 2, "Backspace on an empty item removes it");
  await page.click("#dictationSave");
  await page.waitForFunction(() => document.getElementById("recordText").value.includes("參訪紀錄"), null, { timeout: 60000 });
  const record = await page.inputValue("#recordText");
  check(!(await page.isHidden("#recordBox")) && /交流重點\n1\. Homework：思考如何量測接觸不同野生物種。\n2\. 在生態 app 中加入 ESG。/.test(record), "after saving the points, the AI writes the full record, item for item");
  check(new RegExp(`^一、日期：${VISIT_DATE.slice(0, 4)} 年 ${+VISIT_DATE.slice(5, 7)} 月 ${+VISIT_DATE.slice(8, 10)} 日`, "m").test(record), "…with the date and the rest of the facts taken from the visit");
  check(/重點已存/.test(await page.textContent("#dictationInfo")), "the points are saved");
  await page.locator("#recordText").press("End");
  await page.locator("#recordText").type("補一句。");
  await page.waitForFunction(() => /手改過，已存/.test(document.getElementById("recordInfo").textContent), null, { timeout: 15000 });
  check(true, "editing the full record saves by itself");
  const wrapLinks = await page.textContent("#wrapLinks");
  check(/結束時間一到.*寄一封提醒/s.test(await page.textContent("#tab-wrapup")), "the wrap-up tab promises the reminder arrives by itself at the end of the programme");
  check(wrapLinks.includes("#respond") && !wrapLinks.includes("#email"), "after the visit, the wrap-up tab produces the response link (the on-site email box is gone, so is its link)");
  check((await page.locator("#wrapLinks [data-copy]").count()) === 2, "both links to the guest page are listed in one place");
  check(/訪前就能給/.test(wrapLinks) && /訪後用/.test(wrapLinks), "…each saying when to use it");

  // 動作三：合照與連結放上專屬頁面
  const pngPath = path.join(tmp, "group.png");
  await writeFile(pngPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
  await page.setInputFiles("#photoFiles", pngPath);
  await page.waitForSelector("#photoList img");
  check((await page.textContent("#materialsStatus")).includes("已放上 1 張"), "the photo upload reports back where the work is happening, not only at the top of the page");

  // 縮圖失敗（iPhone 的 HEIC、壞檔）不能沒有反應：退回原檔上傳，狀態列要有交代
  const badPath = path.join(tmp, "broken.jpg");
  await writeFile(badPath, Buffer.from("這不是圖檔，瀏覽器解不開"));
  await page.evaluate(() => (document.getElementById("materialsStatus").textContent = ""));
  await page.setInputFiles("#photoFiles", badPath);
  await page.waitForFunction(() => /已放上 1 張合照/.test(document.getElementById("materialsStatus").textContent), null, { timeout: 20000 });
  check((await page.$$("#photoList img")).length === 2, "a photo the browser cannot decode is uploaded as-is instead of hanging with no feedback");
  await page.click("#photoList [data-remove-photo]:last-of-type");
  await page.waitForFunction(() => document.querySelectorAll("#photoList img").length === 1);
  check(true, "removing a photo takes it off the visit page");

  // HEIC 拖進合照那一格（明確指示：「要能收HEIC」）：沒有副檔名、類型也寫錯（AirDrop、轉寄來的常這樣）——看內容認得出是 HEIC，
  // 轉成 JPEG 才上傳。這一張是 10-bit：舊的 heic2any（libheif 1.10）轉出來是一片雜訊、不報錯，所以看轉出來的顏色（左紅右藍）
  check(!(await page.evaluate(() => performance.getEntriesByType("resource").some((e) => /heic-to/.test(e.name)))), "the HEIC converter (3 MB) is not loaded until a HEIC photo shows up");
  const tenbit = (await readFile("test/fixtures/tenbit.heic")).toString("base64");
  const heicDrop = await page.evaluateHandle((b64) => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], "IMG_2001", { type: "application/octet-stream" }));
    return dt;
  }, tenbit);
  const photoSent = page.waitForRequest((q) => q.method() === "POST" && new URL(q.url()).pathname === "/api/materials" && /"kind":"photo"/.test(q.postData() || ""), { timeout: 60000 });
  await page.dispatchEvent("div:has(> #photoFiles)", "dragover", { dataTransfer: heicDrop });
  await page.dispatchEvent("div:has(> #photoFiles)", "drop", { dataTransfer: heicDrop });
  const sentPhoto = JSON.parse((await photoSent).postData()).data;
  const colors = await page.evaluate(async (url) => {
    const img = new Image();
    img.src = url;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width; c.height = img.height;
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0);
    const at = (x) => [...g.getImageData(Math.round(x * img.width), Math.round(img.height / 2), 1, 1).data].slice(0, 3);
    return { w: img.width, h: img.height, left: at(0.25), right: at(0.75) };
  }, sentPhoto);
  check(sentPhoto.startsWith("data:image/jpeg;base64,") && colors.w === 320 && colors.h === 240, `a HEIC dropped on the photo card, with no extension and the wrong type, goes up as a JPEG (${colors.w}×${colors.h})`);
  check(colors.left[0] > 200 && colors.left[2] < 70 && colors.right[2] > 200 && colors.right[0] < 70, `…and a 10-bit HEIC comes out with its real colours, not noise (left ${colors.left}, right ${colors.right})`);
  await page.waitForFunction(() => document.querySelectorAll("#photoList img").length === 2, null, { timeout: 20000 });
  await page.click("#photoList [data-remove-photo]:last-of-type");
  await page.waitForFunction(() => document.querySelectorAll("#photoList img").length === 1);
  // 拖進卡片的檔案照那一格收什麼分：PDF 拖到簽名簿那一張不會被當成簽名簿照片
  const pdfDrop = await page.evaluateHandle(() => { const dt = new DataTransfer(); dt.items.add(new File(["%PDF-1.4"], "scan.pdf", { type: "application/pdf" })); return dt; });
  await page.dispatchEvent("div.card:has(#signbookFile)", "drop", { dataTransfer: pdfDrop });
  await page.waitForFunction(() => /放不進這種檔案/.test(document.getElementById("flash").textContent), null, { timeout: 10000 });
  check(await page.isHidden("#signbookPreview"), "a PDF dropped on the sign-in book card is turned away instead of becoming the sign-in book photo");

  // 動作五：答應提供給對方的資料——連結（沒寫 https:// 的幫他補上）與檔案（各種格式，原檔名）
  await page.click("#promisedAddLink");
  await page.fill("#promisedList li:last-child .p-title", "Lab 303 papers");
  await page.fill("#promisedList li:last-child .p-url", "scholar.example/303");
  await page.waitForFunction(() => /已存/.test(document.getElementById("promisedInfo").textContent), null, { timeout: 15000 });
  // 網址打在「名稱」那一格、網址那一格空著（實際發生過：iPad 上點「＋ 連結」，游標在名稱那一格）：離開那一格就搬到網址那一格，照樣存
  await page.click("#promisedAddLink");
  await page.fill("#promisedList li:last-child .p-title", "eco.example.org/app");
  await page.locator("#promisedList li:last-child .p-title").blur();
  await page.waitForFunction(() => document.querySelector("#promisedList li:last-child .p-url").value === "https://eco.example.org/app" && /已存/.test(document.getElementById("promisedInfo").textContent), null, { timeout: 15000 });
  const ecoSaved = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit.materials.links.some((l) => l.url === "https://eco.example.org/app");
  check(ecoSaved && !(await page.inputValue("#promisedList li:last-child .p-title")), "a link typed into the name box moves over to the link box and is saved");
  // 中文檔名用 buffer 交給瀏覽器（這台機器上的 Playwright 用路徑選不了中文檔名的檔案；真的瀏覽器選得了）
  await page.setInputFiles("#promisedFiles", { name: "療癒景觀報告.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: Buffer.from("PK\x03\x04 not really a docx") });
  await page.waitForFunction(() => /已放上 1 個/.test(document.getElementById("promisedInfo").textContent), null, { timeout: 20000 });
  check((await page.locator("#promisedList li").count()) === 3 && /療癒景觀報告\.docx/.test(await page.textContent("#promisedList")), "a promised file is uploaded and listed under its original name");
  check((await page.textContent("#promisedList li:first-child .no")) === "1." && (await page.textContent("#promisedList li:last-child .no")) === "3.", "…numbered one by one");
  // 答應提供的照片是 HEIC：對方多半打不開，轉成 JPEG 才放上去（以前只看檔名；Safari 那一條還把 HEIC 原檔照送、被伺服器擋下來）
  await page.setInputFiles("#promisedFiles", { name: "site-visit", mimeType: "application/octet-stream", buffer: await readFile("test/fixtures/card.heic") });
  await page.waitForFunction(() => /已放上 1 個/.test(document.getElementById("promisedInfo").textContent) && document.querySelectorAll("#promisedList li").length === 4, null, { timeout: 60000 });
  check(/site-visit\.jpg/.test(await page.textContent("#promisedList li:last-child")), "a HEIC photo given to the guests is uploaded as a JPEG, even without a .heic name");
  await page.click("#promisedList li:last-child .del");
  await page.waitForFunction(() => document.querySelectorAll("#promisedList li").length === 3, null, { timeout: 15000 });
  // 以前信裡不帶合照，只好把照片一張一張再加進答應提供的資料：合照裡已經有的那一張（檔名一樣）標出來，信裡不另外列
  // （上面拿掉的是第一張，留下來的是 HEIC 轉的那一張：照伺服器上現在那一張的檔名放一張進去）
  const keptPhoto = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit.materials.photos[0];
  await page.setInputFiles("#promisedFiles", { name: keptPhoto.split("/").pop().replace(/^\d+-/, ""), mimeType: "image/png", buffer: await readFile(pngPath) });
  await page.waitForFunction(() => /已放上 1 個/.test(document.getElementById("promisedInfo").textContent) && document.querySelectorAll("#promisedList li").length === 4, null, { timeout: 20000 });
  const dupKey = await page.getAttribute("#promisedList li:last-child", "data-key");
  check((await page.isVisible("#promisedList li:last-child .p-dup")) && /有 1 項跟合照是同一張照片/.test(await page.textContent("#promisedDup")), `a promised photo that is already among the visit photos is marked: the letter links to the album instead (${dupKey})`);

  // 後續分頁的動作五：感謝信——自動帶入當天的簡報、現場合照、參訪時談到的事（明確指示）
  await page.click('[data-tab="wrapup"]');
  await page.selectOption("#visitSelect", VID);
  await page.waitForFunction(() => /專頁上的相簿（1 張）/.test(document.getElementById("autoList").textContent), null, { timeout: 15000 });
  const auto = await page.textContent("#autoList");
  check(/網頁版簡報/.test(auto) && /動作三的重點 \d+ 項/.test(auto), `the thank-you card shows what goes into the letter by itself: the slides, the photos, what was talked about (${auto})`);
  // 照片直接附在信裡要用 Gmail 寄（明確指示：「讓照片直接附在信裡」）；這裡沒接 Gmail，那一行就照實說
  check(/得用 Gmail 寄/.test(auto), "…and says the photos can only go in as attachments when the letter goes out through Gmail");
  await page.click("#thanksBtn");
  await page.waitForFunction(() => document.getElementById("thanksBody").value.includes("what should we be doing better"), null, { timeout: 60000 });
  await page.waitForFunction(() => document.querySelectorAll("#thanksRecipients input").length === 2);
  check(true, "thanks letter drafted with the 請益 wording and 2 recipients");
  const thanks = await page.inputValue("#thanksBody");
  check(thanks.includes("https://scholar.example/303") && new RegExp(`/api/media\\?key=materials/${VID}/\\d+-file\\.docx`).test(thanks), "the letter lists every promised item with a link the guests can open");
  check(thanks.includes(`/${VID}#photos`) && /\/deck\b/.test(thanks) && /Homework/.test(thanks), "the letter brings in the slides, the photos (one album link) and what was talked about, by itself");
  check(!thanks.includes(dupKey) && thanks.includes("https://eco.example.org/app"), "…the photo that is already in the album is not listed twice; the link typed into the name box is");
  await page.click("#promisedDupDrop");
  await page.waitForFunction(() => document.querySelectorAll("#promisedList li").length === 3 && document.getElementById("promisedDup").hidden, null, { timeout: 15000 });
  check(true, "one button takes the duplicate photos off the promised list");
  // 「寄出」兩個字看不出寄給誰：按鈕上直接寫人數，旁邊列出名字
  check(/寄出感謝信（2 位）/.test(await page.textContent("#sendBtn")), "the send button says how many people it is about to write to");
  check(/會寄給：/.test(await page.textContent("#thanksWho")), "…and names them");
  await page.uncheck("#thanksRecipients input:first-child");
  await page.waitForFunction(() => /1 位/.test(document.getElementById("sendBtn").textContent));
  check(true, "unticking someone changes the count before anything is sent");
  await page.check("#thanksRecipients input:first-child");

  // 沒有簽名簿、沒交換名片的場次一樣走完了：標「本次沒有」就不算未完成，提醒也不再催
  await page.check('[data-na="signbook"]');
  await page.waitForFunction(() => /不會再提醒/.test(document.getElementById("flash").textContent));
  await page.click('[data-tab="pre"]');
  check(/簽名簿 本次沒有/.test(await page.textContent("#progress")), "a step marked “not this time” reads that way in the progress line");
  await page.click('[data-tab="wrapup"]');
  await page.waitForFunction(() => document.querySelector('[data-na="signbook"]').checked, null, { timeout: 20000 });
  check(true, "…and it survives leaving the tab");
  await page.uncheck('[data-na="signbook"]');
  await page.waitForFunction(() => /還要做/.test(document.getElementById("flash").textContent));

  // ── 後續分頁的動作二：拍名片 → AI 讀 → 確認後併進這場的名單（拍名片是現場的事，跟簽名簿放一起）──
  await page.click('[data-tab="wrapup"]');
  // 已經轉好、存過的口述要載回來：以前重新整理就一片空白，看起來像東西掉了
  await page.waitForFunction(() => document.getElementById("transcript").value.length > 0, null, { timeout: 20000 });
  check((await page.inputValue("#transcript")).includes("校長") && (await page.inputValue("#dRooms")) === "303", "the dictation already saved for this visit is shown again, not blank");
  check((await page.locator('#tab-data #cardFiles').count()) === 0 && (await page.locator('#tab-wrapup #cardFiles').count()) === 1, "photographing cards sits with the visit-day steps, not in the archive tab");
  await page.waitForFunction(() => document.getElementById("cardStatus").textContent.includes("名單目前"));
  const guestsBefore = Number(/名單目前 (\d+) 人/.exec(await page.textContent("#cardStatus"))[1]);
  await page.setInputFiles("#cardFiles", pngPath);
  await page.waitForSelector("#cardTable:not([hidden]) tbody tr", { timeout: 60000 });
  check((await page.locator("#cardTable tbody tr").count()) >= 1, "a photographed card is read into an editable row");
  await page.click("#cardSave");
  await page.waitForFunction(() => /加了 \d+ 人/.test(document.getElementById("cardSaveInfo").textContent));
  await page.waitForFunction((n) => new RegExp(`名單目前 ${n + 1} 人`).test(document.getElementById("cardStatus").textContent), guestsBefore);
  check((await page.locator("#cardList img").count()) === 1, "the card photo is kept with the visit and the person is on the guest list");
  // HEIC（iPhone、iPad 拍的）：Chrome 解不開，先在瀏覽器裡轉成 JPEG 再送（實際回報：名片選了 HEIC，讀出 0 個人）
  const heicSent = page.waitForRequest((q) => q.method() === "POST" && new URL(q.url()).pathname === "/api/cards" && (q.postData() || "").includes('"image"'));
  await page.setInputFiles("#cardFiles", "test/fixtures/card.heic");
  check(JSON.parse((await heicSent).postData()).image.startsWith("data:image/jpeg;base64,"), "a HEIC card photo is turned into a JPEG in the browser before it is sent");
  await page.waitForFunction(() => /讀出 \d+ 個人，請逐欄確認/.test(document.getElementById("cardStatus").textContent), null, { timeout: 60000 });
  check(true, "…and the card is read like any other photo");

  // ── 資料分頁：訪客來自哪裡（世界地圖）──
  // 一個單位一個點，落在那個學校或公司所在的地方（明確指示：「點要能縮小到學校或公司，不要佔了整個國家」）。
  // 位置是打開這一頁時自己去查的（AI_MOCK 把西澳大學放在伯斯），查好地圖自己更新
  await page.click('[data-tab="data"]');
  await page.waitForFunction(() => document.querySelectorAll("#worldMap [data-cluster]").length > 0, null, { timeout: 30000 });
  check(/1 個國家 · 1 個單位/.test(await page.textContent("#mapSummary")), `the data tab maps where visitors came from, one dot per institution (${await page.textContent("#mapSummary")})`);
  check((await page.textContent("#mapNote")) === "", "…with nothing quietly dropped for want of a country name");
  await page.waitForFunction(() => /伯斯/.test(document.querySelector("#worldMap [data-cluster]")?.getAttribute("aria-label") || ""), null, { timeout: 30000 });
  const perth = await page.evaluate(() => { const c = document.querySelector("#worldMap circle.dot"); return { x: Number(c.getAttribute("cx")), y: Number(c.getAttribute("cy")) }; });
  check(Math.abs(perth.x - (115.82 + 180) * 2) < 0.5 && Math.abs(perth.y - (90 + 31.98) * 2) < 0.5, `…and the institution's dot sits on its city (Perth), not on the middle of the country (${perth.x.toFixed(1)}, ${perth.y.toFixed(1)})`);
  check(/^University of Western…?$/.test((await page.textContent("#worldMap text.lbl")).trim()), `…labelled with the institution's name, cut between words when too long (${await page.textContent("#worldMap text.lbl")})`);
  await page.click("#worldMap [data-cluster] circle.hit");
  await page.waitForFunction(() => document.querySelectorAll("#mapVisits [data-visit]").length === 1);
  check(/伯斯/.test(await page.textContent("#mapVisits")), "clicking the dot lists that institution's visits and where it is");
  await page.click(`#mapVisits [data-visit="${VID}"]`);
  await page.waitForFunction(() => !document.getElementById("visitDetail").hidden && /Western Australia/.test(document.getElementById("detailTitle").textContent));
  check(true, "…and each one opens that visit's record");

  // 放大縮小：＋ 放大一倍、全圖回到整張世界地圖；放大之後換細的海岸線
  const viewW = () => page.evaluate(() => Number(document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ")[2]));
  check((await page.isDisabled("#mapReset")) && (await viewW()) === 720, "the map starts on the whole world");
  await page.click("#mapIn");
  await page.click("#mapIn");
  await page.waitForFunction(() => Number(document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ")[2]) === 180);
  check(true, "＋ zooms in");
  await page.waitForFunction(() => (document.querySelector("#worldMap .wm-land-detail").getAttribute("d") || "").length > 100000 && document.querySelector("#worldMap .wm-land-detail").getAttribute("display") === "inline", null, { timeout: 30000 });
  check((await page.getAttribute("#worldMap .wm-land:not(.wm-land-detail)", "display")) === "none", "…and once zoomed in, the finer coastline takes over");
  const viewBox = () => page.evaluate(() => document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ").map(Number));
  const mapBox = await page.locator("#worldMap svg").boundingBox();
  const beforeDrag = await viewBox();
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(mapBox.x + mapBox.width / 2 + 120, mapBox.y + mapBox.height / 2 + 30, { steps: 6 });
  await page.mouse.up();
  const afterDrag = await viewBox();
  check(afterDrag[0] < beforeDrag[0] && afterDrag[2] === beforeDrag[2], `once zoomed in, dragging moves the map (x ${beforeDrag[0].toFixed(1)} → ${afterDrag[0].toFixed(1)})`);
  await page.keyboard.down("Control"); // 觸控板雙指撐開，瀏覽器送的就是 ctrl＋滾輪
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await page.waitForFunction((w) => Number(document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ")[2]) < w, afterDrag[2]);
  check(true, "…and a trackpad pinch zooms further in");
  await page.click("#mapReset");
  await page.waitForFunction(() => Number(document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ")[2]) === 720);
  check((await page.getAttribute("#worldMap .wm-land:not(.wm-land-detail)", "display")) === "inline", "全圖 goes back to the whole world");
  // 還在整張世界地圖時，一般滾輪是捲頁面，不會被地圖吃掉
  const scrolled = await page.evaluate(() => window.scrollY);
  await page.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
  await page.mouse.wheel(0, 200);
  await page.waitForFunction((y) => window.scrollY > y, scrolled, { timeout: 5000 }).catch(() => {});
  check((await viewW()) === 720 && (await page.evaluate(() => window.scrollY)) > scrolled, "on the whole-world map, the scroll wheel scrolls the page instead of zooming");

  // 靠得太近的點合成一顆帶數字的：點下去放大；同一個城市、放到最大還是疊在一起的，點下去就列出那幾個單位
  {
    const auth = { authorization: "Bearer e2e-token", "content-type": "application/json" };
    const mk = async (name, date, code) => (await (await fetch(`${base}/api/visits`, { method: "POST", headers: auth, body: JSON.stringify({ org: { name, country: "Taiwan", type: "university" }, date, code, start_time: "10:00", end_time: "11:30" }) })).json()).visit.visit_id;
    const ids = [await mk("National Taiwan University", "2025-03-01", "ntu"), await mk("惇陽工程顧問有限公司", "2025-04-01", "dunyang")];
    // 同一家公司早一點的另一場：這次英文名稱寫英文、中文寫在在地名稱（實際發生過：拼法不一樣就被算成兩個單位）
    ids.push((await (await fetch(`${base}/api/visits`, { method: "POST", headers: auth, body: JSON.stringify({ org: { name: "Dun Yang Engineering Consultants Co., Ltd.", name_local: "惇陽工程顧問有限公司", country: "Taiwan", type: "enterprise" }, date: "2024-12-01", code: "dunyangen", start_time: "10:00", end_time: "11:30" }) })).json()).visit.visit_id);
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="data"]');
    const twGroup = () => page.evaluate(() => [...document.querySelectorAll("#worldMap [data-cluster]")].findIndex((g) => /National Taiwan University/.test(g.getAttribute("aria-label")) && /惇陽/.test(g.getAttribute("aria-label"))));
    // 等位置查好（AI_MOCK 兩個都在臺北）：查好之前兩個都放在臺灣的國家位置，那時候點下去是直接列出來，不是放大
    const taipeiX = (121.54 + 180) * 2;
    await page.waitForFunction((x) => [...document.querySelectorAll("#worldMap [data-cluster]")].some((g) => /National Taiwan University/.test(g.getAttribute("aria-label")) && /惇陽/.test(g.getAttribute("aria-label")) && g.querySelector("text.count")?.textContent === "2" && Math.abs(Number(g.querySelector("circle.dot").getAttribute("cx")) - x) < 0.1), taipeiX, { timeout: 60000 });
    check(true, "two institutions in the same city show as one dot with a 2 on the whole-world map, sitting on that city");
    await page.click(`#worldMap [data-cluster="${await twGroup()}"] circle.hit`);
    await page.waitForFunction(() => Number(document.querySelector("#worldMap svg").getAttribute("viewBox").split(" ")[2]) < 100);
    check(!/National Taiwan University/.test(await page.textContent("#mapVisits")), "clicking the numbered dot zooms in to it (instead of listing them right away)");
    await page.click(`#worldMap [data-cluster="${await twGroup()}"] circle.hit`);
    await page.waitForFunction(() => document.querySelectorAll("#mapVisits [data-place]").length === 2);
    check(/National Taiwan University/.test(await page.textContent("#mapVisits")) && /惇陽工程顧問有限公司/.test(await page.textContent("#mapVisits")), "…and when they are still on top of each other, clicking again lists both institutions");
    check(await page.evaluate(() => [...document.querySelectorAll("#mapVisits [data-place]")].some((d) => /惇陽/.test(d.textContent) && d.querySelectorAll("[data-visit]").length === 2)), "…and the same company spelled two ways in English is one institution with both its visits");
    await page.click("#mapReset");
    for (const id of ids) await fetch(`${base}/api/visits?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: auth });
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="data"]');
    await page.waitForFunction(() => /1 個單位/.test(document.getElementById("mapSummary").textContent), null, { timeout: 30000 });
  }

  // 圓點是「螢幕上幾個像素」，不是地圖座標：地圖畫得越大，點在地圖上越小，
  // 不然把地圖拉大之後整個韓國還是被一個點蓋住
  const dot = () => page.evaluate(() => {
    const c = document.querySelector("#worldMap circle.dot");
    const svg = document.querySelector("#worldMap svg");
    const [, , w] = svg.getAttribute("viewBox").split(" ").map(Number);
    const r = Number(c.getAttribute("r"));
    return { r, px: (r * svg.getBoundingClientRect().width) / w };
  });
  const narrow = await dot();
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.waitForFunction((r) => Number(document.querySelector("#worldMap circle.dot").getAttribute("r")) < r, narrow.r, { timeout: 15000 });
  const wide = await dot();
  check(wide.r < narrow.r && Math.abs(wide.px - narrow.px) < 1, `dots shrink on the map as the map grows, staying the same size on screen (${narrow.px.toFixed(1)}px → ${wide.px.toFixed(1)}px)`);
  await page.setViewportSize({ width: 1100, height: 900 });

  // 匯入以前的參訪（系統上線之前的紀錄；明確要求：「把所有參訪者加入中心首頁地圖，以及主辦端網頁資料地圖中」）：
  // 選檔 → AI 讀（AI_MOCK 照欄名讀）→ 先列出來給人看 → 勾好才寫進去；匯入之後清單與地圖跟著更新
  {
    const { pastVisitsXlsx } = await import("../fixtures/past-visits.mjs");
    await page.setInputFiles("#importFile", { name: "GHRC-參訪名單.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await pastVisitsXlsx() });
    await page.waitForSelector("#importBox:not([hidden]) #importTable tbody tr", { timeout: 60000 });
    check((await page.locator("#importTable tbody tr").count()) === 4 && (await page.locator("#importTable [data-import]").count()) === 3, "importing an old visitor list shows every row first; the one without a date cannot be ticked");
    check(/原表同一列拆出來的，算同一場/.test(await page.textContent("#importTable")) && /2024-01-08/.test(await page.textContent("#importTable")), "…the row with two universities is split in two (counted as one visit), with the Excel date read as a date");
    check((await page.textContent("#importGo")) === "匯入 3 筆" && !/佐臻/.test(await page.textContent("#visitsTable")), "…and nothing is written until “import” is pressed");
    // 明確指示：「每一次有增加再自動加入」——匯入時順便存成 Google 試算表，預設勾著
    check((await page.isVisible("#importLinkRow")) && (await page.isChecked("#importLink")), "…with “also save it as a Google Sheet” ticked, so rows added there later come in by themselves");
    await page.click("#importTable tbody tr:nth-child(3) [data-import]");
    check((await page.textContent("#importGo")) === "匯入 2 筆", "…unticking a row takes it out");
    await page.click("#importTable tbody tr:nth-child(3) [data-import]");
    // 這一次先不存成 Google 試算表（正式站第一次就是這樣：匯入成功、Google 那一步因為授權過期沒做成）
    await page.uncheck("#importLink");
    await page.click("#importGo");
    await page.waitForFunction(() => /匯入了 3 筆/.test(document.getElementById("importInfo").textContent), null, { timeout: 30000 });
    check(await page.isHidden("#importBox"), "…after importing, the preview goes away");
    await page.waitForFunction(() => /佐臻/.test(document.getElementById("visitsTable").textContent));
    await page.waitForFunction(() => /4 個國家 · 4 個單位 · 3 場/.test(document.getElementById("mapSummary").textContent), null, { timeout: 30000 });
    check(true, `the imported visits are on the map; the two universities from one row count as one visit (${await page.textContent("#mapSummary")})`);
    check(await page.isHidden("#listBox"), "…not linked to a Google Sheet yet when that box was unticked");
    // 同一份再選一次：都已經有了，沒有東西可以匯入，但還是可以「只存成 Google 試算表」
    await page.setInputFiles("#importFile", { name: "GHRC-參訪名單.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: await pastVisitsXlsx() });
    await page.waitForFunction(() => document.getElementById("importGo").textContent === "只存成 Google 試算表", null, { timeout: 60000 });
    check((await page.locator("#importTable [data-import]").count()) === 0 && !(await page.isDisabled("#importGo")), "picking the same list again: nothing left to import, but it can still be saved as a Google Sheet");
    await page.click("#importGo");
    await page.waitForSelector("#listBox:not([hidden])", { timeout: 30000 });
    check(/GHRC 參訪名單/.test(await page.textContent("#listInfo")) && /每十五分鐘/.test(await page.textContent("#listInfo")), `…and the list is now a Google Sheet the system keeps watching (${await page.textContent("#listInfo")})`);
    // 有人在那份試算表裡加了一列：「現在就看一次」（平常是每十五分鐘自己看、打開這一頁也看一次）
    {
      const { mockSheetWrite } = await import("../../netlify/lib/drive.mts");
      const list = await (await fetch(`${base}/api/visit-list`, { headers: { authorization: "Bearer e2e-token" } })).json();
      await mockSheetWrite(list.file_id, new Uint8Array(await pastVisitsXlsx({ extra: [[4, 45930, "國際", "日本", "日本千葉大學園藝學院", "山田太郎教授", "", "園藝療法交流"]] })));
      await page.click("#listSync");
      await page.waitForFunction(() => /從名單加了 1 筆/.test(document.getElementById("listNote").textContent), null, { timeout: 60000 });
      await page.waitForFunction(() => /日本千葉大學園藝學院/.test(document.getElementById("visitsTable").textContent), null, { timeout: 30000 });
      // 名單那一行是清單畫完之後才去重讀的（loadDataTab 不等它），CI 上慢一點就會比清單晚一拍——等它，不要當場比
      await page.waitForFunction(() => /上一次加了 1 筆/.test(document.getElementById("listInfo").textContent), null, { timeout: 30000 });
      check(true, "a row added to the Google Sheet comes in on its own, and the list line says so");
    }
    await page.click("#visitsTable tr:has-text('佐臻')");
    await page.waitForFunction(() => /匯入/.test(document.getElementById("summary").textContent));
    check(/王大明副總經理/.test(await page.textContent("#summary")), "an imported visit shows what the original row said");
    // 公開頁上的說明：匯入時帶原表的，後台可以補英文、打完自己存
    check((await page.inputValue("#pubNoteZh")) === "參訪 303 與 304" && (await page.inputValue("#pubPeopleZh")) === "王大明副總經理", "…and what the public Visits page will say about it, taken from the original row");
    await page.fill("#pubNoteEn", "Visited laboratories 303 and 304.");
    await page.waitForFunction(() => /已存/.test(document.getElementById("pubInfo").textContent), null, { timeout: 15000 });
    const pubLog = await (await fetch(`${base}/api/visit-log`)).json();
    check(pubLog.visits.some((e) => e.note.en === "Visited laboratories 303 and 304."), "the English text typed in the admin is on the public visit log");
    const auth = { authorization: "Bearer e2e-token" };
    const imported = (await (await fetch(`${base}/api/visits`, { headers: auth })).json()).visits.filter((v) => v.imported);
    for (const v of imported) await fetch(`${base}/api/visits?id=${encodeURIComponent(v.visit_id)}`, { method: "DELETE", headers: auth });
    const { getStore } = await import("../../netlify/lib/store.mts");
    await getStore().deleteMedia("sync/visit-list.json"); // 後面的測試從還沒連上名單的樣子開始
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="data"]');
    await page.waitForFunction(() => /1 個國家 · 1 個單位/.test(document.getElementById("mapSummary").textContent), null, { timeout: 30000 });
  }

  // 一次性設定都收在「設定」分頁
  await page.click('[data-tab="settings"]');
  await page.waitForFunction(() => document.querySelectorAll("#statusList li").length > 0, null, { timeout: 30000 });
  check((await page.locator("#statusList li").count()) >= 6, "the settings tab says which external services are wired up");
  check(/後續提醒/.test(await page.textContent("#statusList")), "…including whether the wrap-up reminder can be sent");
  // Google（備份、名單、寄信共用那一組）：連上了沒寫在上面那一行；這裡沒有 OAuth 用戶端，所以是「未設定」、沒有那顆按鈕，也沒有「授權過期」那一條
  check(/Google（Drive 備份、參訪名單、寄信）/.test(await page.textContent("#googleInfo")) && /未設定/.test(await page.textContent("#googleInfo")) && (await page.isHidden("#googleConnect")) && (await page.isHidden("#googleWarn")) && (await page.isHidden("#googleHelp")), "…and whether Google (backups, the visitor list, mail) is connected, with no reconnect button when there is no OAuth client");
  {
    // Google 說 redirect_uri_mismatch＝網站用的那一個 OAuth 用戶端沒有登記導回來的網址（實際踩過：主控台裡不只一個用戶端，加錯了一個）。
    // 有用戶端、還沒連上的時候，寫出是哪一個（ID 開頭）、要登記哪一條，可以直接複製
    process.env.GOOGLE_CLIENT_ID = "123456789012-e2eclientabcdef.apps.googleusercontent.com";
    process.env.GOOGLE_CLIENT_SECRET = "e2e-client-secret";
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="settings"]');
    await page.waitForFunction(() => !document.getElementById("googleHelp").hidden, null, { timeout: 15000 });
    await page.click("#googleHelp summary");
    const help = { hint: await page.textContent("#googleClientHint"), from: await page.textContent("#googleClientFrom"), uri: await page.textContent("#googleRedirectUri") };
    check(help.hint === "123456789012-e2eclie…" && help.from === "GOOGLE_CLIENT_ID" && help.uri === `${base}/api/google-auth` && (await page.isVisible("#googleCopyUri")), `with an OAuth client but no connection, settings say which client the site uses and the exact redirect URI to register (${JSON.stringify(help)})`);
    check(!(await page.textContent("#googleHelp")).includes("e2e-client-secret") && !(await page.textContent("#googleHelp")).includes("apps.googleusercontent.com"), "…showing only the start of the client ID, never the secret");
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="settings"]');
    await page.waitForFunction(() => document.getElementById("googleHelp").hidden && /未設定/.test(document.getElementById("googleInfo").textContent), null, { timeout: 15000 });
  }
  check(/不會寄|現在寄到/.test(await page.textContent("#reminderInfo")), "the settings tab says where the wrap-up reminder would go");
  await page.fill("#reminderTo", "wrapup@ntu.edu.tw");
  await page.locator("#senderDefault").focus(); // blur → change
  await page.waitForFunction(() => /已存/.test(document.getElementById("reminderInfo").textContent), null, { timeout: 15000 });
  check(true, "…and the address saves itself like every other setting");
  check(!(await page.textContent("#statusList")).includes("e2e-signal"), "…without ever showing the keys themselves");
  check((await page.$("#masterRow")) === null && !/母簡報/.test(await page.textContent("#statusList")), "settings no longer asks for a master deck — the web deck is built from the one on Drive");

  // 別台電腦早就建成一場、這台還留著的那一份「新的一場」草稿（實際回報：手機上留著一封早就建成一場的來信）：
  // 站台說那一格已經清掉了、這一份比它舊，就丟掉——選「＋ 新的一場」是乾淨的
  await page.click('[data-tab="pre"]');
  await page.evaluate(() => localStorage.setItem("ghrc-draft:new", JSON.stringify({ id: "new", saved_at: new Date(Date.now() - 2 * 86400e3).toISOString(), fields: { emailText: "Dear Professor Chang, we have just arrived in Taipei.", form: { org: { name: "Stale Copy University" } } } })));
  const newDraftRead = page.waitForResponse((r) => r.url().includes("/api/draft?id=new") && r.request().method() === "GET", { timeout: 15000 });
  await page.selectOption("#visitSelect", "");
  await newDraftRead;
  await page.waitForFunction(() => document.getElementById("preStatus").textContent === "" && !localStorage.getItem("ghrc-draft:new"), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(500); // 載完之後才把暫存擺回去（applyDraft）：等它跑完再看
  const slot = await (await fetch(`${base}/api/draft?id=new`, { headers: { authorization: "Bearer e2e-token" } })).json();
  const seen = await page.evaluate(() => ({ email: document.getElementById("emailText").value.slice(0, 40), org: document.getElementById("orgName").value, offer: !document.getElementById("draftRestore").hidden, local: (localStorage.getItem("ghrc-draft:new") || "").slice(0, 80), select: document.getElementById("visitSelect").value }));
  check(!seen.email && !seen.org && !seen.offer && !seen.local, `a stale copy left on this device after the draft was finished elsewhere is thrown away, not brought back (${JSON.stringify({ ...seen, server: { draft: !!slot.draft, saved_at: slot.draft?.saved_at, cleared_at: slot.cleared_at } })})`);

  // 換一場的時候，上一場的分頁可能還在重新整理（慢一點的機器、網路）：它跑完才擺暫存，那時候手上的還是上一場的——
  // 上一場貼的信不能因此填進新的這一場（CI 上抓到的）。讀「新的一場」的暫存慢兩秒，讓上一場的重新整理先跑完
  await page.selectOption("#visitSelect", VID);
  await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });
  await page.fill("#emailText", "Leftover email that belongs to the previous visit");
  await page.route(/\/api\/draft\?id=new/, async (route) => { await new Promise((r) => setTimeout(r, 2000)); await route.continue(); });
  await page.click('[data-tab="wrapup"]');
  await page.click('[data-tab="pre"]');
  await page.selectOption("#visitSelect", "");
  await page.waitForTimeout(3500);
  await page.unroute(/\/api\/draft\?id=new/);
  check((await page.inputValue("#emailText")) === "", `switching visits while the previous tab is still reloading does not carry its pasted email into the new visit (${await page.inputValue("#emailText")})`);
  await page.selectOption("#visitSelect", VID);
  await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });
  await page.waitForFunction(() => /Leftover email/.test(document.getElementById("emailText").value), null, { timeout: 15000 });
  check(true, "…and that email is still waiting under the visit it belongs to");
  await page.fill("#emailText", "");

  // 建錯的那一場：直接刪掉（不必先想「要不要存」）
  await page.click('[data-tab="pre"]');
  await page.selectOption("#visitSelect", "");
  await page.waitForFunction(() => document.getElementById("preStatus").textContent === "" && document.getElementById("orgName").value === ""); // 表單真的空了才打字
  const beforeDelete = await page.locator("#visitSelect option").count();
  await page.fill("#orgName", "Typo Institute");
  await page.waitForFunction((n) => document.querySelectorAll("#visitSelect option").length === n + 1, beforeDelete, { timeout: 30000 });
  check(true, "typing an organisation name is enough to create the visit");
  await page.fill("#date", "2026-08-01"); // 一場已經過去的參訪（網址還沒用出去，日期改了就換一個 visit_id）
  await page.waitForFunction(() => /^2026-08-01/.test(document.getElementById("preStatus").textContent), null, { timeout: 30000 });
  const typoId = await page.inputValue("#visitSelect");

  // 「以前做過的參訪」：列在訪前分頁底下，點一列就把全站的「這一場」切過去
  await page.waitForFunction(() => document.querySelectorAll('#pastVisits [data-past]').length > 0);
  check((await page.locator(`#pastVisits [data-past="${VID}"]`).count()) === 1, "past visits are listed at the bottom of the pre-visit tab");
  check(!/選了 \d+ 頁|沒選頁/.test(await page.textContent("#pastVisits")), "…without a slide count: every visit uses the same web deck");
  check(/同類/.test(await page.textContent("#pastVisits")), "…and marking the ones of the same organisation type");
  // 等的是「畫面真的換過去了」（#preStatus 由 fillForm 寫），不是下拉的值——切換是非同步的
  await page.click(`#pastVisits [data-past="${VID}"]`);
  await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });
  check((await page.inputValue("#visitSelect")) === VID, "clicking one pulls it up as the current visit");

  // 跑得久的 AI 做完時，人可能已經切去看別場了——那一份結果不屬於畫面上這一場，要丟掉。
  // （實際發生過：西澳大學那一場上面掛著另一個單位的背景研判，而且 saveVisit() 直接存了進去。）
  {
    await page.click("#researchBtn");
    await page.waitForFunction(() => /查資料中/.test(document.getElementById("background").textContent));
    // selectVisit.seq 是在 change 當下就加一的，所以這裡只要「按得到」就夠，不必等載入跑完
    await page.selectOption("#visitSelect", typoId);
    await page.waitForFunction(() => /換了一場/.test(document.getElementById("flash").textContent), null, { timeout: 60000 });
    check(true, "a background lookup that finishes after you switch visits says so instead of landing on the wrong one");
    await page.waitForFunction((id) => document.getElementById("preStatus").textContent === id, typoId, { timeout: 30000 });
    check((await page.locator("#background li").count()) === 0, "…and the visit you switched to is not left showing someone else's research");
    const moved = await (await fetch(`${base}/api/visits?id=${encodeURIComponent(typoId)}`, { headers: { authorization: "Bearer e2e-token" } })).json();
    check(!moved.visit?.background?.org_profile, "…and nothing was written to it on the server either");
    await page.click(`#pastVisits [data-past="${VID}"]`);
    await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });
  }

  // 一打開後台不該看到上一次那一場的資料：停在今天或接下來最近的一場，過去的不自己跳出來
  await page.reload();
  await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, VID, { timeout: 30000 });
  check(true, "opening the admin lands on the next visit, not on the one that already happened");
  await page.click(`#pastVisits [data-past="${typoId}"]`); // 過去那一場要自己點才會出現
  await page.waitForFunction((id) => document.getElementById("preStatus").textContent === id, typoId, { timeout: 30000 });
  page.once("dialog", (d) => d.accept());
  await page.click("#deleteBtn");
  await page.waitForFunction((n) => document.querySelectorAll("#visitSelect option").length === n, beforeDelete, { timeout: 30000 });
  check(await page.isHidden("#afterSave"), "and deleting it clears the form");

  // ── 支援人力表：各研究室自己填「那一場誰接待、共需幾分鐘」──
  {
    const auth = { authorization: "Bearer e2e-token" };
    const visitOf = async (id) => (await (await fetch(`${base}/api/visits?id=${encodeURIComponent(id)}`, { headers: auth })).json()).visit;
    const until = async (fn, what) => {
      for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)); }
      throw new Error(`FAIL: timed out waiting for ${what}`);
    };
    // 連結**自動產生**：打開設定就有，不必先按什麼
    const key = (await (await fetch(`${base}/api/settings`, { headers: auth })).json()).settings.rota_key;
    check(/^[a-z0-9]{24}$/.test(key), "the rota link exists without anyone having to make it");
    const rota = await (await fetch(`${base}/api/rota?key=${key}`)).json();
    const target = rota.visits.find((v) => !v.past && v.stops.length);
    const id = target.visit_id;
    const room = target.stops[0].room;

    // 後台另一個分頁先開著這一場——手上的資料是老師填之前的樣子（等一下在這裡改一個字觸發自動存檔）
    const hostCtx = await browser.newContext({ viewport: { width: 1100, height: 900 } });
    await hostCtx.addCookies(await page.context().cookies()); // 同一個登入（另一台機器上開著的後台也一樣）
    const host = await hostCtx.newPage();
    await host.goto(`${base}/admin.html`);
    await host.waitForSelector("#authOk:not([hidden])");
    await host.selectOption("#visitSelect", id);
    await host.waitForFunction((v) => document.getElementById("preStatus").textContent === v, id, { timeout: 30000 });

    await page.goto(`${base}/rota?key=${key}`);
    await page.waitForFunction(() => document.querySelectorAll("#rows section").length > 0, null, { timeout: 30000 });
    // 簡單明瞭（明確指示）：每一間只有兩格——接待人員、共需幾分鐘；不再問「方便的時段」
    const row = page.locator(`#rows section[data-rota-visit="${id}"]`);
    check((await row.locator(".rota-cell").first().locator("input").count()) === 2 && (await page.locator('[data-field="hours"]').count()) === 0, "each lab fills in just two things: who will host, and how many minutes");
    check(/接待人員/.test(await page.textContent("header")) && /共需幾分鐘/.test(await page.textContent("header")), "…and the one line on top says exactly that");
    {
      // 老師多半是從 LINE 點連結、用手機填（實際回報：手機上整頁比螢幕寬，右邊那一欄與字尾被切掉）：
      // 一間一列、不必左右捲，格子的字至少 16px（看得清楚；iPhone 點下去也不會自己放大）
      const phone = await browser.newContext({ viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
      const mp = await phone.newPage();
      await mp.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
      await mp.goto(`${base}/rota?key=${key}#${id}`);
      await mp.waitForSelector(`#rows section[data-rota-visit="${id}"] .rota-cell`, { timeout: 30000 });
      const fit = await mp.evaluate((vid) => {
        const grid = document.querySelector(`section[data-rota-visit="${vid}"] .rota-grid`);
        const words = [...grid.querySelectorAll(".rota-min > span")].map((e) => e.getClientRects().length);
        return { inner: innerWidth, scroll: document.documentElement.scrollWidth, cols: getComputedStyle(grid).gridTemplateColumns.split(" ").length, px: parseFloat(getComputedStyle(grid.querySelector(".rota-in")).fontSize), oneLine: words.every((n) => n === 1) };
      }, id);
      check(fit.scroll <= fit.inner && fit.cols === 1 && fit.px >= 16 && fit.oneLine, `on a phone the rota fits the screen: one lab per row, nothing to scroll sideways, 16px boxes, 共需／分鐘 on one line (${JSON.stringify(fit)})`);
      await phone.close();
    }
    await row.locator(`input[data-room="${room}"][data-field="name"]`).fill("王小明");
    await row.locator(`input[data-room="${room}"][data-field="minutes"]`).fill("２５分");
    check((await row.locator(`input[data-room="${room}"][data-field="minutes"]`).inputValue()) === "25", "typing 「２５分」 leaves just the number");
    await until(async () => { const v = await visitOf(id); return v.presenters?.[room] === "王小明" && v.lab_minutes?.[room] === 25; }, "the rota to save the name and the minutes");
    check(true, "…and what a lab types is kept on that visit, the name and the minutes");
    {
      // **別台電腦剛填的，回到這個視窗就看得到**：另一台（這裡用 API 代替）在同一場填了另一間，
      // 這一頁不必重新整理——視窗重新拿到焦點時自己重讀。資料本來就只有一份，存在站台上
      const other = target.stops.map((s) => s.room).find((r) => r !== room) || room;
      const r = await fetch(`${base}/api/rota?key=${key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ visit_id: id, room: other, name: "另一台電腦" }) });
      check(r.ok, "another computer saves a cell on the same visit");
      // 游標還停在剛剛填的那一格（老師常常這樣切去 LINE 再切回來）：照樣更新，游標放回那一格
      await row.locator(`input[data-room="${room}"][data-field="name"]`).focus();
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForFunction(([vid, rm]) => document.querySelector(`input[data-visit="${vid}"][data-room="${rm}"][data-field="name"]`)?.value === "另一台電腦", [id, other], { timeout: 15000 });
      check((await row.locator(`input[data-room="${room}"][data-field="name"]`).inputValue()) === "王小明", "…and coming back to this window shows it, next to what was typed here — no reload needed");
      check(await page.evaluate(([vid, rm]) => { const a = document.activeElement; return a?.dataset.visit === vid && a?.dataset.room === rm && a?.dataset.field === "name"; }, [id, room]), "…with the cursor back in the cell it was in");
      if (other !== room) await fetch(`${base}/api/rota?key=${key}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ visit_id: id, room: other, name: "" }) });
    }

    // **後台開著舊資料改一個字自動存檔，不會蓋掉老師剛填的**（後台是把手上那一份整個送回去的）
    const before = (await visitOf(id)).updated_at;
    await host.focus("#purpose");
    await host.keyboard.press("End");
    await host.keyboard.type(" ");
    await until(async () => (await visitOf(id)).updated_at !== before, "the admin tab to autosave");
    const again = await visitOf(id);
    check(again.presenters[room] === "王小明" && again.lab_minutes[room] === 25, "…and an autosave from an admin tab holding older data does not wipe it");
    // **研究室填的分鐘自動排進行程**（明確指示）：伺服器已經把 25 排進動線，後台那個舊分頁存完檔
    // 畫面就換成伺服器那一份——行程表上那一間是 25、標著「研究室填」
    const toMin = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
    check((again.itinerary.find((s) => String(s.room) === room) || {}).minutes === 25, "the minutes a lab fills in go straight into the visit's route");
    const chip = `#itinerary input[data-room="${room}"]`;
    await host.waitForFunction((sel) => document.querySelector(sel)?.value === "25", chip, { timeout: 30000 });
    check((await host.locator(`#itinerary label:has(input[data-room="${room}"]) [data-from-lab]`).count()) === 1, "…and show up in the schedule on the admin page, marked as filled in by the lab");
    // 通告接在訪客背景研判之後、行程之前；卡片裡不再有另一份「各室的接待人員與共需幾分鐘」
    check(await host.evaluate(() => {
      const [bg, notice, table] = ["background", "noticeCard", "programmeTable"].map((x) => document.getElementById(x));
      const after = (a, b) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
      return after(bg, notice) && after(notice, table);
    }), "the notice card comes right after the background check, before the schedule");
    check((await host.textContent("#noticeCard .num")).trim() === "4" && (await host.locator("#presenters").count()) === 0, "…as step 4, without its own list of hosts and minutes");
    await hostCtx.close();

    // 來賓專頁的參訪流程也是這一份：研究室參訪底下一間一行，那一間的時段就是研究室填的分鐘
    await page.goto(`${base}/${encodeURIComponent(id)}`);
    await page.waitForSelector(`[data-lab-slot="${room}"]`, { timeout: 30000 });
    const slot = (await page.textContent(`[data-lab-slot="${room}"]`)).match(/(\d\d:\d\d)–(\d\d:\d\d)/);
    check(!!slot && toMin(slot[2]) - toMin(slot[1]) === 25, `the guest page lists that lab's own time slot, as long as the lab said it needs (got ${slot && slot[0]})`);

    // 通告裡的連結帶著 #<visit_id>：點進來直接跳到那一場、那一張亮起來
    await page.goto(`${base}/rota?key=${key}#${encodeURIComponent(id)}`);
    await page.waitForFunction((v) => document.querySelector(`[data-rota-visit="${v}"]`)?.classList.contains("rota-focus"), id, { timeout: 30000 });
    check(true, "the link in the notice lands on that visit and lights it up");

    // 連結不對就打不開。要用乾淨的 context 測——這個分頁有後台的 session cookie，
    // admin 本來就一直開得了（那是刻意的），用它測等於沒測。
    const guest = await browser.newContext();
    const gp = await guest.newPage();
    await gp.goto(`${base}/rota?key=nope`);
    await gp.waitForFunction(() => document.getElementById("status").textContent.length > 0, null, { timeout: 30000 });
    check(/連結/.test(await gp.textContent("#status")) && (await gp.locator("#rows section").count()) === 0, "a wrong link says so instead of showing the visits");
    await guest.close();

    // 後台「設定」分頁：**一張總表**——一場一列、一間一欄，還沒填的寫「未填」（明確指示：
    // 要更簡單，還沒填的也要顯示出來才知道有填沒填）。不用再複製連結，也改得了
    const json = { ...auth, "content-type": "application/json" };
    const make = async (body) => (await (await fetch(`${base}/api/visits`, { method: "POST", headers: json, body: JSON.stringify(body) })).json()).visit.visit_id;
    const bare = await make({ org: { name: "Unplanned Rota University" }, date: "2099-10-09", code: "unplanned", start_time: "10:00", end_time: "12:00" });
    const only301 = await make({ org: { name: "Only 301 University" }, date: "2099-10-10", code: "only301", start_time: "10:00", end_time: "11:30", programme: [{ kind: "briefing", start: "10:00", end: "10:20" }, { kind: "tour", start: "10:20", end: "10:40" }, { kind: "discussion", start: "10:40", end: "11:30" }], itinerary: [{ room: "briefing", minutes: 20 }, { room: "301", minutes: 20 }] });
    await page.goto(`${base}/admin.html`);
    await page.waitForSelector("#authOk:not([hidden])");
    await page.click('[data-tab="settings"]');
    await page.waitForFunction((v) => !!document.querySelector(`#rotaTable tr[data-rota-visit="${v}"]`), bare, { timeout: 30000 });
    check((await page.locator("#rotaLink, #rotaCopy").count()) === 0, "the settings tab shows the table itself, with no link to copy");
    check((await page.locator("#rotaCard details:not([open]) #rotaNew").count()) === 1, "…and making a new link (if one gets out) is folded away under the table");
    check((await page.locator("#labEmails, #videoLinks").count()) === 0, "the lab email and video link cards are gone from settings");
    check((await page.locator("#rotaTable .rota-table").first().locator("thead th").count()) === 6, "one row per visit, one column per lab");
    const bareRow = page.locator(`#rotaTable tr[data-rota-visit="${bare}"]`);
    check((await bareRow.locator("td.rota-todo").count()) === 5 && (await bareRow.locator('input[data-field="name"]').first().getAttribute("placeholder")) === "未填", "a visit whose route is not planned yet lists all five labs, each marked 未填 until someone answers");
    const oneRow = page.locator(`#rotaTable tr[data-rota-visit="${only301}"]`);
    check((await oneRow.locator("td.rota-todo").count()) === 1 && (await oneRow.locator("td.rota-na").count()) === 4 && (await oneRow.locator("td.rota-na").first().textContent()).trim() === "免填", "once the route is planned, the labs it skips say 免填");
    // 星期幾照日期算（明確回報：11/2 是週一，表上寫成週日——以前每一天都早一天）
    check((await oneRow.locator("th").textContent()).includes("10/10（六）"), `the table shows the right weekday (2099-10-10 is a Saturday): ${(await oneRow.locator("th").textContent()).trim()}`);
    const mine = page.locator(`#rotaTable tr[data-rota-visit="${id}"] input[data-room="${room}"][data-field="name"]`);
    check((await mine.inputValue()) === "王小明" && !(await mine.evaluate((el) => el.closest("td").classList.contains("rota-todo"))), "what a lab filled in shows in its cell, not marked 未填");
    await mine.fill("李大華（群組裡回的）");
    await until(async () => (await visitOf(id)).presenters?.[room] === "李大華（群組裡回的）", "the settings table to save");
    check((await visitOf(id)).lab_minutes[room] === 25, "…and the host can correct it there, one cell at a time");
    const firstBare = bareRow.locator('input[data-field="name"]').first();
    await firstBare.fill("陳小華");
    check(!(await firstBare.evaluate((el) => el.closest("td").classList.contains("rota-todo"))), "typing a name into a 未填 cell clears the mark");
    await until(async () => Object.values((await visitOf(bare)).presenters || {}).includes("陳小華"), "the new name to save");
    // 已經結束的收在最底下；主辦端補得了（明確指示：老師臨時來了、或沒填表，過期的也要能改），研究室那一頁只給看
    const over = await make({ org: { name: "Over Rota University" }, date: "2020-01-15", code: "overrota", start_time: "10:00", end_time: "11:30", programme: [{ kind: "briefing", start: "10:00", end: "10:20" }, { kind: "tour", start: "10:20", end: "10:40" }, { kind: "discussion", start: "10:40", end: "11:30" }], itinerary: [{ room: "briefing", minutes: 20 }, { room: "301", minutes: 20 }] });
    await page.reload();
    await page.waitForSelector("#authOk:not([hidden])");
    await page.click('[data-tab="settings"]');
    await page.waitForFunction((v) => !!document.querySelector(`#rotaTable tr[data-rota-visit="${v}"]`), over, { timeout: 30000 });
    await page.click("#rotaTable .rota-pastbox > summary");
    const late = page.locator(`#rotaTable tr.rota-past[data-rota-visit="${over}"] input[data-room="301"][data-field="name"]`);
    check((await late.isEnabled()) && /可以補改/.test(await page.textContent("#rotaTable .rota-pastbox > summary")), "a visit that is over is folded away at the bottom, and the host can still fill it in");
    check(!(await late.evaluate((el) => el.closest("td").classList.contains("rota-todo"))), "…without its empty cells shouting 未填");
    await late.fill("臨時來的老師");
    await until(async () => (await visitOf(over)).presenters?.["301"] === "臨時來的老師", "the late fill-in to save");
    check(true, "…and what the host fills in afterwards is kept on that visit");
    const labCtx = await browser.newContext(); // 沒有後台的登入：就是研究室老師從 LINE 點進來的那一頁
    const lp = await labCtx.newPage();
    await lp.goto(`${base}/rota?key=${key}`);
    await lp.waitForSelector(`#rows section[data-rota-visit="${over}"]`, { timeout: 30000 });
    check(await lp.locator(`#rows section[data-rota-visit="${over}"] input[data-field="name"]`).first().isDisabled(), "…while on the labs' page a visit that is over is shown but not editable");
    await labCtx.close();
    for (const v of [bare, only301, over]) await fetch(`${base}/api/visits?id=${encodeURIComponent(v)}`, { method: "DELETE", headers: auth });
  }

  // ── 座談的場次（明確指示：「有一些單位參訪是跟老師們座談，不用介紹各研究室」）──
  // 勾了流程就換成「總體介紹 → 座談」；支援人力表上那一場五間都只下拉選老師「可參加／無法參加」
  // （明確指示：「各研究室老師都是固定的，就不用再填寫表單了」），不填名字、不問分鐘
  {
    const auth = { authorization: "Bearer e2e-token", "content-type": "application/json" };
    const until = async (fn, what) => {
      for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)); }
      throw new Error(`FAIL: timed out waiting for ${what}`);
    };
    const visitOf = async (vid) => (await (await fetch(`${base}/api/visits?id=${encodeURIComponent(vid)}`, { headers: auth })).json()).visit;
    const id = (await (await fetch(`${base}/api/visits`, { method: "POST", headers: auth, body: JSON.stringify({ org: { name: "Roundtable E2E University" }, date: "2099-11-03", code: "roundtable", start_time: "14:00", end_time: "16:30", itinerary: [{ room: "briefing", minutes: 20, location: "302" }, ...["301", "302", "303", "304", "305"].map((room) => ({ room, minutes: 20 }))] }) })).json()).visit.visit_id;
    // 301 先在支援人力表上填了 30 分（還是參觀的時候）：之後改成座談再改回來，這 30 分要回到行程上
    await fetch(`${base}/api/rota`, { method: "POST", headers: auth, body: JSON.stringify({ visit_id: id, room: "301", minutes: 30 }) });
    await page.goto(`${base}/admin.html`);
    await page.waitForSelector("#authOk:not([hidden])");
    await page.click('[data-tab="pre"]');
    await page.selectOption("#visitSelect", id);
    await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, id, { timeout: 30000 });
    check((await page.locator("#programmeView .room").count()) === 5 && !(await page.isChecked("#forumMode")), "a new visit starts as a laboratory tour");
    // 通告與回報只擬好、複製貼到 LINE 群組（明確指示：卡片上的 email 收件人那一區「這部份不用了」）
    const noticeButtons = await page.$$eval("#noticeCard button", (els) => els.map((b) => b.id).join());
    check(noticeButtons === "noticeBtn,copyNotice,rundownBtn,copyRundown" && (await page.locator("#noticeCard input[type=text], #noticeRecipients").count()) === 0, `the notice card only drafts and copies for LINE: no recipients, subject line or send buttons (${noticeButtons})`);
    // 那個勾在第 4 步、擬通告之前（明確指示：「要移到通告前各研究室才知如何參與」）
    check(await page.$eval("#forumMode", (el) => !!el.closest("#noticeCard") && !!(el.compareDocumentPosition(document.getElementById("noticeBtn")) & Node.DOCUMENT_POSITION_FOLLOWING)), "the roundtable tick sits in step 4, before drafting the notice");
    const endBefore = await page.evaluate(() => [...document.querySelectorAll("#programmeTable tbody tr:not([data-rooms-row])")].pop().cells[1].firstChild.value);
    const saved = page.waitForResponse((r) => r.url().endsWith("/api/visits") && r.request().method() === "POST", { timeout: 20000 });
    // 勾完馬上按「AI 擬通告」：還在等自動存檔的那一下要先存出去，擬出來才是座談的寫法
    await page.check("#forumMode");
    await page.click("#noticeBtn");
    await saved;
    await page.waitForFunction(() => /請各研究室回覆/.test(document.getElementById("noticeBody").value), null, { timeout: 60000 });
    const draftedNotice = await page.inputValue("#noticeBody");
    check(/老師能否出席座談/.test(draftedNotice) && !/尚未分配到各室/.test(draftedNotice), `drafting the notice right after ticking it already asks whether each teacher can attend (${draftedNotice.slice(-80).replace(/\s+/g, " ")})`);
    const view = await page.textContent("#programmeView");
    check(/座談/.test(view) && !/研究室參訪|綜合討論/.test(view) && (await page.locator("#programmeView [data-not-filled]").count()) === 5, `ticking “roundtable” turns the schedule into overview → roundtable, each lab's attending teacher still to fill (${view.replace(/\s+/g, " ")})`);
    const stored = await visitOf(id);
    check(stored.format === "forum" && stored.itinerary.length === 1 && stored.programme.map((b) => b.kind).join() === "briefing,forum" && stored.programme[1].start === "14:20" && stored.programme[1].end === endBefore, `…and saves that way: no lab minutes, the tour's time goes to the roundtable (${JSON.stringify(stored.programme.map((b) => [b.kind, b.start, b.end]))}, was until ${endBefore})`);
    // 來賓專頁：流程寫「與中心老師座談」，老師卡片不標動線的順序，總體介紹那一張說接著是座談
    await page.goto(`${base}/${id}?ui=en`);
    await page.waitForSelector("#briefing-card");
    check(/Roundtable with the faculty/.test(await page.textContent("#programme")) && /roundtable with the faculty/.test(await page.textContent("#briefing-card")) && (await page.locator("#labs .step").count()) === 0 && (await page.textContent("#labsTitle")) === "The five laboratories", "the guest page shows the roundtable, without numbering the laboratories as stops on a tour");
    // 支援人力表（老師那一頁）：那一場五間都只有一個下拉選單（可參加／無法參加），沒有要打字的格子
    const key = (await (await fetch(`${base}/api/settings`, { headers: auth })).json()).settings.rota_key;
    await page.goto(`${base}/rota?key=${key}#${encodeURIComponent(id)}`);
    const card = page.locator(`section[data-rota-visit="${id}"]`);
    await card.waitFor({ timeout: 30000 });
    const options = await card.locator('select[data-room="303"] option').allTextContents();
    check((await card.locator('select[data-field="attend"]').count()) === 5 && (await card.locator("input").count()) === 0 && options.map((o) => o.trim()).join() === "請選擇,陳惠美 可參加,陳惠美 無法參加" && /陳惠美/.test(await card.textContent()) && /座談/.test(await card.textContent()), `on the lab rota, that visit only asks each lab to pick whether its teacher can attend, the teacher's name in front of each choice (${options.join("/")})`);
    await card.locator('select[data-room="303"]').selectOption("yes");
    await card.locator('select[data-room="302"]').selectOption("no");
    await until(async () => { const a = (await visitOf(id)).attendance || {}; return a["303"] === "yes" && a["302"] === "no"; }, "the choices to save");
    // 回到後台：今日流程的座談底下寫出每一間的老師能否出席、還有哪幾間沒回；取消勾就回到參觀的流程
    await page.goto(`${base}/admin.html`);
    await page.waitForSelector("#authOk:not([hidden])");
    await page.click('[data-tab="pre"]');
    await page.selectOption("#visitSelect", id);
    await page.waitForFunction((v) => document.getElementById("preStatus").textContent === v, id, { timeout: 30000 });
    const forumView = (await page.textContent("#programmeView")).replace(/\s+/g, "");
    check(await page.isChecked("#forumMode") && /303陳惠美可參加/.test(forumView) && /302林寶秀無法參加/.test(forumView) && (await page.locator("#programmeView [data-not-filled]").count()) === 3, `back in the admin, the roundtable shows which teachers can attend and which labs have not answered (${forumView})`);
    await page.waitForFunction(() => document.getElementById("noticeBody").value.trim() !== "", null, { timeout: 30000 }); // 剛才擬好的通告載回來了
    const unsaved = page.waitForResponse((r) => r.url().endsWith("/api/visits") && r.request().method() === "POST", { timeout: 20000 });
    await page.uncheck("#forumMode");
    await unsaved;
    check(!(await page.isHidden("#forumNote")) && /改回參觀.*重新按「AI 擬通告」/.test(await page.textContent("#forumNote")), "unticking after the notice was drafted says the notice has to be drafted again");
    const back = await visitOf(id);
    check((await page.locator("#programmeView .room").count()) === 5 && /研究室參訪/.test(await page.textContent("#programmeView")) && back.format === "tour", "unticking it goes back to the laboratory tour");
    check((await page.locator("#programmeView [data-from-lab]").count()) === 1 && back.itinerary.find((s) => s.room === "301")?.minutes === 30, `…with the minutes a lab had already filled in put back on the schedule (${JSON.stringify(back.itinerary.map((s) => [s.room, s.minutes]))})`);
    await fetch(`${base}/api/visits?id=${encodeURIComponent(id)}`, { method: "DELETE", headers: auth });
  }

  // ── 中心首頁（/）：介紹中心，五間研究室各連到自己的介紹頁 ──
  // 首頁的世界地圖只標**已經來過**的單位：建一場過去的（只填了國家、還沒查位置——放在國家的位置）
  const pastVisit = await (await fetch(`${base}/api/visits`, { method: "POST", headers: { authorization: "Bearer e2e-token", "content-type": "application/json" }, body: JSON.stringify({ org: { name: "Konkuk University", name_local: "건국대학교", country: "South Korea" }, date: "2025-04-21", code: "konkuk", start_time: "10:00", end_time: "11:30" }) })).json();
  // 同一所學校早一點的另一場，英文名稱拼法不一樣：還是同一個單位、同一個點
  const pastVisit2 = await (await fetch(`${base}/api/visits`, { method: "POST", headers: { authorization: "Bearer e2e-token", "content-type": "application/json" }, body: JSON.stringify({ org: { name: "Konkuk Univ.", name_local: "건국대학교", country: "Korea" }, date: "2024-06-03", code: "konkukb", start_time: "10:00", end_time: "11:30" }) })).json();
  await page.goto(`${base}/`);
  await page.waitForFunction(() => document.querySelectorAll("#labs .lab-card").length === 5, null, { timeout: 15000 });
  check((await page.textContent("h1")) === "Green Health Research Center", "/ is the centre's homepage, not an empty visit page");
  const homeLinks = await page.$$eval("#labs .lab-card", (els) => els.map((a) => a.getAttribute("href")));
  check(homeLinks.join(" ") === "/lab/301 /lab/302 /lab/303 /lab/304 /lab/305", `…with the five laboratories, each linking to its own page (${homeLinks.join(" ")})`);
  check((await page.textContent("#lab-303")).includes("陳惠美") && !(await page.textContent("#lab-303")).includes("鄭佳昆") && (await page.textContent("#lab-305")).includes("IVR Research Lab"), "…303 lists only 陳惠美 and 305 is the IVR Research Lab");
  // 明確指示：「五間研究室的卡片上，還留著『Lab 301 · 量測』這類小標籤一起拿掉」——房號留著，寫在名稱前面
  check(await page.evaluate(() => !document.querySelector("#labs .pill") && [...document.querySelectorAll("#labs .lab-card .room-no")].map((e) => e.textContent).join(" ") === "301 302 303 304 305"), "…with no “Lab 301 · Measure” label on the cards, just the room number in front of the name");
  // 明確指示：「構成一條閉環證據鏈」那一段不要；五間研究室的卡片放在「組織架構」與「參訪與聯絡」之間
  check(await page.evaluate(() => {
    const ids = [...document.querySelectorAll("main > section:not([hidden])")].map((s) => s.id);
    return !document.getElementById("loop") && ids.indexOf("orgSec") + 1 === ids.indexOf("labsSec") && ids.indexOf("labsSec") + 1 === ids.indexOf("contactSec");
  }), "…no evidence-loop block, and the five laboratory cards sit between the organisation and the contact section");
  check((await page.textContent("#labsTitle")) === "The five laboratories", "…under a plain heading");
  check(!/Cornell/.test(await page.textContent("#members")) && (await page.locator("#members li").count()) === 7, "…and the international platform does not list Cornell");
  // 來訪單位：跟後台「資料」分頁同一張世界地圖（明確要求），只標已經來過的
  await page.waitForSelector("#visitorsSec:not([hidden]) #visitorMap [data-cluster]", { timeout: 15000 });
  const visitorLabels = await page.$$eval("#visitorMap [data-cluster]", (els) => els.map((g) => g.getAttribute("aria-label")));
  check(visitorLabels.some((l) => /Konkuk University/.test(l)) && !visitorLabels.some((l) => /Western Australia/.test(l)), `the homepage marks the institutions that have visited on the world map, not the ones still to come (${visitorLabels.join(" | ")})`);
  await page.click("#visitorMap [data-cluster] circle.hit");
  await page.waitForFunction(() => document.querySelectorAll("#visitorPick [data-place]").length === 1);
  check(/Konkuk University/.test(await page.textContent("#visitorPick")) && /South Korea · 2 visits/.test(await page.textContent("#visitorPick")) && !/2025-04-21/.test(await page.textContent("#visitorsSec")), `…tapping a dot says who it is, where, and how many times — no dates; the same university spelled two ways is one dot (${await page.textContent("#visitorPick")})`);
  // 每一場的詳細說明在另一頁（明確要求：「參訪者多，把這些參訪另外作一頁連過去詳細說明」）
  check((await page.getAttribute("#visitorPick a", "href")) === "/visits?org=Konkuk%20University", "…and the dot's card links to that institution's visits");
  check((await page.getAttribute("#visitsLink", "href")) === "/visits", "the homepage links to the page with every visit in detail");
  await page.click("#visitsLink");
  await page.waitForSelector("#list .visit", { timeout: 15000 });
  check((await page.textContent("#heading")) === "Visits to the centre" && /Konkuk University/.test(await page.textContent("#list")) && /Mon 21 April 2025/.test(await page.textContent("#list")), "the Visits page lists each past visit with its date and institution");
  check(!/2099|Western Australia/.test(await page.textContent("#list")), "…and not the ones still to come");
  check((await page.textContent("#summary")) === "2 visits · 1 institution · 1 country", `…and counts the same university spelled two ways as one institution (${await page.textContent("#summary")})`);
  await page.goBack();
  await page.waitForSelector("#visitorsSec:not([hidden])", { timeout: 15000 });
  for (const v of [pastVisit, pastVisit2]) await fetch(`${base}/api/visits?id=${encodeURIComponent(v.visit.visit_id)}`, { method: "DELETE", headers: { authorization: "Bearer e2e-token" } });
  check(!/301\s*[-–]\s*304|four lab/i.test(await page.textContent("main")), "…and nowhere says four laboratories or 301–304");
  await page.click("#langToggle");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "綠色健康研究中心" && document.querySelectorAll("#labs .lab-card").length === 5, null, { timeout: 15000 });
  check((await page.getAttribute("#lab-303", "href")) === "/lab/303?ui=zh", "the Chinese homepage sends you to the Chinese lab page");
  await page.click("#lab-303");
  await page.waitForFunction(() => document.getElementById("labName")?.textContent === "景觀環境模擬室", null, { timeout: 15000 });
  check((await page.getAttribute("#homeLink", "href")) === "/?ui=zh" && (await page.textContent("#homeLink")).includes("綠色健康研究中心"), "…and the lab page links back to the homepage in the same language");
  await page.click("#homeLink");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "綠色健康研究中心", null, { timeout: 15000 });
  // 換回英文：這台裝置記得選了哪一個語言，後面的介紹頁測試要的是英文
  await page.click("#langToggle");
  await page.waitForFunction(() => document.querySelector("h1")?.textContent === "Green Health Research Center", null, { timeout: 15000 });

  // ── 隱私權政策 /privacy：Google 的 OAuth 同意畫面要發布成「正式版」，Branding 頁要填首頁與隱私權政策的連結，首頁要連得到它 ──
  check((await page.getAttribute("#privacyLink", "href")) === "/privacy", "the homepage links to the privacy policy (Google asks for it before the app can be published)");
  await page.click("#privacyLink");
  await page.waitForSelector("#en h1");
  check((await page.textContent("#en h1")) === "Privacy Policy" && (await page.isHidden("#zh")) && /Limited Use/.test(await page.textContent("#en")), "…an English page by default, with Google's Limited Use statement, one language at a time");
  await page.click("#langToggle");
  await page.waitForFunction(() => !document.getElementById("zh").hidden && document.getElementById("en").hidden, null, { timeout: 15000 });
  check((await page.textContent("#zh h1")) === "隱私權政策" && (await page.getAttribute("#homeLink", "href")) === "/?ui=zh", "…that switches to Chinese like the rest of the site");
  await page.click("#langToggle");
  await page.waitForFunction(() => !document.getElementById("en").hidden, null, { timeout: 15000 });
  {
    // 來賓多半用手機看：長網址要能換行，整頁不必左右捲
    const phone = await browser.newContext({ viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const mp = await phone.newPage();
    const external = [];
    mp.on("request", (r) => { if (!r.url().startsWith(base)) external.push(r.url()); });
    for (const ui of ["en", "zh"]) {
      await mp.goto(`${base}/privacy?ui=${ui}`);
      await mp.waitForSelector(`#${ui} h1`);
      const fit = await mp.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth }));
      check(fit.scroll <= fit.inner, `the ${ui} privacy policy fits a phone screen without sideways scrolling (${JSON.stringify(fit)})`);
    }
    check(!external.length, `…and the privacy page itself loads nothing from other servers (${external.join(" ")})`);
    await phone.close();
  }

  // ── 網頁版簡報 /deck：簡報遙控器（PageDown）、方向鍵、#頁碼、打頁碼＋Enter、影片疊在原本的位置、總覽、黑幕 ──
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 760 } });
    const dp = await ctx.newPage();
    const deckErrors = [];
    dp.on("pageerror", (e) => deckErrors.push(e.message));
    const external = [];
    dp.on("request", (r) => { if (!r.url().startsWith(base)) external.push(r.url()); });
    await fakeDeck(dp);
    await dp.goto(`${base}/deck`);
    const at = () => dp.evaluate(() => ({ hash: location.hash, src: document.getElementById("slide").getAttribute("src"), count: document.getElementById("count").textContent }));
    await dp.waitForFunction(() => /s01\.webp$/.test(document.getElementById("slide").getAttribute("src") || ""));
    check((await at()).count === "1 / 3" && (await dp.getAttribute("#slide", "alt")) === "Welcome", "/deck opens on the first slide");
    await dp.keyboard.press("PageDown");
    await dp.waitForFunction(() => location.hash === "#2");
    check(/s02\.webp$/.test((await at()).src), "a clicker's PageDown turns to the next slide, and the address says which one");
    const video = await dp.$eval("#media video", (v) => ({ src: v.getAttribute("src"), poster: v.getAttribute("poster"), style: v.getAttribute("style"), controls: v.controls }));
    check(video.src === "/assets/deck/test/v1.mp4" && video.poster === "/assets/deck/test/p02-0.webp" && /left:\s*25%/.test(video.style) && /width:\s*50%/.test(video.style) && video.controls, "the video plays where it sat on the slide, with its poster frame");
    await dp.keyboard.press("ArrowLeft");
    await dp.waitForFunction(() => location.hash === "#1");
    check(await dp.$("#media video") === null, "going back leaves the video slide behind");
    await dp.keyboard.press("3");
    await dp.keyboard.press("Enter");
    await dp.waitForFunction(() => location.hash === "#3");
    check(await dp.isDisabled("#next"), "typing a slide number and Enter jumps there; the last slide has nowhere further to go");
    await dp.keyboard.press("b");
    check(await dp.isVisible("#black"), "B blanks the screen (a clicker's black-screen button)");
    await dp.keyboard.press("b");
    await dp.keyboard.press("g");
    await dp.waitForSelector("#overview:not([hidden])");
    check((await dp.locator("#thumbs button").count()) === 3 && (await dp.getAttribute("#thumbs button:nth-child(3)", "aria-current")) === "true", "G shows every slide, the current one marked");
    await dp.click("#thumbs button:nth-child(2)");
    await dp.waitForFunction(() => location.hash === "#2" && document.getElementById("overview").hidden);
    check(true, "picking a slide in the overview goes there");
    await dp.goto(`${base}/deck#3`);
    await dp.waitForFunction(() => /s03\.webp$/.test(document.getElementById("slide").getAttribute("src") || ""));
    check(true, "a link to /deck#3 opens on slide 3");
    check(!external.length && !deckErrors.length, `…and the viewer loads nothing from other servers, without errors (${[...external, ...deckErrors].join(" ")})`);
    // 還沒建好：說一句，不是一片黑
    await dp.unroute((u) => u.pathname === "/data/deck.json");
    await dp.route((u) => u.pathname === "/data/deck.json", (route) => route.fulfill({ status: 404, contentType: "text/html", body: "<!doctype html>" }));
    await dp.goto(`${base}/deck`);
    await dp.waitForSelector("#empty:not([hidden])");
    check(/not ready yet/.test(await dp.textContent("#empty")) && (await dp.isHidden("#bar")), "with no web deck built yet, /deck says so instead of showing a black screen");
    await ctx.close();
  }

  // ── 來賓端：沒有參訪代碼（/index.html、打錯的網址）一律從訪前開始 ──
  await page.goto(`${base}/index.html`);
  await page.waitForSelector("#lab-303");
  check((await page.textContent("#labsTitle")) === "The five laboratories" && (await page.isHidden("#respond")), "guest page without a visit starts in the pre-visit state and does not claim a visit is happening today");
  check(!(await page.textContent("#labsTitle2")).includes("今天"), "…and the Chinese heading does not say 今天 either");
  check((await page.getAttribute("#aboutCenter", "href")) === "/", "…and links to the centre's homepage");

  // ── 來賓端（日期在未來 → 訪前措辭） ──
  await page.goto(`${base}/${VID}`);
  await page.waitForSelector("#lab-303");
  // 留信箱那一格整格拿掉了（明確指示：「我看這一塊就全部拿掉」）：標題、說明、折頁那顆鍵、表單，訪前、當天、訪後都不在頁面上
  const noEmailBox = async () => (await page.locator("#emailSec, #emailForm, #emailEmail, #emailSend, #brochureLink").count()) === 0;
  check((await page.textContent("#labsTitle")).includes("will visit") && (await page.isHidden("#respond")), "before the visit: future tense, no thank-you form");
  check(await noEmailBox(), "…and no leave-your-email box at all (title, text, brochure button and form are gone)");
  // 以前印出去的桌卡、寄出去的連結帶著 #email：打開就是一般的專頁，不會壞
  await page.goto(`${base}/${VID}#email`);
  await page.waitForSelector("#lab-303");
  check((await page.isHidden("#respond")) && (await noEmailBox()) && !(await page.isVisible("#notice")), "an old #email link still opens the visit page, just without the box");
  {
    // 名單上還有人沒有 email（六位要來、名單上只有一位）：訪後的回應表單照舊問 email
    const auth = { authorization: "Bearer e2e-token", "content-type": "application/json" };
    const gap = (await (await fetch(`${base}/api/visits`, { method: "POST", headers: auth, body: JSON.stringify({ org: { name: "Email Gap University" }, date: VISIT_DATE, code: "emailgap", start_time: "10:00", end_time: "11:30", headcount: 6, guests: [{ name: "Ada Lee", email: "ada@example.edu", role: "lead" }] }) })).json()).visit.visit_id;
    await page.goto(`${base}/${gap}?phase=after#respond`);
    await page.waitForFunction(() => document.getElementById("labsTitle").textContent.length > 0);
    check(await page.isVisible("#rEmail"), "when someone's email is still missing, the reply form after the visit still asks for an email");
    await fetch(`${base}/api/visits?id=${encodeURIComponent(gap)}`, { method: "DELETE", headers: auth });
  }
  await page.goto(`${base}/${VID}`);
  await page.waitForSelector("#lab-303");
  check((await page.textContent("#lab-301")).includes("seven-workstation"), "301 describes a seven-workstation array");

  // 老師介紹頁：卡片點過去就是那一間的整頁介紹（內容在後台「設定」改，改完這裡立刻跟著變）
  await page.click('#lab-303 a[href^="/lab/"]');
  await page.waitForFunction(() => document.getElementById("labName")?.textContent?.length > 0, null, { timeout: 15000 });
  check((await page.textContent("#labName")) === "Landscape Simulation Lab", "the card links to that laboratory's own page");
  check((await page.textContent("#roomNo")) === "303" && (await page.locator(".hero .pill").count()) === 0, "…which shows its room number before the name, with no stage label");
  check((await page.textContent("#leadName")).includes("陳惠美"), "…with its lead");
  check((await page.locator("#others a").count()) === 4, "…and the other four labs to jump to");
  check(!(await page.isHidden("#draftNote")), "…and it admits the text is still a draft until the lead confirms it");
  {
    // 後台改一句 → 這一頁立刻不一樣（repo 那一份是底稿，改過的疊上去）
    const r = await fetch(`${base}/api/labs`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer e2e-token" }, body: JSON.stringify({ room: "303", fields: { one_line_en: "Changed from the admin page.", confirmed: true } }) });
    check(r.ok, "the admin can edit a lab card without touching the repo");
    await page.reload();
    await page.waitForFunction(() => document.getElementById("oneLine")?.textContent?.includes("Changed from the admin"), null, { timeout: 15000 });
    check(await page.isHidden("#draftNote"), "…and ticking “confirmed” drops the draft note");
    await fetch(`${base}/api/labs`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer e2e-token" }, body: JSON.stringify({ room: "303", reset: true }) });
  }
  {
    // 老師簡報上的照片：302 有一整面照片牆，圖說是簡報上原本的標法
    await page.goto(`${base}/lab/302`);
    await page.waitForFunction(() => document.getElementById("labName")?.textContent?.length > 0, null, { timeout: 15000 });
    check((await page.getAttribute(".avatar", "src")) === "/assets/labs/302/lead.jpg", "the lead photo from the lab's own slides shows up instead of the initials");
    check((await page.locator("#photos figure").count()) === 6, "…and so do the six pictures from those slides");
    check((await page.textContent("#photos")).includes("Environment prediction"), "…with the captions the slides gave them");
    // 站台上真的有那幾個檔（路徑打錯的話這裡就會抓到；圖片是 lazy 的，不能只看 naturalWidth）
    await page.waitForFunction(() => document.querySelector(".avatar")?.naturalWidth > 0, null, { timeout: 15000 });
    const srcs = await page.$$eval("#photos img", (els) => els.map((e) => e.getAttribute("src")));
    const codes = await Promise.all(srcs.map(async (u) => (await fetch(base + u)).status));
    check(codes.every((c) => c === 200), `every one of them is actually served (${codes.join(",")})`);
    // 照片牆也走後台：加一張、給圖說、再拿掉
    const put = async (body) => (await fetch(`${base}/api/labs`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer e2e-token" }, body: JSON.stringify(body) })).json();
    const dot = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const added = await put({ room: "302", photo: { data: dot, gallery: true } });
    const shots = added.labs.find((l) => l.room === "302").photos;
    check(shots.length === 7 && /^labs\/302\//.test(shots[6].src), "the admin can add a picture to that wall");
    const captioned = await put({ room: "302", fields: { photos: shots.map((x, i) => (i === 6 ? { ...x, caption_en: "Added from the admin page" } : x)) } });
    check(captioned.labs.find((l) => l.room === "302").photos[6].caption_en === "Added from the admin page", "…and caption it");
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll("#photos figure").length === 7, null, { timeout: 15000 });
    check((await page.textContent("#photos")).includes("Added from the admin page"), "…and the introduction page shows it");
    const dropped = await put({ room: "302", fields: { photos: shots.slice(0, 6) } });
    check(dropped.labs.find((l) => l.room === "302").photos.length === 6, "…and take it off again");
    await fetch(`${base}/api/labs`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer e2e-token" }, body: JSON.stringify({ room: "302", reset: true }) });
  }
  // 流程區塊的英文標題空白時，來賓專頁用 i18n 的 kind_* 補、不印中文那一行。以前這個情形是「AI 排行程」
  // 留下來的；那顆鍵拿掉之後今日流程照預設排（標題都有），所以這裡自己把第一段的英文標題清掉再看
  {
    const cur = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit;
    cur.programme[0] = { ...cur.programme[0], title_en: "" };
    await fetch(`${base}/api/visits`, { method: "POST", headers: { authorization: "Bearer e2e-token", "content-type": "application/json" }, body: JSON.stringify(cur) });
  }
  // 回到來賓專頁（上面跑過幾個 /lab/… 的分頁，所以直接指定網址，不靠上一頁）
  await page.goto(`${base}/${VID}`);
  await page.waitForSelector("#lab-303");
  await page.waitForFunction(() => document.getElementById("labsTitle")?.textContent?.length > 0, null, { timeout: 15000 });
  check((await page.locator("#labs article").count()) === 6, "guest page shows the briefing step plus five lab cards");
  check(await page.evaluate(() => !document.querySelector("#labs .pill") && document.querySelectorAll("#labs .lab-card .room-no").length === 5), "…and the cards carry the room number, not a “Lab 301 · Measure” label");
  check((await page.locator("#labs img.avatar").count()) === 5, "all five leads have a photo now, so no card falls back to initials");
  check((await page.textContent("#labs article:first-child")).includes("Center overview"), "briefing card comes first");
  check((await page.textContent("#lab-303")).includes("陳惠美") && !(await page.textContent("#lab-303")).includes("鄭佳昆"), "303 lists only 陳惠美");
  check((await page.textContent("#lab-305")).includes("IVR Research Lab") && !(await page.textContent("#lab-305")).includes("outside"), "305 is the IVR Research Lab");
  check((await leftEdge("#lab-303")) === labColor["303"] && (await leftEdge("#lab-305")) === labColor["305"] && labColor["303"] !== labColor["305"], "every lab card wears its own colour: 303 and 305 are both 驗證 but two different rooms");
  // 2026-11-13 起總體介紹在 301：講完就在同一間接著 301 的介紹，下一站 302 是林寶秀老師
  check((await page.textContent("#briefing-card")).includes("Room 301"), "guest page shows the briefing in 301");
  check(await page.evaluate(() => [...document.querySelectorAll("#labs article")].slice(0, 3).map((a) => a.id).join(" ")) === "briefing-card lab-301 lab-302" && (await page.textContent("#lab-302")).includes("林寶秀"), "…followed right there by 301, then 302 with 林寶秀");
  check((await page.textContent("#lab-303")).includes("Landscape Simulation Lab") && (await page.textContent("#lab-303")).includes("景觀環境模擬室"), "the lab NAME keeps both scripts (a name is an identifier, not a translation)");
  check(!/[一-鿿]/.test(await page.textContent("#lab-303 p")), "…but the prose on the English page is English only: 中英文不在同一頁印兩份");
  check((await page.textContent("#programme li:first-child")).includes("Center overview") && !(await page.textContent("#programme li:first-child")).includes("總體介紹"), "programme block falls back to the English label when its English title is empty, and does not print the Chinese one");
  check((await page.locator("#programme li").count()) > 0, "programme rendered");
  await page.waitForSelector("#materialsSec:not([hidden])");
  check((await page.locator("#photoGrid img").count()) === 1 && (await page.textContent("#linkList")).includes("Lab 303 papers"), "visit page shows the uploaded photo and the link");
  check(/療癒景觀報告\s*DOCX/.test(await page.textContent("#linkList")) && (await page.getAttribute("#linkList li:last-child a", "href")).startsWith("/api/media?key=materials%2F"), "…and the promised file, marked with its type");
  check((await page.getAttribute("#photoGrid img", "src")).startsWith("/api/media?key=materials%2F"), "photo comes from the public media endpoint");
  check(await page.isHidden("#deckLink"), "before the visit the web slides are not offered yet — that is what the visit is for");
  // 感謝信裡的相簿連結（/<visit_id>#photos）：打開就停在現場合照
  await page.goto(`${base}/${VID}?phase=after#photos`);
  await page.waitForFunction(() => { const el = document.getElementById("photosRow"); if (!el || el.hidden) return false; const r = el.getBoundingClientRect(); return scrollY > 0 && Math.abs(r.top) < 80; }, null, { timeout: 15000 });
  check(true, "the album link in the thank-you letter (#photos) lands on the visit photos");
  await page.goto(`${base}/${VID}`);
  await page.waitForSelector("#lab-303");
  await page.locator("#lab-303").scrollIntoViewIfNeeded();
  await page.waitForFunction(() => document.querySelector("#lab-303").classList.contains("in"));
  check(await page.isVisible("#lab-303"), "reveal animation runs when a card scrolls into view and leaves it visible");

  // 當天：備援按鍵出現；留信箱那一格當天也沒有了
  await page.goto(`${base}/${VID}?phase=today`);
  await page.waitForFunction(() => document.getElementById("labsTitle").textContent.length > 0);
  check((await page.textContent("#labsTitle")).includes("Today") && (await noEmailBox()), "on the day: today's laboratories, and no leave-your-email box");
  await page.waitForSelector("#deckLink:not([hidden])");
  check((await page.getAttribute("#deckLink", "href")) === "/deck" && /Presentation slides/.test(await page.textContent("#deckLink")), "on the day the visit page links to the web slides (the same deck for every visit)");

  // 訪後（感謝信的 #respond 連結）：過去式，三個回應項目
  await page.goto(`${base}/${VID}#respond`);
  await page.waitForFunction(() => document.getElementById("labsTitle").textContent.length > 0);
  check((await page.textContent("#labsTitle")).includes("visited") && (await page.textContent("#welcome")).includes("Thank you") && (await noEmailBox()), "after the visit: past tense, thank-you heading, no leave-your-email box");
  check((await page.isHidden("#rEmail")) && (await page.isVisible("#rName")), "…and the reply form asks only for a name: everyone's email is already on file (filled in on our side)");
  check((await page.textContent("#qBetter")) === "From your perspective, what should we be doing better?", "open-suggestion wording is the 請益 question");
  // 「不具名送出」拿掉了（2026-11-02 明確指示：「這一段就不用了，因為不可能能匿名」）
  check((await page.locator("#anonymous, #anonLabel, #anonNote").count()) === 0 && !/anonym/i.test(await page.textContent("#respond")), "the reply form no longer offers to send anonymously");
  await page.fill("#rName", "Jane"); // 讀信時名單上記的就是「Jane」（AI_MOCK 只取名字）
  await page.check('input[name="coop"][value="302"]');
  await page.fill("#suggestion", "Room 302 was hard to follow.");
  await page.click("#respondSend");
  await page.waitForSelector("#respondDone:not([hidden])");
  const rows = JSON.parse(await readFile(path.join(tmp, "responses.json"), "utf8"));
  const named = rows.find((r) => r.suggestion === "Room 302 was hard to follow.");
  check(named && !named.anonymous && named.name === "Jane" && named.email === "jane@uwa.edu.au", `…and a reply with a name is stored with that guest's email from the list (${JSON.stringify(named && { name: named.name, email: named.email })})`);

  // ── 來賓端：中文為主（右上角那顆鍵，或網址帶 ?ui=zh）──
  await page.goto(`${base}/${VID}?phase=today&ui=zh`);
  await page.waitForSelector("#lab-303");
  await page.waitForSelector("#deckLink:not([hidden])");
  check((await page.getAttribute("#deckLink", "href")) === "/deck?ui=zh" && /簡報（網頁版）/.test(await page.textContent("#deckLink")), "the Chinese page links to the slides with Chinese controls");
  check((await page.textContent("#welcome")).includes("歡迎"), "?ui=zh makes the guest page a Chinese page");
  check(!(await page.textContent("#welcome")).includes("Welcome"), "…and the English is gone: the two languages are one switch, not two lines");
  check((await page.textContent("#programme li:first-child")).includes("總體介紹"), "the Chinese page gets the Chinese programme labels");
  check((await page.$eval("#langToggle .on", (e) => e.textContent)) === "中文", "the toggle shows which language is on, not just the other one");
  check((await page.textContent("#lab-301")).includes("健康景觀智能室") && (await page.textContent("#lab-301")).includes("Health Landscape Intelligence Lab"), "the lab name still carries both scripts on the Chinese page");
  await page.fill("#suggestion", "半路換語言");
  await page.click("#langToggle");
  await page.waitForFunction(() => document.querySelector("#langToggle .on")?.textContent === "EN");
  check((await page.textContent("#welcome")).includes("Welcome to"), "the toggle switches back to an English page");
  check((await page.inputValue("#suggestion")) === "半路換語言", "…and what the guest had already typed survives the switch");

  // ── 主辦端：整個介面切成英文 ──
  await page.goto(`${base}/admin.html`);
  await page.waitForSelector("#authOk:not([hidden])");
  await page.click("#langToggle");
  await page.waitForFunction(() => document.querySelector('[data-tab="pre"]')?.textContent === "Before", null, { timeout: 20000 });
  check((await page.textContent('[data-tab="wrapup"]')) === "Follow-up", "every tab is in English");
  check(/Check the visitor details/.test(await page.textContent("#tab-pre")), "…and so are the headings inside the tab");
  await page.click('[data-tab="deck"]');
  await page.waitForTimeout(500);
  await page.waitForFunction(() => document.querySelectorAll("#deckThumbs a").length === 3);
  check(/Web slides/.test(await page.textContent("#tab-deck")) && /3 slides/.test(await page.textContent("#deckMeta")), "the deck tab too");
  const cjkLeft = await page.evaluate(() => {
    const out = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (["SCRIPT", "STYLE", "TEXTAREA", "CODE", "PRE"].includes(n.parentNode?.nodeName)) continue;
      if (!n.parentElement?.offsetParent) continue;
      if (n.parentElement.closest("[data-ai-text]")) continue; // AI 寫的內容是資料，不是介面：不翻（AI 挑頁旁邊那一句為什麼）
      const t = n.nodeValue.trim();
      if (t && /[一-鿿]/.test(t) && !["中", "中文", "日本語"].includes(t)) out.push(t);
    }
    return out;
  });
  check(cjkLeft.length === 0, `nothing is left in Chinese on the English deck tab (${cjkLeft.slice(0, 3).join(" | ")})`);
  await page.click("#langToggle");
  await page.waitForFunction(() => document.querySelector('[data-tab="pre"]')?.textContent === "訪前", null, { timeout: 20000 });
  check(true, "and back to Chinese");
  // 切語言會重新整理：等開場把清單載完（它會自己挑最近的一場）再選「＋ 新的一場」，不然開場晚一步又把它換掉
  await page.waitForFunction(() => /場參訪/.test(document.getElementById("backendInfo").textContent), null, { timeout: 20000 });

  // 讀信讀不到哪一天：以前補「今天」（信裡寫 10/5 的那一場變成當天 10/3，網址也跟著錯）。
  // 現在日期空著、底下說一聲，不拿今天建一場；填上日期就自己存
  await page.click('[data-tab="pre"]');
  await page.selectOption("#visitSelect", "");
  const optionsBefore = await page.locator("#visitSelect option").count();
  // 信裡也說對方要報告（明確指示：「AI 的回覆要注意到對方來信，有提到他們要報告，但是這個報告的時間 AI 沒有排入時間表」）
  await page.fill("#emailText", "Dear Prof. Chang,\n\nWe would love to visit your center some time. Our team would also like to give a 10-minute presentation about our work.\n\nAnna Lee, University of Testing\nanna.lee@testing.example");
  await page.click("#extractBtn");
  await page.waitForFunction(() => document.getElementById("orgName").value.includes("Testing"), null, { timeout: 90000 });
  check((await page.inputValue("#date")) === "" && (await page.isVisible("#dateMissing")), "an email that names no day leaves the date empty and says so, instead of filling in today");
  {
    // 讀信時就排進今日流程，接在總體介紹後面（時間從綜合討論扣）；特殊狀況寫一行，後面每一則 AI 寫的東西都看得到
    const rows = await page.$$eval("#programmeView > div", (els) => els.map((e) => e.textContent.trim()));
    check(/^10:00–10:20總體簡報/.test(rows[0]) && /^10:20–10:30來賓報告Anna Lee$/.test(rows[1]) && /^12:10–12:25綜合討論/.test(rows[rows.length - 1]), `the visitors' own presentation goes into the programme right after the overview, out of the discussion time (${rows.join(" | ")})`);
    check(/^來賓要報告：Anna Lee，約 10 分鐘$/m.test(await page.inputValue("#specialNotes")) && (await page.isHidden("#guestTalkHint")), "…and the special-circumstances box says so, for every AI draft after it");
  }
  await page.waitForTimeout(2000); // 自動存檔的間隔過了
  check((await page.locator("#visitSelect option").count()) === optionsBefore && (await page.inputValue("#visitSelect")) === "", "…and no visit is created under a made-up date");
  await page.fill("#date", "2026-12-01");
  await page.waitForFunction(() => document.getElementById("visitSelect").value === "2026-12-01-testing", null, { timeout: 15000 });
  check(await page.isHidden("#dateMissing"), "filling in the date saves it by itself, under that date");
  {
    const auth = { authorization: "Bearer e2e-token" };
    const saved = async () => (await (await fetch(`${base}/api/visits?id=2026-12-01-testing`, { headers: auth })).json()).visit;
    const until = async (fn, what) => {
      for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 300)); }
      throw new Error(`FAIL: timed out waiting for ${what}`);
    };
    const kinds = async () => (await saved()).programme.map((b) => b.kind).join();
    check((await kinds()) === "briefing,guest,tour,discussion" && /來賓要報告/.test((await saved()).special_notes), "…saved with the presentation slot and the special circumstances");
    // 拿掉那一段：特殊狀況還寫著要報告，就提醒一聲，按一下照特殊狀況寫的分鐘排回去
    await page.click("#programmeEdit summary");
    await page.click('#programmeTable tbody tr:has(option[value="guest"][selected]) [data-del-row]');
    await page.waitForSelector("#guestTalkHint:not([hidden])");
    check(!/來賓報告/.test(await page.textContent("#programmeView")), "taking the slot out of the programme leaves the box saying they will present, so the page points it out…");
    await page.click("#addGuestTalk");
    await page.waitForFunction(() => /10:20–10:30來賓報告/.test(document.getElementById("programmeView").textContent), null, { timeout: 15000 });
    check(await page.isHidden("#guestTalkHint"), "…and one click puts it back after the overview, for the 10 minutes the box mentions");
    // 改成座談再改回來：對方的報告都還在（座談只拿掉研究室參訪）
    await page.check("#forumMode");
    await page.waitForFunction(() => /座談/.test(document.getElementById("programmeView").textContent), null, { timeout: 15000 });
    check(/來賓報告/.test(await page.textContent("#programmeView")), "a roundtable keeps the visitors' presentation");
    await page.uncheck("#forumMode");
    await page.waitForFunction(() => /研究室參訪/.test(document.getElementById("programmeView").textContent), null, { timeout: 15000 });
    check(/10:20–10:30來賓報告/.test(await page.textContent("#programmeView")), "…and so does going back to a laboratory tour");
    // 等自動存檔把最後這一份存上去（排回去的那一段是預設的標題），再去看來賓專頁
    await until(async () => { const s = await saved(); return s.format === "tour" && s.programme.map((x) => x.kind).join() === "briefing,guest,tour,discussion" && s.programme.find((x) => x.kind === "guest").title_en === "Guest presentation"; }, "the presentation slot put back to be saved");
    // 來賓專頁：流程上看得到對方的報告；特殊狀況不在頁面上
    const guest = await browser.newContext();
    const gp = await guest.newPage();
    await gp.goto(`${base}/2026-12-01-testing`);
    await gp.waitForSelector("#programme li");
    const shown = await gp.textContent("#programme");
    check(/Guest presentation/.test(shown) && !/來賓要報告/.test(await gp.textContent("body")), `the guest page lists the visitors' presentation, and never shows the special circumstances (${shown.replace(/\s+/g, " ").slice(0, 160)})`);
    await guest.close();
  }

  // ── 只有中文名稱的單位（實際回報：「都已經 AI 提取了還沒建新案」）：讀信讀出「高中教師參訪團」放在當地語那一格、
  //    英文空著——以前自動存檔只認英文名稱，一直停在「新的一場」的草稿，按「AI 擬通告」只得到「請先選一場參訪」──
  {
    await page.selectOption("#visitSelect", "");
    await page.waitForFunction(() => document.getElementById("preStatus").textContent === "" && document.getElementById("orgName").value === "", null, { timeout: 15000 });
    const before = await page.locator("#visitSelect option").count();
    await page.fill("#emailText", "張主任您好：\n\n我們預計 2026-12-02 上午 10:00 到中心參訪，約 20 位老師，想了解園藝治療與健康景觀。\n\n某某高中教師參訪團\n聯絡人 王老師 0912-345-678");
    await page.click("#extractBtn");
    await page.waitForFunction(() => document.getElementById("orgLocal").value === "某某高中教師參訪團", null, { timeout: 90000 });
    await page.waitForFunction(() => /^2026-12-02-visit/.test(document.getElementById("preStatus").textContent), null, { timeout: 30000 });
    const localId = await page.inputValue("#visitSelect");
    check((await page.inputValue("#orgName")) === "" && /^2026-12-02-visit(-\d+)?$/.test(localId) && (await page.locator("#visitSelect option").count()) === before + 1, `AI 抽取 of an organisation with only a Chinese name creates the visit by itself (${localId}), English name left empty`);
    check(/某某高中教師參訪團/.test(await page.textContent(`#visitSelect option[value="${localId}"]`)) && await page.isHidden("#orgMissing"), "…and the visit menu shows it by its Chinese name");
    await page.click("#noticeBtn");
    await page.waitForFunction(() => /請各研究室回覆/.test(document.getElementById("noticeBody").value), null, { timeout: 60000 });
    check(/某某高中教師參訪團/.test(await page.inputValue("#noticeBody")), "…so 「AI 擬通告」 drafts the notice for it instead of asking to pick a visit first");
    await page.fill("#noticeBody", ""); // 不留暫存
    page.once("dialog", (d) => d.accept());
    await page.click("#deleteBtn");
    await page.waitForFunction((n) => document.querySelectorAll("#visitSelect option").length === n, before, { timeout: 30000 });
  }

  // ── 簡訊、LINE 的手機截圖（明確指示：「申請參訪有時是簡訊，要能接受圖片資料來分析」「手機畫面截圖」）──
  await page.selectOption("#visitSelect", "");
  await page.waitForFunction(() => document.getElementById("preStatus").textContent === "" && document.getElementById("orgName").value === "", null, { timeout: 15000 });
  await page.fill("#emailText", "");
  const shotsBefore = await page.locator("#visitSelect option").count();
  // 從 Excel、Word 複製幾格：剪貼簿裡同時有字和一張那幾格的圖——要的是字，不是一張圖
  const cellsPasted = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 200; c.height = 40;
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const dt = new DataTransfer();
    dt.setData("text/plain", "Jane Roe\tProfessor\tjane.roe@example.test");
    dt.items.add(new File([blob], "image.png", { type: "image/png" }));
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    document.getElementById("emailText").dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  await page.waitForTimeout(300);
  check(!cellsPasted && (await page.locator("#listFilesInfo li").count()) === 0, "pasting cells copied from a spreadsheet (text plus a picture of them) stays text");
  // 貼上：一張很長的捲動截圖（400×4000）——整張縮到 Claude 看得下就糊了，所以切成兩段
  const pasted = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 400; c.height = 4000;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, 400, 4000); g.fillStyle = "#000"; g.font = "28px sans-serif";
    for (let y = 60; y < 4000; y += 120) g.fillText(`訊息 ${y}`, 20, y);
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    const dt = new DataTransfer();
    dt.items.add(new File([blob], "image.png", { type: "image/png" }));
    const ev = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
    document.getElementById("emailText").dispatchEvent(ev);
    return ev.defaultPrevented;
  });
  check(pasted, "pasting a screenshot into the email box takes it as an attachment, not as text");
  await page.waitForFunction(() => document.querySelectorAll("#listFilesInfo li").length === 1, null, { timeout: 15000 });
  const listed = await page.textContent("#listFilesInfo");
  check(/貼上的截圖 1\.png/.test(listed) && /2 段/.test(listed), `…named so the order is kept, and a long scrolling screenshot says it will be read in two parts (${listed})`);
  // 拖進來：兩張，一張放錯了要拿掉
  const dropped = await page.evaluateHandle(async () => {
    const mk = async (name, w, h) => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      c.getContext("2d").fillRect(0, 0, w, h);
      return new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], name, { type: "image/jpeg" });
    };
    const dt = new DataTransfer();
    dt.items.add(await mk("LINE_chat.jpg", 390, 844));
    dt.items.add(await mk("wrong.jpg", 100, 100));
    return dt;
  });
  await page.dispatchEvent("#extractCard", "dragover", { dataTransfer: dropped });
  await page.dispatchEvent("#extractCard", "drop", { dataTransfer: dropped });
  await page.waitForFunction(() => document.querySelectorAll("#listFilesInfo li").length === 3, null, { timeout: 15000 });
  await page.click("#listFilesInfo li:nth-child(3) [data-att-del]");
  check((await page.locator("#listFilesInfo li").count()) === 2 && !/wrong\.jpg/.test(await page.textContent("#listFilesInfo")), "dropped screenshots are added too, and ✕ takes one back out");
  // iPhone 存成 HEIC 的截圖：選檔也是加在後面（不會把剛貼的換掉），Chrome 看不懂 HEIC 就先轉成 JPEG
  await page.setInputFiles("#listFiles", "test/fixtures/card.heic");
  // 轉檔的那幾秒，清單上先列一列「HEIC 照片轉成 JPEG 中」（不然看起來像沒反應）；這時候按「AI 抽取」會叫你等一下
  // 看到那一列的同一刻就按（在頁面裡同一步做完，轉檔不會剛好在中間做完）
  const whileConverting = await (await page.waitForFunction(() => {
    if (!/HEIC 照片轉成 JPEG 中/.test(document.getElementById("listFilesInfo").textContent)) return false;
    document.getElementById("extractBtn").click();
    return document.getElementById("flash").textContent;
  }, null, { timeout: 30000, polling: 10 })).jsonValue();
  check(/還在轉成 JPEG/.test(whileConverting), "while a HEIC is still converting, the list says so and AI 抽取 waits for it");
  await page.waitForFunction(() => document.querySelectorAll("#listFilesInfo [data-att-del]").length === 3, null, { timeout: 30000 });
  // 按「AI 抽取」：一個一個上傳（每一個請求都很小），開始抽取的那一個只帶 key
  const extractPosts = [];
  const onExtract = (q) => { if (q.method() === "POST" && new URL(q.url()).pathname === "/api/extract") extractPosts.push(q); };
  page.on("request", onExtract);
  await page.click("#extractBtn");
  await page.waitForFunction(() => /讀信中/.test(document.getElementById("extractInfo").textContent), null, { timeout: 30000 });
  page.off("request", onExtract);
  // AI 讀的那一兩分鐘裡又拖進來一張：留在清單上、下一次讀（以前讀完整個清單一起清掉，這一張就不見了）
  const later = await page.evaluateHandle(async () => {
    const c = document.createElement("canvas");
    c.width = 390; c.height = 844;
    c.getContext("2d").fillRect(0, 0, 390, 844);
    const dt = new DataTransfer();
    dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "later.jpg", { type: "image/jpeg" }));
    return dt;
  });
  await page.dispatchEvent("#extractCard", "drop", { dataTransfer: later });
  await page.waitForFunction(() => /later\.jpg/.test(document.getElementById("listFilesInfo").textContent), null, { timeout: 15000 });
  const startBody = JSON.parse(extractPosts[extractPosts.length - 1].postData() || "{}");
  check(extractPosts.length === 5 && startBody.keys?.length === 4 && startBody.email_text === "" && !startBody.files, `four uploads (the long screenshot as two parts, the dropped one, the HEIC), then one small request with only the keys (${extractPosts.length}, ${startBody.keys?.length})`);
  await page.waitForFunction(() => document.getElementById("orgName").value.length > 0, null, { timeout: 90000 });
  check((await page.inputValue("#guestTable tbody tr:first-child td:nth-child(4) input")) === "0912-345-678", "the contact who only has a phone number lands in the guest list, number and all");
  const readList = await page.textContent("#listFilesInfo");
  check(/貼上的截圖 1（第 1／2 段）/.test(readList) && /貼上的截圖 1（第 2／2 段）/.test(readList) && /card\.jpg/.test(readList) && /LINE_chat/.test(readList), `…and the list now says what was read: both parts, the dropped screenshot, and the HEIC as a JPEG (${readList})`);
  check((await page.locator("#listFilesInfo [data-att-del]").count()) === 1 && /later\.jpg/.test(readList), "…while the screenshot added during the read is still listed, for the next read");
  await page.click("#listFilesInfo [data-att-del]");
  const { readdir } = await import("node:fs/promises");
  const leftovers = (await readdir(path.join(tmp, "media", "extract"), { recursive: true }).catch(() => [])).filter((f) => f.endsWith(".json"));
  check(leftovers.length === 0, `the screenshots are deleted once read (${leftovers.join(", ")})`);
  await page.waitForTimeout(2000); // 自動存檔的間隔過了
  check((await page.locator("#visitSelect option").count()) === shotsBefore, "no date in the screenshots: no visit is made up");
  // 填上日期就存：電話跟著存進去（以前那張表沒有電話那一欄，下一次自動存檔就洗掉了）
  await page.fill("#date", "2099-12-30");
  await page.waitForFunction(() => document.getElementById("visitSelect").value.startsWith("2099-12-30-"), null, { timeout: 15000 });
  const smsId = await page.inputValue("#visitSelect");
  await page.waitForTimeout(1500);
  const smsVisit = (await (await fetch(`${base}/api/visits?id=${smsId}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit;
  check(smsVisit.guests.some((g) => g.phone === "0912-345-678" && g.contact && !g.email), "…the phone number is saved with the contact");
  // 確認信：聯絡人只有電話——不要退回「全部勾起來」，說用「複製信件」貼回簡訊或 LINE
  await page.click('[data-tab="wrapup"]');
  await page.click('[data-tab="pre"]');
  await page.waitForFunction(() => /只有電話/.test(document.getElementById("confirmRecipients").textContent), null, { timeout: 15000 });
  check(/0912-345-678/.test(await page.textContent("#confirmRecipients")), "the confirmation card says the contact can only be reached by phone, and how to send it");
  await fetch(`${base}/api/visits?id=${smsId}`, { method: "DELETE", headers: { authorization: "Bearer e2e-token" } });

  // ── 研究室照片（明確要求：「要加一個不同人各個研究室拍的照片可以上傳的方法，作為資料庫可以後續使用」）──
  // 研究室的人：手機、沒登入，從後台複製、貼到 LINE 群組的那個連結進來；傳上來的只有主辦端看得到，挑幾張放上專頁
  {
    const auth = { authorization: "Bearer e2e-token", "content-type": "application/json" };
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const made = await (await fetch(`${base}/api/visits`, { method: "POST", headers: auth, body: JSON.stringify({ org: { name: "Photo Day University" }, date: today, code: "photoday", start_time: "00:00", end_time: "23:59", guests: [{ name: "Ada", email: "ada@photo.example", role: "lead" }] }) })).json();
    const pv = made.visit.visit_id;
    await page.reload();
    await page.waitForFunction((id) => [...document.querySelectorAll("#visitSelect option")].some((o) => o.value === id), pv, { timeout: 20000 });
    await page.selectOption("#visitSelect", pv);
    await page.click('[data-tab="wrapup"]');
    await page.waitForFunction(() => /還沒有研究室傳照片/.test(document.getElementById("labPhotosInfo").textContent), null, { timeout: 20000 });
    check(true, "the follow-up tab has a card for the laboratories' photos, empty until someone uploads");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: base });
    await page.click("#labPhotosCopy");
    await page.waitForFunction(() => /上傳連結已複製/.test(document.getElementById("flash").textContent), null, { timeout: 15000 });
    const link = await page.evaluate(() => navigator.clipboard.readText());
    const key = (await (await fetch(`${base}/api/settings`, { headers: auth })).json()).settings.rota_key;
    check(link === `${base}/photos?key=${encodeURIComponent(key)}&openExternalBrowser=1#${pv}`, `“copy the upload link” gives the photo page with the staffing table’s key, opened on this visit and in the phone’s own browser when tapped in LINE (${link})`);

    const phone = await browser.newContext({ viewport: { width: 375, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    // 手機的分享選單（Web Share）：Chromium 在 Linux 上沒有，換成一個記下交出去什麼的替身
    await phone.addInitScript(() => {
      window.__shared = [];
      Navigator.prototype.canShare = (d) => !!(d && d.files && d.files.length && d.files.every((f) => f instanceof File && /^image\//.test(f.type)));
      Navigator.prototype.share = async (d) => { window.__shared.push(d.files.map((f) => ({ name: f.name, type: f.type, size: f.size }))); };
    });
    const mp = await phone.newPage();
    const mpErrors = [];
    mp.on("pageerror", (e) => mpErrors.push(e.message));
    await mp.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await mp.goto(`${base}/photos?key=nope`);
    await mp.waitForFunction(() => /連結不對/.test(document.getElementById("status").textContent), null, { timeout: 15000 });
    check(await mp.isHidden("#form"), "a wrong key gets a plain sentence, no form");
    await mp.goto(link);
    await mp.waitForSelector("#form:not([hidden])");
    check((await mp.inputValue("#visit")) === pv && /今天 Photo Day University/.test(await mp.textContent("#visit option:checked")), "the photo page opens on today’s visit");
    const fit = await mp.evaluate(() => ({ inner: innerWidth, scroll: document.documentElement.scrollWidth, px: parseFloat(getComputedStyle(document.getElementById("by")).fontSize) }));
    check(fit.scroll <= fit.inner && fit.px >= 16, `on a phone it fits the screen with 16px boxes (${JSON.stringify(fit)})`);
    await mp.click("#pick");
    check(/請先選是哪一間/.test(await mp.textContent("#status")), "it asks which laboratory before opening the photo library");
    await mp.click('label.room:has(input[value="303"])');
    await mp.fill("#by", "王小明");
    // 一張帶 EXIF 拍攝時間的 JPEG ＋一張 iPhone 的 HEIC（10-bit、沒有副檔名）：HEIC 在手機上先轉成 JPEG
    await mp.setInputFiles("#files", [
      { name: "exif.jpg", mimeType: "image/jpeg", buffer: await readFile("test/fixtures/exif.jpg") },
      { name: "IMG_2001", mimeType: "application/octet-stream", buffer: await readFile("test/fixtures/tenbit.heic") },
    ]);
    await mp.waitForFunction(() => /傳好了 2 張/.test(document.getElementById("progress").textContent), null, { timeout: 120000 });
    await mp.waitForFunction(() => document.querySelectorAll("#mine img").length === 2, null, { timeout: 15000 });
    check(/共 2 張：303 2 張（王小明 2）/.test(await mp.textContent("#summary")), "two photos go up, counted under 303 and the photographer’s name");
    let stored = (await (await fetch(`${base}/api/visits?id=${pv}`, { headers: auth })).json()).visit.lab_photos;
    check(stored.length === 2 && stored.every((p) => p.room === "303" && p.by === "王小明" && /\.jpg$/.test(p.key)) && stored.some((p) => p.taken === "2026-11-02T10:23:45") && stored.some((p) => p.name === "IMG_2001.jpg"), "…stored as JPEGs with the room, the photographer and the capture time from EXIF (the HEIC was converted on the phone)");
    check(await mp.evaluate(() => localStorage.getItem("ghrc-photo-by") === "王小明" && localStorage.getItem("ghrc-photo-room") === "303"), "the phone remembers the name and the room for next time");
    // 也傳到 LINE 群組（明確指示：「上傳頁傳完多一顆『也傳到 LINE』」）：剛剛那兩張交給手機的分享選單
    await mp.waitForSelector("#lineShare:not([hidden])");
    check((await mp.textContent("#lineShare")) === "也傳到 LINE 群組（2 張）" && /選 LINE，再選中心的群組/.test(await mp.textContent("#lineNote")), "after the upload there is “also send to the LINE group”, for the photos just sent");
    await mp.click("#lineShare");
    await mp.waitForFunction(() => /都交給 LINE 了/.test(document.getElementById("lineNote").textContent));
    const shared = await mp.evaluate(() => window.__shared);
    check(shared.length === 1 && shared[0].length === 2 && shared[0].every((f) => f.type === "image/jpeg" && f.size > 0) && shared[0].map((f) => f.name).sort().join() === "IMG_2001.jpg,exif.jpg" && (await mp.isHidden("#lineShare")), `…it hands those photos to the phone’s share sheet (JPEGs, the HEIC already converted) and then says they went to LINE (${JSON.stringify(shared)})`);
    mp.once("dialog", (d) => d.accept());
    await mp.click("#mine button[data-del]");
    await mp.waitForFunction(() => document.querySelectorAll("#mine img").length === 1, null, { timeout: 15000 });
    stored = (await (await fetch(`${base}/api/visits?id=${pv}`, { headers: auth })).json()).visit.lab_photos;
    check(stored.length === 1, "a photo sent by mistake can be deleted from the same phone");
    check(!mpErrors.length, `…without page errors (${mpErrors.join(" | ")})`);
    await phone.close();
    // 在 LINE 裡面直接打開的網頁（叫不出分享選單）：沒有那一顆，說一聲照片庫已經收到、要放進群組請直接從 LINE 傳
    const inLine = await browser.newContext({ viewport: { width: 375, height: 800 }, userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/15.19.0" });
    await inLine.addInitScript(() => { delete Navigator.prototype.share; delete Navigator.prototype.canShare; });
    const lp = await inLine.newPage();
    await lp.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
    await lp.goto(link);
    await lp.waitForSelector("#form:not([hidden])");
    await lp.click('label.room:has(input[value="301"])');
    await lp.fill("#by", "李大華");
    await lp.setInputFiles("#files", { name: "line.jpg", mimeType: "image/jpeg", buffer: await readFile("test/fixtures/exif.jpg") });
    await lp.waitForFunction(() => /傳好了 1 張/.test(document.getElementById("progress").textContent), null, { timeout: 60000 });
    await lp.waitForSelector("#lineBox:not([hidden])");
    check((await lp.isHidden("#lineShare")) && /在 LINE 裡面打開的網頁叫不出分享選單/.test(await lp.textContent("#lineNote")) && /照片庫已經收到了/.test(await lp.textContent("#lineNote")), "inside LINE’s own browser (no share sheet) there is no button, just a line saying the library has them and to post from LINE");
    lp.once("dialog", (d) => d.accept());
    await lp.waitForSelector("#mine button[data-del]");
    await lp.click("#mine button[data-del]");
    await lp.waitForFunction(() => !document.querySelector("#mine img"), null, { timeout: 15000 });
    await inLine.close();

    // 主辦端：看得到、挑一張放上專頁（來賓專頁的合照與感謝信就有）、整場下載
    await page.click('[data-tab="pre"]');
    await page.click('[data-tab="wrapup"]');
    await page.waitForFunction(() => document.querySelectorAll("#labPhotosGrid .ph").length === 1, null, { timeout: 20000 });
    check(/303/.test(await page.textContent("#labPhotosGrid h3")) && /王小明/.test(await page.textContent("#labPhotosGrid")), "the host sees the photo under 303 with who took it");
    await page.check("#labPhotosGrid input[data-pick]");
    await page.waitForSelector("#labPhotosBar:not([hidden])");
    await page.click("#labPhotosPublish");
    await page.waitForFunction(() => document.querySelectorAll("#labPhotosGrid .pub").length === 1 && document.querySelectorAll("#photoList img").length === 1, null, { timeout: 30000 });
    const pubVisit = (await (await fetch(`${base}/api/visits?id=${pv}`, { headers: auth })).json()).visit;
    check(pubVisit.materials.photos.length === 1 && pubVisit.lab_photos[0].published === pubVisit.materials.photos[0], "“put on the visit page” copies it into the guests’ photo album (and so the thank-you letter)");
    check((await fetch(`${base}/api/media?key=${encodeURIComponent(pubVisit.lab_photos[0].key)}`)).status === 401 && (await fetch(`${base}/api/media?key=${encodeURIComponent(pubVisit.materials.photos[0])}`)).status === 200, "…the library photo stays private; only the copy on the visit page is public");
    const dl = page.waitForEvent("download");
    await page.click("#labPhotosZip");
    const zip = await dl;
    const zipBytes = await readFile(await zip.path());
    check(zip.suggestedFilename() === `GHRC-photos-${pv}.zip` && zipBytes.subarray(0, 2).toString() === "PK" && zipBytes.includes(Buffer.from("303/王小明_")), `“download all” gives one zip, a folder per laboratory (${zip.suggestedFilename()})`);
    // 「資料」分頁的照片庫：每一場的照片，照研究室篩
    await page.click('[data-tab="data"]');
    await page.waitForFunction((id) => [...document.querySelectorAll("#libGrid h3")].some((h) => h.textContent.includes("Photo Day University")), pv, { timeout: 20000 });
    check(/303 · 王小明/.test(await page.textContent("#libGrid")), "the photo library on the data tab has it, with the room and the photographer");
    await page.selectOption("#libRoom", "301");
    check((await page.locator("#libGrid .ph").count()) === 0 && /0 張/.test(await page.textContent("#libInfo")), "…and filters by laboratory");
    await page.selectOption("#libRoom", "");
    await page.click('[data-tab="pre"]');
  }

  // 歡迎海報（訪前第 7 步）：同一個瀏覽器（登入的 cookie）開海報頁，畫得出來、換得了選項，一列印就記一筆。
  // 放在最後：這一頁直接換到海報頁（測試用的 browser.newPage 沒辦法在同一個 context 再開一頁）
  const poster = page;
  await poster.goto(`${base}/poster.html?visit=${VID}`);
  await poster.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 15000 });
  const visitNow = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit;
  check((await poster.textContent("#welcome-en")) === "Welcome" && (await poster.textContent("#name-en")) === visitNow.org.name, "the welcome poster draws this visit: Welcome and the organisation’s name");
  check(/594mm 841mm/.test(await poster.textContent("#page-size")) && (await poster.locator("#qr-code svg").count()) === 1, "…on an A1 page, with the guest page as a vector QR code");
  await poster.click("#opt-bleed");
  check(/600mm 847mm/.test(await poster.textContent("#page-size")), "…3 mm bleed makes the page 600 × 847 mm");
  await poster.selectOption("#opt-theme", "sand");
  check((await poster.getAttribute("#sheet", "data-theme")) === "sand", "…and the colour scheme switches");
  // 主賓照片：第 3 步確認過的那一張，照它自己的比例（不裁、不壓扁），代替那一行人名
  check(!(await poster.isHidden("#portraits")) && (await poster.isHidden("#people")) && (await poster.$eval("#portraits img", (img) => img.complete && img.naturalWidth === 360)), "the poster shows the principal guest's confirmed photo in place of the plain line of names");
  const shape = await poster.$eval("#portraits img", (img) => parseFloat(getComputedStyle(img).width) / parseFloat(getComputedStyle(img).height));
  check(Math.abs(shape - 360 / 480) < 0.01, `…keeping the photo's own proportions (${shape.toFixed(3)})`);
  check((await poster.textContent("#portraits")).includes(visitNow.guests.find((g) => g.role === "lead").name), "…with the name under it");
  await poster.click("#opt-photos");
  check((await poster.isHidden("#portraits")) && !(await poster.isHidden("#people")), "turning photos off goes back to the line of names");
  await poster.click("#opt-photos");
  await poster.waitForFunction(() => document.body.dataset.ready === "1", null, { timeout: 15000 });
  await poster.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  await poster.waitForFunction(() => /上次輸出/.test(document.getElementById("status").textContent), null, { timeout: 15000 });
  const printedVisit = (await (await fetch(`${base}/api/visits?id=${VID}`, { headers: { authorization: "Bearer e2e-token" } })).json()).visit;
  check(!!printedVisit.poster?.printed_at && !!printedVisit.poster?.fingerprint, "printing the poster records it on the visit (so a later change can say ‘reprint’)");
  check(printedVisit.poster?.photos === true, "…including that it was printed with the guest photos (changing a photo later means reprinting)");

  check(errors.length === 0, `no page errors (${errors.join(" | ")})`);
  console.log("\nSMOKE OK");
} catch (e) {
  console.error(e);
  if (errors.length) console.error(`page errors so far: ${errors.join(" | ")}`);
  await page.screenshot({ path: path.join(tmp, "failure.png"), fullPage: true }).catch(() => {});
  console.error(`screenshot: ${path.join(tmp, "failure.png")}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
