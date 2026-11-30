import { replaceLinkInLine, scanLinks } from './markdown';
import type {
  BrokenLink,
  LinkRef,
  MoveConflict,
  MoveRequest,
  MoveResult,
  OutputDoc,
  ParsedDoc,
  RewriteRecord,
  SectionInfo,
} from './types';

interface PlannedMove {
  source: ParsedDoc;
  target: ParsedDoc;
  section: SectionInfo;
  newAnchor: string;
  /** 移动的行（不含额外补的空行） */
  movedLines: string[];
}

function planMove(req: MoveRequest): PlannedMove | { error: string } {
  const source = req.docs.find((d) => d.id === req.sourceDocId);
  const target = req.docs.find((d) => d.id === req.targetDocId);
  if (!source) return { error: '源文档不存在' };
  if (!target) return { error: '目标文档不存在' };
  if (source.id === target.id) return { error: '源文档与目标文档相同，无需移动' };
  const section = source.sections.find((s) => s.index === req.sectionIndex);
  if (!section) return { error: '所选二级标题章节不存在' };

  // 优先沿用源文档分配到的锚点；目标文档已占用则从 -1 起找可用后缀
  const taken = new Set<string>(target.anchorOwners.keys());
  let newAnchor = section.anchor;
  if (taken.has(newAnchor)) {
    let n = 1;
    while (taken.has(`${section.anchor}-${n}`)) n++;
    newAnchor = `${section.anchor}-${n}`;
  }

  const movedLines = source.lines.slice(section.startLine, section.endLine);
  return { source, target, section, newAnchor, movedLines };
}

/** 模拟移动后链接的解析结果；返回 null 表示移动后仍为断链 */
function resolveAfterMove(
  ref: LinkRef,
  plan: PlannedMove,
  docs: ParsedDoc[],
): { docId: string; anchor: string } | null {
  if (ref.targetDocId === null) return null; // 未知文件，移动不会改变其状态

  const { source, target, section, newAnchor } = plan;
  const linkInsideMoved =
    ref.docId === source.id &&
    ref.lineIndex >= section.startLine &&
    ref.lineIndex < section.endLine;

  // 有效链接且目标节正是被移动的节：跟随到目标文档，锚点换成新锚点
  if (
    ref.targetSectionIndex !== null &&
    ref.targetDocId === source.id &&
    ref.targetSectionIndex === section.index
  ) {
    return { docId: target.id, anchor: newAnchor };
  }

  // 以下为原本无法解析的断链：判断移动后是否会“意外修好”
  let docId = ref.targetDocId;
  if (linkInsideMoved) {
    // 链接行随节搬进目标文档，解析位置随之移动
    docId = target.id;
  } else if (docId === source.id) {
    // 源文档只会少一节，断链不可能因此变有效
    return null;
  }
  const doc = docs.find((d) => d.id === docId);
  if (!doc) return null;
  // 目标文档的锚点表是移动前的，需把搬入节的新锚点也算进去
  if (docId === target.id && (ref.fragment === newAnchor || ref.fragment === section.anchor)) {
    return { docId: target.id, anchor: newAnchor };
  }
  const key = decodeURIComponent(ref.fragment);
  if (doc.anchorOwners.has(key) || doc.anchorOwners.has(ref.fragment)) {
    return { docId, anchor: ref.fragment };
  }
  return null;
}

function buildBrokenList(refs: LinkRef[], docs: ParsedDoc[]): BrokenLink[] {
  const nameOf = new Map(docs.map((d) => [d.id, d.name]));
  return refs
    .filter((r) => r.brokenReason !== null)
    .map((r) => ({
      docId: r.docId,
      docName: nameOf.get(r.docId) ?? r.docId,
      lineIndex: r.lineIndex + 1,
      raw: r.raw,
      reason: r.brokenReason as string,
      targetFile: r.targetFile,
      fragment: r.fragment,
    }));
}

/** 构造移动后的文档行数组，并给出旧行号 -> 新行号的映射（被删除/新增的行无映射） */
function spliceDocs(plan: PlannedMove): {
  newLines: Map<string, string[]>;
  lineMaps: Map<string, Map<number, number>>;
  /** 被移动节在目标文档新行数组中的起点 */
  movedStartInTarget: number;
} {
  const { source, target, section, movedLines } = plan;
  const newLines = new Map<string, string[]>();
  const lineMaps = new Map<string, Map<number, number>>();

  // 源文档：删除整节，并连带吃掉节首之前紧邻的空行，避免留下连续空行
  const srcMap = new Map<number, number>();
  let removeStart = section.startLine;
  while (removeStart > 0 && source.lines[removeStart - 1].trim() === '') removeStart--;
  const srcOut: string[] = [];
  source.lines.forEach((line, i) => {
    if (i >= removeStart && i < section.endLine) return;
    srcMap.set(i, srcOut.length);
    srcOut.push(line);
  });
  while (srcOut.length > 0 && srcOut[srcOut.length - 1].trim() === '') srcOut.pop();
  newLines.set(source.id, srcOut);
  lineMaps.set(source.id, srcMap);

  // 目标文档：追加到末尾，必要时补一个空行做分隔
  const tgtMap = new Map<number, number>();
  const tgtOut: string[] = [];
  target.lines.forEach((line, i) => {
    tgtMap.set(i, tgtOut.length);
    tgtOut.push(line);
  });
  if (tgtOut.length > 0 && tgtOut[tgtOut.length - 1].trim() !== '') tgtOut.push('');
  const movedStartInTarget = tgtOut.length;
  for (const line of movedLines) tgtOut.push(line);
  newLines.set(target.id, tgtOut);
  lineMaps.set(target.id, tgtMap);

  return { newLines, lineMaps, movedStartInTarget };
}

function buildUrl(newTargetFile: string | null, newAnchor: string): string {
  if (newTargetFile === null) return `#${newAnchor}`;
  return `${newTargetFile}#${newAnchor}`;
}

export function moveSection(req: MoveRequest): MoveResult {
  const planned = planMove(req);
  if ('error' in planned) {
    const refs = scanLinks(req.docs);
    return {
      ok: false,
      abortReason: planned.error,
      conflicts: [],
      brokenLinks: buildBrokenList(refs, req.docs),
    };
  }
  const plan = planned;
  const { source, target, section, newAnchor } = plan;
  const docs = req.docs;
  const refs = scanLinks(docs);
  const brokenBefore = buildBrokenList(refs, docs);
  const nameOf = new Map(docs.map((d) => [d.id, d.name]));

  // 安全检查：若移动会让任意一条原有断链变成有效链接，则中止，保留全部原稿
  const conflicts: MoveConflict[] = [];
  for (const ref of refs) {
    if (ref.brokenReason === null) continue;
    const resolved = resolveAfterMove(ref, plan, docs);
    if (resolved) {
      conflicts.push({
        link: {
          docId: ref.docId,
          docName: nameOf.get(ref.docId)!,
          lineIndex: ref.lineIndex + 1,
          raw: ref.raw,
          reason: ref.brokenReason as string,
          targetFile: ref.targetFile,
          fragment: ref.fragment,
        },
        wouldResolveAnchor: resolved.anchor,
      });
    }
  }
  if (conflicts.length > 0) {
    return {
      ok: false,
      abortReason:
        '移动会使原有断链变为有效链接（可能掩盖断链问题），已中止；全部原稿保持不变。请先人工处理下列链接后再移动。',
      conflicts,
      brokenLinks: brokenBefore,
    };
  }

  const { newLines, lineMaps, movedStartInTarget } = spliceDocs(plan);
  const rewrites: RewriteRecord[] = [];

  // 逐条改写有效链接；断链原样保留
  for (const ref of refs) {
    if (ref.brokenReason !== null) continue;

    const containingBefore = ref.docId;
    const targetDocBefore = ref.targetDocId as string;
    let targetDocAfter = targetDocBefore;
    let anchorAfter = ref.fragment;

    // 目标节随节搬走
    if (targetDocBefore === source.id && ref.targetSectionIndex === section.index) {
      targetDocAfter = target.id;
      anchorAfter = newAnchor;
    }

    // 链接本身位于被移动的节内 -> 移动后其所在文档改变
    const linkInsideMoved =
      containingBefore === source.id &&
      ref.lineIndex >= section.startLine &&
      ref.lineIndex < section.endLine;
    const containingAfter = linkInsideMoved ? target.id : containingBefore;

    const newTargetFile =
      targetDocAfter === containingAfter
        ? null
        : ref.targetFileRaw !== null
          ? ref.targetFileRaw.slice(0, ref.targetFileRaw.lastIndexOf('/') + 1) +
            nameOf.get(targetDocAfter)!
          : nameOf.get(targetDocAfter)!;

    const oldUrl =
      ref.targetFile === null ? `#${ref.fragment}` : `${ref.targetFile}#${ref.fragment}`;
    const newUrl = buildUrl(newTargetFile, anchorAfter);
    if (newUrl === oldUrl) continue;

    const lines = newLines.get(containingAfter)!;
    let idx: number;
    if (linkInsideMoved) {
      idx = movedStartInTarget + (ref.lineIndex - section.startLine);
    } else {
      const mapped = lineMaps.get(containingAfter)!.get(ref.lineIndex);
      if (mapped === undefined) continue;
      idx = mapped;
    }
    const before = lines[idx];
    lines[idx] = replaceLinkInLine(before, ref, newUrl);
    rewrites.push({
      docName: nameOf.get(containingAfter)!,
      lineIndex: idx + 1,
      before,
      after: lines[idx],
      note: linkInsideMoved ? '链接随章节一起搬走，已改写为移动后的目标' : '章节已移动，链接改写后仍指向同一节',
    });
  }

  const outputs: OutputDoc[] = docs.map((d) => {
    const out = newLines.get(d.id) ?? d.lines.slice();
    const content = out.join('\n');
    const changed = d.id === source.id || d.id === target.id;
    return { id: d.id, name: d.name, content, changed };
  });

  return {
    ok: true,
    outputs,
    rewrites,
    brokenLinks: brokenBefore,
    assignedAnchor: newAnchor,
    movedHeading: section.heading,
  };
}
