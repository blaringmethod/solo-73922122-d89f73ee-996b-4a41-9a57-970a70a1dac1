/** 章节信息：以文档内的序号作为稳定身份 */
export interface SectionInfo {
  /** 文档内章节序号（从 0 开始） */
  index: number;
  /** 标题原文（不含 ## 前缀） */
  heading: string;
  /** 分配到的锚点（已处理撞名） */
  anchor: string;
  /** 起始行（0 基，指向 `## ` 那一行） */
  startLine: number;
  /** 结束行（不含），即下一节标题或文档末尾 */
  endLine: number;
}

export interface ParsedDoc {
  id: string;
  name: string;
  lines: string[];
  sections: SectionInfo[];
  /** 锚点 -> 章节序号 */
  anchorOwners: Map<string, number>;
}

export interface LinkRef {
  docId: string;
  /** 0 基行号（移动前） */
  lineIndex: number;
  /** 链接在整行中的起止下标 */
  start: number;
  end: number;
  /** 链接原文，例如 [文字](a.md#x) */
  raw: string;
  /** 链接文字 */
  label: string;
  /** 标题部分（含前导空格），没有则为空串 */
  titlePart: string;
  /** 目标文件名；纯锚点链接（#x）为 null */
  targetFile: string | null;
  /** 原始目标文件名（含路径，保留用于输出） */
  targetFileRaw: string | null;
  fragment: string;
  /** 解析出的目标文档；未知文件为 null（断链） */
  targetDocId: string | null;
  /** 解析出的目标章节序号；无法解析为 null（断链） */
  targetSectionIndex: number | null;
  brokenReason: string | null;
}

export interface BrokenLink {
  docId: string;
  docName: string;
  /** 1 基行号，移动前 */
  lineIndex: number;
  raw: string;
  reason: string;
  targetFile: string | null;
  fragment: string;
}

export interface RewriteRecord {
  docName: string;
  /** 1 基行号，移动后 */
  lineIndex: number;
  before: string;
  after: string;
  note: string;
}

export interface MoveRequest {
  docs: ParsedDoc[];
  sourceDocId: string;
  sectionIndex: number;
  targetDocId: string;
}

export interface OutputDoc {
  id: string;
  name: string;
  content: string;
  changed: boolean;
}

export interface MoveConflict {
  link: BrokenLink;
  wouldResolveAnchor: string;
}

export type MoveResult =
  | {
      ok: true;
      outputs: OutputDoc[];
      rewrites: RewriteRecord[];
      brokenLinks: BrokenLink[];
      assignedAnchor: string;
      movedHeading: string;
    }
  | {
      ok: false;
      abortReason: string;
      conflicts: MoveConflict[];
      brokenLinks: BrokenLink[];
    };
