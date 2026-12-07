import {makeBlocks} from "./write-blocks.js";

const $ = (id) => document.getElementById(id);
const editor = $("body");
const title = $("title");
const kind = $("kind");
const slug = $("slug");
const keyPrefix = "moonpress-writer:v1:";
const lastKey = keyPrefix + "current";
const trashPrefix = "moonpress-writer:trash:v1:";
const maxBody = 160_000;
const maxShare = 18_000;
const allowed = new Set(["P", "DIV", "H2", "H3", "BLOCKQUOTE", "B", "STRONG",
  "I", "EM", "UL", "OL", "LI", "BR", "A", "HR", "PRE", "IMG", "TABLE", "THEAD", "TBODY", "TR", "TH", "TD", "SPAN", "FIGURE", "FIGCAPTION", "S", "STRIKE", "DEL", "CODE"]);
let id = crypto.randomUUID();
let selection;
let blocks;
let timer;
let dirty = false;
let previewing = false;
let countTimer;
let composing = false;
let savedRecord = "";
let storedValue = null;
let conflict = false;

function linkURL(value) {
  if (!value || /[\s()<>\\]/u.test(value)) return "";
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : "";
  } catch {
    return "";
  }
}

function cleaned(root) {
  const fragment = document.createDocumentFragment();
  function copy(from, to) {
    if (from.nodeType === Node.TEXT_NODE) {
      to.append(document.createTextNode(from.data));
      return;
    }
    if (from.nodeType !== Node.ELEMENT_NODE || ["SCRIPT", "STYLE", "IFRAME", "TEMPLATE"].includes(from.tagName)) return;
    if (from.tagName === "INPUT") {
      if (from.getAttribute("type") === "checkbox" && from.parentElement?.tagName === "LI" &&
          from === from.parentElement.firstElementChild) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.disabled = true;
        box.toggleAttribute("checked", from.hasAttribute("checked"));
        to.append(box);
      }
      return;
    }
    const url = from.tagName === "A" && linkURL(from.getAttribute("href"));
    const tag = from.tagName === "H1" ? "H2" : from.tagName;
    let target = to;
    if (allowed.has(tag) && (tag !== "A" || url)) {
      target = document.createElement(tag);
      if (url) target.href = url;
      if (tag === "TH") target.scope = "col";
      if (tag === "IMG") {
        const src = linkURL(from.getAttribute("src"));
        if (!src) return;
        target.referrerPolicy = "no-referrer";
        target.alt = (from.getAttribute("alt") ?? "").slice(0, 240);
        target.src = src;
      }
      to.append(target);
    }
    for (const child of from.childNodes) copy(child, target);
  }
  for (const child of root.childNodes) copy(child, fragment);
  return fragment;
}

function parse(html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  return cleaned(template.content);
}

function sanitizeHTML(root) {
  const box = document.createElement("div");
  box.append(cleaned(root));
  return box.innerHTML;
}

function snapshot() {
  return {title: title.value.trim(), body: sanitizeHTML(blocks.read()), kind: kind.value,
    slug: slug.value.trim()};
}

function checked(record) {
  if (record && typeof record.title === "string" && record.title.length <= 120 &&
      typeof record.body === "string" && record.body.length <= maxBody &&
      typeof record.slug === "string" && record.slug.length <= 64 &&
      ["post", "page"].includes(record.kind)) return record;
  throw new Error("原稿を読み込めませんでした。");
}

function status(message) {
  $("draft-status").textContent = message;
}

function save() {
  clearTimeout(timer);
  if (!dirty) return true;
  try {
    if (conflict || localStorage.getItem(keyPrefix + id) !== storedValue) {
      conflict = true;
      status("別タブで原稿が更新されました。JSONを書き出して保管するか、再読み込みしてください。");
      return false;
    }
    const record = checked(snapshot());
    const serialized = JSON.stringify(record);
    if (serialized === savedRecord) {
      dirty = false;
      status("このブラウザーに保存済み");
      return true;
    }
    const value = JSON.stringify({...record, updated: Date.now()});
    localStorage.setItem(keyPrefix + id, value);
    storedValue = value;
    localStorage.setItem(lastKey, id);
    savedRecord = serialized;
    dirty = false;
    status("このブラウザーに保存済み");
    return true;
  } catch {
    status("保存できません。書き出しで原稿を保管してください。");
    return false;
  }
}

function updateCount() {
  clearTimeout(countTimer);
  const count = blocks.measure();
  $("document-count").textContent = count.characters.toLocaleString("ja") + "文字 · " +
    count.blocks + "ブロック · 読了の目安 " + Math.ceil(count.characters / 400) + "分";
}

function changed() {
  clearTimeout(countTimer);
  if (!composing) countTimer = setTimeout(updateCount, 60);
  dirty = true;
  status("保存中…");
  clearTimeout(timer);
  timer = setTimeout(save, 260);
}

function restore(key, record) {
  id = key;
  conflict = false;
  try { storedValue = localStorage.getItem(keyPrefix + id); } catch { storedValue = null; }
  selection = undefined;
  dirty = false;
  title.value = record.title;
  slug.value = record.slug;
  kind.value = record.kind;
  savedRecord = record.updated ? JSON.stringify({title:record.title,body:record.body,kind:record.kind,slug:record.slug}) : "";
  blocks.reset(parse(record.body));
  setPreview(false);
  updateCount();
  status(record.updated ? "このブラウザーに保存済み" : "新しい原稿");
  try { localStorage.setItem(lastKey, id); } catch { /* editing still works */ }
}

const draftTextCache = new Map();
function recordText(record) {
  if(draftTextCache.has(record.body)) return draftTextCache.get(record.body);
  const template = document.createElement("template");
  template.innerHTML = record.body;
  template.content.querySelectorAll("script,style,template").forEach(node => node.remove());
  const text=template.content.textContent.replace(/\s+/gu, " ").trim();
  if(draftTextCache.size>=128) draftTextCache.delete(draftTextCache.keys().next().value);
  draftTextCache.set(record.body,text);
  return text;
}

function draftRecords(trash = false) {
  const prefix = trash ? trashPrefix : keyPrefix;
  const records = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (!key?.startsWith(prefix) || key === lastKey) continue;
    try { records.push([key.slice(prefix.length), checked(JSON.parse(localStorage.getItem(key)))]); }
    catch { /* keep invalid entries available for manual recovery */ }
  }
  return records;
}

function renderDrafts() {
  const list = $("draft-list");
  list.replaceChildren();
  try {
    const query = $("draft-search").value.trim().normalize("NFKC").toLocaleLowerCase("ja");
    const inTrash = $("draft-view").value === "trash";
    const allRecords = draftRecords(inTrash);
    const records = allRecords.filter(([, record]) =>
      (!$("draft-kind").value || record.kind === $("draft-kind").value) &&
      (record.title + " " + recordText(record)).normalize("NFKC").toLocaleLowerCase("ja").includes(query));
    $("draft-result-count").textContent = records.length + " / " + allRecords.length + "件";
    const order = $("draft-sort").value;
    records.sort(([ka, a], [kb, b]) => {
      const time = (Number(b.updated) || 0) - (Number(a.updated) || 0);
      const compared = order === "title" ? a.title.localeCompare(b.title, "ja") : order === "oldest" ? -time : time;
      return compared || ka.localeCompare(kb);
    });
    for (const [key, record] of records) {
      const row = document.createElement("div");
      row.className = "draft-row";
      if (inTrash) {
        const label = document.createElement("span");
        label.textContent = record.title || "無題の原稿";
        const recover = document.createElement("button");
        recover.textContent = "復元";
        recover.onclick = () => {
          try {
            const newKey = crypto.randomUUID();
            localStorage.setItem(keyPrefix + newKey, JSON.stringify({...record,updated:Date.now()}));
            localStorage.removeItem(trashPrefix + key);
            $("draft-message").textContent = "下書きへ復元しました。";
            renderDrafts();
          } catch { $("draft-message").textContent = "復元を完了できませんでした。空き容量を確認してください。"; }
        };
        row.append(label, recover);
        list.append(row);
        continue;
      }
      const open = document.createElement("button");
      open.textContent = record.title || "無題の原稿";
      const metadata = document.createElement("small");
      const updated = new Date(Number(record.updated));
      const date = Number.isFinite(updated.getTime()) ? updated.toLocaleString("ja-JP") : "更新日時不明";
      metadata.textContent = Array.from(recordText(record).replace(/\s/gu, "")).length + "文字 · " + (record.kind === "page" ? "固定ページ" : "投稿") + " · " + date + " · " + recordText(record).slice(0, 70);
      open.append(metadata);
      open.onclick = () => { restore(key, record); $("draft-dialog").close(); title.focus(); };
      row.append(open);
      const duplicate = document.createElement("button");
      duplicate.textContent = "複製";
      duplicate.onclick = () => {
        try {
          const copy = {...record, slug:"", title:((record.title || "無題の原稿") + " のコピー").slice(0,120), updated:Date.now()};
          const key = crypto.randomUUID();
          localStorage.setItem(keyPrefix + key, JSON.stringify(copy));
          restore(key, copy);
          $("draft-dialog").close();
          title.focus();
        } catch { $("draft-message").textContent = "複製を保存できませんでした。原稿は保持されています。"; }
      };
      row.append(duplicate);
      const rename = document.createElement("button");
      rename.textContent = "名前を変更";
      rename.onclick = () => {
        const name = prompt("下書きのタイトル（120文字以内）", record.title);
        if (name === null || name.trim() === record.title) return;
        if (name.trim().length > 120) { $("draft-message").textContent = "タイトルは120文字以内で入力してください。"; return; }
        try {
          if (localStorage.getItem(keyPrefix + key) !== JSON.stringify(record)) throw new Error();
          const next = {...record,title:name.trim(),updated:Date.now()};
          localStorage.setItem(keyPrefix + key, JSON.stringify(next));
          if (key === id) restore(key, next);
          renderDrafts();
        } catch { $("draft-message").textContent = "変更できません。別タブの更新や空き容量を確認してください。"; }
      };
      row.append(rename);
      const remove = document.createElement("button");
      remove.textContent = "ゴミ箱へ";
      remove.onclick = () => {
        try {
          if (localStorage.getItem(keyPrefix + key) !== JSON.stringify(record)) throw new Error();
          localStorage.setItem(trashPrefix + key, JSON.stringify(record));
          localStorage.removeItem(keyPrefix + key);
        } catch { $("draft-message").textContent = "ゴミ箱へ移動できませんでした。原稿を確認してください。"; return; }
        if (key === id) restore(crypto.randomUUID(), {title:"",body:"",slug:"",kind:"post"});
        renderDrafts();
      };
      row.append(remove);
      list.append(row);
    }
    if (!records.length) list.textContent = (query || $("draft-kind").value) ? "一致する下書きはありません。" : "下書きはまだありません。";
  } catch { list.textContent = "このブラウザーでは下書きを読み込めません。"; }
}

function openDrafts() {
  if (!save()) return;
  $("draft-message").textContent = "";
  renderDrafts();
  $("draft-dialog").showModal();
}

function setPreview(active) {
  previewing = active;
  $("preview").hidden = !active;
  editor.parentElement.hidden = active;
  document.querySelector(".writer-toolbar").hidden = active;
  $("preview-button").setAttribute("aria-pressed", String(active));
  $("preview-button").textContent = active ? "編集に戻る" : "プレビュー";
  if (active) {
    $("preview-title").textContent = title.value.trim() || "無題の原稿";
    $("preview-body").replaceChildren(cleaned(blocks.read()));
  }
}

function retainSelection() {
  const range = window.getSelection();
  if (range.rangeCount && editor.contains(range.getRangeAt(0).commonAncestorContainer)) {
    selection = range.getRangeAt(0).cloneRange();
  }
  for (const button of document.querySelectorAll("[data-command][aria-pressed]")) {
    button.setAttribute("aria-pressed", String(editor.contains(range.anchorNode) &&
      document.queryCommandState(button.dataset.command)));
  }
}

function format(command, value) {
  const editable = blocks.current();
  if (!editable) return;
  editable.focus();
  const range = window.getSelection();
  if (selection && editable.contains(selection.commonAncestorContainer)) {
    range.removeAllRanges();
    range.addRange(selection);
  }
  document.execCommand(command, false, value);
  retainSelection();
  changed();
}

function escapeMarkdown(text) {
  return text.replace(/[\\`*_{}\[\]<>#~!|]/g, "\\$&")
    .replace(/^(\s*)([-+])(?=\s)/gm, "$1\\$2").replace(/^(\s*\d+)\.(?=\s)/gm, "$1\\.");
}

function markdown(root) {
  function render(node) {
    if (node.nodeType === Node.TEXT_NODE) return escapeMarkdown(node.data.replace(/\u00a0/g, " "));
    const content = () => Array.from(node.childNodes, render).join("");
    switch (node.tagName) {
      case "P": case "DIV": return content().trim() + "\n\n";
      case "H2": case "H3": return "#".repeat(Number(node.tagName[1])) + " " + content().trim() + "\n\n";
      case "BLOCKQUOTE": return content().trim().split("\n").map((line) => "> " + line).join("\n") + "\n\n";
      case "FIGURE": return content().trim() + "\n\n";
      case "FIGCAPTION": return content().trim() + "\n\n";
      case "S": case "STRIKE": case "DEL": return "~~" + content() + "~~";
      case "HR": return "\n---\n\n";
      case "IMG": return "![" + escapeMarkdown(node.alt) + "](" + node.src + ")\n\n";
      case "CODE": {
        const text = node.textContent;
        const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
        const fence = "`".repeat(longest + 1);
        const pad = /^[` ]|[` ]$/.test(text) ? " " : "";
        return fence + pad + text + pad + fence;
      }
      case "PRE": {
        const text = node.textContent;
        const longest = (text.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 2);
        const fence = "`".repeat(longest + 1);
        return fence + "\n" + text + (text.endsWith("\n") ? "" : "\n") + fence + "\n\n";
      }
      case "BR": return "  \n";
      case "STRONG": case "B": case "EM": case "I": {
        const marker = ["B", "STRONG"].includes(node.tagName) ? "**" : "*";
        return content().replace(/\S(?:.*\S)?/g, (text) => marker + text + marker);
      }
      case "A": return "[" + content().trim() + "](" + node.href + ")";
      case "TABLE": {
        const rows = Array.from(node.rows);
        const columns = rows[0]?.cells.length ?? 0;
        if (!columns) return "";
        const cells = row => Array.from(row.cells, cell => render(cell).trim().replace(/\s*\n+\s*/g, " "));
        const line = values => "| " + values.join(" | ") + " |";
        const hasHeading = Array.from(rows[0].cells).some(cell => cell.nodeName === "TH");
        const header = line(hasHeading ? cells(rows.shift()) : Array(columns).fill(""));
        return [header, line(Array(columns).fill("---")), ...rows.map(row => line(cells(row)))].join("\n") + "\n\n";
      }
      case "UL": case "OL": {
        const items = Array.from(node.children).filter((item) => item.tagName === "LI");
        return items.map((item, index) => {
          const prefix = node.tagName === "UL" ? "- " : `${index + 1}. `;
          const box = item.firstElementChild;
          const marker = box?.matches('input[type="checkbox"]') ? (box.hasAttribute("checked") ? "[x] " : "[ ] ") : "";
          return prefix + marker + render(item).trim().replaceAll("\n", "\n" + " ".repeat(prefix.length));
        }).join("\n") + "\n\n";
      }
      default: return content();
    }
  }
  return render(root).trim() + "\n";
}

function filename(value) {
  return value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, "-")
    .replace(/^-|-$/g, "").slice(0, 64).replace(/-$/, "") || "article";
}

function downloadData(name, data, type) {
  const url = URL.createObjectURL(new Blob([data], {type}));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function backupAll() {
  try {
    const documents = draftRecords().map(([,record]) => ({title:record.title,body:record.body,kind:record.kind,slug:record.slug}));
    const data = JSON.stringify({format:"moonpress-drafts",version:1,createdAt:new Date().toISOString(),documents},null,2);
    if (!documents.length) throw new Error("バックアップする下書きがありません。");
    if (documents.length > 100 || new Blob([data]).size > 1100000) throw new Error("一括バックアップは100件・1.1MBまでです。原稿ごとに書き出してください。");
    downloadData("moonpress-drafts.json",data,"application/json;charset=utf-8");
    $("draft-message").textContent = documents.length + "件を書き出しました。";
  } catch (error) { $("draft-message").textContent = error.message || "バックアップできませんでした。"; }
}

function download(extension) {
  const record = snapshot();
  const titleText = record.title || "無題の原稿";
  const name = filename(record.slug || titleText);
  let data;
  let type;
  if (extension === "json") {
    data = JSON.stringify({format:"moonpress-draft",version:1,document:checked(record)}, null, 2);
    type = "application/json;charset=utf-8";
  } else if (extension === "md") {
    data = "---\n" + JSON.stringify({title: titleText, kind: record.kind, slug: name}) + "\n---\n" + markdown(parse(record.body));
    type = "text/markdown;charset=utf-8";
  } else {
    const heading = document.createElement("h1");
    heading.textContent = titleText;
    const label = document.createElement("title");
    label.textContent = titleText;
    data = '<!doctype html><html lang="ja"><head><meta charset="utf-8">' +
      '<meta name="viewport" content="width=device-width,initial-scale=1">' + label.outerHTML +
      '<style>body{width:min(46rem,calc(100% - 2rem));margin:3rem auto;font:1.05rem/1.7 system-ui,sans-serif;overflow-wrap:anywhere}img{max-width:100%;height:auto}pre{white-space:pre-wrap}blockquote{border-inline-start:.2rem solid #666;padding-inline-start:1rem}table{border-collapse:collapse;width:100%}th,td{border:1px solid #aaa;padding:.35rem;text-align:start}li:has(>input[type=checkbox]){list-style:none}</style>' +
      '</head><body><main>' + heading.outerHTML + record.body + '</main></body></html>';
    type = "text/html;charset=utf-8";
  }
  downloadData(name + "." + extension, data, type);
}

async function translate(bytes, stream, limit) {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) {
      await reader.cancel();
      throw new Error("記事が長すぎます。HTMLを書き出してください。");
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

let sharing = false;
async function share() {
  if (sharing) return;
  sharing = true;
  $("share-button").disabled = true;
  const out = $("share-url");
  const error = $("share-error");
  $("share-field").hidden = true;
  $("copy").hidden = true;
  error.textContent = "リンクを作成中…";
  $("share-dialog").showModal();
  try {
    const record = checked(snapshot());
    const article = parse(record.body);
    if (!record.title || (!article.textContent.trim() && !article.querySelector("img"))) throw new Error("タイトルと本文を入力してください。");
    const encoded = new TextEncoder().encode(JSON.stringify(record));
    const compressed = await translate(encoded, new CompressionStream("gzip"), maxShare);
    const data = btoa(String.fromCharCode(...compressed)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
    const url = new URL(location.href);
    url.hash = "read=" + data;
    url.search = "";
    out.value = url.href;
    error.textContent = "";
    $("share-field").hidden = false;
    $("copy").hidden = false;
  } catch (reason) {
    error.textContent = reason.message || "リンクを作成できませんでした。";
  } finally { sharing = false; $("share-button").disabled = false; }
}

async function readShared(encoded) {
  document.body.classList.add("reader");
  try {
    if (!/^[a-zA-Z0-9_-]{1,24000}$/.test(encoded)) throw new Error();
    const bytes = Uint8Array.from(atob(encoded.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    const raw = await translate(bytes, new DecompressionStream("gzip"), maxBody * 4);
    const record = checked(JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(raw)));
    $("reader-title").textContent = record.title;
    $("reader-body").replaceChildren(parse(record.body));
    document.title = record.title + " · MoonPress";
    $("reader").hidden = false;
  } catch {
    $("reader-error").textContent = "この共有リンクは開けません。送り主から新しいリンクを受け取ってください。";
    $("reader-error").hidden = false;
  }
}

let importReadVersion = 0;
async function readBackupFile(file) {
  const version = ++importReadVersion;
  try {
    if (!file || file.size > 1100000 || !(/\.json$/i.test(file.name) || file.type === "application/json")) {
      throw new Error("1.1MB以内のJSONファイルを一つ選んでください。");
    }
    let text;
    try { text = new TextDecoder("utf-8", {fatal:true}).decode(await file.arrayBuffer()); }
    catch { throw new Error("UTF-8のJSONファイルを選んでください。文字コードを読み込めません。"); }
    if (version !== importReadVersion) return;
    $("import-json").value = text.replace(/^\uFEFF/, "");
    $("import-error").textContent = "ファイルを読み込みました。内容を確認して下書きとして保存してください。";
    $("import-json").focus();
  } catch (error) { if (version === importReadVersion) $("import-error").textContent = error.message || "ファイルを読み込めませんでした。"; }
}

function startEditor() {
  blocks = makeBlocks(editor, changed, linkURL);
  blocks.reset(document.createDocumentFragment());
  updateCount();
  $("workspace").hidden = false;
  try {
    const last = localStorage.getItem(lastKey);
    const stored = last && localStorage.getItem(keyPrefix + last);
    if (stored) restore(last, checked(JSON.parse(stored)));
  } catch {
    status("前回の下書きを開けませんでした。");
  }
  editor.addEventListener("compositionstart", () => { composing = true; clearTimeout(countTimer); });
  editor.addEventListener("compositionend", () => { composing = false; updateCount(); });
  document.addEventListener("selectionchange", retainSelection);
  for (const node of [title, editor, slug, kind]) node.addEventListener("input", changed);
  editor.addEventListener("paste", (event) => {
    const clipboard = event.clipboardData;
    if (!clipboard) return;
    if (event.target instanceof HTMLTextAreaElement) return;
    event.preventDefault();
    const rich = clipboard.getData("text/html");
    const box = document.createElement("div");
    if (rich) box.append(parse(rich));
    if (box.textContent.trim()) format("insertHTML", box.innerHTML);
    else format("insertText", clipboard.getData("text/plain"));
  });
  editor.addEventListener("drop", (event) => event.preventDefault());
  document.querySelector(".writer-toolbar").addEventListener("mousedown", (event) => {
    if (event.target.closest("button")) event.preventDefault();
  });
  for (const button of document.querySelectorAll("[data-command]")) {
    button.onclick = () => format(button.dataset.command);
  }
  $("paragraph").onchange = (event) => format("formatBlock", event.target.value);
  $("inline-code").onclick = () => {
    if (!selection || selection.collapsed || !editor.contains(selection.commonAncestorContainer)) {
      status("コードにする文字を選択してください。");
      return;
    }
    const code = document.createElement("code");
    code.textContent = selection.toString();
    format("insertHTML", code.outerHTML);
  };
  $("insert-link").onclick = () => {
    $("link-error").textContent = "";
    $("link-url").value = "";
    $("link-dialog").showModal();
  };
  $("link-form").onsubmit = (event) => {
    event.preventDefault();
    const url = linkURL($("link-url").value.trim());
    if (!url) { $("link-error").textContent = "https:// から始まるURLを入力してください。"; return; }
    $("link-dialog").close();
    if (!selection || selection.collapsed) {
      const link = document.createElement("a");
      link.href = url;
      link.textContent = url;
      format("insertHTML", link.outerHTML);
    } else format("createLink", url);
  };
  function toggleFocusMode() {
    const active = document.body.classList.toggle("focus-mode");
    $("focus-mode").setAttribute("aria-pressed", String(active));
    $("focus-mode").textContent = active ? "通常の編集に戻る" : "集中編集";
  }
  function findArticle(direction) {
    const result = blocks.find($("article-search").value.trim(), direction);
    $("find-status").textContent = result.total ? result.position + " / " + result.total + "ブロック" : "一致するブロックはありません。";
  }
  $("article-search").oninput = () => findArticle(0);
  $("find-next").onclick = () => findArticle(1);
  $("find-previous").onclick = () => findArticle(-1);
  $("article-search").onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) { event.preventDefault(); findArticle(event.shiftKey ? -1 : 1); }
  };
  $("focus-mode").onclick = toggleFocusMode;
  $("shortcut-help").onclick = () => $("shortcut-dialog").showModal();
  $("new").onclick = () => {
    if (!save()) return;
    restore(crypto.randomUUID(), {title: "", body: "", slug: "", kind: "post"});
    title.focus();
  };
  $("draft-reset").onclick = () => {try{sessionStorage.removeItem("moonpress-draft-query");}catch{}$("draft-search").value="";$("draft-kind").value="";$("draft-view").value="drafts";$("draft-sort").value="newest";renderDrafts();};
  $("open").onclick = openDrafts;
  $("backup-all").onclick = backupAll;
  try { $("draft-search").value=sessionStorage.getItem("moonpress-draft-query")||""; } catch {}
  let searchingComposition = false;
  $("draft-search").addEventListener("compositionstart",()=>{searchingComposition=true;});
  $("draft-search").addEventListener("compositionend",()=>{searchingComposition=false;$("draft-search").dispatchEvent(new Event("input"));});
  $("draft-search").oninput = () => {if(searchingComposition)return;try{sessionStorage.setItem("moonpress-draft-query",$("draft-search").value);}catch{}renderDrafts();};
  $("draft-kind").onchange = renderDrafts;
  $("draft-sort").onchange = renderDrafts;
  $("draft-view").onchange = renderDrafts;
  $("preview-button").onclick = () => setPreview(!previewing);
  $("share-button").onclick = share;
  $("publish-button").onclick = () => {
    download("html");
    status("公開用HTMLを書き出しました。");
  };
  $("copy").onclick = async () => {
    $("share-url").select();
    try {
      await navigator.clipboard.writeText($("share-url").value);
      $("share-error").textContent = "リンクをコピーしました。";
    } catch {
      $("share-error").textContent = "選択したURLをコピーしてください。";
    }
  };
  $("import-dialog").addEventListener("dragover", event => event.preventDefault());
  $("import-dialog").addEventListener("drop", event => {
    event.preventDefault();
    if (event.dataTransfer.files.length !== 1) {
      $("import-error").textContent = "JSONファイルを一つずつドロップしてください。";
      return;
    }
    readBackupFile(event.dataTransfer.files[0]);
  });
  $("import-file").onchange = () => readBackupFile($("import-file").files[0]);
  $("import-backup").onclick = () => {
    importReadVersion++;
    $("import-file").value = "";
    $("import-json").value = "";
    $("import-error").textContent = "";
    $("import-dialog").showModal();
  };
  $("import-form").onsubmit = event => {
    event.preventDefault();
    try {
      const raw = $("import-json").value;
      if (raw.length > 1100000) throw new Error("原稿JSONが長すぎます。");
      const backup = JSON.parse(raw);
      if (backup?.format === "moonpress-drafts" && backup.version === 1) {
        if (!Array.isArray(backup.documents) || !backup.documents.length || backup.documents.length > 100) throw new Error("一括復元は1〜100件です。");
        const records = backup.documents.map(value => {
          const record = checked(value);
          return {title:record.title,body:sanitizeHTML(parse(record.body)),kind:record.kind,slug:record.slug,updated:Date.now()};
        });
        const pages=records.filter(r=>r.kind==="page").length;
        if(!confirm(records.length+"件（投稿"+(records.length-pages)+"件・固定ページ"+pages+"件）を新しい下書きとして復元しますか？"))return;
        if (!save()) throw new Error("現在の原稿を保存できません。先に書き出して保管してください。");
        const added = [];
        try {
          for (const record of records) {
            const key = crypto.randomUUID();
            localStorage.setItem(keyPrefix + key, JSON.stringify(record));
            added.push(key);
          }
        } catch (error) {
          for (const key of added) localStorage.removeItem(keyPrefix + key);
          throw new Error("空き容量不足などにより復元できませんでした。既存の原稿は保持されています。");
        }
        restore(added[0], records[0]);
        $("import-dialog").close();
        status(records.length + "件を新しい下書きとして復元しました。");
        title.focus();
        return;
      }
      if (backup?.format !== "moonpress-draft" || backup.version !== 1) {
        throw new Error("MoonPressの原稿JSONを入力してください。");
      }
      const document = checked(backup.document);
      // Sanitize imported markup before creating the new draft.
      const clean = {...document, body:sanitizeHTML(parse(document.body))};
      if (!save()) return;
      restore(crypto.randomUUID(), clean);
      dirty = true;
      if (!save()) {
        $("import-error").textContent = "読み込みましたが保存できません。書き出して保管してください。";
      } else {
        $("import-dialog").close();
        title.focus();
      }
    } catch (error) {
      $("import-error").textContent = error.message || "原稿JSONを確認してください。";
    }
  };
  $("copy-markdown").onclick = async () => {
    try {
      await navigator.clipboard.writeText(markdown(parse(snapshot().body)));
      status("Markdown本文をコピーしました。");
    } catch { status("コピーできませんでした。Markdownを書き出して保管してください。"); }
  };
  $("backup").onclick = () => download("json");
  $("download").onclick = () => download("md");
  $("export").onclick = () => download("html");
  for (const button of document.querySelectorAll("[data-close]")) {
    button.onclick = () => $(button.dataset.close).close();
  }
  window.addEventListener("keydown", event => {
    if (!event.isComposing && !document.querySelector("dialog[open]") && (event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey && event.key.toLowerCase() === "f") {
      event.preventDefault();
      toggleFocusMode();
    }
    if (!event.isComposing && !document.querySelector("dialog[open]") && (event.ctrlKey || event.metaKey) && !event.altKey && event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      setPreview(!previewing);
    }
    if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (save()) status("このブラウザーに保存済み");
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") save();
  });
  window.addEventListener("beforeunload", event => {
    if (!dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  window.addEventListener("storage", event => {
    if ($("draft-dialog").open) renderDrafts();
    if ((event.key === keyPrefix + id || event.key === null) && event.newValue !== storedValue) {
      conflict = true;
      status("別タブで原稿が更新されました。JSONを書き出して保管するか、再読み込みしてください。");
    }
  });
  window.addEventListener("pagehide", save);
}

if (location.hash.startsWith("#read=")) readShared(location.hash.slice(6));
else startEditor();

window.addEventListener("hashchange", () => location.reload());
