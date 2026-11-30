import type { LinkRef, ParsedDoc, SectionInfo } from './types';

/**
 * 按需求生成锚点：
 * 1. 转小写；
 * 2. 连续空白替换为单个连字符；
 * 3. 去掉反引号、星号、下划线等行内强调/代码标记（它们不是标题文字的一部分）；
 * 4. 其余字符原样保留。
 */
export function slugify(heading: string): string {
  let s = heading.trim().toLowerCase();
  s = s.replace(/[`*_]/g, '');
  s = s.replace(/\s+/g, '-');
  return s;
}

const H2_RE = /^##(?!#)\s+(.*?)\s*$/;
const FENCE_RE = /^(\s{0,3})(`{3,}|~{3,})/;

/** 在保持行长度的前提下，用空格遮蔽行内代码 `...` 的内容（围栏外调用） */
function maskInlineCode(line: string): string {
  let out = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '`') {
      const tickRun = /^`+/.exec(line.slice(i))![0];
      const closeIdx = line.indexOf(tickRun, i + tickRun.length);
      if (closeIdx === -1) {
        out += ' '.repeat(line.length - i);
        break;
      }
      out += ' '.repeat(closeIdx + tickRun.length - i);
      i = closeIdx + tickRun.length - 1;
    } else {
      out += ch;
    }
  }
  return out;
}

/**
 * 解析一篇 Markdown：
 * - 记录围栏代码块（``` / ~~~，支持 ~ 与反引号、缩进 0-3 空格），其中的内容不识别标题与链接；
 * - 以二级标题切节，首个二级标题之前的内容为前言，不属于任何节。
 */
export function parseDoc(id: string, name: string, text: string): ParsedDoc {
  const normalized = text.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const sections: SectionInfo[] = [];
  let fenceMarker: string | null = null;

  lines.forEach((line, i) => {
    if (fenceMarker) {
      const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (m && m[1][0] === fenceMarker[0] && m[1].length >= fenceMarker.length) {
        fenceMarker = null;
      }
      return;
    }
    const fence = FENCE_RE.exec(line);
    if (fence) {
      fenceMarker = fence[2];
      return;
    }
    const h = H2_RE.exec(line);
    if (h) {
      sections.push({
        index: sections.length,
        heading: h[1],
        anchor: '',
        startLine: i,
        endLine: lines.length,
      });
    }
  });

  for (let i = 0; i < sections.length; i++) {
    if (i + 1 < sections.length) sections[i].endLine = sections[i + 1].startLine;
  }

  // 统一在这里分配锚点（裸 slug 优先，撞名加 -1、-2……），保证与链接解析使用同一张表
  const anchorOwners = new Map<string, number>();
  for (const sec of sections) {
    sec.anchor = allocateAnchor(slugify(sec.heading), anchorOwners);
    anchorOwners.set(sec.anchor, sec.index);
  }

  return { id, name, lines, sections, anchorOwners };
}

/** 在已占用锚点表中为 slug 找一个可用名字：撞名从 -1 起递增 */
export function allocateAnchor(slug: string, taken: Map<string, unknown>): string {
  if (!taken.has(slug)) return slug;
  let n = 1;
  while (taken.has(`${slug}-${n}`)) n++;
  return `${slug}-${n}`;
}

const LINK_RE = /\[([^\]]*)\]\(([^()\s]+)(?:\s+("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^)\\]|\\.)*\)))?\)/g;

function basename(p: string): string {
  const parts = p.split('/');
  return parts[parts.length - 1];
}

/** 判断 URL 是否为需要处理的文档内/文档间章节链接 */
function isSectionLink(targetFile: string | null, rawPath: string): boolean {
  if (targetFile === null) return true; // 纯 #fragment
  const lower = rawPath.toLowerCase();
  return lower.endsWith('.md') || lower.endsWith('.markdown');
}

/** 扫描全部文档里的行内章节链接，并解析其指向；代码示例中的链接不会被识别 */
export function scanLinks(docs: ParsedDoc[]): LinkRef[] {
  const byName = new Map<string, ParsedDoc>();
  for (const d of docs) byName.set(d.name, d);

  const refs: LinkRef[] = [];
  for (const doc of docs) {
    let fenceMarker: string | null = null;
    doc.lines.forEach((line, lineIndex) => {
      if (fenceMarker) {
        const m = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
        if (m && m[1][0] === fenceMarker[0] && m[1].length >= fenceMarker.length) {
          fenceMarker = null;
        }
        return;
      }
      const fence = FENCE_RE.exec(line);
      if (fence) {
        fenceMarker = fence[2];
        return;
      }
      const masked = maskInlineCode(line);
      const re = new RegExp(LINK_RE.source, 'g');
      let m: RegExpExecArray | null;
      while ((m = re.exec(masked)) !== null) {
        const url = m[2];
        const hashIdx = url.indexOf('#');
        let rawPath: string;
        let fragment: string;
        if (hashIdx === -1) {
          rawPath = url;
          fragment = '';
        } else {
          rawPath = url.slice(0, hashIdx);
          fragment = url.slice(hashIdx + 1);
        }
        const targetFile = rawPath === '' ? null : rawPath;
        if (!isSectionLink(targetFile, rawPath)) continue;
        // 章节链接必须带锚点片段；无片段的文件链接不属于章节链接，忽略
        if (fragment === '') continue;

        let targetDocId: string | null = null;
        let targetSectionIndex: number | null = null;
        let brokenReason: string | null = null;

        if (targetFile === null) {
          targetDocId = doc.id;
        } else {
          const name = basename(targetFile.split('?')[0]);
          const target = byName.get(name);
          if (!target) {
            brokenReason = `目标文件 “${targetFile}” 不在已加载的草稿中`;
          } else {
            targetDocId = target.id;
          }
        }

        if (targetDocId !== null) {
          const target = docs.find((d) => d.id === targetDocId)!;
          const key = decodeURIComponent(fragment);
          const owner = target.anchorOwners.has(key)
            ? target.anchorOwners.get(key)!
            : target.anchorOwners.get(fragment);
          if (owner === undefined) {
            brokenReason = brokenReason ?? `锚点 “#${fragment}” 在目标文档中不存在`;
          } else {
            targetSectionIndex = owner;
          }
        }

        refs.push({
          docId: doc.id,
          lineIndex,
          start: m.index,
          end: m.index + m[0].length,
          raw: m[0],
          label: m[1],
          titlePart: m[3] !== undefined ? ` ${m[3]}` : '',
          targetFile,
          targetFileRaw: targetFile,
          fragment,
          targetDocId,
          targetSectionIndex,
          brokenReason,
        });
      }
    });
  }
  return refs;
}

/** 在行内替换某段链接文本，保持行其余部分不变 */
export function replaceLinkInLine(line: string, ref: LinkRef, newUrl: string): string {
  const replacement = `[${ref.label}](${newUrl}${ref.titlePart})`;
  return line.slice(0, ref.start) + replacement + line.slice(ref.end);
}
