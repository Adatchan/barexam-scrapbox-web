// =============================================================================
// 短答式の問題PDF → 検索用テキストと該当ページ（precompute.mjs 専用）
//
// 短答式は選択式で図表や選択肢の配置が多く、読み物としてのテキスト化には
// 向かないため、画面にテキストは出さない。全文検索の対象にするために、問題
// PDFの本文をブロック（≒段落）単位の文字列の並びとして取り出し、PDF保存で
// 切り出すページ範囲もあわせて求める。
//
//   司法試験: 科目ごとの問題PDF。表紙など設問の無い先頭ページを除く。
//   予備試験: 科目グループのまとめPDF（憲法・行政法 など）から当該科目の
//             ページだけを切り出す（区切りを特定できない年度は作らない）。
//
// scripts/precompute.mjs が converted/tantou/<試験>/<年度>/<科目>.json に
// { 問題: { paras, pdfUrl, pageRange } } として書き出し、build-search-index.mjs が
// 全文検索の索引（converted/search/tantou-<試験>/）を作る。
// =============================================================================
import { YEAR_URL_MAP } from "../../years.js";
import { YOBI_YEAR_URL_MAP } from "../../yobi-years.js";
import { fetchPdf } from "../../moj.js";
import { extractBoxes } from "./parser.js";
import { firstContentPage, findSubjectPageRange } from "./pdfsplit.js";
import { findTantouQuestionPdfUrl } from "../../tantou-moj.js";
import {
  YOBI_TANTOU_DEF,
  YOBI_ALL_HEADERS,
  yobiSubjectCandidates,
} from "../../yobi-moj.js";

// 1年度×1科目の問題PDFの直URLを特定する（未掲載なら例外）
export async function findTantouPdfUrl({ yobi, yearKey, subject }) {
  const pageUrl = (yobi ? YOBI_YEAR_URL_MAP : YEAR_URL_MAP)[yearKey];
  if (!pageUrl) throw new Error(`未対応の年度: ${yearKey}`);
  const def = yobi ? YOBI_TANTOU_DEF[subject] : null;
  if (yobi && !def) throw new Error(`未対応の科目: ${subject}`);

  return findTantouQuestionPdfUrl(
    pageUrl,
    yobi ? yobiSubjectCandidates(def.group) : subject,
  );
}

// 問題PDFを取得し、該当ページの本文を段落の並びにする。
export async function buildTantouEntry({ yobi, subject }, pdfUrl) {
  const def = yobi ? YOBI_TANTOU_DEF[subject] : null;
  const pdfBytes = await fetchPdf(pdfUrl);

  // ページ範囲（1始まり・両端含む。終了 null は末尾まで）
  let range;
  if (def && def.qHeaders) {
    range = await findSubjectPageRange(
      pdfBytes,
      def.qHeaders,
      YOBI_ALL_HEADERS,
    );
    if (!range)
      throw new Error(`「${subject}」の区切りをPDF上で特定できません`);
  } else {
    range = [await firstContentPage(pdfBytes), null];
  }

  const boxes = await extractBoxes(pdfBytes);
  const paras = boxes
    .filter((b) => b.page >= range[0] && b.page <= (range[1] ?? Infinity))
    .map((b) => b.text.trim())
    .filter(Boolean);
  if (!paras.length)
    throw new Error("本文の文字を取り出せませんでした（画像PDF等の可能性）");
  return { paras, pageRange: range };
}
