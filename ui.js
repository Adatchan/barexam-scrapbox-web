// =============================================================================
// 画面部品の共通処理（論文式 app.js・短答式 tantou.js で共有）
//
//   状態表示   操作したボタンのすぐ近くに結果を出す（時間で消さない）
//   実行ボタン 押したボタンの中に進捗を出す。同時に動かすのは1つだけ
//   更新情報   最新1件を本文に、残りをダイアログに出す
//   保存       Blob をファイルとしてダウンロードさせる
//   ダイアログ 使い方・更新情報・検索・スマートフォンのメニュー
//   検索結果   1件分の表示
// =============================================================================
const $ = (id) => document.getElementById(id);

// ─── 状態表示 ─────────────────────────────────────────────────────────────
// 表示欄（.status）は操作ごとにボタンの近くに置いてある。kind は
// ok（完了）/ warn（一部できなかった）/ error（できなかった）/ 空（案内）。
export function setStatus(slotId, text, kind = "") {
  const s = $(slotId);
  s.textContent = text;
  s.className = "status" + (kind ? ` ${kind}` : "");
}

export function clearStatus() {
  for (const s of document.querySelectorAll(".status")) {
    s.textContent = "";
    s.className = "status";
  }
}

// ─── 実行ボタン ───────────────────────────────────────────────────────────
// id のボタンを押すと run(progress, note) を実行し、結果を「<id>-status」に出す。
//   run の戻り値  完了の文
//   progress(0〜1) ボタンの中のバーと % に反映する
//   note(文)       続けられる注意（一部の種類を取得できなかった等）を添える
// ボタンは無効化せず、別の処理の最中に押されたときはその旨を伝える。
let running = "";

export const isRunning = () => running !== "";

export function bindAction(id, failText, run) {
  const btn = $(id);
  const slot = `${id}-status`;
  btn.addEventListener("click", async () => {
    if (running) {
      if (running !== id)
        setStatus(
          slot,
          "ほかのファイルを作成しています。終わってから、もう一度押してください。",
        );
      return;
    }
    running = id;
    clearStatus();
    const label = btn.querySelector(".btn-label");
    const progress = (frac) => {
      const pct = Math.max(0, Math.min(100, Math.round(frac * 100)));
      btn.style.setProperty("--p", `${pct}%`);
      label.dataset.busy = `作成しています… ${pct}%`;
    };
    btn.classList.add("busy");
    btn.setAttribute("aria-busy", "true");
    progress(0);
    const notes = [];
    let text;
    let kind;
    try {
      text = await run(progress, (msg) => notes.push(msg));
      kind = notes.length ? "warn" : "ok";
    } catch (e) {
      text = `${failText}${e.message}`;
      kind = "error";
    } finally {
      btn.classList.remove("busy");
      btn.removeAttribute("aria-busy");
      btn.style.removeProperty("--p");
      delete label.dataset.busy;
      running = "";
    }
    clearStatus(); // 途中で押された別のボタンへの案内も消す
    setStatus(slot, [text, ...notes].join("\n"), kind);
  });
}

// ─── 更新情報 ─────────────────────────────────────────────────────────────
export function initNews(items) {
  const fill = (box, item) => {
    const [y, m, d] = item.date.split(".").map(Number);
    const time = document.createElement("time");
    time.dateTime = item.date.replaceAll(".", "-");
    time.textContent = `${y}年${m}月${d}日`;
    const text = document.createElement("span");
    text.textContent = item.text;
    box.append(time, text);
  };
  if (!items.length) $("news").hidden = true;
  else fill($("news-latest"), items[0]);
  for (const item of items) {
    const li = document.createElement("li");
    fill(li, item);
    $("news-list").appendChild(li);
  }
}

// ─── 保存 ─────────────────────────────────────────────────────────────────
export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Safari ではクリック直後の revoke でダウンロードが失敗することがある
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ─── ダイアログ ───────────────────────────────────────────────────────────
// openIds のどのボタンからも開ける。閉じるボタン・背景・Esc で閉じる。
export function setupDialog(dialogId, openIds, onOpen) {
  const dlg = $(dialogId);
  for (const id of openIds) {
    $(id).addEventListener("click", () => {
      $("menu-dialog").close(); // メニューから開いたときはメニューを閉じる
      dlg.showModal();
      dlg.scrollTop = 0;
      onOpen?.();
    });
  }
  dlg.querySelector(".dlg-close").addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => {
    if (e.target === dlg) dlg.close(); // 背景
  });
  // 検索欄（type="search"）に文字があると、Esc はブラウザの「文字を消す」操作に
  // 使われるため、キー入力でも閉じる。日本語の変換を取り消す Esc では閉じない
  dlg.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
    e.preventDefault();
    dlg.close();
  });
}

// 両ページに共通のダイアログ（メニュー・使い方・更新情報）
export function setupCommonDialogs(news) {
  initNews(news);
  setupDialog("menu-dialog", ["menu-open"]);
  setupDialog("help-dialog", ["help", "menu-help"]);
  setupDialog("news-dialog", ["news-open", "news-all", "menu-news"]);
  setupImageZoom($("help-dialog"));
  // 画面を広げたら（端末の回転など）メニューを残さない
  matchMedia("(min-width: 768px)").addEventListener("change", () =>
    $("menu-dialog").close(),
  );
}

// ─── 選択リスト ───────────────────────────────────────────────────────────
// options は [値, 表示名] の配列
export function fillSelect(select, options) {
  select.replaceChildren(...options.map(([v, text]) => new Option(text, v)));
}

// ─── 選択内容の記憶 ───────────────────────────────────────────────────────
// 別のページから「戻る」と、ブラウザは選択欄の値だけを画面の初期化より後に
// 復元するため、表示中の資料と食い違う。そこで選択欄の自動復元は止め
// （autocomplete="off"）、選択内容を履歴に覚えておいて初期化のときに反映する。
export function saveSelection(selection) {
  history.replaceState({ selection }, "");
}

export const savedSelection = () => history.state?.selection || {};

export function checkRadio(name, value) {
  const el = document.querySelector(`input[name="${name}"][value="${value}"]`);
  if (el) el.checked = true;
}

// 選択肢に無い値（保存後に一覧が変わった場合など）は無視する
export function chooseOption(select, value) {
  if ([...select.options].some((o) => o.value === value)) select.value = value;
}

// ─── 検索結果 ─────────────────────────────────────────────────────────────
// 1件分。見出し（title）を押すと onPick を呼ぶ（画面の選択欄へ反映して閉じる）。
export function buildHit(hit, title, onPick) {
  const li = document.createElement("li");
  const head = document.createElement("p");
  head.className = "hit-head";
  const link = document.createElement("button");
  link.type = "button";
  link.className = "link hit-link";
  link.textContent = title;
  link.addEventListener("click", onPick);
  const count = document.createElement("span");
  count.textContent = `${hit.count}件`;
  head.append(link, count);

  const snip = document.createElement("p");
  const mark = document.createElement("mark");
  mark.textContent = hit.snippet.match;
  snip.append(hit.snippet.before, mark, hit.snippet.after);

  li.append(head, snip);
  return li;
}

// ─── 使い方の図の拡大表示 ─────────────────────────────────────────────────
// 図（.help-figure a）を押すと、別画面に移らず上に重ねて表示する。画像を押すと
// 全体表示と原寸表示（スクロールできる）を切り替え、背景・閉じるボタン・Esc で
// 閉じる。JS が動かない環境ではリンク先（画像そのもの）が開く。
function setupImageZoom(root) {
  const dlg = $("zoom-dialog");
  const img = dlg.querySelector("img");
  const hint = dlg.querySelector(".zoom-hint");
  const setZoomed = (on) => {
    dlg.classList.toggle("zoomed", on);
    hint.textContent = on
      ? "画像を押すと全体表示に戻ります"
      : "画像を押すと原寸表示に切り替わります";
  };
  dlg.querySelector(".dlg-close").addEventListener("click", () => dlg.close());
  dlg.addEventListener("click", (e) => {
    if (e.target === img) setZoomed(!dlg.classList.contains("zoomed"));
    else if (e.target === dlg) dlg.close();
  });
  root.addEventListener("click", (e) => {
    const link = e.target.closest(".help-figure a");
    if (!link) return;
    e.preventDefault();
    img.src = link.getAttribute("href");
    img.alt = link.querySelector("img").alt;
    setZoomed(false);
    dlg.showModal();
  });
}
