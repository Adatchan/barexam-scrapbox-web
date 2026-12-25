// =============================================================================
// しほしけコンバーター（短答式） UI 層
//
// 司法試験「短答式」の問題（憲法・民法・刑法）と正答及び配点を、年度別・
// 科目別に法務省ウェブの原典PDFから取得して保存する。論文式の画面
// （app.js）と取得基盤・PDF出力を共有する:
//   years.js   年度→法務省ページURL対応表（日次クロールが自動更新）
//   data.js    yearKeyToLabel（年度キー→表示ラベル）
//   moj.js     法務省ウェブからの取得（Cloudflare Worker 中継）
//   pdfout.js  原典PDFへの出典スタンプ印字・zip
//
// 短答式は論文式と違い、出題の趣旨・採点実感が無く、科目は憲法・民法・刑法の
// 3科目（この3科目別の出題は平成27年以降）。原典の構造もページが異なるため、
// リンク探索は論文式（moj.js）とは別にここで行う。
// =============================================================================
import { YEAR_URL_MAP, RESULTS_URL_MAP } from "./years.js";
import { YOBI_YEAR_URL_MAP, YOBI_RESULTS_URL_MAP } from "./yobi-years.js";
import {
  yearKeyToLabel,
  yearKeyToDisplay,
  yearKeyToShort,
} from "./data.js";
import { TANTOU_NEWS } from "./news.js";
import { fetchPdf } from "./moj.js";
import { loadTantouQuestion } from "./convert.js";
import { tantouSubjects } from "./tantou-moj.js";
import {
  TANTOU_SUBJECTS,
  TANTOU_DOC_TYPES as DOC_TYPES,
  isThreeSubjectYear,
  findTantouQuestionPdfUrl,
  findTantouAnswerPdfUrl,
  resolveTantouSourceUrls,
} from "./tantou-moj.js";
import {
  YOBI_TANTOU_SUBJECTS,
  YOBI_TANTOU_DEF,
  yobiSubjectCandidates,
} from "./yobi-moj.js";
import { buildStampedPdf, loadFflate } from "./pdfout.js";
import {
  clearStatus,
  isRunning,
  bindAction,
  triggerDownload,
  setupDialog,
  setupCommonDialogs,
  fillSelect,
  saveSelection,
  savedSelection,
  checkRadio,
  chooseOption,
  buildHit,
} from "./ui.js";
import {
  searchSubject,
  normalizeQuery,
  preloadSearchIndex,
} from "./search.js";

const $ = (id) => document.getElementById(id);

// ─── 試験種別（司法試験 / 予備試験） ─────────────────────────────────────
// 予備試験は科目グループ別（憲法・行政法 など）・jinji07 系統で、短答式の
// ページ構造は司法試験と同じため、URLと科目だけ予備のものに差し替える。
function isYobi() {
  const el = document.querySelector('input[name="exam"]:checked');
  return !!el && el.value === "yobi";
}
function examLabel() {
  return isYobi() ? "司法試験予備試験" : "司法試験";
}
function yearMap() {
  return isYobi() ? YOBI_YEAR_URL_MAP : YEAR_URL_MAP;
}
function resultsMap() {
  return isYobi() ? YOBI_RESULTS_URL_MAP : RESULTS_URL_MAP;
}
function subjects() {
  return isYobi() ? YOBI_TANTOU_SUBJECTS : TANTOU_SUBJECTS;
}
// 取得対象。予備は個別科目が属するグループPDF（憲法・行政法 など）を取得し、
// 科目名の表記揺れ（一般教養科目／一般教養）に備えて別名候補を渡す。司法は
// 科目がそのままPDF単位なので科目名をそのまま使う。
function subjectArg(subject) {
  if (!isYobi()) return subject;
  return yobiSubjectCandidates(YOBI_TANTOU_DEF[subject].group);
}

// 対応年度: 試験問題ページ・結果ページの両方が登録済みの年度。司法試験は
// さらに3科目制（平成27年以降）に限る。予備試験は平成23年以降。
function supportedYearKeys() {
  const ym = yearMap();
  const rm = resultsMap();
  return Object.keys(ym)
    .filter((k) => k in rm && (isYobi() || isThreeSubjectYear(k)))
    .reverse(); // 新しい年度を先頭に
}

// リンク探索は yearKey から原典ページURLを引いて tantou-moj.js に委譲する
// （巡回スクリプトと同じコードパスを共有するため、探索本体は URL を受け取る）。
function findQuestionPdfUrl(yearKey, subject) {
  return findTantouQuestionPdfUrl(yearMap()[yearKey], subjectArg(subject));
}
function findAnswerPdfUrl(yearKey, subject) {
  const resultsUrl = resultsMap()[yearKey];
  if (!resultsUrl)
    throw new Error(`${yearKeyToLabel(yearKey)} の結果ページが未登録です。`);
  return findTantouAnswerPdfUrl(resultsUrl, subjectArg(subject));
}
function resolveSourceUrls(yearKey, subject) {
  return resolveTantouSourceUrls(
    yearMap()[yearKey],
    resultsMap()[yearKey],
    subjectArg(subject),
  );
}

// ─── 画面初期化 ───────────────────────────────────────────────────────────
// 試験種別の切替時にも呼ぶため、年度・科目のリストを作り直す。
function initSelectors() {
  fillSelect(
    $("year"),
    supportedYearKeys().map((k) => [k, yearKeyToDisplay(k)]),
  );
  fillSelect($("subject"), subjects().map((s) => [s, s]));
}

// ─── 保存されるファイルの案内 ─────────────────────────────────────────────
// 選択中の試験・年度・科目で、各ボタンが何を保存するかを示す。予備試験は
// 科目グループのまとめPDFから切り出すので、その旨を具体的に書く。
function updateSaveInfo() {
  const yobi = isYobi();
  const subject = $("subject").value;
  $("result-year").textContent = yearKeyToDisplay($("year").value);
  $("result-subject").textContent =
    `${yobi ? "予備試験" : "司法試験"} 短答式 ${subject}`;

  const def = yobi ? YOBI_TANTOU_DEF[subject] : null;
  const question =
    def && def.qHeaders
      ? `「${def.group}」のまとめPDFから、${subject}のページだけを切り出して保存します。`
      : "表紙など設問の無い先頭ページを除いて保存します。";
  const answer =
    def && def.group !== subject
      ? `1ページの表に複数科目が載っているため、「${def.group}」の表をそのまま保存します。`
      : "各問の正解と配点をまとめた表を保存します。";
  $("q-info").textContent = question;
  $("a-info").textContent = answer;
}

// 資料を選び直したとき。前の資料についての結果表示を消す（処理中は残す）
function onSelectionChange() {
  if (!isRunning()) clearStatus();
  saveSelection({
    exam: isYobi() ? "yobi" : "shihou",
    year: $("year").value,
    subject: $("subject").value,
  });
  updateSaveInfo();
}

// 「戻る」や再読み込みのとき、前の選択に戻す
function restoreSelection() {
  const { exam, year, subject } = savedSelection();
  checkRadio("exam", exam);
  initSelectors();
  chooseOption($("year"), year);
  chooseOption($("subject"), subject);
}

// ─── 保存 ─────────────────────────────────────────────────────────────────
// 以下の save* は bindAction() から呼ばれ、完了の文を返す（失敗は例外にする）。

// 1種類（問題 or 正答）の原典PDFを取得し、左上の見出しスタンプと出典
// フッターを印字したバイト列と基本ファイル名を返す。
//
// 問題は、取り込み済みのページ範囲（converted/tantou/）で該当ページだけに絞る。
// 予備の分割科目はグループPDFから当該科目だけ、それ以外（司法、予備の一般教養）
// は表紙などを除いた本文のみ。まだ取り込まれていない資料は全ページを保存する。
// 正答及び配点は表紙が無いので常に全体。
async function buildOnePdf(yearKey, subject, docType, sourceUrls, note) {
  const yearLabel = yearKeyToLabel(yearKey);
  let pdfUrl;
  let pageRange = null;
  if (docType === "問題") {
    const entry = await loadTantouQuestion({ yobi: isYobi(), yearKey, subject });
    if (entry) {
      ({ pdfUrl, pageRange } = entry);
    } else {
      pdfUrl = await findQuestionPdfUrl(yearKey, subject);
      note(
        "ページ範囲のデータがまだ無いため、問題は元のPDFの全ページを保存します。",
      );
    }
  } else {
    pdfUrl = await findAnswerPdfUrl(yearKey, subject);
  }
  const pdfBytes = await fetchPdf(pdfUrl);
  const baseName = `${yearLabel}${examLabel()}短答式${subject}${docType}`;
  // 左上ラベルの種類表記は「問題」か「正答」に短縮する
  const typeShort = docType === "問題" ? "問題" : "正答";
  const topLabel = `${yearLabel}　${isYobi() ? "予備　" : ""}${subject}　${typeShort}`;
  const { bytes } = await buildStampedPdf(
    pdfBytes,
    pageRange,
    baseName,
    sourceUrls,
    DOC_TYPES,
    topLabel,
  );
  return { bytes, baseName };
}

// 問題・正答のどちらか1つを保存する
async function saveSingle(docType, progress, note) {
  const yearKey = $("year").value;
  const subject = $("subject").value;
  progress(0.05);
  const sourceUrls = await resolveSourceUrls(yearKey, subject);
  progress(0.4);
  const { bytes, baseName } = await buildOnePdf(
    yearKey,
    subject,
    docType,
    sourceUrls,
    note,
  );
  triggerDownload(
    new Blob([bytes], { type: "application/pdf" }),
    `${baseName}.pdf`,
  );
  return `「${baseName}.pdf」を保存しました。`;
}

// 問題と正答を、1つのzipにまとめて保存する
async function saveZip(progress, note) {
  const yearKey = $("year").value;
  const subject = $("subject").value;
  progress(0.05);
  const folder = `${yearKeyToLabel(yearKey)}${examLabel()}短答式${subject}一式`;
  const sourceUrls = await resolveSourceUrls(yearKey, subject);
  progress(0.3);
  const files = {};
  let done = 0;
  // 問題・正答を並列に取得・整形する（失敗は種類ごとに隔離）
  await Promise.all(
    DOC_TYPES.map(async (docType) => {
      try {
        const { bytes, baseName } = await buildOnePdf(
          yearKey,
          subject,
          docType,
          sourceUrls,
          note,
        );
        files[`${folder}/${baseName}.pdf`] = new Uint8Array(bytes);
      } catch (e) {
        note(`${docType}は取得できませんでした（${e.message}）。`);
      }
      progress(0.3 + 0.6 * (++done / DOC_TYPES.length));
    }),
  );

  const n = Object.keys(files).length;
  if (n === 0) throw new Error("どのPDFも取得できませんでした。");
  const { zipSync } = await loadFflate();
  const zipped = zipSync(files, { level: 0 }); // PDFは圧縮済みなので格納のみ
  triggerDownload(
    new Blob([zipped], { type: "application/zip" }),
    `${folder}.zip`,
  );
  return `「${folder}.zip」（${n}点）を保存しました。`;
}

// ─── 全文検索 ─────────────────────────────────────────────────────────────
// 事前に取り出した問題文の索引（converted/search/tantou-<試験>/）を科目単位で
// 読み、キーワードに一致する年度を一覧する。結果を押すと画面の
// 選択欄（試験・年度・科目）へ反映する。正答及び配点は検索の対象外。
let searchToken = 0; // 連打時に古い検索結果で上書きしないための世代番号

function searchIsYobi() {
  const el = document.querySelector('input[name="search-exam"]:checked');
  return !!el && el.value === "yobi";
}

// 科目の選択リストを、ダイアログで選ばれている試験に合わせて作り直す。
// 同じ名前の科目があれば選んだままにし、無ければメイン画面の科目に合わせる。
function buildSearchSubjects() {
  const sel = $("search-subject");
  const keep = sel.value || $("subject").value;
  fillSelect(sel, tantouSubjects(searchIsYobi()).map((s) => [s, s]));
  if ([...sel.options].some((o) => o.value === keep)) sel.value = keep;
}

// ダイアログを開くたびに、メイン画面の試験・科目に合わせる
function initSearchControls() {
  const exam = isYobi() ? "yobi" : "shihou";
  const radio = document.querySelector(
    `input[name="search-exam"][value="${exam}"]`,
  );
  if (radio) radio.checked = true;
  $("search-subject").value = ""; // 作り直し後はメイン画面の科目に合わせる
  buildSearchSubjects();
}

function preloadSelectedSearch() {
  preloadSearchIndex(searchIsYobi(), [$("search-subject").value], true);
}

async function onSearch() {
  const query = $("search-input").value.trim();
  const results = $("search-results");
  const status = $("search-status");
  results.replaceChildren();
  if (!normalizeQuery(query)) {
    status.textContent = "キーワードを入力してください。";
    return;
  }
  const yobi = searchIsYobi();
  const subject = $("search-subject").value;
  const token = ++searchToken;
  status.textContent = `「${subject}」を検索しています…`;
  try {
    const { hits, searchedYears, missingYears } = await searchSubject({
      yobi,
      tantou: true,
      subjects: [subject],
      types: ["問題"],
      query,
    });
    if (token !== searchToken) return; // 新しい検索が始まっていたら捨てる
    const missingNote = missingYears.length
      ? `（問題文を取り出していない${missingYears.length}年度は対象外）`
      : "";
    if (!searchedYears) {
      status.textContent = `${subject}の問題文はまだ検索できません。問題文の取り出しが済むと検索できるようになります。`;
      return;
    }
    if (!hits.length) {
      status.textContent = `「${query}」は ${subject} の${searchedYears}年度分から見つかりませんでした。${missingNote}`;
      return;
    }
    status.textContent = `「${query}」: ${hits.length}年度（${searchedYears}年度分を検索）${missingNote}`;
    for (const hit of hits) {
      // 最初に一致した設問番号も出す（ほかの問にも一致していれば「ほか」）
      const q = hit.question
        ? ` ${hit.question}${hit.count > 1 ? "ほか" : ""}`
        : "";
      results.appendChild(
        buildHit(hit, `${yearKeyToShort(hit.yearKey)}${q}`, () =>
          applySearchHit(hit, yobi),
        ),
      );
    }
  } catch (e) {
    if (token !== searchToken) return;
    status.textContent = `検索に失敗しました: ${e.message}`;
  }
}

// 検索結果の年度・科目を画面の選択欄へ反映する。ダイアログで試験を切り替えて
// 検索していた場合は、メイン画面もそちらに合わせる。正答が未掲載で保存の対象に
// なっていない年度は、ダイアログを開いたままその旨を知らせる。
function applySearchHit(hit, yobi) {
  const ready = hit.yearKey in (yobi ? YOBI_RESULTS_URL_MAP : RESULTS_URL_MAP);
  if (!ready) {
    $("search-status").textContent =
      `${yearKeyToShort(hit.yearKey)}は、正答及び配点がまだ掲載されていないため選べません。`;
    $("search-status").scrollIntoView({ block: "center" });
    return;
  }
  if (isYobi() !== yobi) {
    document.querySelector(
      `input[name="exam"][value="${yobi ? "yobi" : "shihou"}"]`,
    ).checked = true;
    initSelectors();
  }
  $("year").value = hit.yearKey;
  $("subject").value = hit.subject;
  onSelectionChange();
  $("search-dialog").close();
  $("result-title").focus(); // 選んだ資料の見出しまで画面を送る
}

// ── 起動 ─────────────────────────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", () => {
  restoreSelection();
  updateSaveInfo();
  for (const id of ["year", "subject"])
    $(id).addEventListener("change", onSelectionChange);
  // 試験種別の切替で年度・科目を作り直す
  $("exam").addEventListener("change", () => {
    initSelectors();
    onSelectionChange();
  });

  const failed = "PDFを作成できませんでした。";
  bindAction("zip-save", "zipを作成できませんでした。", saveZip);
  bindAction("q-save", failed, (...a) => saveSingle("問題", ...a));
  bindAction("a-save", failed, (...a) => saveSingle("正答及び配点", ...a));

  setupCommonDialogs(TANTOU_NEWS);
  setupDialog("search-dialog", ["search-open"], () => {
    initSearchControls();
    preloadSelectedSearch();
    $("search-input").focus();
  });
  $("search-exam").addEventListener("change", () => {
    buildSearchSubjects();
    preloadSelectedSearch();
    $("search-results").replaceChildren();
    $("search-status").textContent = "";
  });
  $("search-subject").addEventListener("change", preloadSelectedSearch);
  $("search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    onSearch();
  });
});
