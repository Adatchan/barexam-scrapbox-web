// =============================================================================
// しほしけコンバーター（論文式） UI 層
//
// 画面の初期化とイベントハンドラのみを持つ。実処理は各モジュールに分離:
//   rules.js   テキスト構造の共有ルール（正規表現・判定）
//   data.js    科目定義などのデータテーブル
//   years.js   年度→法務省ページURL対応表（日次クロールが自動更新）
//   news.js    更新情報（日次クロールが自動追記）
//   moj.js     法務省ウェブからの取得（Cloudflare Worker 中継）
//   format.js  テキスト整形（そのまま / Scrapbox 記法）
//   convert.js 取り込み済みデータ（converted/）の読み出しと整形
//   pdfout.js  原典PDFの抜き出し・スタンプ印字・zip
//   search.js  取り込み済みデータの全文検索
// PDFの解析は日次の自動取り込み（scripts/precompute.mjs）が済ませており、
// ブラウザでは行わない。
// =============================================================================
import { YEAR_URL_MAP, RESULTS_URL_MAP } from "./years.js";
import { YOBI_YEAR_URL_MAP, YOBI_RESULTS_URL_MAP } from "./yobi-years.js";
import { NEWS } from "./news.js";
import {
  SUBJECT_MAP,
  subjectSearchGroups,
  yearKeyToLabel,
  yearKeyToDisplay,
  yearKeyToShort,
} from "./data.js";
import { loadSubject, loadText } from "./convert.js";
import { fetchPdf } from "./moj.js";
import {
  YOBI_RONBUN_SUBJECTS,
  YOBI_RONBUN_DEF,
  isYobiRonbunHeld,
} from "./yobi-moj.js";
import { buildStampedPdf, loadFflate } from "./pdfout.js";
import {
  setStatus,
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

// 種類（試験問題／出題の趣旨／採点実感）。予備試験に採点実感は無い。
const TYPE_TABS = {
  試験問題: "tab-mondai",
  出題の趣旨: "tab-shushi",
  採点実感: "tab-saiten",
};
let docTypeNow = "試験問題";

function docTypesOf(yobi) {
  return yobi
    ? ["試験問題", "出題の趣旨"]
    : ["試験問題", "出題の趣旨", "採点実感"];
}

// 種類のタブを選ぶ（表示の更新は呼び出し側で refreshResult() する）
function setType(value) {
  docTypeNow = value;
  for (const [type, id] of Object.entries(TYPE_TABS)) {
    const on = type === value;
    $(id).setAttribute("aria-selected", String(on));
    $(id).tabIndex = on ? 0 : -1; // Tab キーでは選択中のタブだけに止まる
  }
  $("panel").setAttribute("aria-labelledby", TYPE_TABS[value]);
}

// タブはクリックのほか、左右の矢印・Home・End キーで切り替える
function setupTabs() {
  const pick = (type) => {
    setType(type);
    onSelectionChange();
  };
  for (const [type, id] of Object.entries(TYPE_TABS)) {
    $(id).addEventListener("click", () => pick(type));
    $(id).addEventListener("keydown", (e) => {
      const types = docTypesOf(isYobi());
      const at = types.indexOf(type);
      const to = {
        ArrowRight: (at + 1) % types.length,
        ArrowLeft: (at + types.length - 1) % types.length,
        Home: 0,
        End: types.length - 1,
      }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      pick(types[to]);
      $(TYPE_TABS[types[to]]).focus();
    });
  }
}

// 試験種別（司法試験 / 予備試験）。予備は PDF収集モード（jinji07 系統・
// 科目グループ別・出題の趣旨は全科目まとめた1PDF・採点実感なし）。
function isYobi() {
  const el = document.querySelector('input[name="exam"]:checked');
  return !!el && el.value === "yobi";
}

// ─── 画面初期化 ───────────────────────────────────────────────────────────
// 試験種別の切替時にも呼ぶため、年度・科目・種類のリストを作り直す。
function initSelectors() {
  const yobi = isYobi();

  $(TYPE_TABS.採点実感).hidden = yobi;
  setType(docTypesOf(yobi).includes(docTypeNow) ? docTypeNow : "試験問題");

  const yearKeys = yobi
    ? Object.keys(YOBI_YEAR_URL_MAP).filter((k) => k in YOBI_RESULTS_URL_MAP)
    : Object.keys(YEAR_URL_MAP);
  fillSelect(
    $("year"),
    yearKeys.reverse().map((k) => [k, yearKeyToDisplay(k)]),
  );
  fillSelect($("subject"), subjectsOf(yobi).map((s) => [s, s]));
}

function subjectsOf(yobi) {
  return yobi ? YOBI_RONBUN_SUBJECTS : Object.keys(SUBJECT_MAP);
}

// 資料を選び直したとき。前の資料についての結果表示を消して表示し直す
// （処理中は、その処理の結果を出す欄を残す）
function onSelectionChange() {
  if (!isRunning()) clearStatus();
  saveSelection({
    exam: isYobi() ? "yobi" : "shihou",
    year: $("year").value,
    subject: $("subject").value,
    type: docTypeNow,
    format: selectedFormat(),
  });
  refreshResult();
}

// 「戻る」や再読み込みのとき、前の選択に戻す
function restoreSelection() {
  const { exam, year, subject, type, format } = savedSelection();
  checkRadio("exam", exam);
  checkRadio("format", format);
  initSelectors();
  chooseOption($("year"), year);
  chooseOption($("subject"), subject);
  if (docTypesOf(isYobi()).includes(type)) setType(type);
}

// 試験種別の切替: 年度・科目・種類を作り直して表示し直す
function applyExamMode() {
  initSelectors();
  onSelectionChange();
}

// ─── 全文検索 ─────────────────────────────────────────────────────────────
// 事前に正規化した検索用索引（converted/search/）を科目単位で読み、キーワードに
// 一致する年度・種類を一覧する。結果を押すと画面の選択欄へ反映する。
let searchToken = 0; // 連打時に古い検索結果で上書きしないための世代番号
let searchGroups = []; // 検索プルダウンの科目グループ（選択科目は2問まとめ）

// 検索ダイアログ内で選ばれている試験種別（メイン画面とは独立に切り替えられる）
function searchIsYobi() {
  const el = document.querySelector('input[name="search-exam"]:checked');
  return !!el && el.value === "yobi";
}

// 科目の選択リストを、いま選ばれている試験に合わせて作り直す。
// preferMain=true のときはメイン画面で選択中の科目に合わせる。
function buildSearchSubjects(preferMain) {
  const subjSelect = $("search-subject");
  // 試験を切り替えても同じ科目を選び続けられるよう、切替前のラベルを覚えておく
  // （司法「経済法第１問/第２問」↔ 予備「経済法」のように問の分割だけが違う）
  const prevLabel = searchGroups[Number(subjSelect.value)]?.label;
  const baseOf = (s) => s.replace(/第[１２]問(\/第[１２]問)?$/, "");

  searchGroups = subjectSearchGroups(subjectsOf(searchIsYobi()));
  fillSelect(
    subjSelect,
    searchGroups.map((g, i) => [String(i), g.label]),
  );

  const cur = $("subject").value;
  const byCurrent = preferMain
    ? searchGroups.findIndex((g) => g.subjects.includes(cur))
    : -1;
  const byLabel = prevLabel
    ? searchGroups.findIndex((g) => baseOf(g.label) === baseOf(prevLabel))
    : -1;
  const pick = byCurrent >= 0 ? byCurrent : byLabel >= 0 ? byLabel : 0;
  subjSelect.value = String(pick);
}

// ダイアログを開くたびに、メイン画面の試験・科目に合わせて作り直す
function initSearchControls() {
  const exam = isYobi() ? "yobi" : "shihou";
  const radio = document.querySelector(
    `input[name="search-exam"][value="${exam}"]`,
  );
  if (radio) radio.checked = true;
  buildSearchSubjects(true);
}

// 選択中の科目の索引を先に取り寄せ、検索を押したら照合だけで済むようにする
function preloadSelectedSearch() {
  const group = searchGroups[Number($("search-subject").value)];
  if (group) preloadSearchIndex(searchIsYobi(), group.subjects);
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
  const group = searchGroups[Number($("search-subject").value)];
  if (!group) {
    status.textContent = "科目を選んでください。";
    return;
  }
  // 選択科目は第１問・第２問の両方を対象にするので、結果に科目名も出す
  const showSubject = group.subjects.length > 1;
  const token = ++searchToken;
  status.textContent = `「${group.label}」を検索しています…`;

  try {
    const { hits, searchedYears, missingYears } = await searchSubject({
      yobi,
      subjects: group.subjects,
      types: docTypesOf(yobi),
      query,
    });
    if (token !== searchToken) return; // 新しい検索が始まっていたら捨てる
    if (!hits.length) {
      status.textContent =
        `「${query}」は ${group.label} の${searchedYears}年度分から見つかりませんでした。` +
        (missingYears.length
          ? `（データが無い${missingYears.length}年度は対象外）`
          : "");
      return;
    }
    status.textContent =
      `「${query}」: ${hits.length}件（${searchedYears}年度分を検索）` +
      (missingYears.length
        ? `。データが無い${missingYears.length}年度は対象外です。`
        : "");
    for (const hit of hits) {
      const title = [
        yearKeyToShort(hit.yearKey),
        ...(showSubject ? [hit.subject] : []),
        hit.docType,
      ].join(" ");
      results.appendChild(
        buildHit(hit, title, () => applySearchHit(hit, yobi)),
      );
    }
  } catch (e) {
    if (token !== searchToken) return;
    status.textContent = `検索に失敗しました: ${e.message}`;
  }
}

// 検索結果の内容を画面の選択欄へ反映する（選択科目はヒットした問の方を選ぶ）。
// ダイアログで試験を切り替えて検索していた場合は、メイン画面もそちらに合わせる。
function applySearchHit(hit, yobi) {
  if (isYobi() !== yobi) {
    const radio = document.querySelector(
      `input[name="exam"][value="${yobi ? "yobi" : "shihou"}"]`,
    );
    if (radio) {
      radio.checked = true;
      initSelectors(); // 年度・科目・種類を作り直す
    }
  }
  $("subject").value = hit.subject;
  $("year").value = hit.yearKey;
  setType(hit.docType);
  onSelectionChange();
  $("search-dialog").close();
  $("result-title").focus(); // 選んだ資料の見出しまで画面を送る
}

// ─── テキストの表示 ───────────────────────────────────────────────────────
// 年度・科目・種類・出力形式を選んだ時点で、取り込み済みデータから表示する。
// データが無いときは理由と、法務省の掲載ページへのリンクを示す。
let lastResult = "";
// 表示中テキストの .txt 保存ファイル名（司法・予備で命名が異なるため保持）。
let lastTxtName = "";
let refreshToken = 0; // 連続した選択変更で古い結果を表示しないための世代番号

function selectedFormat() {
  const el = document.querySelector('input[name="format"]:checked');
  return el ? el.value : "plain";
}

function currentSelection() {
  return {
    yobi: isYobi(),
    yearKey: $("year").value,
    subject: $("subject").value,
    docType: docTypeNow,
    decorate: selectedFormat() === "scrapbox",
  };
}

// 選択中の種類が掲載される法務省のページ（試験問題は試験問題ページ、趣旨・
// 実感は結果ページ）。
function mojPageUrl({ yobi, yearKey, docType }) {
  const years = yobi ? YOBI_YEAR_URL_MAP : YEAR_URL_MAP;
  const results = yobi ? YOBI_RESULTS_URL_MAP : RESULTS_URL_MAP;
  return (docType === "試験問題" ? years : results)[yearKey] || "";
}

// データが無い組合せの理由。司法試験委員会が公表しないもの・実施されていないものは
// それと分かるように示し、それ以外は公表待ちと案内する。
function missingReason(sel) {
  const { yobi, yearKey, subject, docType } = sel;
  const year = yearKeyToShort(yearKey);
  if (yobi && !isYobiRonbunHeld(yearKey, subject))
    return {
      title: `${year}の予備試験では${subject}は出題されていません`,
      text: "予備試験の論文式は、令和4年に一般教養科目が廃止され、代わりに選択科目が始まりました。",
    };
  if (yobi && docType === "出題の趣旨" && !YOBI_RONBUN_DEF[subject]?.sHeaders)
    return {
      title: `${subject}の出題の趣旨は公表されていません`,
      text: "司法試験委員会はこの科目の出題の趣旨を公表していません。試験問題は表示・保存できます。",
    };
  return {
    title: `${docType}はまだ掲載されていません`,
    text:
      `${year}の${docType}は、法務省ウェブサイトでの公表をまだ確認できていません。` +
      (docType === "試験問題" ? "" : "例年9〜11月頃に公表されます。") +
      "毎日確認しており、公表されるとこのページに追加されます。",
    pageUrl: mojPageUrl(sel),
  };
}

function showResultMessage({ title, text, pageUrl = "" }) {
  lastResult = "";
  $("result-body").hidden = true;
  $("result-message-title").textContent = title;
  $("result-message-text").textContent = text;
  $("result-message-link").href = pageUrl || "#";
  $("result-message-more").hidden = !pageUrl;
  $("result-message").hidden = false;
}

// 原典のうち、この科目が載っているページ（例:「、2〜5ページ」）
function pagesText(range) {
  if (!range) return "";
  const [from, to] = range;
  return `、${from === to ? from : `${from}〜${to}`}ページ`;
}

function showResultText(r, sel) {
  const { yobi, yearKey, subject, docType, decorate } = sel;
  lastResult = r.result;
  const formatSuffix = decorate ? "（scrapbox記法）" : "";
  lastTxtName = `${yearKeyToLabel(yearKey)}${examFileLabel(yobi)}${subject}${docType}${formatSuffix}.txt`;
  $("result").textContent = r.result;
  $("result-src").href = r.pdfUrl;
  $("result-src-pages").textContent = pagesText(r.pageRange);
  $("result-message").hidden = true;
  $("result-body").hidden = false;
}

// 「試験問題、出題の趣旨、採点実感」「試験問題と出題の趣旨」のように並べる
function joinTypes(types) {
  return types.length === 2 ? types.join("と") : types.join("、");
}

// 保存ボタンを、いま掲載されている種類に合わせる。types は掲載済みの種類。
function updateSaves(types, docType) {
  $("saves").hidden = !types.length;
  $("saves-none").hidden = types.length > 0;
  $("save-pdf-box").hidden = !types.includes(docType);
  $("zip-count").textContent = `（${types.length}点）`;
  $("zip-desc").textContent =
    `${joinTypes(types)}のPDFを、科目のページだけ抜き出してまとめます。`;
}

async function refreshResult() {
  const token = ++refreshToken;
  const sel = currentSelection();
  const { yobi, yearKey, subject, docType } = sel;
  $("result-year").textContent = yearKeyToDisplay(yearKey);
  $("result-subject").textContent =
    `${yobi ? "予備試験" : "司法試験"} ${subject}`;
  $("pdf-type").textContent = docType;

  try {
    const data = await loadSubject(sel);
    const r = await loadText(sel);
    if (token !== refreshToken) return; // 新しい選択が来ていたら捨てる
    updateSaves(
      docTypesOf(yobi).filter((t) => data[t]),
      docType,
    );
    if (r) showResultText(r, sel);
    else showResultMessage(missingReason(sel));
  } catch (e) {
    if (token !== refreshToken) return;
    // 何が掲載済みか分からないので、保存ボタンは前のまま残す（押せば取り直す）
    showResultMessage({
      title: "テキストを表示できませんでした",
      text: e.message,
    });
  }
}

async function onCopy() {
  if (!lastResult) return;
  try {
    await navigator.clipboard.writeText(lastResult);
    setStatus("text-status", "本文をコピーしました。", "ok");
  } catch (e) {
    setStatus("text-status", `コピーできませんでした。${e.message}`, "error");
  }
}

function onDownload() {
  if (!lastResult) return;
  triggerDownload(
    new Blob([lastResult], { type: "text/plain;charset=utf-8" }),
    lastTxtName,
  );
  setStatus("text-status", `「${lastTxtName}」を保存しました。`, "ok");
}

// ─── ファイルで保存 ───────────────────────────────────────────────────────
// PDFは、取り込み済みのページ範囲を使って原典から該当ページだけを抜き出す。
// 以下の関数は bindAction() から呼ばれ、完了の文を返す（失敗は例外にする）。

// 保存ファイル名に使う試験名
function examFileLabel(yobi) {
  return yobi ? "司法試験予備試験論文式" : "司法試験";
}

// 1種類の抜粋PDF（出典フッター付き。予備は左上に見出しも印字）を作る。
// data は loadSubject() の結果。
async function buildExcerpt(sel, docType, data) {
  const { yobi, yearKey, subject } = sel;
  const entry = data[docType];
  if (!entry) throw new Error(missingReason({ ...sel, docType }).title);
  const docTypes = docTypesOf(yobi);
  const yearLabel = yearKeyToLabel(yearKey);
  const baseName = `${yearLabel}${examFileLabel(yobi)}${subject}${docType}`;
  const typeShort = docType === "試験問題" ? "問題" : "趣旨";
  const { bytes } = await buildStampedPdf(
    await fetchPdf(entry.pdfUrl),
    entry.pageRange,
    baseName,
    Object.fromEntries(docTypes.map((t) => [t, data[t]?.pdfUrl || null])),
    docTypes,
    yobi ? `${yearLabel}　予備　${subject}　${typeShort}` : undefined,
  );
  return { bytes, baseName };
}

// 選択中の種類のPDFだけを保存する
async function savePdf(progress) {
  const sel = currentSelection();
  progress(0.1);
  const data = await loadSubject(sel);
  progress(0.2);
  const { bytes, baseName } = await buildExcerpt(sel, sel.docType, data);
  triggerDownload(
    new Blob([bytes], { type: "application/pdf" }),
    `${baseName}.pdf`,
  );
  return `「${baseName}.pdf」を保存しました。`;
}

// 掲載されている種類のPDFを、1つのzipにまとめて保存する
async function saveZip(progress, note) {
  const sel = currentSelection();
  const { yobi, yearKey, subject } = sel;
  progress(0.05);
  // zip 内は「[年度]司法試験[科目名]一式」フォルダにまとめる
  const folder = `${yearKeyToLabel(yearKey)}${examFileLabel(yobi)}${subject}一式`;
  const data = await loadSubject(sel);
  progress(0.15);
  const docTypes = docTypesOf(yobi).filter((t) => data[t]);
  const files = {};
  let done = 0;
  // 各種類を並列に取得・整形する（失敗は種類ごとに隔離）
  await Promise.all(
    docTypes.map(async (docType) => {
      try {
        const { bytes, baseName } = await buildExcerpt(sel, docType, data);
        files[`${folder}/${baseName}.pdf`] = new Uint8Array(bytes);
      } catch (e) {
        note(`${docType}は取得できませんでした（${e.message}）。`);
      }
      progress(0.15 + 0.8 * (++done / docTypes.length));
    }),
  );

  const n = Object.keys(files).length;
  if (n === 0) throw new Error("どのPDFも取得できませんでした。");
  const { zipSync } = await loadFflate();
  // PDF は圧縮済みなので再圧縮せず格納のみ（level: 0）
  const zipped = zipSync(files, { level: 0 });
  triggerDownload(
    new Blob([zipped], { type: "application/zip" }),
    `${folder}.zip`,
  );
  return `「${folder}.zip」（${n}点）を保存しました。`;
}

// ─── LLM用 Markdown ──────────────────────────────────────────────────────
// 掲載されている種類を1つの Markdown にまとめて保存する。
// LLM が文脈を把握できるよう、冒頭にメタ情報と出典を付ける。
async function saveLlm() {
  const sel = currentSelection();
  const { yobi, yearKey, subject } = sel;
  const yearLabel = yearKeyToLabel(yearKey);
  const exam = `${yearLabel}${yobi ? "司法試験予備試験" : "司法試験"}`;

  const byType = {};
  for (const docType of docTypesOf(yobi)) {
    const r = await loadText({ ...sel, docType, decorate: false });
    if (r) byType[docType] = r;
  }
  const docTypes = Object.keys(byType);
  if (!docTypes.length) throw new Error("この資料はまだ掲載されていません。");
  const { subjectLabel } = byType[docTypes[0]];

  const intro = yobi
    ? [
        "> この文書は、日本の司法試験予備試験（司法試験の受験資格を得る",
        "> ための国家試験）の論文式試験の過去問題と、その出題趣旨を",
        "> まとめたものです。法律答案の作成・添削・解説の参考資料として",
        "> 利用できます。",
      ]
    : [
        "> この文書は、日本の司法試験（法科大学院修了者等を対象とする",
        "> 国家試験）の論文式試験の過去問題と、その出題趣旨・採点実感を",
        "> まとめたものです。法律答案の作成・添削・解説の参考資料として",
        "> 利用できます。",
      ];
  const md = [
    `# ${exam} 論文式 ${subjectLabel}`,
    "",
    ...intro,
    "",
    "## 書誌情報",
    "",
    `- 試験: ${exam} 論文式試験`,
    `- 科目: ${subjectLabel}`,
    "- 出典: 法務省ウェブサイト（原典PDFを加工して作成）",
    ...docTypes.map((t) => `  - ${t}: ${byType[t].pdfUrl}`),
    "",
    "※ PDFからの自動抽出のため、原文と細部が異なる場合があります。",
    "",
  ];
  for (const t of docTypes) {
    // 1行目（タイトル）と2行目（出典）を除いた本文だけを入れる
    const body = byType[t].result.split("\n").slice(2).join("\n").trim();
    md.push(`## ${t}`, "", body, "");
  }

  const filename = `${yearLabel}${examFileLabel(yobi)}${subject}_LLM用.md`;
  triggerDownload(
    new Blob([md.join("\n")], { type: "text/markdown;charset=utf-8" }),
    filename,
  );
  return `${joinTypes(docTypes)}をまとめた「${filename}」を保存しました。`;
}

// ── 起動 ─────────────────────────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", () => {
  restoreSelection();
  setupTabs();
  // 選択（年度・科目・テキストの形式）を変えたらテキストを表示し直す
  for (const id of ["year", "subject", "format"])
    $(id).addEventListener("change", onSelectionChange);
  $("exam").addEventListener("change", applyExamMode);

  $("copy").addEventListener("click", onCopy);
  $("download").addEventListener("click", onDownload);
  bindAction("save-zip", "zipを作成できませんでした。", saveZip);
  bindAction("save-pdf", "PDFを作成できませんでした。", savePdf);
  bindAction("save-llm", "テキストを作成できませんでした。", saveLlm);
  refreshResult();

  setupCommonDialogs(NEWS);
  setupDialog("search-dialog", ["search-open"], () => {
    initSearchControls();
    preloadSelectedSearch();
    $("search-input").focus();
  });
  $("search-exam").addEventListener("change", () => {
    buildSearchSubjects(false);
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
