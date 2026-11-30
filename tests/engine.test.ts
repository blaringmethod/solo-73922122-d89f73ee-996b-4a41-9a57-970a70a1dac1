import { describe, expect, it } from 'vitest';
import { allocateAnchor, parseDoc, scanLinks, slugify } from '../src/engine/markdown';
import { moveSection } from '../src/engine/mover';

let docSeq = 0;
function docs(...pairs: Array<[string, string]>) {
  return pairs.map(([name, text]) => parseDoc(`doc-${++docSeq}`, name, text));
}

const outputOf = (r: Awaited<ReturnType<typeof moveSection>>, name: string) =>
  r.ok ? r.outputs.find((o) => o.name === name)!.content : '';

describe('slugify 锚点生成', () => {
  it('转小写并把连续空白压成一个连字符', () => {
    expect(slugify('  Hello   World  ')).toBe('hello-world');
    expect(slugify('Fuel Pump  Assembly Guide')).toBe('fuel-pump-assembly-guide');
    expect(slugify('tab\tand\nnewline')).toBe('tab-and-newline');
  });

  it('去掉反引号与强调标记，其余标点保留', () => {
    expect(slugify('Use `npm test` now')).toBe('use-npm-test-now');
    expect(slugify('**Bold** and _italic_')).toBe('bold-and-italic');
    expect(slugify('Torque (N·m) / angle')).toBe('torque-(n·m)-/-angle');
  });

  it('撞名时从 -1 起分配可用后缀', () => {
    const taken = new Map<string, unknown>([['warn', 0]]);
    expect(allocateAnchor('warn', taken)).toBe('warn-1');
    taken.set('warn-1', 1);
    expect(allocateAnchor('warn', taken)).toBe('warn-2');
  });

  it('同一文档内重复二级标题自动得到带后缀的锚点', () => {
    const d = parseDoc('d', 'a.md', '## Warning\ntext one\n## Warning\ntext two\n');
    expect(d.sections.map((s) => s.anchor)).toEqual(['warning', 'warning-1']);
  });
});

describe('链接扫描', () => {
  it('识别篇内与跨文档链接并解析目标章节', () => {
    const [a, b] = docs(
      [
        'a.md',
        '# Preamble\n\n## Alpha\nsee [self](#alpha) and [b](b.md#beta)\n',
      ],
      ['b.md', '## Beta\n'],
    );
    const refs = scanLinks([a, b]);
    expect(refs).toHaveLength(2);
    expect(refs[0].targetDocId).toBe(a.id);
    expect(refs[0].targetSectionIndex).toBe(0);
    expect(refs[1].targetDocId).toBe(b.id);
    expect(refs[1].targetSectionIndex).toBe(0);
    expect(refs.every((r) => r.brokenReason === null)).toBe(true);
  });

  it('行内代码和围栏代码块中的链接不被识别', () => {
    const [a] = docs([
      'a.md',
      '## Alpha\n\nUse `[fake](#alpha)` inline.\n\n```\n[code link](#alpha)\n```\n\n~~~\n[other](b.md#beta)\n~~~\n\n[real](#alpha)\n',
    ]);
    const refs = scanLinks([a]);
    expect(refs).toHaveLength(1);
    expect(refs[0].raw).toBe('[real](#alpha)');
  });

  it('未知文件与未知锚点标记为断链并给出原因', () => {
    const [a] = docs(['a.md', '## Alpha\n[x](missing.md#z) and [y](#nope)\n']);
    const refs = scanLinks([a]);
    expect(refs.map((r) => r.brokenReason)).toEqual([
      '目标文件 “missing.md” 不在已加载的草稿中',
      '锚点 “#nope” 在目标文档中不存在',
    ]);
  });

  it('外部 http 链接与无片段的普通链接不处理', () => {
    const [a, b] = docs(
      ['a.md', '## Alpha\n[site](https://example.com/page) [file](b.md)\n'],
      ['b.md', '## Beta\n'],
    );
    const refs = scanLinks([a, b]);
    // 只有带 # 片段的 .md 链接才是章节链接；http 外链与无片段文件链接均忽略
    expect(refs).toHaveLength(0);
  });
});

describe('移动整节与链接改写', () => {
  it('把整节移到目标文档末尾并改写所有指向该节的有效链接', () => {
    const [a, b] = docs(
      [
        'a.md',
        [
          '# Manual A',
          '',
          '## Keep',
          'link to moved section: [go](a.md#move-me) and hash [h](#move-me)',
          '',
          '## Move Me',
          'content line 1',
          '',
          '- inside link: [self](#move-me)',
          '',
        ].join('\n'),
      ],
      ['b.md', ['# Manual B', '', '## Beta', 'see [a](a.md#move-me)', ''].join('\n')],
    );

    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 1, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;

    const outA = outputOf(r, 'a.md');
    const outB = outputOf(r, 'b.md');

    // 源文档整节（含标题）被移除，保留其余章节
    expect(outA).not.toContain('## Move Me');
    expect(outA).toContain('## Keep');
    expect(outA).toContain('[go](b.md#move-me)');
    expect(outA).toContain('[h](b.md#move-me)');
    expect(outA).not.toContain('a.md#move-me');

    // 目标文档末尾出现整节；随节搬走的篇内链接 URL 不变（仍是篇内锚点），无需改写
    expect(outB).toContain('## Move Me\ncontent line 1\n\n- inside link: [self](#move-me)');
    expect(outB).toContain('see [a](#move-me)');

    // 3 条 URL 实际发生变化的链接有改写明细；随节搬走但 URL 不变的篇内链接不改
    expect(r.rewrites.length).toBe(3);
    expect(r.brokenLinks).toEqual([]);
  });

  it('目标文档存在同名锚点时自动加 -1 后缀，所有链接跟随新锚点', () => {
    const [a, b] = docs(
      ['a.md', '## Warning\nfrom a\n'],
      ['b.md', '## Warning\nfrom b\n\nsee [it](a.md#warning)\n'],
    );
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.assignedAnchor).toBe('warning-1');
    const outB = outputOf(r, 'b.md');
    expect(outB).toContain('## Warning\nfrom b');
    expect(outB).toContain('## Warning\nfrom a');
    expect(outB).toContain('see [it](#warning-1)');
  });

  it('代码示例原样保留，其中的文本不被改写', () => {
    const [a, b] = docs(
      [
        'a.md',
        [
          '## Move Me',
          '```md',
          'doc: [x](#move-me)',
          '```',
          'real [link](#move-me)',
          '',
        ].join('\n'),
      ],
      ['b.md', '## Beta\n'],
    );
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const outB = outputOf(r, 'b.md');
    expect(outB).toContain('```md\ndoc: [x](#move-me)\n```');
    expect(outB).toContain('real [link](#move-me)');
  });

  it('未涉及移动的文档与链接保持原样输出', () => {
    const [a, b, c] = docs(
      ['a.md', '## Move Me\nx\n'],
      ['b.md', '## Beta\n[c link](c.md#gamma)\n'],
      ['c.md', '## Gamma\n[b link](b.md#beta)\n'],
    );
    const r = moveSection({ docs: [a, b, c], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const outC = outputOf(r, 'c.md');
    expect(outC).toBe(c.lines.join('\n'));
    expect(r.outputs.find((o) => o.name === 'c.md')!.changed).toBe(false);
  });
});

describe('断链处理与中止保护', () => {
  it('原有断链保持原文并在结果中标出位置', () => {
    const [a, b] = docs(
      ['a.md', '## Move Me\nx\n\n[bad](#ghost)\n'],
      ['b.md', '## Beta\n[missing](nope.md#x)\n'],
    );
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.brokenLinks).toHaveLength(2);
    expect(r.brokenLinks.map((x) => x.docName).sort()).toEqual(['a.md', 'b.md']);
    // 断链文字原样保留（随节搬走的那条也不改）
    expect(outputOf(r, 'b.md')).toContain('[bad](#ghost)');
    expect(outputOf(r, 'b.md')).toContain('[missing](nope.md#x)');
    expect(r.rewrites).toEqual([]);
  });

  it('移动会修复断链时中止并指出该链接，原稿全部保留', () => {
    const [a, b] = docs(
      ['a.md', '## Move Me\nx\n'],
      ['b.md', '## Beta\nthis is [broken](#move-me) before move\n'],
    );
    const beforeA = a.lines.join('\n');
    const beforeB = b.lines.join('\n');
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].link.raw).toBe('[broken](#move-me)');
    expect(r.conflicts[0].wouldResolveAnchor).toBe('move-me');
    expect(r.conflicts[0].link.lineIndex).toBe(2);
    // 原稿不变：结果中没有 outputs
    expect(a.lines.join('\n')).toBe(beforeA);
    expect(b.lines.join('\n')).toBe(beforeB);
  });

  it('跨文档断链因目标节搬入同一文档而变有效时同样中止', () => {
    const [a, b] = docs(
      ['a.md', '## Move Me\nx\n'],
      ['b.md', '## Beta\n[b-link](a.md#move-me)\n'],
    );
    const beforeA = a.lines.join('\n');
    const beforeB = b.lines.join('\n');
    // b 中的链接原本指向 a，是有效链接；改成纯锚点后在 b 内无法解析，成为断链
    const [a2, b2] = docs(
      ['a.md', '## Move Me\nx\n'],
      ['b.md', '## Beta\n[b-link](#move-me)\n'],
    );
    const r = moveSection({ docs: [a2, b2], sourceDocId: a2.id, sectionIndex: 0, targetDocId: b2.id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].link.docName).toBe('b.md');
    expect(r.conflicts[0].wouldResolveAnchor).toBe('move-me');
    // 输入对象未被原地修改，原稿保留
    expect(a.lines.join('\n')).toBe(beforeA);
    expect(b.lines.join('\n')).toBe(beforeB);
  });

  it('移动后仍然无法解析的断链不触发中止，原样保留', () => {
    const [a, b, c] = docs(
      ['a.md', '## Move Me\nx\n'],
      ['b.md', '## Beta\n'],
      ['c.md', '## Gamma\n[still broken](a.md#ghost)\n'],
    );
    const r = moveSection({ docs: [a, b, c], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.brokenLinks).toHaveLength(1);
    expect(outputOf(r, 'c.md')).toContain('[still broken](a.md#ghost)');
  });

  it('被移动节在源文档已带撞名后缀时，按移动后新锚点检测断链冲突', () => {
    // 源文档有两个同名标题，搬走的是第二个（锚点 warning-1）
    const [a, b] = docs(
      ['a.md', '## Warning\nfirst\n\n## Warning\nsecond\n'],
      // 目标文档已有 warning；且有一条指向 #warning-1 的断链，搬入后会被修好
      ['b.md', '## Warning\nfrom b\n\n[soon valid](#warning-1)\n'],
    );
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 1, targetDocId: b.id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflicts).toHaveLength(1);
    expect(r.conflicts[0].wouldResolveAnchor).toBe('warning-1');
  });

  it('被移动节在目标文档再次撞名时，断链冲突检测使用加后缀后的最终锚点', () => {
    const [a, b] = docs(
      ['a.md', '## Note\nx\n'],
      ['b.md', '## Note\nb1\n\n## Note\nb2\n\n[soon valid](#note-2)\n'],
    );
    const r = moveSection({ docs: [a, b], sourceDocId: a.id, sectionIndex: 0, targetDocId: b.id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.conflicts[0].wouldResolveAnchor).toBe('note-2');
  });

  it('同文档移动请求被拒绝', () => {
    const [a] = docs(['a.md', '## One\n\n## Two\n']);
    const r = moveSection({ docs: [a], sourceDocId: a.id, sectionIndex: 0, targetDocId: a.id });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.abortReason).toContain('相同');
  });
});
