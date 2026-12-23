// =============================================================================
// PDF.js の読み込み（取り込みスクリプト専用。ブラウザには配信しない）
//
// PDFの解析は scripts/precompute.mjs だけが行い、ブラウザは取り込み済みの
// 本文とページ範囲（converted/）を使う。CMap（CID フォントの文字コード表）と
// 標準フォントが無いと、埋め込みフォントの種類によってはテキストを1文字も
// 取り出せない（例: 平成30年 民事系の採点実感）ため、pdfjs-dist に同梱の
// ものを渡す。
// =============================================================================
import { createRequire } from "node:module";

// PDFを開く。呼び出し側のバッファは PDF.js に移譲（detach）されるので、
// 使い回せるようコピーを渡す。テストが解析の規則だけを読み込めるよう、
// pdfjs-dist は使う時点で import する。
export async function openPdf(pdfBytes) {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const dir = createRequire(import.meta.url)
    .resolve("pdfjs-dist/package.json")
    .replace(/package\.json$/, "");
  return pdfjs.getDocument({
    data: new Uint8Array(pdfBytes.slice(0)),
    cMapUrl: `${dir}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${dir}standard_fonts/`,
  }).promise;
}
