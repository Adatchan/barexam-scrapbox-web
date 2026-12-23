// =============================================================================
// 取り込み: 年度×科目×種類の原典PDFを解析し、本文の段落とページ範囲を静的JSON
// として書き出す。
//   司法試験:   converted/<年度>/<科目>.json
//   予備試験:   converted/yobi/<年度>/<科目>.json
//     （年度キー・科目名が司法と衝突するため yobi/ 配下に分ける）
//   短答式:     converted/tantou/<shihou|yobi>/<年度>/<科目>.json
//     （問題PDFの本文は全文検索に、ページ範囲はPDF保存に使う）
//
// PDFの解析はここだけで行う。ブラウザは解析の道具を持たず、このJSONを整形して
// 表示し、ページ範囲を使って原典PDFから該当ページを抜き出す。JSONが無い資料は
// ブラウザでは扱えない（「取り込み待ち」と案内する）。
//
// 中身は { 種類: { paras, pdfUrl, pageRange } }。
//   pageRange … 抜粋PDFとして切り出す [開始, 終了]（1始まり・両端含む。終了が
//               null なら末尾まで）
//
// 既に converted/ にある本文は作り直さない。過去問のPDFは差し替わらないので
// 取り直す意味がなく（法務省への負荷も無駄）、手作業で直した箇所を上書きして
// しまわないためでもある。pageRange が無い項目には、本文を変えずに pageRange
// だけを書き足す。解析ルールを直して全部を作り直すときは --force。
//
// 最後に全文検索の索引（converted/search/）を converted/ の内容から作り直す
// （scripts/build-search-index.mjs。手で直した箇所も索引に反映される）。
//
// 使い方:
//   npm install                       # pdfjs-dist を入れる
//   node scripts/precompute.mjs       # 未取得の分だけ（日次巡回はこれ）
//   node scripts/precompute.mjs r6 r7 # 指定年度のみ（司法・予備・短答とも）
//   node scripts/precompute.mjs --force       # 全件を作り直す
//   node scripts/precompute.mjs --force r6    # 指定年度を作り直す
// =============================================================================
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildEntry, findPdfUrl } from "./lib/shihou-entry.js";
import { buildYobiEntry, findYobiPdfUrl } from "./lib/yobi-entry.js";
import { buildTantouEntry, findTantouPdfUrl } from "./lib/tantou-entry.js";
import { buildSearchIndexes } from "./build-search-index.mjs";
import { SUBJECT_MAP } from "../data.js";
import { YEAR_URL_MAP, RESULTS_URL_MAP } from "../years.js";
import { YOBI_YEAR_URL_MAP } from "../yobi-years.js";
import { YOBI_RONBUN_SUBJECTS, isYobiRonbunHeld } from "../yobi-moj.js";
import { tantouYearKeys, tantouSubjects } from "../tantou-moj.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "converted");

const args = process.argv.slice(2);
const force = args.includes("--force");
const argYears = args.filter((a) => !a.startsWith("--"));

// 試験ごとの対象と、PDFの直URLを探す関数・PDFからエントリを作る関数
const EXAMS = [
  {
    label: "司法試験",
    dir: OUT,
    years: Object.keys(YEAR_URL_MAP),
    subjects: () => Object.keys(SUBJECT_MAP),
    // 結果ページ未登録の年度は趣旨・採点実感を持たない
    types: (yearKey) =>
      yearKey in RESULTS_URL_MAP
        ? ["試験問題", "出題の趣旨", "採点実感"]
        : ["試験問題"],
    find: findPdfUrl,
    build: buildEntry,
  },
  {
    label: "司法試験予備試験（論文式）",
    dir: join(OUT, "yobi"),
    years: Object.keys(YOBI_YEAR_URL_MAP),
    subjects: (yearKey) =>
      YOBI_RONBUN_SUBJECTS.filter((s) => isYobiRonbunHeld(yearKey, s)),
    types: () => ["試験問題", "出題の趣旨"], // 予備に採点実感は無い
    find: findYobiPdfUrl,
    build: buildYobiEntry,
  },
  ...[false, true].map((yobi) => ({
    label: `短答式（${yobi ? "予備試験" : "司法試験"}）`,
    dir: join(OUT, "tantou", yobi ? "yobi" : "shihou"),
    years: tantouYearKeys(yobi),
    subjects: () => tantouSubjects(yobi),
    types: () => ["問題"],
    find: (sel) => findTantouPdfUrl({ ...sel, yobi }),
    build: (sel, pdfUrl) => buildTantouEntry({ ...sel, yobi }, pdfUrl),
  })),
];

// 既存の JSON（無ければ空）。--force のときは無いものとして扱う
function readExisting(file) {
  if (force) return {};
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return {}; // 未生成
  }
}

const count = { 生成: 0, 範囲を追記: 0, 既存を保持: 0, 未掲載: 0, 失敗: 0 };

// 1件分。返すのは書き出すエントリ（取得できなければ既存のまま。無ければ undefined）
async function buildOne(exam, sel, old) {
  const hasText = !!old?.paras?.length;
  if (hasText && "pageRange" in old) {
    count.既存を保持++;
    return old;
  }
  const name = `${exam.label} ${sel.yearKey} ${sel.subject} ${sel.docType}`;
  let pdfUrl;
  try {
    pdfUrl = await exam.find(sel);
  } catch (e) {
    count.未掲載++;
    console.log(`--  ${name}: ${e.message}`);
    return old;
  }
  try {
    // 本文が既にあれば変えずに範囲だけを足す。リンク先が本文を作ったPDFと
    // 違うなら、範囲も別のPDFのものになるので足さない
    if (hasText && pdfUrl !== old.pdfUrl)
      throw new Error(`PDFのURLが変わっています（${old.pdfUrl} → ${pdfUrl}）`);
    const { paras, pageRange } = await exam.build(sel, pdfUrl);
    if (hasText) {
      count.範囲を追記++;
      return { ...old, pageRange };
    }
    count.生成++;
    console.log(`OK  ${name} (${paras.length}段落)`);
    return { paras, pdfUrl, pageRange };
  } catch (e) {
    count.失敗++;
    console.log(`NG  ${name}: ${e.message}（${pdfUrl}）`);
    return old;
  }
}

for (const exam of EXAMS) {
  console.log(`\n##### ${exam.label} #####`);
  const years = argYears.length
    ? exam.years.filter((k) => argYears.includes(k))
    : exam.years;
  for (const yearKey of years) {
    for (const subject of exam.subjects(yearKey)) {
      const file = join(exam.dir, yearKey, `${subject}.json`);
      const existing = readExisting(file);
      const out = { ...existing };
      let changed = false;
      for (const docType of exam.types(yearKey)) {
        const entry = await buildOne(
          exam,
          { yearKey, subject, docType },
          existing[docType],
        );
        if (entry === existing[docType]) continue;
        out[docType] = entry;
        changed = true;
      }
      if (!changed) continue;
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify(out));
    }
  }
}

console.log(
  `\n完了: ${Object.entries(count)
    .map(([k, n]) => `${n}件 ${k}`)
    .join(" / ")}`,
);

// ── 全文検索の索引 ────────────────────────────────────────────────────────
const idx = buildSearchIndexes();
console.log(
  `全文検索の索引: ${idx.written}件 更新 / ${idx.unchanged}件 変更なし` +
    (idx.removed ? ` / ${idx.removed}件 削除` : ""),
);

// PDFは掲載されているのに取り込めなかった資料は、画面で使えないまま残る。
// 気づけるよう終了コードで知らせる（取り込めた分の書き出しは済んでいる）。
if (count.失敗) process.exitCode = 1;
