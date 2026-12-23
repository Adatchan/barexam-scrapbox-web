// =============================================================================
// しほしけコンバーター  UI 層
//
// 画面の初期化とイベントハンドラのみを持つ。実処理は各モジュールに分離:
//   rules.js   テキスト構造の共有ルール（正規表現・判定）
//   data.js    科目定義などのデータテーブル
//   years.js   年度→法務省ページURL対応表（日次クロールが自動更新）
//   news.js    更新情報（日次クロールが自動追記）
//   moj.js     法務省ウェブからの取得（Cloudflare Worker 中継）
//   format.js  テキスト整形（ノーマル / Scrapbox 記法）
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
  subjectSystem,
  SYSTEM_BG,
} from "./data.js";
import { loadSubject, loadText } from "./convert.js";
import { fetchPdf } from "./moj.js";
import {
  YOBI_RONBUN_SUBJECTS,
  YOBI_RONBUN_DEF,
  isYobiRonbunHeld,
} from "./yobi-moj.js";
import { buildStampedPdf, loadFflate } from "./pdfout.js";
import { enhanceSelect } from "./colorselect.js";
import { celebrate, alarmError, showToast } from "./effects.js";
import {
  setStatus,
  clearStatus,
  clearStaleStatus,
  addNote,
  setActionButtons,
  startBusy,
  initNewsBar,
  triggerDownload,
  closeDialog,
  setupDialog,
  buildHitCard,
  setupImageZoom,
  setupFilterToggle,
  setupSaveSheet,
} from "./ui.js";
import {
  searchSubject,
  normalizeQuery,
  preloadSearchIndex,
} from "./search.js";

const $ = (id) => document.getElementById(id);

// 種類（試験問題／出題の趣旨／採点実感）の現在値と設定
function currentType() {
  const el = document.querySelector('#type input[name="type"]:checked');
  return el ? el.value : "試験問題";
}

function setType(value) {
  const el = document.querySelector(
    `#type input[name="type"][value="${value}"]`,
  );
  if (el) el.checked = true;
  return !!el;
}

// 「ファイルで保存」の一式zip・LLM用は科目単位で、司法は3点（問題・趣旨・
// 実感）、予備は2点（問題・趣旨）をまとめる。ボタンの小ラベルと説明を合わせる。
function updateSavePills() {
  const n = isYobi() ? "2点" : "3点";
  const kinds = isYobi()
    ? "試験問題・出題の趣旨"
    : "試験問題・出題の趣旨・採点実感";
  $("zip-pill").textContent = n;
  $("llm-pill").textContent = n;
  $("save-zip").title = `この科目の${kinds}の抜粋PDFを1つのzipにまとめて保存します`;
  $("save-llm").title = `この科目の${kinds}を、メタ情報・出典付きの1つのMarkdownにまとめて保存します（LLMに渡す用）`;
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

  // 種類: 予備に採点実感は無いため2種類。司法は3種類。
  // チップ（中身はラジオ）で作る。
  const typeBox = $("type");
  const keepType = currentType();
  typeBox.innerHTML = "";
  const typeOpts = yobi
    ? ["試験問題", "出題の趣旨"]
    : ["試験問題", "出題の趣旨", "採点実感"];
  for (const t of typeOpts) {
    const label = document.createElement("label");
    label.className = "chip";
    const input = document.createElement("input");
    input.type = "radio";
    input.name = "type";
    input.value = t;
    input.checked = t === keepType;
    const span = document.createElement("span");
    span.textContent = t;
    label.append(input, span);
    typeBox.appendChild(label);
  }
  if (!typeBox.querySelector("input:checked"))
    typeBox.querySelector("input").checked = true;

  const yearSelect = $("year");
  yearSelect.innerHTML = "";
  const yearKeys = yobi
    ? Object.keys(YOBI_YEAR_URL_MAP)
        .filter((k) => k in YOBI_RESULTS_URL_MAP)
        .reverse()
    : Object.keys(YEAR_URL_MAP).reverse();
  for (const k of yearKeys) {
    const opt = document.createElement("option");
    opt.value = k;
    opt.textContent = yearKeyToLabel(k);
    yearSelect.appendChild(opt);
  }
  if (yearSelect._cs) yearSelect._cs.refresh();

  const subjSelect = $("subject");
  subjSelect.innerHTML = "";
  const subs = yobi ? YOBI_RONBUN_SUBJECTS : Object.keys(SUBJECT_MAP);
  for (const s of subs) {
    const opt = document.createElement("option");
    opt.value = s;
    opt.textContent = s;
    const sys = subjectSystem(s);
    if (sys) opt.style.backgroundColor = SYSTEM_BG[sys];
    subjSelect.appendChild(opt);
  }
  // 科目リストを作り直したらカスタムドロップダウンを再同期する
  if (subjSelect._cs) subjSelect._cs.refresh();
}

// 試験種別の切替: 司法・予備で画面は共通。年度・科目・種類を作り直し、
// 保存ボタンの点数表示（予備は採点実感なし）を合わせて、テキストを表示し直す。
function applyExamMode() {
  initSelectors();
  updateSavePills();
  clearStatus();
  refreshResult();
}

function closeSearch() {
  closeDialog($("search-dialog"));
}

// ─── 全文検索 ─────────────────────────────────────────────────────────────
// 事前に正規化した検索用索引（converted/search/）を科目単位で読み、キーワードに
// 一致する年度・種類をカードで一覧する。カードを押すと画面の選択欄へ反映する。
let searchToken = 0; // 連打時に古い検索結果で上書きしないための世代番号
let searchGroups = []; // 検索プルダウンの科目グループ（選択科目は2問まとめ）

// 検索ダイアログ内で選ばれている試験種別（メイン画面とは独立に切り替えられる）
function searchIsYobi() {
  const el = document.querySelector('input[name="search-exam"]:checked');
  return !!el && el.value === "yobi";
}

// 科目グループの色分けはメイン画面の科目プルダウンと同じ規則にする
function searchGroupColor(value) {
  const g = searchGroups[Number(value)];
  return g ? SYSTEM_BG[subjectSystem(g.label)] : "";
}

// 科目プルダウン（と種類チェックボックス）を、いま選ばれている試験に合わせて
// 作り直す。preferMain=true のときはメイン画面で選択中の科目に合わせる。
function buildSearchSubjects(preferMain) {
  const yobi = searchIsYobi();
  const subjSelect = $("search-subject");
  // 試験を切り替えても同じ科目を選び続けられるよう、切替前のラベルを覚えておく
  // （司法「経済法第１問/第２問」↔ 予備「経済法」のように問の分割だけが違う）
  const prevLabel = searchGroups[Number(subjSelect.value)]?.label;
  const baseOf = (s) => s.replace(/第[１２]問(\/第[１２]問)?$/, "");

  searchGroups = subjectSearchGroups(
    yobi ? YOBI_RONBUN_SUBJECTS : Object.keys(SUBJECT_MAP),
  );

  subjSelect.innerHTML = "";
  searchGroups.forEach((g, i) => {
    const opt = document.createElement("option");
    opt.value = String(i);
    opt.textContent = g.label;
    const sys = subjectSystem(g.label);
    if (sys) opt.style.backgroundColor = SYSTEM_BG[sys];
    subjSelect.appendChild(opt);
  });

  const cur = $("subject").value;
  const byCurrent = preferMain
    ? searchGroups.findIndex((g) => g.subjects.includes(cur))
    : -1;
  const byLabel = prevLabel
    ? searchGroups.findIndex((g) => baseOf(g.label) === baseOf(prevLabel))
    : -1;
  const pick = byCurrent >= 0 ? byCurrent : byLabel >= 0 ? byLabel : 0;
  subjSelect.value = String(pick);
  if (subjSelect._cs) subjSelect._cs.refresh();

  const typeBox = $("search-types");
  typeBox.innerHTML = "";
  const types = yobi
    ? ["試験問題", "出題の趣旨"]
    : ["試験問題", "出題の趣旨", "採点実感"];
  for (const t of types) {
    const label = document.createElement("label");
    label.className = "chip";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = t;
    cb.checked = true;
    const span = document.createElement("span");
    span.textContent = t;
    label.append(cb, span);
    typeBox.appendChild(label);
  }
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

function selectedSearchTypes() {
  return [...$("search-types").querySelectorAll("input:checked")].map(
    (i) => i.value,
  );
}

async function onSearch() {
  const query = $("search-input").value.trim();
  const results = $("search-results");
  const status = $("search-status");
  results.innerHTML = "";

  if (!normalizeQuery(query)) {
    status.textContent = "キーワードを入力してください。";
    return;
  }
  const types = selectedSearchTypes();
  if (!types.length) {
    status.textContent = "種類を1つ以上選んでください。";
    return;
  }

  const yobi = searchIsYobi();
  const group = searchGroups[Number($("search-subject").value)];
  if (!group) {
    status.textContent = "科目を選んでください。";
    return;
  }
  // 選択科目は第１問・第２問の両方を対象にするので、カードに科目名も出す
  const showSubject = group.subjects.length > 1;
  const token = ++searchToken;
  status.textContent = `「${group.label}」を検索中…`;

  try {
    const { hits, searchedYears, missingYears } = await searchSubject({
      yobi,
      subjects: group.subjects,
      types,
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
      results.appendChild(
        buildHitCard(hit, { showSubject }, (h) => applySearchHit(h, yobi)),
      );
    }
  } catch (e) {
    if (token !== searchToken) return;
    status.textContent = `検索に失敗しました: ${e.message}`;
  }
}

// カードの内容を画面の選択欄へ反映する（選択科目はヒットした問の方を選ぶ）。
// ダイアログで試験を切り替えて検索していた場合は、メイン画面もそちらに合わせる。
function applySearchHit(hit, yobi) {
  if (isYobi() !== yobi) {
    const radio = document.querySelector(
      `input[name="exam"][value="${yobi ? "yobi" : "shihou"}"]`,
    );
    if (radio) {
      radio.checked = true;
      applyExamMode(); // 年度・科目・種類のリストを作り直す
    }
  }
  $("subject").value = hit.subject;
  $("year").value = hit.yearKey;
  setType(hit.docType);
  for (const id of ["year", "subject"]) {
    if ($(id)._cs) $(id)._cs.refresh();
  }
  clearStaleStatus();
  refreshResult();
  closeSearch();
  showToast(`${hit.yearLabel} ${hit.subject} ${hit.docType} を選びました`);
}

// ─── 実行ボタン ───────────────────────────────────────────────────────────
// 状態表示（#status）とボタン内の進捗は ui.js が担う。処理中は次のボタンを
// すべて無効化する。
setActionButtons(["save-pdf", "save-zip", "save-llm"]);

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

function currentYearLabel() {
  return yearKeyToLabel($("year").value);
}

function currentSelection() {
  return {
    yobi: isYobi(),
    yearKey: $("year").value,
    subject: $("subject").value,
    docType: currentType(),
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

// データが無い組合せの理由。法務省が公表しないもの・実施されていないものは
// それと分かるように示し、それ以外は「未公表か取り込み待ち」と案内する。
function missingReason(sel) {
  const { yobi, yearKey, subject, docType } = sel;
  const yearLabel = yearKeyToLabel(yearKey);
  if (yobi && !isYobiRonbunHeld(yearKey, subject))
    return {
      title: `${yearLabel}の予備試験では${subject}は出題されていません`,
      text: "予備試験の論文式は、令和4年に一般教養科目が廃止され、代わりに選択科目が始まりました。",
    };
  if (yobi && docType === "出題の趣旨" && !YOBI_RONBUN_DEF[subject]?.sHeaders)
    return {
      title: `${subject}の出題の趣旨は公表されていません`,
      text: "法務省はこの科目の出題の趣旨を公表していません。試験問題は表示・保存できます。",
    };
  return {
    title: `${yearLabel}の${docType}はまだ取り込まれていません`,
    text:
      (docType === "試験問題"
        ? ""
        : `${yobi ? "出題の趣旨" : "出題の趣旨・採点実感"}は例年9〜11月頃に公表されるため、まだ公表されていない可能性があります。`) +
      "法務省ウェブに掲載されると、1日ほどで自動で追加され、テキストの表示とPDFの保存ができるようになります。",
    pageUrl: mojPageUrl(sel),
  };
}

function resetResultActions() {
  lastResult = "";
  lastTxtName = "";
  $("copy").disabled = true;
  $("download").disabled = true;
  $("result-src").hidden = true;
  $("result-src").removeAttribute("href");
}

function showResultMessage({ title, text, pageUrl = "" }) {
  resetResultActions();
  $("result").textContent = "";
  $("result").hidden = true;
  $("result-message-title").textContent = title;
  $("result-message-text").textContent = text;
  const link = $("result-message-link");
  link.hidden = !pageUrl;
  if (pageUrl) link.href = pageUrl;
  else link.removeAttribute("href");
  $("result-message").hidden = false;
}

function showResultText(r, sel) {
  const { yobi, subject, docType, decorate } = sel;
  lastResult = r.result;
  const formatSuffix = decorate ? "（scrapbox記法）" : "";
  const examLabel = yobi ? "司法試験予備試験論文式" : "司法試験";
  lastTxtName = `${yearKeyToLabel(sel.yearKey)}${examLabel}${subject}${docType}${formatSuffix}.txt`;
  $("result-message").hidden = true;
  $("result").hidden = false;
  $("result").classList.remove("stale");
  $("result").textContent = r.result;
  $("copy").disabled = false;
  $("download").disabled = false;
  if (r.pdfUrl) {
    $("result-src").href = r.pdfUrl;
    $("result-src").hidden = false;
  }
}

async function refreshResult() {
  const token = ++refreshToken;
  const sel = currentSelection();
  const { yobi, yearKey, subject, docType } = sel;
  const examName = yobi ? "予備試験" : "司法試験";
  $("result-title").textContent = `${yearKeyToLabel(yearKey)} ${examName} ${subject}`;
  // 狭い画面でたたんだ選択欄の1行表示と、抜粋PDFの対象の種類
  $("filter-summary").textContent = `${examName}・${yearKeyToLabel(yearKey).replace(/\(.*/, "")}・${subject}`;
  $("pdf-pill").textContent = docType;
  // 読み込みの間は前のテキストを薄く残し、ちらつきを抑える
  $("result").classList.add("stale");
  resetResultActions();

  try {
    const r = await loadText(sel);
    if (token !== refreshToken) return; // 新しい選択が来ていたら捨てる
    if (r) showResultText(r, sel);
    else showResultMessage(missingReason(sel));
  } catch (e) {
    if (token !== refreshToken) return;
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
    celebrate("コピー完了", "クリップボードにコピーしました");
    showToast("クリップボードにコピーしました");
  } catch (e) {
    setStatus(`コピーできませんでした: ${e.message}`, "error");
  }
}

function onDownload() {
  if (!lastResult) return;
  // 表示時に控えたファイル名（司法／予備で命名規則が異なる）を使う。
  const filename =
    lastTxtName || `${currentYearLabel()}テキスト.txt`;
  triggerDownload(
    new Blob([lastResult], { type: "text/plain;charset=utf-8" }),
    filename,
  );
  celebrate("TXTを保存", "ダウンロードフォルダに保存しました");
  showToast(`${filename} を保存しました`);
}

// ─── 原典PDF保存 ─────────────────────────────────────────────────────────
// 取り込み済みのページ範囲を使い、原典PDFから該当ページだけを抜き出して保存
// する。フッターに並べる各種類の原典PDFの直URLも取り込み済みデータから引く。
function docTypesOf(yobi) {
  return yobi
    ? ["試験問題", "出題の趣旨"]
    : ["試験問題", "出題の趣旨", "採点実感"];
}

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

// 選択中の種類の抜粋PDFを保存する
async function onSaveSourcePdf() {
  const sel = currentSelection();
  const { docType } = sel;
  const busy = startBusy("save-pdf", "PDF作成中");
  clearStatus();
  busy.progress(0.1);
  let fallbackUrl = "";
  try {
    const data = await loadSubject(sel);
    fallbackUrl = data[docType]?.pdfUrl || "";
    busy.progress(0.2);
    const { bytes, baseName } = await buildExcerpt(sel, docType, data);
    busy.progress(1.0);
    triggerDownload(
      new Blob([bytes], { type: "application/pdf" }),
      `${baseName}.pdf`,
    );
    celebrate("PDFを保存", "原典から該当ページを抜き出しました");
    showToast(`${docType}のPDFを保存しました`);
  } catch (e) {
    setStatus(
      `抜粋PDFを作成できませんでした: ${e.message}` +
        (fallbackUrl ? "（元のPDFを新しいタブで開きます）" : ""),
      "error",
    );
    if (fallbackUrl) window.open(fallbackUrl, "_blank", "noopener");
    alarmError("エラー", e.message);
  } finally {
    busy.done();
  }
}

// 全種類の抜粋PDFを zip で一括保存する
async function onSaveSourceZip() {
  const sel = currentSelection();
  const { yobi, subject } = sel;
  const busy = startBusy("save-zip", "zip作成中");
  clearStatus();
  busy.progress(0.05);
  try {
    // zip 内は「[年度]司法試験[科目名]一式」フォルダにまとめる
    const folder = `${currentYearLabel()}${examFileLabel(yobi)}${subject}一式`;
    const data = await loadSubject(sel);
    busy.progress(0.15);
    const docTypes = docTypesOf(yobi);
    const files = {};
    let done = 0;
    // 各種類を並列に取得・整形する（失敗は種類ごとに隔離）
    await Promise.allSettled(
      docTypes.map(async (docType) => {
        try {
          const { bytes, baseName } = await buildExcerpt(sel, docType, data);
          files[`${folder}/${baseName}.pdf`] = new Uint8Array(bytes);
        } catch (e) {
          // 未取り込みならその旨だけ、それ以外は失敗の内容を添える
          addNote(
            data[docType]
              ? `${docType}は取得できませんでした（${e.message}）`
              : e.message,
          );
        } finally {
          busy.progress(0.15 + 0.8 * (++done / docTypes.length));
        }
      }),
    );

    const n = Object.keys(files).length;
    if (n === 0) throw new Error("いずれのPDFも取得できませんでした。");

    const { zipSync } = await loadFflate();
    // PDF は圧縮済みなので再圧縮せず格納のみ（level: 0）
    const zipped = zipSync(files, { level: 0 });
    triggerDownload(
      new Blob([zipped], { type: "application/zip" }),
      `${folder}.zip`,
    );
    busy.progress(1.0);
    celebrate("zipを保存", `${n}点の抜粋PDFをまとめました`);
    showToast("一式zipを保存しました");
  } catch (e) {
    setStatus(`一式zipを作成できませんでした: ${e.message}`, "error");
    alarmError("エラー", e.message);
  } finally {
    busy.done();
  }
}

// ─── LLM用 Markdown ──────────────────────────────────────────────────────
// 全種類の本文を { 種類: { body, pdfUrl, subjectLabel } } で返す。取り込まれて
// いない種類は警告して除き、1つも無ければ例外にする。
async function loadBodies(sel) {
  const out = {};
  for (const docType of docTypesOf(sel.yobi)) {
    const r = await loadText({ ...sel, docType, decorate: false });
    if (!r) {
      addNote(missingReason({ ...sel, docType }).title);
      continue;
    }
    // 1行目（タイトル）と2行目（出典）を除き本文だけ取り出す
    out[docType] = { ...r, body: r.result.split("\n").slice(2).join("\n").trim() };
  }
  if (!Object.keys(out).length)
    throw new Error("いずれの種類もまだ取り込まれていません。");
  return out;
}

// 試験問題・出題の趣旨・採点実感を1つの Markdown にまとめて保存する。
// LLM が文脈を把握できるよう、冒頭にメタ情報と出典を付ける。
async function onSaveLlm() {
  if (isYobi()) return onSaveYobiLlm();
  const yearKey = $("year").value;
  const subject = $("subject").value;
  const yearLabel = currentYearLabel();
  const busy = startBusy("save-llm", "作成中");
  clearStatus();
  busy.progress(0.05);
  try {
    const docTypes = docTypesOf(false);
    const byType = await loadBodies(currentSelection());
    const { subjectLabel } = Object.values(byType)[0];
    const md = [];
    md.push(`# ${yearLabel}司法試験 論文式 ${subjectLabel}`);
    md.push("");
    md.push("> この文書は、日本の司法試験（法科大学院修了者等を対象とする");
    md.push("> 国家試験）の論文式試験の過去問題と、その出題趣旨・採点実感を");
    md.push("> まとめたものです。法律答案の作成・添削・解説の参考資料として");
    md.push("> 利用できます。");
    md.push("");
    md.push("## 書誌情報");
    md.push("");
    md.push(`- 試験: ${yearLabel}司法試験 論文式試験`);
    md.push(`- 科目: ${subjectLabel}`);
    md.push("- 出典: 法務省ウェブサイト（原典PDFを加工して作成）");
    for (const docType of docTypes) {
      if (byType[docType]?.pdfUrl)
        md.push(`  - ${docType}: ${byType[docType].pdfUrl}`);
    }
    md.push("");
    md.push(
      "※ PDFからの自動抽出のため、原文と細部が異なる場合があります。",
    );
    md.push("");
    for (const docType of docTypes) {
      if (!byType[docType]) continue;
      md.push(`## ${docType}`);
      md.push("");
      md.push(byType[docType].body);
      md.push("");
    }

    const filename = `${yearLabel}司法試験${subject}_LLM用.md`;
    triggerDownload(
      new Blob([md.join("\n")], { type: "text/markdown;charset=utf-8" }),
      filename,
    );
    busy.progress(1.0);
    celebrate("Markdownを保存", "LLMに渡せる1ファイルを作成しました");
    showToast("LLM用Markdownを保存しました");
  } catch (e) {
    setStatus(`LLM用ファイルを作成できませんでした: ${e.message}`, "error");
    alarmError("エラー", e.message);
  } finally {
    busy.done();
  }
}

// 予備：試験問題・出題の趣旨をテキスト化し、1つの Markdown にまとめて保存する
// （司法の onSaveLlm の予備版。採点実感は無いので2種類）。
async function onSaveYobiLlm() {
  const yearKey = $("year").value;
  const subject = $("subject").value;
  const yearLabel = currentYearLabel();
  const busy = startBusy("save-llm", "作成中");
  clearStatus();
  busy.progress(0.05);
  try {
    const docTypes = docTypesOf(true);
    const byType = await loadBodies(currentSelection());

    const md = [];
    md.push(`# ${yearLabel}司法試験予備試験 論文式 ${subject}`);
    md.push("");
    md.push("> この文書は、日本の司法試験予備試験（司法試験の受験資格を得る");
    md.push("> ための国家試験）の論文式試験の過去問題と、その出題趣旨を");
    md.push("> まとめたものです。法律答案の作成・添削・解説の参考資料として");
    md.push("> 利用できます。");
    md.push("");
    md.push("## 書誌情報");
    md.push("");
    md.push(`- 試験: ${yearLabel}司法試験予備試験 論文式試験`);
    md.push(`- 科目: ${subject}`);
    md.push("- 出典: 法務省ウェブサイト（原典PDFを加工して作成）");
    for (const docType of docTypes) {
      if (byType[docType]?.pdfUrl)
        md.push(`  - ${docType}: ${byType[docType].pdfUrl}`);
    }
    md.push("");
    md.push("※ PDFからの自動抽出のため、原文と細部が異なる場合があります。");
    md.push("");
    for (const docType of docTypes) {
      if (!byType[docType]) continue;
      md.push(`## ${docType}`);
      md.push("");
      md.push(byType[docType].body);
      md.push("");
    }

    const filename = `${yearLabel}司法試験予備試験論文式${subject}_LLM用.md`;
    triggerDownload(
      new Blob([md.join("\n")], { type: "text/markdown;charset=utf-8" }),
      filename,
    );
    busy.progress(1.0);
    celebrate("Markdownを保存", "LLMに渡せる1ファイルを作成しました");
    showToast("LLM用Markdownを保存しました");
  } catch (e) {
    setStatus(`LLM用ファイルを作成できませんでした: ${e.message}`, "error");
    alarmError("エラー", e.message);
  } finally {
    busy.done();
  }
}

// ── 起動 ─────────────────────────────────────────────────────────────────
window.addEventListener("DOMContentLoaded", () => {
  initSelectors();
  // 全プルダウンを同じカスタムドロップダウンに揃える。科目だけ系統色を付ける。
  enhanceSelect($("year"));
  enhanceSelect($("subject"), (v) => SYSTEM_BG[subjectSystem(v)]);
  initNewsBar(NEWS);
  // 選択（年度・科目・種類・出力形式）を変えたらテキストを表示し直す
  for (const id of ["year", "subject", "type"]) {
    $(id).addEventListener("change", () => {
      clearStaleStatus();
      refreshResult();
    });
  }
  for (const r of document.querySelectorAll('input[name="format"]')) {
    r.addEventListener("change", refreshResult);
  }
  for (const r of document.querySelectorAll('input[name="exam"]')) {
    r.addEventListener("change", applyExamMode);
  }
  // ボタンは司法・予備で共通。保存系ハンドラ内で試験を見て分岐する。
  $("copy").addEventListener("click", onCopy);
  $("download").addEventListener("click", onDownload);
  $("save-pdf").addEventListener("click", onSaveSourcePdf);
  $("save-zip").addEventListener("click", onSaveSourceZip);
  $("save-llm").addEventListener("click", onSaveLlm);
  updateSavePills();
  setupFilterToggle();
  setupSaveSheet();
  refreshResult();

  // ダイアログ（ヘルプ・全文検索）。背景クリック・Escでも閉じる。
  setupDialog("help-dialog", "help", "help-close");
  setupImageZoom($("help-dialog")); // ヘルプの画面図はその場で拡大表示
  enhanceSelect($("search-subject"), searchGroupColor);
  setupDialog("search-dialog", "search-open", "search-close", () => {
    initSearchControls();
    preloadSelectedSearch();
    $("search-input").focus();
  });
  for (const r of document.querySelectorAll('input[name="search-exam"]')) {
    r.addEventListener("change", () => {
      buildSearchSubjects(false);
      preloadSelectedSearch();
      $("search-results").innerHTML = "";
      $("search-status").textContent =
        "キーワードを入力して「検索」を押してください。";
    });
  }
  $("search-subject").addEventListener("change", preloadSelectedSearch);
  $("search-run").addEventListener("click", onSearch);
  $("search-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") onSearch();
  });
});
