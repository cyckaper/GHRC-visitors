/**
 * 歡迎海報的主賓照片：從官方個人頁挑出像大頭照的圖（netlify/lib/guestphotos.mts）。純函式的部分，不連網路。
 * 整條路（查背景 → 候選 → 用這張 → 海報）在 test/api.test.mjs 與 e2e。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.AI_MOCK = "1";
const { findPortraits, imageSize, isPublicAddress } = await import("../netlify/lib/guestphotos.mts");
const PAGE = "https://www.example.ac.kr/people/lee";
const srcs = (html, name) => findPortraits(html, PAGE, name).map((x) => x.src);

test("挑照片：alt、檔名有他的名字的排最前面，比出現的先後重要", () => {
  const html = `<img src="/news/2026/opening.jpg" alt="Opening ceremony" width="600" height="800">
    <img src="/files/staff/ayoung_lee.jpg" alt="" width="300" height="400">
    <img src="/files/staff/other.jpg" alt="Prof. A-Young Lee" width="300" height="400">`;
  const got = srcs(html, "A-Young (Cindy) Lee");
  assert.equal(got.length, 3);
  assert.deepEqual(got.slice(0, 2).sort(), ["https://www.example.ac.kr/files/staff/ayoung_lee.jpg", "https://www.example.ac.kr/files/staff/other.jpg"].sort(), "檔名或 alt 有名字的兩張在前");
  assert.equal(got[2], "https://www.example.ac.kr/news/2026/opening.jpg", "沒有線索的排後面");
});

test("挑照片：標誌、圖示、社群按鈕、追蹤像素、SVG、GIF、data: 不要；class 寫著 header 的大頭照不會被誤擋", () => {
  const html = `<meta property="og:image" content="https://www.example.ac.kr/img/logo_share.png">
    <img src="/img/logo.png" alt="University"><img src="/img/arrow-right.png" alt="">
    <img src="/img/sns/facebook.png" alt="facebook"><img src="/px.gif" width="1" height="1">
    <img src="/img/seal.svg"><img src="data:image/png;base64,AAAA">
    <img class="profile-header__photo" src="/upload/p_2031.jpg" alt="">`;
  assert.deepEqual(srcs(html, "A-Young Lee"), ["https://www.example.ac.kr/upload/p_2031.jpg"]);
});

test("挑照片：延遲載入（data-src、srcset 取最大的）、<base>、CSS 背景的大頭照、個人頁的分享圖", () => {
  const lazy = `<base href="https://cdn.example.ac.kr/site/"><img class="faculty-photo" data-srcset="p-300.jpg 300w, p-900.jpg 900w" src="blank.gif">`;
  assert.deepEqual(srcs(lazy, "Lee"), ["https://cdn.example.ac.kr/site/p-900.jpg"]);
  const bg = `<div class="member-photo" style="background-image: url('/upload/m1.jpg')"></div><div class="hero" style="background:url(/upload/hero.jpg)"></div>`;
  assert.deepEqual(srcs(bg, "A-Young Lee"), ["https://www.example.ac.kr/upload/m1.jpg"], "CSS 背景只收 class 像人像的");
  const og = `<meta content="https://www.example.ac.kr/upload/ayoung-lee.jpg" property="og:image"><img src="/img/banner_main.jpg" alt="">`;
  assert.deepEqual(srcs(og, "A-Young Lee"), ["https://www.example.ac.kr/upload/ayoung-lee.jpg"]);
});

test("挑照片：韓文頁面（名字寫成韓文，對不到英文名字）還是照「像人像」與先後挑，給主辦端確認", () => {
  const html = `<header><img src="/images/common/logo.png" alt="건국대학교"></header>
    <div class="prof_view"><div class="photo"><img src="/upload/professor/2024/03/ay.jpg" alt="이아영 교수 사진"></div></div>
    <img src="/upload/board/2024/lab.jpg" alt="연구실 전경">`;
  const got = findPortraits(html, PAGE, "A-Young Lee");
  assert.equal(got[0].src, "https://www.example.ac.kr/upload/professor/2024/03/ay.jpg");
  assert.ok(got[0].score > got[1].score);
});

test("照片的寬高只讀檔頭：JPEG（EXIF 轉 90 度的照轉過之後算）、PNG、WebP", () => {
  const read = (f) => imageSize(new Uint8Array(readFileSync(`test/fixtures/web/${f}`)));
  assert.deepEqual(read("portrait.jpg"), { w: 360, h: 480 });
  assert.deepEqual(read("turned.jpg"), { w: 300, h: 400 }, "存成橫的、EXIF 說要轉 90 度：印出來是直的");
  assert.deepEqual(read("logo.png"), { w: 400, h: 120 });
  assert.deepEqual(read("portrait.webp"), { w: 400, h: 500 });
  assert.equal(imageSize(new Uint8Array([1, 2, 3])), null);
});

test("只連公開的網址：本機、內部網路、雲端主機的設定服務一律不連", () => {
  for (const ip of ["127.0.0.1", "10.0.0.8", "172.20.1.1", "192.168.1.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1"]) assert.equal(isPublicAddress(ip), false, ip);
  for (const ip of ["8.8.8.8", "140.112.8.116", "2001:4860:4860::8888"]) assert.equal(isPublicAddress(ip), true, ip);
});
