// =============================================================================
// 司法試験 論文式の取り込み（取得→解析）。precompute.mjs 専用
//
// 年度・科目・種類から PDF を特定し、取得（moj.js）→ 解析（parser.js）で
// 本文の段落と、抜粋PDFとして切り出すページ範囲を求める。
// =============================================================================
import { YEAR_URL_MAP, RESULTS_URL_MAP } from "../../years.js";
import {
  SUBJECT_MAP,
  subjectInfo,
  Q_KANJI,
  yearKeyToLabel,
} from "../../data.js";
import { normSubject, hasMarker } from "../../rules.js";
import {
  fetchPdf,
  fetchExamPdfUrl,
  fetchShushiPdfUrl,
  fetchSaitenPdfUrl,
} from "../../moj.js";
import {
  extractBoxes,
  isHeader,
  parseParagraphs,
  parseShushiSection,
  parseShushiSectionSelect,
  parseSaitenSection,
} from "./parser.js";

// 年度・科目・種類から原典PDFの直URLを特定する（未掲載なら例外）
export async function findPdfUrl({ yearKey, subject, docType }) {
  if (!(yearKey in YEAR_URL_MAP)) throw new Error(`未対応の年度: ${yearKey}`);
  if (!(subject in SUBJECT_MAP)) throw new Error(`未対応の科目: ${subject}`);

  const yearLabel = yearKeyToLabel(yearKey);
  const [systemName, , , sectionKeyword] = subjectInfo(yearKey, subject);

  if (docType === "試験問題") {
    return fetchExamPdfUrl(YEAR_URL_MAP[yearKey], systemName);
  }
  if (docType === "出題の趣旨") {
    if (!(yearKey in RESULTS_URL_MAP))
      throw new Error(`${yearLabel} は出題の趣旨に未対応です。`);
    return fetchShushiPdfUrl(RESULTS_URL_MAP[yearKey], sectionKeyword);
  }
  if (docType === "採点実感") {
    if (!(yearKey in RESULTS_URL_MAP))
      throw new Error(`${yearLabel} は採点実感に未対応です。`);
    return fetchSaitenPdfUrl(
      RESULTS_URL_MAP[yearKey],
      systemName,
      sectionKeyword,
    );
  }
  throw new Error(`未対応の種類: ${docType}`);
}

// 原典PDFを取得・解析し、本文の段落（paras）と、抜粋PDFとして切り出す
// ページ範囲（pageRange。[開始, 終了]・1始まり・両端含む）を求める。
export async function buildEntry({ yearKey, subject, docType }, pdfUrl) {
  const [systemName, qNum, subjectLabel, sectionKeyword] = subjectInfo(
    yearKey,
    subject,
  );
  let boxes = await extractBoxes(await fetchPdf(pdfUrl));

  // 選択科目の試験問題: セクションを絞り込む
  if (docType === "試験問題" && sectionKeyword) {
    const kwNosp = normSubject(sectionKeyword);
    const direct = (i) => normSubject(boxes[i].text).includes(kwNosp);
    // 「国際関係法（公法系）」のような長い科目名は、PDFのテキスト抽出で
    // 「国際関係法」と「（公法系）」が別の片に分かれることがあるため、
    // 直後の数片を連結したものでも照合する。
    const near = (i) =>
      normSubject(
        boxes
          .slice(i, i + 4)
          .map((b) => b.text)
          .join(""),
      ).includes(kwNosp);
    const hasKw = (i) => direct(i) || near(i);

    let secStart = boxes.findIndex((b, i) => direct(i) && isHeader(b));
    if (secStart === -1) secStart = boxes.findIndex((b, i) => direct(i));
    if (secStart === -1) secStart = boxes.findIndex((b, i) => near(i));
    if (secStart === -1)
      throw new Error(`選択科目PDFに「${sectionKeyword}」が見つかりません。`);
    let secEnd = boxes.length;
    for (let i = secStart + 1; i < boxes.length; i++) {
      if (boxes[i].text.includes("論文式試験問題集") && !hasKw(i)) {
        secEnd = i;
        break;
      }
    }
    boxes = boxes.slice(secStart, secEnd);
  }


  let paras, pageRange;
  if (docType === "試験問題") {
    let startMarker = `〔第${Q_KANJI[qNum]}問〕`;
    let endMarker = null;
    if (Q_KANJI[qNum + 1]) {
      if (sectionKeyword) {
        const cand2 = `〔第${Q_KANJI[qNum + 1]}問〕`;
        if (boxes.some((b) => hasMarker(b.text, cand2))) endMarker = cand2;
      } else {
        const cand = `論文式試験問題集［${systemName}第${Q_KANJI[qNum + 1]}問］`;
        if (boxes.some((b) => hasMarker(b.text, cand))) endMarker = cand;
        else {
          const cand2 = `〔第${Q_KANJI[qNum + 1]}問〕`;
          if (boxes.some((b) => hasMarker(b.text, cand2))) endMarker = cand2;
        }
      }
    }
    ({ paras, pageRange } = parseParagraphs(boxes, startMarker, endMarker));
  } else if (docType === "出題の趣旨") {
    if (sectionKeyword)
      ({ paras, pageRange } = parseShushiSectionSelect(
        boxes,
        sectionKeyword,
        qNum,
      ));
    else ({ paras, pageRange } = parseShushiSection(boxes, systemName, qNum));
  } else {
    ({ paras, pageRange } = parseSaitenSection(
      boxes,
      systemName,
      qNum,
      sectionKeyword,
      subjectLabel,
    ));
  }


  return { paras, pageRange };
}
