import './style.css';
import { parseDoc, scanLinks, slugify } from './engine/markdown';
import { moveSection } from './engine/mover';
import type { BrokenLink, MoveResult, OutputDoc, ParsedDoc, RewriteRecord } from './engine/types';

interface LoadedDoc {
  id: string;
  name: string;
  raw: string;
  parsed: ParsedDoc;
}

const state: {
  docs: LoadedDoc[];
  result: MoveResult | null;
} = { docs: [], result: null };

let idSeq = 0;
const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderFileList(): void {
  const el = $('#fileList');
  if (state.docs.length === 0) {
    el.innerHTML = '<p class="hint">尚未载入草稿。请在上方选择 Markdown 文件（最多 6 篇）。</p>';
    return;
  }
  el.innerHTML = state.docs
    .map(
      (d) => `
      <div class="file-item loaded">
        <div class="fname">${esc(d.name)}</div>
        <div class="meta">${d.parsed.sections.length} 个二级标题 · ${d.parsed.lines.length} 行
        · <a href="#" data-remove="${d.id}">移除</a></div>
      </div>`,
    )
    .join('');
  el.querySelectorAll<HTMLElement>('[data-remove]').forEach((a) =>
    a.addEventListener('click', (ev) => {
      ev.preventDefault();
      const id = (ev.target as HTMLElement).dataset.remove!;
      state.docs = state.docs.filter((d) => d.id !== id);
      state.result = null;
      renderAll();
    }),
  );
}

function renderSelectors(): void {
  const srcSel = $('#sourceDoc') as HTMLSelectElement;
  const tgtSel = $('#targetDoc') as HTMLSelectElement;
  const secSel = $('#sectionPick') as HTMLSelectElement;

  const docOpts =
    '<option value="">— 请选择 —</option>' +
    state.docs.map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  srcSel.innerHTML = docOpts;
  tgtSel.innerHTML = docOpts;

  const src = state.docs.find((d) => d.id === srcSel.value);
  if (!src) {
    secSel.innerHTML = '<option value="">— 请先选择源文档 —</option>';
    updateAnchorPreview();
    return;
  }
  secSel.innerHTML =
    '<option value="">— 请选择二级标题 —</option>' +
    src.parsed.sections
      .map(
        (s) =>
          `<option value="${s.index}">${esc(s.heading)}（锚点 ${esc(s.anchor)}，行 ${
            s.startLine + 1
          }–${s.endLine}）</option>`,
      )
      .join('');
  updateAnchorPreview();
}

function updateAnchorPreview(): void {
  const preview = $('#anchorPreview');
  const srcId = ($('#sourceDoc') as HTMLSelectElement).value;
  const secIdx = ($('#sectionPick') as HTMLSelectElement).value;
  const tgtId = ($('#targetDoc') as HTMLSelectElement).value;
  if (!srcId || secIdx === '' || !tgtId) {
    preview.textContent = '';
    return;
  }
  const src = state.docs.find((d) => d.id === srcId)!;
  const tgt = state.docs.find((d) => d.id === tgtId)!;
  const sec = src.parsed.sections[Number(secIdx)];
  if (!sec) {
    preview.textContent = '';
    return;
  }
  const slug = slugify(sec.heading);
  let finalAnchor = sec.anchor;
  const taken = new Set(tgt.parsed.anchorOwners.keys());
  if (taken.has(finalAnchor)) {
    let n = 1;
    while (taken.has(`${sec.anchor}-${n}`)) n++;
    finalAnchor = `${sec.anchor}-${n}`;
  }
  preview.textContent =
    srcId === tgtId
      ? '源文档与目标文档相同，无法移动。'
      : `标题 “${sec.heading}” -> 基础锚点 “${slug}”；移动后在 ${esc(tgt.name)} 中使用锚点 “${finalAnchor}”（撞名时自动加 -1、-2…后缀）。`;
}

function renderBrokenPanel(): void {
  const el = $('#brokenPanel');
  const parsed = state.docs.map((d) => d.parsed);
  if (parsed.length === 0) {
    el.innerHTML = '';
    return;
  }
  const refs = scanLinks(parsed);
  const broken: BrokenLink[] = refs
    .filter((r) => r.brokenReason !== null)
    .map((r) => {
      const doc = state.docs.find((d) => d.id === r.docId)!;
      return {
        docId: r.docId,
        docName: doc.name,
        lineIndex: r.lineIndex + 1,
        raw: r.raw,
        reason: r.brokenReason as string,
        targetFile: r.targetFile,
        fragment: r.fragment,
      };
    });
  if (broken.length === 0) {
    el.innerHTML =
      '<div class="alert ok">当前草稿中的章节链接全部可解析，没有发现断链。</div>';
    return;
  }
  el.innerHTML = `
    <div class="alert warn">
      发现 <strong>${broken.length}</strong> 条断链，将原样保留并在此标出位置；若移动会让其中任何一条变成有效链接，移动将被中止。
      ${brokenTable(broken)}
    </div>`;
}

function brokenTable(broken: BrokenLink[]): string {
  return `
    <table>
      <thead><tr><th>文件</th><th>行号</th><th>链接原文</th><th>原因</th></tr></thead>
      <tbody>
        ${broken
          .map(
            (b) => `
            <tr>
              <td>${esc(b.docName)}</td>
              <td>${b.lineIndex}</td>
              <td><code>${esc(b.raw)}</code></td>
              <td>${esc(b.reason)}</td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
}

function rewriteTable(rewrites: RewriteRecord[]): string {
  if (rewrites.length === 0) {
    return '<p class="hint">没有链接需要改写。</p>';
  }
  return `
    <table>
      <thead><tr><th>文件</th><th>移动后行号</th><th>改写前</th><th>改写后</th><th>说明</th></tr></thead>
      <tbody>
        ${rewrites
          .map(
            (r) => `
            <tr>
              <td>${esc(r.docName)}</td>
              <td>${r.lineIndex}</td>
              <td><code>${esc(r.before.trim())}</code></td>
              <td><code>${esc(r.after.trim())}</code></td>
              <td>${esc(r.note)}</td>
            </tr>`,
          )
          .join('')}
      </tbody>
    </table>`;
}

async function copyText(text: string, btn: HTMLButtonElement): Promise<void> {
  const status = btn.parentElement?.querySelector('.copy-status');
  try {
    await navigator.clipboard.writeText(text);
    if (status) status.textContent = '已复制 ✓';
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      if (status) status.textContent = '已复制 ✓';
    } catch {
      if (status) status.textContent = '复制失败，请手动选择文本';
    }
    document.body.removeChild(ta);
  }
  window.setTimeout(() => {
    if (status) status.textContent = '';
  }, 2500);
}

function renderResult(): void {
  const el = $('#resultPanel');
  const result = state.result;
  if (!result) {
    el.innerHTML = '';
    return;
  }

  if (!result.ok) {
    el.innerHTML = `
      <div class="card">
        <h2>移动已中止，原稿全部保留</h2>
        <div class="alert error">
          <strong>${esc(result.abortReason)}</strong>
          ${
            result.conflicts.length > 0
              ? `<table>
                  <thead><tr><th>文件</th><th>行号</th><th>断链原文</th><th>原本原因</th><th>移动后将指向的锚点</th></tr></thead>
                  <tbody>
                    ${result.conflicts
                      .map(
                        (c) => `
                        <tr>
                          <td>${esc(c.link.docName)}</td>
                          <td>${c.link.lineIndex}</td>
                          <td><code>${esc(c.link.raw)}</code></td>
                          <td>${esc(c.link.reason)}</td>
                          <td><code>#${esc(c.wouldResolveAnchor)}</code></td>
                        </tr>`,
                      )
                      .join('')}
                  </tbody>
                </table>`
              : ''
          }
        </div>
        ${
          result.brokenLinks.length > 0
            ? `<h2 style="margin-top:16px">原稿中的断链（未改动）</h2>${brokenTable(result.brokenLinks)}`
            : ''
        }
      </div>`;
    return;
  }

  el.innerHTML = `
    <div class="card">
      <h2>移动完成</h2>
      <div class="alert ok">
        章节 “<strong>${esc(result.movedHeading)}</strong>” 已移至目标文档末尾，新锚点为
        <code>#${esc(result.assignedAnchor)}</code>。共改写 <strong>${result.rewrites.length}</strong>
        条有效链接，每条仍指向移动前的同一节；断链保持原文。
      </div>
      <h2 style="margin-top:16px">链接改写明细</h2>
      ${rewriteTable(result.rewrites)}
      ${
        result.brokenLinks.length > 0
          ? `<h2 style="margin-top:16px">保留未改的断链</h2>${brokenTable(result.brokenLinks)}`
          : ''
      }
      <h2 style="margin-top:16px">改好的草稿（可逐篇复制）</h2>
      <div class="outputs">
        ${result.outputs
          .map(
            (d: OutputDoc) => `
            <div class="output-doc">
              <header class="doc-head">
                <div>
                  <span class="title">${esc(d.name)}</span>
                  <span class="badge ${d.changed ? 'changed' : ''}">${
                    d.changed ? '已改动' : '未改动'
                  }</span>
                </div>
                <div>
                  <button class="secondary" data-copy="${d.id}">复制该篇</button>
                  <span class="copy-status"></span>
                </div>
              </header>
              <textarea readonly>${esc(d.content)}</textarea>
            </div>`,
          )
          .join('')}
      </div>
    </div>`;

  el.querySelectorAll<HTMLButtonElement>('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const doc = result.outputs.find((d) => d.id === btn.dataset.copy)!;
      void copyText(doc.content, btn);
    });
  });
}

function renderAll(): void {
  renderFileList();
  renderSelectors();
  renderBrokenPanel();
  renderResult();
  ($('#moveBtn') as HTMLButtonElement).disabled = state.docs.length < 2;
}

function handleFiles(files: FileList | null): void {
  if (!files) return;
  for (const file of Array.from(files)) {
    if (state.docs.length >= 6) {
      window.alert('最多载入 6 篇 Markdown 草稿，已忽略多余文件。');
      break;
    }
    if (state.docs.some((d) => d.name === file.name)) {
      window.alert(`文件 “${file.name}” 已载入，跳过重复文件。`);
      continue;
    }
    // 同步读取：file.text() 是异步的，统一走 FileReader 包装
    void file.text().then((text) => {
      const id = `doc-${++idSeq}`;
      const parsed = parseDoc(id, file.name, text);
      state.docs.push({ id, name: file.name, raw: text, parsed });
      state.result = null;
      renderAll();
    });
  }
}

function bindEvents(): void {
  $('#fileInput').addEventListener('change', (ev) => {
    handleFiles((ev.target as HTMLInputElement).files);
    (ev.target as HTMLInputElement).value = '';
  });
  $('#sourceDoc').addEventListener('change', () => {
    renderSelectors();
    renderBrokenPanel();
  });
  $('#targetDoc').addEventListener('change', updateAnchorPreview);
  $('#sectionPick').addEventListener('change', updateAnchorPreview);
  $('#moveBtn').addEventListener('click', () => {
    const srcId = ($('#sourceDoc') as HTMLSelectElement).value;
    const tgtId = ($('#targetDoc') as HTMLSelectElement).value;
    const secIdx = ($('#sectionPick') as HTMLSelectElement).value;
    if (!srcId || !tgtId || secIdx === '') {
      window.alert('请先选择源文档、目标文档和要移动的二级标题。');
      return;
    }
    if (srcId === tgtId) {
      window.alert('源文档与目标文档不能相同。');
      return;
    }
    const result = moveSection({
      docs: state.docs.map((d) => d.parsed),
      sourceDocId: srcId,
      sectionIndex: Number(secIdx),
      targetDocId: tgtId,
    });
    state.result = result;
    renderResult();
    if (result.ok) {
      $('#resultPanel').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });
  $('#clearBtn').addEventListener('click', () => {
    state.docs = [];
    state.result = null;
    renderAll();
  });
}

document.querySelector<HTMLDivElement>('#app')!.innerHTML = `
  <header>
    <h1>维修手册拆章工具</h1>
    <p>载入同目录下至多 6 篇 Markdown 草稿，选择一个二级标题，将整节移动到另一篇草稿末尾，并自动改写篇内与草稿间的章节链接。</p>
  </header>
  <main>
    <section class="card">
      <h2>1. 载入 Markdown 草稿（最多 6 篇）</h2>
      <input id="fileInput" type="file" accept=".md,.markdown,text/markdown" multiple />
      <p class="hint">文件名即文档名，跨文档链接按文件名匹配；重复文件名会被跳过。</p>
      <div id="fileList" class="file-list"></div>
      <p style="margin-top:12px"><button id="clearBtn" class="secondary">清空全部草稿</button></p>
    </section>

    <section class="card">
      <h2>2. 选择要移动的二级标题与目标文档</h2>
      <div class="controls">
        <div>
          <label class="field" for="sourceDoc">源文档</label>
          <select id="sourceDoc"></select>
        </div>
        <div>
          <label class="field" for="targetDoc">目标文档（整节追加到末尾）</label>
          <select id="targetDoc"></select>
        </div>
      </div>
      <div style="margin-top:14px">
        <label class="field" for="sectionPick">二级标题（整节移动）</label>
        <select id="sectionPick"></select>
        <div id="anchorPreview" class="anchor-preview"></div>
      </div>
      <p style="margin-top:14px">
        <button id="moveBtn" disabled>移动整节并改写链接</button>
      </p>
      <div id="brokenPanel"></div>
    </section>

    <section id="resultPanel"></section>
  </main>
`;

bindEvents();
renderAll();
