// =============================================================================
// 取り込み済みデータ（converted/）の読み出しと整形
//
// 本文の抽出とページ範囲の特定は、scripts/precompute.mjs（日次の自動取り込み）が
// 済ませて JSON に書き出している。ブラウザはそれを読むだけで、PDFの解析はしない。
//   司法試験:       converted/<年度>/<科目>.json
//   予備試験:       converted/yobi/<年度>/<科目>.json
//   短答式:         converted/tantou/<shihou|yobi>/<年度>/<科目>.json
// 中身は { 種類: { paras, pdfUrl, pageRange } }（precompute.mjs 参照）。
// =============================================================================
import { subjectInfo, yearKeyToLabel } from "./data.js";
import { toScrapbox, toScrapboxNarrative } from "./format.js";

const BASE = "./converted";

// 取得中の Promise ごと保持し、並列呼び出し（zip・LLM保存など）で同じ JSON を
// 重複取得しない。失敗したものは残さず、次の操作で取り直せるようにする。
const cache = new Map(); // URL -> Promise<data | null>

// JSON を読む。まだ取り込まれていない資料（404）は null、通信の失敗は例外にして、
// 「未取り込み」と「読み込めなかった」を取り違えないようにする。
function fetchData(dir, yearKey, subject) {
  const url = `${BASE}/${dir}${yearKey}/${encodeURIComponent(subject)}.json`;
  let pending = cache.get(url);
  if (!pending) {
    pending = (async () => {
      let res;
      try {
        res = await fetch(url, { cache: "no-cache" });
      } catch {
        throw new Error(
          "データを読み込めませんでした。通信状況を確かめて、もう一度お試しください。",
        );
      }
      if (res.status === 404) return null;
      if (!res.ok)
        throw new Error(`データを読み込めませんでした（HTTP ${res.status}）。`);
      return res.json();
    })();
    cache.set(url, pending);
    pending.catch(() => cache.delete(url));
  }
  return pending;
}

// 論文式の1科目分（全種類）。未取り込みなら空のオブジェクト。
export async function loadSubject({ yobi, yearKey, subject }) {
  return (await fetchData(yobi ? "yobi/" : "", yearKey, subject)) || {};
}

// 短答式の問題のエントリ。未取り込みなら null。
export async function loadTantouQuestion({ yobi, yearKey, subject }) {
  const dir = `tantou/${yobi ? "yobi" : "shihou"}/`;
  return (await fetchData(dir, yearKey, subject))?.問題 || null;
}

// 整形時のタイトル・タグ（予備は司法と区別する）
const YOBI_FMT = { examTitle: "司法試験予備試験", examTag: "司法試験予備試験" };

// 年度・科目・種類の本文を、出力形式（そのまま / Scrapbox 記法）に整形する。
// 戻り値は { result, pdfUrl, pageRange, subjectLabel }。未取り込みなら null。
export async function loadText({ yobi, yearKey, subject, docType, decorate }) {
  const entry = (await loadSubject({ yobi, yearKey, subject }))[docType];
  if (!entry?.paras?.length) return null;
  const { paras, pdfUrl, pageRange } = entry;
  const yearLabel = yearKeyToLabel(yearKey);
  const subjectLabel = yobi ? subject : subjectInfo(yearKey, subject)[2];
  const fmt = yobi ? [YOBI_FMT] : [];
  const result =
    docType === "試験問題"
      ? toScrapbox(paras, yearLabel, subjectLabel, pdfUrl, decorate, ...fmt)
      : toScrapboxNarrative(
          paras,
          yearLabel,
          subjectLabel,
          docType,
          pdfUrl,
          decorate,
          ...fmt,
        );
  return { result, pdfUrl, pageRange, subjectLabel };
}
