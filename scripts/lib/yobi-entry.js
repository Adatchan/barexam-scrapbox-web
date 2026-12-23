// =============================================================================
// 予備試験 論文式の取り込み（取得→解析→科目切り出し）。precompute.mjs 専用
//
// 予備の問題・出題の趣旨は科目グループ（憲法・行政法 など）／全科目まとめた
// 1ファイルで公表されるため、司法（shihou-entry.js）のように1科目=1PDFに
// ならない。そこで PDF 全体をテキスト抽出（parser.js）した後、本文先頭の
// インライン角括弧見出し ［科目名］ を境界に当該科目のボックスだけを切り出して
// から、司法と同じ段落復元（parseParagraphs）に流す。
//
// 画像化された PDF（テキストが抽出できない年度・科目）は文字起こしできない。
// その場合は取り込まず、エラーで知らせる。
// =============================================================================
import { yearKeyToLabel } from "../../data.js";
import { nosp } from "../../rules.js";
import { extractBoxes, parseParagraphs } from "./parser.js";
import { firstContentPage } from "./pdfsplit.js";
import { fetchPdf } from "../../moj.js";
import { YOBI_YEAR_URL_MAP, YOBI_RESULTS_URL_MAP } from "../../yobi-years.js";
import {
  YOBI_RONBUN_DEF,
  YOBI_ALL_HEADERS,
  yobiSubjectCandidates,
  findYobiRonbunPdfUrl,
  findYobiShushiPdfUrl,
} from "../../yobi-moj.js";

// テキストが薄すぎる（画像PDFの疑い）と判定する科目あたりの総文字数しきい値。
const MIN_TEXT_CHARS = 200;

// セクション見出し ［科目名］ がボックス先頭付近に現れるか。PDF内では見出しに
// 空白が入る（［憲 法］等）ため nosp で詰めてから閉じ括弧まで厳密一致する
// （「民事」と「民事訴訟法」、「民法」と「民事」の接頭辞衝突を避けるため）。
// 問題PDFは ［科目名］ がボックス先頭だが、出題の趣旨PDFは文書タイトルと同じ
// ボックスに連結することがある（「令和…出題趣旨［憲 法］…」）。そのため先頭
// HEADER_NEAR 文字以内に出現すればセクション開始とみなす。
const HEADER_NEAR = 40;
// 角括弧は年度により全角 ［ ］ と半角 [ ] が混在する（例: 令和4年は ［憲 法]）。
// 全角に正規化してから照合する。
function normBrackets(s) {
  return s.replace(/[[［]/g, "［").replace(/[\]］]/g, "］");
}
// 閉じ記号は年度により順序が乱れて抽出される（平成23年・平成28年の趣旨PDFは
// 「［法律実務基礎科目（民事 ］）」＝ ］ と ） が逆順）。そのため科目名の本体
// までを一致させ、その直後に ］ が閉じ記号だけを挟んで現れることを条件にする。
// 「民事」と「民事訴訟法」のような接頭辞衝突は、直後が閉じ記号でないことで
// 引き続き弾ける。
function subjectHeaderAt(box, names) {
  const t = normBrackets(nosp(box.text));
  return names.some((h) => {
    const core = h.replace(/[）］]+$/, "");
    const idx = t.indexOf(`［${core}`);
    if (idx < 0 || idx >= HEADER_NEAR) return false;
    return /^[）］]{0,2}］/.test(t.slice(idx + 1 + core.length));
  });
}

// 科目グループPDF／全科目まとめPDFのボックス列から、対象科目の区分だけを
// 切り出す。対象見出しのボックスから、次の別科目見出しのボックス手前まで。
// 見出しが見つからなければ null（区分を特定できない）。
//
// pageRange は抜粋PDFとして切り出すページ範囲（[開始, 終了]・1始まり・両端
// 含む。終了 null は末尾まで）。終わりは「最後に文字があるページ」ではなく
// 次の科目が始まるページの手前とする。別紙の見取図のように文字を取り出せない
// ページが末尾にあるため（令和3年 法律実務基礎科目（刑事））。
export function sliceYobiSubjectBoxes(boxes, targetHeaders, allHeaders) {
  const tgt = targetHeaders.map(nosp);
  const others = allHeaders.map(nosp).filter((h) => !tgt.includes(h));
  const s = boxes.findIndex((b) => subjectHeaderAt(b, tgt));
  if (s === -1) return null;
  let e = boxes.length;
  for (let i = s + 1; i < boxes.length; i++) {
    if (subjectHeaderAt(boxes[i], others)) {
      e = i;
      break;
    }
  }
  const slice = boxes.slice(s, e);
  const end =
    e === boxes.length
      ? null
      : Math.max(slice[slice.length - 1].page, boxes[e].page - 1);
  return { slice, pageRange: [slice[0].page, end] };
}

// 年度・科目・種類から原典PDFの直URLを特定する（未掲載なら例外）
export async function findYobiPdfUrl({ yearKey, subject, docType }) {
  if (!(subject in YOBI_RONBUN_DEF))
    throw new Error(`未対応の科目: ${subject}`);
  const def = YOBI_RONBUN_DEF[subject];
  const yearLabel = yearKeyToLabel(yearKey);

  if (docType === "試験問題") {
    if (!(yearKey in YOBI_YEAR_URL_MAP))
      throw new Error(`${yearLabel} は試験問題に未対応です。`);
    return findYobiRonbunPdfUrl(
      YOBI_YEAR_URL_MAP[yearKey],
      yobiSubjectCandidates(def.group),
    );
  }
  if (docType === "出題の趣旨") {
    if (!def.sHeaders)
      throw new Error(`${subject}には出題の趣旨がありません。`);
    if (!(yearKey in YOBI_RESULTS_URL_MAP))
      throw new Error(`${yearLabel} は出題の趣旨に未対応です。`);
    return findYobiShushiPdfUrl(YOBI_RESULTS_URL_MAP[yearKey]);
  }
  throw new Error(`予備試験では未対応の種類: ${docType}`);
}

// 原典PDFを取得・解析し、当該科目の本文の段落（paras）と、抜粋PDFとして切り
// 出すページ範囲（pageRange）を求める。
export async function buildYobiEntry({ subject, docType }, pdfUrl) {
  const def = YOBI_RONBUN_DEF[subject];
  const headers = docType === "試験問題" ? def.qHeaders : def.sHeaders;

  const pdfBytes = await fetchPdf(pdfUrl);
  const boxes = await extractBoxes(pdfBytes);

  // PDF全体がほぼ無文字なら画像PDF。
  const pdfChars = boxes.reduce((n, b) => n + nosp(b.text).length, 0);
  if (pdfChars < MIN_TEXT_CHARS)
    throw new Error(
      `このPDFはテキストをほとんど抽出できませんでした（抽出${pdfChars}字）。` +
        `画像化されたPDFのためテキスト変換はできません。`,
    );

  // 科目で切り出す（qHeaders/sHeaders が null の科目＝単独PDFは全体）。
  let slice = boxes;
  let pageRange;
  if (headers) {
    const section = sliceYobiSubjectBoxes(boxes, headers, YOBI_ALL_HEADERS);
    if (!section)
      throw new Error(
        `「${subject}」の区分（${headers.join("・")}の見出し）を` +
          `特定できませんでした。この年度・種類はテキスト変換に対応していません。`,
      );
    ({ slice, pageRange } = section);
  } else {
    pageRange = [await firstContentPage(pdfBytes), null]; // 表紙等を除く
  }

  // 出題の趣旨PDFは「問題と出題趣旨」が一体のため、各科目セクション内の
  // 趣旨マーカー以降（＝趣旨本文）に絞る。問題文の再掲を落とす。
  // 表記は年度により「（出題の趣旨）」「（出題趣旨）」（平成23〜27年）と揺れ、
  // 問題文と同じボックスに連結していることもある（令和7年の倒産法など）ため、
  // その場合はマーカー以降だけを残す。マーカーが無ければセクション全体を流す。
  const SHUSHI_MARKER_RE = /（\s*出\s*題\s*の?\s*趣\s*旨\s*）/;
  let startMarker = slice[0].text;
  if (docType === "出題の趣旨") {
    const mi = slice.findIndex((b) => SHUSHI_MARKER_RE.test(b.text));
    if (mi !== -1) {
      const m = SHUSHI_MARKER_RE.exec(slice[mi].text);
      if (m.index > 0) {
        slice = slice.slice();
        slice[mi] = { ...slice[mi], text: slice[mi].text.slice(m.index) };
      }
      startMarker = m[0];
    }
  }

  // 終了マーカーは不要（切り出し済み）。
  const { paras } = parseParagraphs(slice, startMarker, null);

  return { paras, pageRange };
}
