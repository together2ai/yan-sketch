/**
 * The Markdown parser behind notes: which source gives which tree, where it
 * departs from CommonMark on purpose, that hostile input is neither slow nor
 * fatal, and which pasted text counts as Markdown at all.
 */

import { describe, expect, test } from 'vitest';
import {
  MAX_NESTING,
  MAX_PADDED_CELLS,
  inlineText,
  looksLikeMarkdown,
  parseMarkdown,
  type Align,
  type Block,
  type Inline,
  type ListItem,
} from '../src/markdown';

// ------------------------------------------------------------------- builders

/** What a builder takes for an inline: a string stands for plain text. */
type Content = string | Inline;

function toInlines(content: Content[]): Inline[] {
  return content.map((part) => (typeof part === 'string' ? { type: 'text', text: part } : part));
}

const strong = (...content: Content[]): Inline => ({ type: 'strong', children: toInlines(content) });
const em = (...content: Content[]): Inline => ({ type: 'em', children: toInlines(content) });
const del = (...content: Content[]): Inline => ({ type: 'del', children: toInlines(content) });
const code = (text: string): Inline => ({ type: 'code', text });
const image = (src: string, alt: string): Inline => ({ type: 'image', src, alt });
const SOFT: Inline = { type: 'break', hard: false };
const HARD: Inline = { type: 'break', hard: true };

function link(href: string, content: Content | Content[], title = ''): Inline {
  return { type: 'link', href, title, children: toInlines([content].flat()) };
}

/** A link whose text is its own address, as an address written out bare is. */
function bare(address: string): Inline {
  return link(address.startsWith('www.') ? `http://${address}` : address, address);
}

const paragraph = (...content: Content[]): Block => ({ type: 'paragraph', children: toInlines(content) });
const codeBlock = (text: string, lang = ''): Block => ({ type: 'code', lang, text });
const quote = (...children: Block[]): Block => ({ type: 'quote', children });
const RULE: Block = { type: 'rule' };

function heading(level: 1 | 2 | 3 | 4 | 5 | 6, ...content: Content[]): Block {
  return { type: 'heading', level, children: toInlines(content) };
}

/** A list item; a string stands for a paragraph of plain text. */
function item(...children: (string | Block)[]): ListItem {
  return { checked: null, children: children.map((child) => (typeof child === 'string' ? paragraph(child) : child)) };
}

function task(checked: boolean, ...children: (string | Block)[]): ListItem {
  return { ...item(...children), checked };
}

function bullets(items: ListItem[], tight = true): Block {
  return { type: 'list', ordered: false, start: 1, tight, items };
}

function numbered(start: number, items: ListItem[], tight = true): Block {
  return { type: 'list', ordered: true, start, tight, items };
}

/** A table; a cell is one inline, and '' an empty cell. */
function table(align: Align[], head: Content[], ...rows: Content[][]): Block {
  const cell = (content: Content): Inline[] => (content === '' ? [] : toInlines([content]));
  return { type: 'table', align, head: head.map(cell), rows: rows.map((row) => row.map(cell)) };
}

/** Expects `source` to be a single paragraph that holds `content`. */
function expectParagraph(source: string, ...content: Content[]): void {
  expect(parseMarkdown(source)).toEqual([paragraph(...content)]);
}

/** Expects `source` to be a single paragraph of plain text, exactly as written. */
function expectPlain(source: string): void {
  expectParagraph(source, source);
}

// --------------------------------------------------------------------- blocks

describe('paragraphs and line breaks', () => {
  test('blank lines separate paragraphs, however many there are', () => {
    expect(parseMarkdown('one\n\n\n\ntwo')).toEqual([paragraph('one'), paragraph('two')]);
  });

  test('a line break inside a paragraph is kept as a soft break, unlike in CommonMark', () => {
    expectParagraph('one\ntwo\nthree', 'one', SOFT, 'two', SOFT, 'three');
  });

  test('two trailing spaces or a trailing backslash make the break a hard one', () => {
    expectParagraph('one  \ntwo\\\nthree     \nfour', 'one', HARD, 'two', HARD, 'three', HARD, 'four');
    expectParagraph('one \ntwo', 'one', SOFT, 'two');
  });

  test('white space at either end of a line is dropped', () => {
    expectParagraph('  one \n\ttwo\t\n   three', 'one', SOFT, 'two', SOFT, 'three');
    expectParagraph('one \\\n  two', 'one', HARD, 'two');
  });

  test('a paragraph never ends in a break', () => {
    expectParagraph('one  ', 'one');
    expectParagraph('one\\', 'one\\');
    expect(parseMarkdown('one  \n\ntwo')).toEqual([paragraph('one'), paragraph('two')]);
  });

  test('CRLF and CR end a line as LF does', () => {
    expect(parseMarkdown('one\r\ntwo\rthree\r\n\r\nfour\n')).toEqual([
      paragraph('one', SOFT, 'two', SOFT, 'three'),
      paragraph('four'),
    ]);
  });

  test('a full-width space is content, not indentation to strip', () => {
    expectPlain('\u3000\u3000段落开头');
  });

  test('nothing to parse gives no blocks', () => {
    for (const source of ['', '\n', '\n\n\n', '   ', ' \t \n  ']) expect(parseMarkdown(source)).toEqual([]);
    expect(parseMarkdown(undefined as unknown as string)).toEqual([]);
    expect(parseMarkdown(42 as unknown as string)).toEqual([]);
  });

  test('a byte order mark at the start is ignored', () => {
    expect(parseMarkdown('\uFEFF# Title')).toEqual([heading(1, 'Title')]);
  });
});

describe('headings', () => {
  test('one to six #s give the level', () => {
    expect(parseMarkdown('# a\n## b\n### c\n#### d\n##### e\n###### f')).toEqual([
      heading(1, 'a'),
      heading(2, 'b'),
      heading(3, 'c'),
      heading(4, 'd'),
      heading(5, 'e'),
      heading(6, 'f'),
    ]);
  });

  test('the #s need a space or the end of the line after them', () => {
    expectPlain('#hashtag');
    expectPlain('#5 bolt');
    expectPlain('####### seven');
    expect(parseMarkdown('#')).toEqual([heading(1)]);
    expect(parseMarkdown('##\ttab')).toEqual([heading(2, 'tab')]);
  });

  test('closing #s are dropped when set off by a space', () => {
    expect(parseMarkdown('## Title ##')).toEqual([heading(2, 'Title')]);
    expect(parseMarkdown('# Title #########   ')).toEqual([heading(1, 'Title')]);
    expect(parseMarkdown('# C#')).toEqual([heading(1, 'C#')]);
    expect(parseMarkdown('# Title \\#')).toEqual([heading(1, 'Title #')]);
    expect(parseMarkdown('### ###')).toEqual([heading(3)]);
  });

  test('a heading holds inlines and may be indented by up to three spaces', () => {
    expect(parseMarkdown('   # *a* `b` 中文')).toEqual([heading(1, em('a'), ' ', code('b'), ' 中文')]);
    expect(parseMarkdown('    # code')).toEqual([codeBlock('# code')]);
  });

  test('a heading needs no blank line around it', () => {
    expect(parseMarkdown('before\n# Title\nafter')).toEqual([
      paragraph('before'),
      heading(1, 'Title'),
      paragraph('after'),
    ]);
  });

  test('=== or --- under a paragraph makes it a heading', () => {
    expect(parseMarkdown('Title\n=====\n\nSub *title*\n-')).toEqual([
      heading(1, 'Title'),
      heading(2, 'Sub ', em('title')),
    ]);
    expect(parseMarkdown('Two\nlines\n---\nafter')).toEqual([heading(2, 'Two', SOFT, 'lines'), paragraph('after')]);
  });

  test('an underline with nothing above it is no heading', () => {
    expectPlain('===');
    expect(parseMarkdown('---')).toEqual([RULE]);
    expect(parseMarkdown('> quoted\n===')).toEqual([quote(paragraph('quoted', SOFT, '==='))]);
    expectParagraph('Title\n= =', 'Title', SOFT, '= =');
  });
});

describe('thematic breaks', () => {
  test.each(['---', '***', '___', '- - -', ' *  *  * ', '_____________', '   ---', '-\t-\t-'])(
    '%j is a rule',
    (source) => {
      expect(parseMarkdown(source)).toEqual([RULE]);
    },
  );

  test.each(['--', '**', '-*-', '--- a', '+++', '___x'])('%j is not a rule', (source) => {
    expectPlain(source);
  });

  test('a rule ends a paragraph, except that --- makes it a heading', () => {
    expect(parseMarkdown('above\n***\nbelow')).toEqual([paragraph('above'), RULE, paragraph('below')]);
    expect(parseMarkdown('above\n---\nbelow')).toEqual([heading(2, 'above'), paragraph('below')]);
  });

  test('a line that could be a rule or a list item is a rule', () => {
    expect(parseMarkdown('* * *')).toEqual([RULE]);
    expect(parseMarkdown('- a\n- - -\n- b')).toEqual([bullets([item('a')]), RULE, bullets([item('b')])]);
  });
});

describe('code blocks', () => {
  test('a fence of backticks or tildes holds code; the first word after it, lower-cased, is the language', () => {
    expect(parseMarkdown('```TypeScript title="a.ts"\nlet a = 1;\n```')).toEqual([
      codeBlock('let a = 1;', 'typescript'),
    ]);
    expect(parseMarkdown('~~~~  py\nprint(1)\n~~~~')).toEqual([codeBlock('print(1)', 'py')]);
    expect(parseMarkdown('```\nplain\n```')).toEqual([codeBlock('plain')]);
  });

  test('the code is taken as it is: blank lines, indentation, tabs and Markdown', () => {
    const lines = ['# not a heading', '', '  - not *a* list', '\tx  ', '> not a quote', '[a]: /not-a-definition'];
    expect(parseMarkdown(['```md', ...lines, '```'].join('\n'))).toEqual([codeBlock(lines.join('\n'), 'md')]);
  });

  test('only a fence of the same character, at least as long, closes it', () => {
    expect(parseMarkdown('````\n```\ncode\n````')).toEqual([codeBlock('```\ncode')]);
    expect(parseMarkdown('~~~\n```\n~~~')).toEqual([codeBlock('```')]);
    expect(parseMarkdown('```\na\n``` not closing\n`````\nafter')).toEqual([
      codeBlock('a\n``` not closing'),
      paragraph('after'),
    ]);
  });

  test('an unclosed fence runs to the end of what it is in', () => {
    expect(parseMarkdown('```js\ncode\n\nmore')).toEqual([codeBlock('code\n\nmore', 'js')]);
    expect(parseMarkdown('> ```\n> code\nafter')).toEqual([quote(codeBlock('code')), paragraph('after')]);
    expect(parseMarkdown('- ```\n  code\n- next')).toEqual([bullets([item(codeBlock('code')), item('next')])]);
  });

  test('the indentation of the opening fence is removed from each line, as far as it goes', () => {
    expect(parseMarkdown('  ```\n  a\n    b\n c\n  ```')).toEqual([codeBlock('a\n  b\nc')]);
  });

  test('a fence may be empty, and needs no blank line before it', () => {
    expect(parseMarkdown('```\n```')).toEqual([codeBlock('')]);
    expect(parseMarkdown('text\n```\ncode\n```\nmore')).toEqual([
      paragraph('text'),
      codeBlock('code'),
      paragraph('more'),
    ]);
  });

  test('fewer than three marks, or a backtick after the fence, is a code span instead', () => {
    expectParagraph('``\ncode\n``', code('code'));
    expectParagraph('``` a ```', code('a'));
  });

  test('lines indented by four spaces or a tab are code without a language', () => {
    expect(parseMarkdown('    a\n      b\n\n    c\n\ntext')).toEqual([codeBlock('a\n  b\n\nc'), paragraph('text')]);
    expect(parseMarkdown('\tfirst\n  \tsecond\n\t\tthird')).toEqual([codeBlock('first\nsecond\n\tthird')]);
  });

  test('indented code cannot cut a paragraph short', () => {
    expectParagraph('text\n    still text', 'text', SOFT, 'still text');
    expect(parseMarkdown('    code\ntext')).toEqual([codeBlock('code'), paragraph('text')]);
  });
});

describe('block quotes', () => {
  test('lines starting with > are quoted, with or without a space after it', () => {
    expect(parseMarkdown('> one\n>two\n   > three')).toEqual([quote(paragraph('one', SOFT, 'two', SOFT, 'three'))]);
  });

  test('quotes nest', () => {
    expect(parseMarkdown('> a\n> > b\n> > > c')).toEqual([
      quote(paragraph('a'), quote(paragraph('b'), quote(paragraph('c')))),
    ]);
    expect(parseMarkdown('>>> deep')).toEqual([quote(quote(quote(paragraph('deep'))))]);
  });

  test('a paragraph in a quote goes on over lines without the marker', () => {
    expect(parseMarkdown('> one\ntwo\n> three')).toEqual([quote(paragraph('one', SOFT, 'two', SOFT, 'three'))]);
    expect(parseMarkdown('> > one\ntwo')).toEqual([quote(quote(paragraph('one', SOFT, 'two')))]);
    expect(parseMarkdown('> - one\ntwo\n- three')).toEqual([
      quote(bullets([item(paragraph('one', SOFT, 'two'))])),
      bullets([item('three')]),
    ]);
  });

  test('only a paragraph does: a blank line, a new block or code ends the quote', () => {
    expect(parseMarkdown('> one\n\ntwo')).toEqual([quote(paragraph('one')), paragraph('two')]);
    expect(parseMarkdown('> one\n- two')).toEqual([quote(paragraph('one')), bullets([item('two')])]);
    expect(parseMarkdown('> ```\ncode')).toEqual([quote(codeBlock('')), paragraph('code')]);
  });

  test('a quote holds any block', () => {
    expect(parseMarkdown('> # Title\n> - a\n> - b\n>\n> ```js\n> code\n> ```\n>\n>     indented')).toEqual([
      quote(heading(1, 'Title'), bullets([item('a'), item('b')]), codeBlock('code', 'js'), codeBlock('indented')),
    ]);
  });

  test('a quote may be empty, and a blank quoted line separates its paragraphs', () => {
    expect(parseMarkdown('>')).toEqual([quote()]);
    expect(parseMarkdown('> one\n>\n> two')).toEqual([quote(paragraph('one'), paragraph('two'))]);
  });
});

describe('lists', () => {
  test('-, * and + make bullets; another bullet character starts another list', () => {
    expect(parseMarkdown('- a\n- b\n* c\n+ d\n+ e')).toEqual([
      bullets([item('a'), item('b')]),
      bullets([item('c')]),
      bullets([item('d'), item('e')]),
    ]);
  });

  test('a number with . or ) makes an ordered list that starts at that number', () => {
    expect(parseMarkdown('3. a\n4. b')).toEqual([numbered(3, [item('a'), item('b')])]);
    expect(parseMarkdown('1. a\n1. b\n1) c')).toEqual([
      numbered(1, [item('a'), item('b')]),
      numbered(1, [item('c')]),
    ]);
    expect(parseMarkdown('0. zero')).toEqual([numbered(0, [item('zero')])]);
    expect(parseMarkdown('007. bond')).toEqual([numbered(7, [item('bond')])]);
  });

  test('the number has at most nine digits', () => {
    expect(parseMarkdown('123456789. a')).toEqual([numbered(123456789, [item('a')])]);
    expectPlain('1234567890. a');
  });

  test('a marker needs white space after it', () => {
    expect(parseMarkdown('-a\n\n1.b\n\n+1')).toEqual([paragraph('-a'), paragraph('1.b'), paragraph('+1')]);
  });

  test('lists nest by indentation to where the text of the item starts', () => {
    const source = ['- a', '  1. b', '     - c', '     - d', '  2. e', '- f'].join('\n');
    expect(parseMarkdown(source)).toEqual([
      bullets([
        item('a', numbered(1, [item('b', bullets([item('c'), item('d')])), item('e')])),
        item('f'),
      ]),
    ]);
  });

  test('a line indented less than the text of the item is not in the item', () => {
    expect(parseMarkdown('10. a\n    - in\n   - out')).toEqual([
      numbered(10, [item('a', bullets([item('in')]))]),
      bullets([item('out')]),
    ]);
    expect(parseMarkdown('-   a\n\n    in\n\n  out')).toEqual([
      bullets([item('a', paragraph('in'))], false),
      paragraph('out'),
    ]);
  });

  test('a tab indents to the next multiple of four columns', () => {
    expect(parseMarkdown('-\titem\n\t- nested')).toEqual([bullets([item('item', bullets([item('nested')]))])]);
    expect(parseMarkdown('1.\ta\n\n\tb\n\n\t\tcode')).toEqual([
      numbered(1, [item('a', paragraph('b'), codeBlock('code'))], false),
    ]);
    expect(parseMarkdown('>\tquoted')).toEqual([quote(paragraph('quoted'))]);
  });

  test('items indented by up to three spaces are siblings, not children', () => {
    expect(parseMarkdown('- a\n - b\n  - c')).toEqual([bullets([item('a'), item('b'), item('c')])]);
  });

  test('a list is tight while no blank line separates its items or the blocks inside one', () => {
    expect(parseMarkdown('- a\n- b')).toEqual([bullets([item('a'), item('b')], true)]);
    expect(parseMarkdown('- a\n\n- b')).toEqual([bullets([item('a'), item('b')], false)]);
    expect(parseMarkdown('- a\n\n  b\n- c')).toEqual([bullets([item('a', paragraph('b')), item('c')], false)]);
    expect(parseMarkdown('1. a\n2. b\n\n\n3. c')).toEqual([numbered(1, [item('a'), item('b'), item('c')], false)]);
  });

  test('a blank line after the list, or inside a nested list, a fence or a quote, does not loosen it', () => {
    expect(parseMarkdown('- a\n- b\n\ntext')).toEqual([bullets([item('a'), item('b')], true), paragraph('text')]);
    expect(parseMarkdown('- a\n  - b\n\n  - c\n- d')).toEqual([
      bullets([item('a', bullets([item('b'), item('c')], false)), item('d')], true),
    ]);
    expect(parseMarkdown('- ```\n  a\n\n  b\n  ```\n- c')).toEqual([
      bullets([item(codeBlock('a\n\nb')), item('c')], true),
    ]);
    expect(parseMarkdown('- a\n  > b\n  >\n- c')).toEqual([
      bullets([item('a', quote(paragraph('b'))), item('c')], true),
    ]);
  });

  test('an item holds paragraphs, code, quotes and lists', () => {
    const source = [
      '1. first',
      '',
      '   ```js',
      '   let a;',
      '',
      '   let b;',
      '   ```',
      '',
      '   > quoted',
      '',
      '       indented',
      '   - nested',
      '2. second',
    ];
    const first = item(
      'first',
      codeBlock('let a;\n\nlet b;', 'js'),
      quote(paragraph('quoted')),
      codeBlock('indented'),
      bullets([item('nested')]),
    );
    expect(parseMarkdown(source.join('\n'))).toEqual([numbered(1, [first, item('second')], false)]);
  });

  test('an item may be empty, or start on the line after its marker', () => {
    expect(parseMarkdown('- a\n-\n- c')).toEqual([bullets([item('a'), item(), item('c')])]);
    expect(parseMarkdown('-\n  below')).toEqual([bullets([item('below')])]);
    expect(parseMarkdown('1.')).toEqual([numbered(1, [item()])]);
  });

  test('the paragraph of an item goes on over lines that are not indented', () => {
    expect(parseMarkdown('- one\ntwo\n- three')).toEqual([
      bullets([item(paragraph('one', SOFT, 'two')), item('three')]),
    ]);
  });

  test('only a bullet or "1." with text can cut a paragraph short', () => {
    expect(parseMarkdown('text\n- a')).toEqual([paragraph('text'), bullets([item('a')])]);
    expect(parseMarkdown('text\n1. a')).toEqual([paragraph('text'), numbered(1, [item('a')])]);
    expectParagraph('In\n1986. A year', 'In', SOFT, '1986. A year');
    expectParagraph('text\n*', 'text', SOFT, '*');
    expect(parseMarkdown('text\n-')).toEqual([heading(2, 'text')]);
  });

  test('a block can start right after the marker', () => {
    expect(parseMarkdown('- # Title\n- > quote\n- - nested\n-     code')).toEqual([
      bullets([
        item(heading(1, 'Title')),
        item(quote(paragraph('quote'))),
        item(bullets([item('nested')])),
        item(codeBlock('code')),
      ]),
    ]);
  });
});

describe('task items', () => {
  test('[ ], [x] and [X] at the start of an item set its box and leave the text', () => {
    expect(parseMarkdown('- [ ] open\n- [x] done\n- [X] DONE\n- plain')).toEqual([
      bullets([task(false, 'open'), task(true, 'done'), task(true, 'DONE'), item('plain')]),
    ]);
    expect(parseMarkdown('1. [x] *really* done')).toEqual([
      numbered(1, [task(true, paragraph(em('really'), ' done'))]),
    ]);
  });

  test('the box must be exactly that, with white space or nothing after it', () => {
    const plain = ['[ ]no space', '[y] other letter', '[] empty', 'text [ ] later'];
    expect(parseMarkdown(plain.map((line) => `- ${line}`).join('\n'))).toEqual([
      bullets(plain.map((line) => item(line))),
    ]);
    expect(parseMarkdown('- \\[ ] escaped')).toEqual([bullets([item('[ ] escaped')])]);
    expect(parseMarkdown('- [ ]')).toEqual([bullets([task(false)])]);
    expect(parseMarkdown('- [x]\n  below')).toEqual([bullets([task(true, 'below')])]);
  });

  test('only the first paragraph of an item can carry the box', () => {
    expect(parseMarkdown('- first\n\n  [ ] second')).toEqual([
      bullets([item('first', paragraph('[ ] second'))], false),
    ]);
    expectPlain('[x] not in a list');
  });

  test('a task keeps the rest of its item', () => {
    expect(parseMarkdown('- [ ] parent\n  - [x] child\n\n  more')).toEqual([
      bullets([task(false, 'parent', bullets([task(true, 'child')]), paragraph('more'))], false),
    ]);
  });

  test('a box is not a reference link, even when its letter is defined', () => {
    expect(parseMarkdown('[x]: /url\n\n- [x] done')).toEqual([bullets([task(true, 'done')])]);
  });
});

describe('tables', () => {
  test('a row above a row of dashes is the head; colons give the alignment', () => {
    expect(parseMarkdown('| a | b | c | d |\n|:--|:-:|--:|---|\n| 1 | 2 | 3 | 4 |')).toEqual([
      table(['left', 'center', 'right', null], ['a', 'b', 'c', 'd'], ['1', '2', '3', '4']),
    ]);
  });

  test('the pipes at the ends are optional', () => {
    expect(parseMarkdown('a | b\n--- | ---\n1 | 2\n| 3 | 4\n5 | 6 |')).toEqual([
      table([null, null], ['a', 'b'], ['1', '2'], ['3', '4'], ['5', '6']),
    ]);
    expect(parseMarkdown('| only |\n|------|')).toEqual([table([null], ['only'])]);
  });

  test('the delimiter row must have as many cells as the head', () => {
    expectParagraph('| a | b |\n| --- |\n| 1 | 2 |', '| a | b |', SOFT, '| --- |', SOFT, '| 1 | 2 |');
    expectParagraph('| a |\n| --- | --- |', '| a |', SOFT, '| --- | --- |');
  });

  test('dashes without a pipe are not a table', () => {
    expect(parseMarkdown('a\n---')).toEqual([heading(2, 'a')]);
    expectParagraph('a\n:-:', 'a', SOFT, ':-:');
  });

  test('body rows are padded or cut to the width of the head', () => {
    expect(parseMarkdown('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n||x|')).toEqual([
      table([null, null], ['a', 'b'], ['1', ''], ['1', '2'], ['', 'x']),
    ]);
  });

  describe('the empty cells that short rows are filled up with', () => {
    // A head of 1001 empty cells: every row of one cell under it needs a thousand more, and FITTING of them use up
    // all there are.
    const COLUMNS = 1001;
    const WIDE = `${'|'.repeat(COLUMNS + 1)}\n${'-|'.repeat(COLUMNS)}\n`;
    const FITTING = MAX_PADDED_CELLS / (COLUMNS - 1);

    test('are limited to MAX_PADDED_CELLS in a note: a row that would need more ends its table and is text', () => {
      const [wide, ...rest] = parseMarkdown(`${WIDE}${'x\n'.repeat(FITTING + 2)}`);
      if (wide?.type !== 'table') throw new Error('the first block is not a table');
      expect(wide.rows).toHaveLength(FITTING);
      expect(wide.rows.every((row) => row.length === COLUMNS)).toBe(true);
      expect(wide.rows[FITTING - 1][0]).toEqual(toInlines(['x']));
      expect(rest).toEqual([paragraph('x', SOFT, 'x')]);
    });

    test('are counted over all the tables of the note, and rows that need none are still taken', () => {
      const used = `${WIDE}${'x\n'.repeat(FITTING)}`;
      expect(parseMarkdown(`${used}\n| a | b |\n|---|---|\n| 1 | 2 |\n| 3 |\n| 4 | 5 |`).slice(1)).toEqual([
        table([null, null], ['a', 'b'], ['1', '2']),
        paragraph('| 3 |', SOFT, '| 4 | 5 |'),
      ]);
    });

    test('are not counted for rows that are cut, nor for cells left empty in the source', () => {
      const used = `${WIDE}${'x\n'.repeat(FITTING)}`;
      expect(parseMarkdown(`${used}\n| a | b |\n|---|---|\n| 1 | 2 | 3 |\n|  |  |`).slice(1)).toEqual([
        table([null, null], ['a', 'b'], ['1', '2'], ['', '']),
      ]);
    });
  });

  test('a pipe inside a code span or after a backslash does not end the cell', () => {
    expect(parseMarkdown('| a | b |\n|---|---|\n| `x | y` | 1 \\| 2 |\n| `\\|` | \\\\| cut off')).toEqual([
      table([null, null], ['a', 'b'], [code('x | y'), '1 | 2'], [code('|'), '\\']),
    ]);
  });

  test('backticks that close nothing do not hide a pipe', () => {
    expect(parseMarkdown('| a | b |\n|---|---|\n| ` | x |')).toEqual([table([null, null], ['a', 'b'], ['`', 'x'])]);
  });

  test('cells hold inlines', () => {
    expect(parseMarkdown('| **粗体** | [link](/u) |\n|---|---|\n| ~~gone~~ | *a* `b` |')).toEqual([
      {
        type: 'table',
        align: [null, null],
        head: [[strong('粗体')], [link('/u', 'link')]],
        rows: [[[del('gone')], toInlines([em('a'), ' ', code('b')])]],
      },
    ]);
  });

  test('a table ends at a blank line or where another block starts; any other line is a row', () => {
    const head = '| a | b |\n|---|---|\n| 1 | 2 |\n';
    const body = table([null, null], ['a', 'b'], ['1', '2']);
    expect(parseMarkdown(`${head}\nafter`)).toEqual([body, paragraph('after')]);
    expect(parseMarkdown(`${head}> quote`)).toEqual([body, quote(paragraph('quote'))]);
    expect(parseMarkdown(`${head}# Title`)).toEqual([body, heading(1, 'Title')]);
    expect(parseMarkdown(`${head}- item`)).toEqual([body, bullets([item('item')])]);
    expect(parseMarkdown(`${head}\`\`\`\ncode\n\`\`\``)).toEqual([body, codeBlock('code')]);
    expect(parseMarkdown(`${head}***`)).toEqual([body, RULE]);
    expect(parseMarkdown(`${head}just text`)).toEqual([
      table([null, null], ['a', 'b'], ['1', '2'], ['just text', '']),
    ]);
  });

  test('lines of text above the head stay a paragraph', () => {
    expect(parseMarkdown('intro\na | b\n--|--\n1 | 2')).toEqual([
      paragraph('intro'),
      table([null, null], ['a', 'b'], ['1', '2']),
    ]);
  });

  test('a delimiter row of single dashes is a table, not a list', () => {
    expect(parseMarkdown('a | b\n- | -\n1 | 2')).toEqual([table([null, null], ['a', 'b'], ['1', '2'])]);
  });

  test('tables work inside quotes and lists', () => {
    const inner = table(['right', null], ['a', 'b'], ['1', '2']);
    expect(parseMarkdown('> | a | b |\n> |--:|---|\n> | 1 | 2 |')).toEqual([quote(inner)]);
    expect(parseMarkdown('- | a | b |\n  |--:|---|\n  | 1 | 2 |\n- next')).toEqual([
      bullets([item(inner), item('next')]),
    ]);
  });
});

describe('link reference definitions', () => {
  test('a definition is removed, and links may use it before or after', () => {
    expect(parseMarkdown('[before]\n\n[before]: /b "Before"\n[after]: </a b>\n\n[after]')).toEqual([
      paragraph(link('/b', 'before', 'Before')),
      paragraph(link('/a b', 'after')),
    ]);
    expect(parseMarkdown('[only]: /url')).toEqual([]);
  });

  test('the three forms of reference link', () => {
    expect(parseMarkdown('[text][id], [id][] and [id]\n\n[id]: /url')).toEqual([
      paragraph(link('/url', 'text'), ', ', link('/url', 'id'), ' and ', link('/url', 'id')),
    ]);
  });

  test('labels are matched without regard to case or spacing, and the first definition wins', () => {
    const definitions = '[some label]: /first\n[SOME label]: /second\n[αγω]: /greek';
    expect(parseMarkdown(`[Some   Label] [x][SOME LABEL] [ΑΓΩ]\n\n${definitions}`)).toEqual([
      paragraph(link('/first', 'Some   Label'), ' ', link('/first', 'x'), ' ', link('/greek', 'ΑΓΩ')),
    ]);
  });

  test('the title may be in double quotes, single quotes or parentheses', () => {
    expect(parseMarkdown('[a] [b] [c]\n\n[a]: /a "A &amp; \\"a\\""\n[b]: /b \'B\'\n[c]: /c (C)')).toEqual([
      paragraph(link('/a', 'a', 'A & "a"'), ' ', link('/b', 'b', 'B'), ' ', link('/c', 'c', 'C')),
    ]);
  });

  test('definitions count wherever they are, in a quote or a list too', () => {
    expect(parseMarkdown('[a] [b]\n\n> [a]: /a\n\n- [b]: /b')).toEqual([
      paragraph(link('/a', 'a'), ' ', link('/b', 'b')),
      quote(),
      bullets([item()]),
    ]);
  });

  test('a definition starts a paragraph or it is text; what follows it stays', () => {
    expect(parseMarkdown('text\n[a]: /url\n\n[a]')).toEqual([
      paragraph('text', SOFT, '[a]: /url'),
      paragraph('[a]'),
    ]);
    expectParagraph('[a]: /url\ntext [a]', 'text ', link('/url', 'a'));
    expect(parseMarkdown('[a]: /url\nTitle\n===')).toEqual([heading(1, 'Title')]);
  });

  test('the address may be on the line after the label, and the title on the line after the address', () => {
    expect(parseMarkdown('[foo]: /url\n  "the title"\n\n[foo]')).toEqual([paragraph(link('/url', 'foo', 'the title'))]);
    expect(parseMarkdown('[foo]:\n  /url\n\n[foo]')).toEqual([paragraph(link('/url', 'foo'))]);
    expect(parseMarkdown("   [foo]: \n      /url  \n           'the title'  \n\n[foo]")).toEqual([
      paragraph(link('/url', 'foo', 'the title')),
    ]);
    expect(parseMarkdown("[Foo bar]:\n<my url>\n'title'\n\n[Foo bar]")).toEqual([
      paragraph(link('my url', 'Foo bar', 'title')),
    ]);
  });

  test('definitions follow one another without a blank line, whatever lines each takes', () => {
    const definitions = '[foo]: /foo-url "foo"\n[bar]: /bar-url\n  "bar"\n[baz]: /baz-url';
    expect(parseMarkdown(`${definitions}\n\n[foo], [bar], [baz]`)).toEqual([
      paragraph(link('/foo-url', 'foo', 'foo'), ', ', link('/bar-url', 'bar', 'bar'), ', ', link('/baz-url', 'baz')),
    ]);
    expect(parseMarkdown('[a]:\n/a\n[b]:\n/b\n"B"\ntext [a] [b]')).toEqual([
      paragraph('text ', link('/a', 'a'), ' ', link('/b', 'b', 'B')),
    ]);
  });

  test('the label and the title may run over lines, but not over a blank one', () => {
    expect(parseMarkdown("[foo]: /url '\ntitle\nline1\nline2\n'\n\n[foo]")).toEqual([
      paragraph(link('/url', 'foo', '\ntitle\nline1\nline2\n')),
    ]);
    expectParagraph('[\nfoo\n]: /url\nbar [foo]', 'bar ', link('/url', 'foo'));
    expect(parseMarkdown("[foo]: /url 'title\n\nwith blank line'\n\n[foo]")).toEqual([
      paragraph("[foo]: /url 'title"),
      paragraph("with blank line'"),
      paragraph('[foo]'),
    ]);
    expect(parseMarkdown('[foo]:\n\n/url\n\n[foo]')).toEqual([
      paragraph('[foo]:'),
      paragraph('/url'),
      paragraph('[foo]'),
    ]);
  });

  test('a title on its own line that has text after it, or is not closed, is text under the definition', () => {
    expect(parseMarkdown('[foo]: /url\n"title" ok\n\n[foo]')).toEqual([
      paragraph('"title" ok'),
      paragraph(link('/url', 'foo')),
    ]);
    expect(parseMarkdown('[foo]: /url\n"title\n\n[foo]')).toEqual([
      paragraph('"title'),
      paragraph(link('/url', 'foo')),
    ]);
  });

  test('the same on the line of the address leaves nothing defined', () => {
    expect(parseMarkdown('[foo]: /url "title" ok\n\n[foo]')).toEqual([
      paragraph('[foo]: /url "title" ok'),
      paragraph('[foo]'),
    ]);
    expect(parseMarkdown('[foo]: /url "title\nmore" ok\n\n[foo]')).toEqual([
      paragraph('[foo]: /url "title', SOFT, 'more" ok'),
      paragraph('[foo]'),
    ]);
    expect(parseMarkdown('[foo]: <bar>(baz)\n\n[foo]')).toEqual([paragraph('[foo]: <bar>(baz)'), paragraph('[foo]')]);
  });

  test('a definition over several lines is taken out from above a heading or a table too', () => {
    expect(parseMarkdown('[foo]:\n/url\n"title"\nTitle [foo]\n===')).toEqual([
      heading(1, 'Title ', link('/url', 'foo', 'title')),
    ]);
    expect(parseMarkdown('[foo]:\n/url\n| [foo] |\n|---|')).toEqual([table([null], [link('/url', 'foo')])]);
    expect(parseMarkdown('[foo]:\n/url\n|---|\n\n[foo]')).toEqual([paragraph('|---|'), paragraph(link('/url', 'foo'))]);
  });

  test('what is not quite a definition is text', () => {
    const almost = ['[a]:', '[a]: /url "title" more', '[a]: /url "title', '[]: /url', '[a] : /url', '[a[b]]: /url'];
    for (const source of almost) expectPlain(source);
    expect(parseMarkdown('    [a]: /url\n\n[a]')).toEqual([codeBlock('[a]: /url'), paragraph('[a]')]);
  });

  test('a reference without a definition is text', () => {
    expectParagraph('[nope] [text][nope] [nope][]\n\n[other]: /url', '[nope] [text][nope] [nope][]');
    expectParagraph('[text][nope]\n\n[text]: /url', '[text][nope]');
  });

  test('names that every object has are labels like any other', () => {
    expectPlain('[constructor] [toString] [hasOwnProperty]');
    expectParagraph(
      '[constructor] [__proto__]\n\n[constructor]: /c\n[__proto__]: /p',
      link('/c', 'constructor'),
      ' ',
      link('/p', strong('proto')),
    );
  });
});

describe('HTML', () => {
  test('tags are ordinary text, and what is between them is still Markdown', () => {
    expectParagraph('<div class="x">\n*hello*\n</div>', '<div class="x">', SOFT, em('hello'), SOFT, '</div>');
    expectPlain('a <b>bold</b> <br/> <script>alert(1)</script>');
  });

  test('a comment on a line of its own is ordinary text too', () => {
    expectPlain('<!-- a note -->');
    expect(parseMarkdown('before\n\n<!--\nhidden\n-->\n\nafter')).toEqual([
      paragraph('before'),
      paragraph('<!--', SOFT, 'hidden', SOFT, '-->'),
      paragraph('after'),
    ]);
  });
});

// -------------------------------------------------------------------- inlines

describe('escapes and entities', () => {
  test('a backslash makes any ASCII punctuation mark plain text', () => {
    const marks = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
    const escaped = [...marks].map((mark) => `\\${mark}`).join('');
    expectParagraph(escaped, marks);
    expectParagraph('\\*not em\\* \\`not code\\` \\[not](a link) \\<a:b>', '*not em* `not code` [not](a link) <a:b>');
    expect(parseMarkdown('\\# not a heading\n\n1\\. not a list\n\n\\> not a quote')).toEqual([
      paragraph('# not a heading'),
      paragraph('1. not a list'),
      paragraph('> not a quote'),
    ]);
  });

  test('before anything else a backslash is itself', () => {
    expectPlain('C:\\dir\\file \\中文 \\ a\\');
  });

  test('the named entities that are known', () => {
    expectParagraph('&amp; &lt; &gt; &quot; &apos; &#39; a&nbsp;b', '& < > " \' \' a\u00A0b');
  });

  test('numeric entities, decimal and hexadecimal', () => {
    expectParagraph('&#65;&#x4E2D;&#X6587;&#128512;', 'A中文\u{1F600}');
  });

  test('a number that is no character gives U+FFFD', () => {
    expectParagraph('&#0; &#xD800; &#1114112; &#x110000;', '\uFFFD \uFFFD \uFFFD \uFFFD');
  });

  test('anything else with an ampersand stays as written', () => {
    expectPlain('&copy; &unknown; &amp &; &#; &#x; &#12345678; AT&T a & b');
  });

  test('an entity is text, never markup', () => {
    expectParagraph('&#42;not em&#42; &#96;not code&#96;', '*not em* `not code`');
    expectParagraph('&#35; not a heading', '# not a heading');
  });
});

describe('code spans', () => {
  test('backticks hold code, in which nothing else is special', () => {
    expectParagraph('`a` and `*b* \\ &amp; [c](d) <e>`', code('a'), ' and ', code('*b* \\ &amp; [c](d) <e>'));
  });

  test('a run of backticks is closed by the next run of the same length', () => {
    expectParagraph('`` a ` b ``', code('a ` b'));
    expectParagraph('`a``b`', code('a``b'));
    expectParagraph('```a``b```', code('a``b'));
    expectParagraph('`a` `` b `` `c`', code('a'), ' ', code('b'), ' ', code('c'));
  });

  test('one space at either end is dropped, if there is one at both and more than spaces between', () => {
    expectParagraph('` a `', code('a'));
    expectParagraph('`  a  `', code(' a '));
    expectParagraph('` a`', code(' a'));
    expectParagraph('` `', code(' '));
    expectParagraph('`   `', code('   '));
  });

  test('a line break inside counts as a space', () => {
    expectParagraph('`a\nb`', code('a b'));
    expectParagraph('``\na\n``', code('a'));
  });

  test('backticks that nothing closes are text', () => {
    expectPlain('`a');
    expectPlain('``a` b');
    expectPlain('a ` b `` c ``` d');
    expectParagraph('\\`a`', '`a`');
  });

  test('code comes before emphasis and links', () => {
    expectParagraph('*a `*` b*', em('a ', code('*'), ' b'));
    expectParagraph('[not a `link](/u`)', '[not a ', code('link](/u'), ')');
  });
});

describe('emphasis', () => {
  test('one mark for emphasis, two for strong, two tildes for deleted', () => {
    expectParagraph('*a* _b_ **c** __d__', em('a'), ' ', em('b'), ' ', strong('c'), ' ', strong('d'));
    expectParagraph('~~gone~~', del('gone'));
  });

  test('emphasis nests', () => {
    expectParagraph('*a **b** c*', em('a ', strong('b'), ' c'));
    expectParagraph('**a *b* c**', strong('a ', em('b'), ' c'));
    expectParagraph('***both***', em(strong('both')));
    expectParagraph('***a** b*', em(strong('a'), ' b'));
    expectParagraph('***a* b**', strong(em('a'), ' b'));
    expectParagraph('~~a **b** _c_~~', del('a ', strong('b'), ' ', em('c')));
    expectParagraph('_a __b__ c_', em('a ', strong('b'), ' c'));
    expectParagraph('**a ~~b~~ `c`**', strong('a ', del('b'), ' ', code('c')));
  });

  test('a mark opens only before text and closes only after text', () => {
    expectPlain('a * b * c');
    expectPlain('** a **');
    expectPlain('*a *');
    expectPlain('~~ a ~~');
  });

  test('marks without a partner are text', () => {
    expectPlain('*a');
    expectPlain('a**');
    expectParagraph('**a*', '*', em('a'));
    expectParagraph('*a**', em('a'), '*');
    expectParagraph('*a _b* c_', em('a _b'), ' c_');
    expectParagraph('**a ~~b** c~~', strong('a ~~b'), ' c~~');
  });

  test('a run in the middle of a word pairs up by the rule of three', () => {
    expectParagraph('*a**b*', em('a**b'));
    expectParagraph('**a*b**', strong('a*b'));
    expectParagraph('*a**b**c*', em('a', strong('b'), 'c'));
  });

  test('only exactly two tildes delete', () => {
    expectParagraph('~a~ ~~~b~~~ ~~c~~', '~a~ ~~~b~~~ ', del('c'));
  });

  test('an underscore between two ASCII letters or digits is text', () => {
    expectPlain('snake_case_names and file_1_2.txt');
    expectParagraph('a_b*c*', 'a_b', em('c'));
    expectParagraph('_a_b_', em('a_b'));
    expectParagraph('__init__ and _private', strong('init'), ' and _private');
  });

  test('emphasis spans lines and holds links, and cannot cross out of one', () => {
    expectParagraph('*a\nb*', em('a', SOFT, 'b'));
    expectParagraph('**see [a](/u)**', strong('see ', link('/u', 'a')));
    expectParagraph('*a [b*](/u)', '*a ', link('/u', 'b*'));
  });
});

describe('emphasis next to CJK text', () => {
  test('marks need no spaces around them', () => {
    expectParagraph('中文**粗体**中文', '中文', strong('粗体'), '中文');
    expectParagraph('没有空格的*强调*文字', '没有空格的', em('强调'), '文字');
    expectParagraph('删除~~这个~~词', '删除', del('这个'), '词');
    expectParagraph('中文_强调_中文和__粗体__中文', '中文', em('强调'), '中文和', strong('粗体'), '中文');
  });

  test('punctuation inside or after the marks does not stop them, as it would in CommonMark', () => {
    expectParagraph('**「引用」**后面', strong('「引用」'), '后面');
    expectParagraph('**粗体**。', strong('粗体'), '。');
    expectParagraph('**重点：**内容', strong('重点：'), '内容');
    expectParagraph('他说**“你好”**，然后*（离开）*了', '他说', strong('“你好”'), '，然后', em('（离开）'), '了');
  });

  test('mixed with Latin text and nested', () => {
    expectParagraph(
      '用**npm**安装，*非常**重要**的*一步',
      '用',
      strong('npm'),
      '安装，',
      em('非常', strong('重要'), '的'),
      '一步',
    );
    expectParagraph('变量snake_case_names不变，a_b*c*', '变量snake_case_names不变，a_b', em('c'));
  });

  test('a full-width space is white space: a mark next to it neither opens nor closes', () => {
    expectPlain('中文\u3000**\u3000粗体\u3000**\u3000中文');
  });
});

describe('links', () => {
  test('text in brackets, then an address in parentheses', () => {
    expectParagraph('[text](https://example.com/a?b=c#d)', link('https://example.com/a?b=c#d', 'text'));
    expectParagraph('[相对路径](../notes/文件.md)', link('../notes/文件.md', '相对路径'));
    expectParagraph('[empty]() []()', link('', 'empty'), ' ', link('', []));
  });

  test('a title follows the address in double quotes, single quotes or parentheses', () => {
    expectParagraph(
      '[a](/u "double") [b](/u \'single\') [c](/u (parens))',
      link('/u', 'a', 'double'),
      ' ',
      link('/u', 'b', 'single'),
      ' ',
      link('/u', 'c', 'parens'),
    );
    expectParagraph('[a](  /u\n  "spread out"  )', link('/u', 'a', 'spread out'));
  });

  test('an address in angle brackets may hold spaces and loose parentheses', () => {
    expectParagraph('[a](</my file (1.md>)', link('/my file (1.md', 'a'));
    expectParagraph('[a](<>)', link('', 'a'));
  });

  test('parentheses in an address must balance or be escaped', () => {
    const address = 'https://en.wikipedia.org/wiki/A_(b)_(c)';
    expectParagraph(`[a](${address})`, link(address, 'a'));
    expectParagraph('[a](x\\(y)', link('x(y', 'a'));
    expectPlain('[a](x(y)');
  });

  test('escapes and entities work in the address and the title', () => {
    expectParagraph('[a](/u\\)v&amp;w "t\\"&quot;")', link('/u)v&w', 'a', 't""'));
  });

  test('the text holds other inlines', () => {
    expectParagraph(
      '[*a* **b** `c` ~~d~~](/u)',
      link('/u', [em('a'), ' ', strong('b'), ' ', code('c'), ' ', del('d')]),
    );
    expectParagraph('[a [b] c](/u)', link('/u', 'a [b] c'));
  });

  test('but not another link: the inner one wins, and an address in the text is just text', () => {
    expectParagraph('[a [b](/inner) c](/outer)', '[a ', link('/inner', 'b'), ' c](/outer)');
    expectParagraph('[a <https://x.y> https://z.w](/outer)', link('/outer', 'a https://x.y https://z.w'));
  });

  test('what is not quite a link is text', () => {
    for (const source of ['[a] (/u)', '[a](/u v)', '[a](/u', '[a](/u "t)', 'a](/u)', '[a]']) expectPlain(source);
    expectParagraph('\\[a](/u)', '[a](/u)');
  });

  test('an address in angle brackets links to itself', () => {
    const addresses = ['https://example.com/a?b=*c*', 'mailto:me@example.com', 'IRC://host:6667/chan', 'tel:+1-555-01'];
    for (const address of addresses) expectParagraph(`see <${address}>.`, 'see ', bare(address), '.');
    expectParagraph('<me@example.com>', link('mailto:me@example.com', 'me@example.com'));
  });

  test('angle brackets around anything else are text', () => {
    expectPlain('<not a link> <a> <> 1 < 2 > 0 <https://>');
    expectPlain('<xs:element> vector<std::string> <a+b:c>');
    expectParagraph('<https://a.b c>', '<', bare('https://a.b'), ' c>');
  });
});

describe('bare addresses', () => {
  test('http://, https:// and www. start a link', () => {
    expectParagraph(
      'see https://example.com/a?b=1&c=2#d or http://b.org',
      'see ',
      bare('https://example.com/a?b=1&c=2#d'),
      ' or ',
      bare('http://b.org'),
    );
    expectParagraph('www.example.com/x', link('http://www.example.com/x', 'www.example.com/x'));
  });

  test('punctuation that ends the sentence is not part of the address', () => {
    for (const mark of ['.', ',', ';', ':', '!', '?', '...', '?!']) {
      expectParagraph(`https://a.com/x.y?z=1${mark} next`, bare('https://a.com/x.y?z=1'), `${mark} next`);
    }
  });

  test('a closing parenthesis belongs to the address only if it has an opening one there', () => {
    expectParagraph('(see https://a.com/x)', '(see ', bare('https://a.com/x'), ')');
    expectParagraph('https://en.wikipedia.org/wiki/A_(b)', bare('https://en.wikipedia.org/wiki/A_(b)'));
    expectParagraph('(https://a.com/x_(y)).', '(', bare('https://a.com/x_(y)'), ').');
  });

  test('an address stops at CJK text and at full-width punctuation', () => {
    expectParagraph('访问https://example.com/path查看详情', '访问', bare('https://example.com/path'), '查看详情');
    expectParagraph(
      '地址是https://example.com/a，然后是www.b.cn。',
      '地址是',
      bare('https://example.com/a'),
      '，然后是',
      bare('www.b.cn'),
      '。',
    );
    expectParagraph(
      '（见https://a.com/x）和“https://b.com”、https://c.com！',
      '（见',
      bare('https://a.com/x'),
      '）和“',
      bare('https://b.com'),
      '”、',
      bare('https://c.com'),
      '！',
    );
  });

  test('an address stops at white space and at <', () => {
    expectParagraph('https://a.com/x<br>', bare('https://a.com/x'), '<br>');
    expectParagraph('https://a.com/x\nhttps://b.com/y', bare('https://a.com/x'), SOFT, bare('https://b.com/y'));
    expectParagraph('https://a.com/x\u3000next', bare('https://a.com/x'), '\u3000next');
  });

  test('a prefix inside a word, or with nothing after it, is text', () => {
    expectPlain('xhttps://a.com awww.b.com me@www.c.com http:// www. https://. dir/www.d.com');
  });

  test('underscores, stars and tildes inside an address are not emphasis', () => {
    const address = 'https://a.com/a_b_c/*d*/~~e~~/f';
    expectParagraph(`${address} and _g_`, bare(address), ' and ', em('g'));
  });

  test('an address can be emphasised, or be the text of a link', () => {
    expectParagraph('**https://a.com** and _www.b.com_', strong(bare('https://a.com')), ' and ', em(bare('www.b.com')));
    expectParagraph('[https://a.com](https://b.com)', link('https://b.com', 'https://a.com'));
    expectParagraph('[www.a.com/x[1]](/u)', link('/u', 'www.a.com/x[1]'));
  });

  test('an address in code is code', () => {
    expectParagraph('`https://a.com`', code('https://a.com'));
    expect(parseMarkdown('    https://a.com')).toEqual([codeBlock('https://a.com')]);
  });
});

describe('images', () => {
  test('a link with ! before it is an image; its title is not kept', () => {
    expectParagraph(
      '![a cat](cat.png) ![](empty.png) ![titled](<my cat.png> "Title")',
      image('cat.png', 'a cat'),
      ' ',
      image('empty.png', ''),
      ' ',
      image('my cat.png', 'titled'),
    );
  });

  test('the description is plain text, whatever it is written with', () => {
    expectParagraph('![a *b* **c** `d` [e](/u) &amp; \\* ![f](g.png)](x.png)', image('x.png', 'a b c d e & * f'));
    expectParagraph('![two\nlines](x.png)', image('x.png', 'two lines'));
  });

  test('the reference forms', () => {
    expectParagraph(
      '![a][pic] ![pic][] ![pic] ![none]\n\n[pic]: /p.png "Title"',
      image('/p.png', 'a'),
      ' ',
      image('/p.png', 'pic'),
      ' ',
      image('/p.png', 'pic'),
      ' ![none]',
    );
  });

  test('an image can be the text of a link', () => {
    expectParagraph(
      '[![logo](logo.png)](https://example.com)',
      link('https://example.com', image('logo.png', 'logo')),
    );
  });

  test('an exclamation mark before anything else is just that', () => {
    expectParagraph('wow! [a](/u) !\\[b](/u) ![c]', 'wow! ', link('/u', 'a'), ' ![b](/u) ![c]');
  });
});

describe('the shape of what comes out', () => {
  const SAMPLES = [
    'a\\*b&amp;c[d]e<f>g!h`i',
    '**a**\n*b*',
    '[a\n](/u) *b\n* c',
    '[ a ](/u)  \n`c`',
    '# *a* \\# b ##',
    '| a\\|b | `c` |\n|---|---|\n|  | **d** e |',
    '> - [ ] ~~a~~ <https://b.c> www.d.e ![f](g)\n> text  \n> more\\\n> end',
    '***a** b* c_d_e ~~f~~g &#65;&unknown; \\',
    '中文**粗体**「引用」*强调*https://a.com，结束',
  ];

  /** `list`, and every list of inlines inside it: what emphasis and links hold. */
  function nestedLists(list: Inline[]): Inline[][] {
    return [list, ...list.flatMap((inline) => ('children' in inline ? nestedLists(inline.children) : []))];
  }

  /** Every list of inlines in `blocks`. */
  function inlineLists(blocks: Block[]): Inline[][] {
    return blocks.flatMap((block) => {
      switch (block.type) {
        case 'paragraph':
        case 'heading':
          return nestedLists(block.children);
        case 'quote':
          return inlineLists(block.children);
        case 'list':
          return block.items.flatMap((entry) => inlineLists(entry.children));
        case 'table':
          return [...block.head, ...block.rows.flat()].flatMap(nestedLists);
        default:
          return [];
      }
    });
  }

  test('text next to text is one text', () => {
    expectParagraph('a\\*b&amp;c[d]e<f>g!h`i', 'a*b&c[d]e<f>g!h`i');
  });

  test.each(SAMPLES)('%j has no empty or split text, and no break at either end of a list', (source) => {
    const lists = inlineLists(parseMarkdown(source));
    expect(lists.length).toBeGreaterThan(0);
    for (const list of lists) {
      list.forEach((inline, index) => {
        if (inline.type !== 'text') return;
        expect(inline.text).not.toBe('');
        expect(list[index + 1]?.type).not.toBe('text');
      });
      expect(list[0]?.type).not.toBe('break');
      expect(list[list.length - 1]?.type).not.toBe('break');
    }
  });

  test('a break at the edge of a link is dropped', () => {
    expectParagraph('[a\n](/u) b', link('/u', 'a'), ' b');
  });

  test('inlineText gives the text without the formatting', () => {
    const [block] = parseMarkdown('a *b* **c** `d` [e](/u) ![f](g.png)\nh  \ni');
    expect(block.type === 'paragraph' && inlineText(block.children)).toBe('a b c d e f h\ni');
    expect(inlineText([])).toBe('');
  });

  test('parsing twice gives equal trees that share nothing', () => {
    const source = '# a\n\n- [b](c)\n\n| d |\n|---|\n| e |';
    const first = parseMarkdown(source);
    const second = parseMarkdown(source);
    expect(second).toEqual(first);
    expect(second[0]).not.toBe(first[0]);
  });
});

// ----------------------------------------------------------------------- math

const R = String.raw;

/** Math, as a block of its own or inside a line: the two are told by where they stand. */
const math = (text: string): Block & Inline => ({ type: 'math', text });

/** The note the math was first asked for: an answer copied from a chat assistant, to the letter. */
const COPIED_NOTE = [
  '合并含入口 State 的项：',
  '',
  '$$',
  R`\[ \boxed{ O=\mathrm{scale} \left[ \underbrace{AT_{\mathrm{inv}}BV}_{\text{MAIN 局部 Output}} + \underbrace{(Q_d-AT_{\mathrm{inv}}BK_d)S_{\mathrm{in}}}_{\text{CORRECTION 历史贡献}} \right] } \]`,
  '$$',
  '',
  '$$',
  '1 + 2',
  '$$',
].join('\n');

describe('display math', () => {
  test('the note it was asked for: both formulas are math, the first without the marks it was wrapped in twice', () => {
    expect(parseMarkdown(COPIED_NOTE)).toEqual([
      paragraph('合并含入口 State 的项：'),
      math(
        R`\boxed{ O=\mathrm{scale} \left[ \underbrace{AT_{\mathrm{inv}}BV}_{\text{MAIN 局部 Output}} + \underbrace{(Q_d-AT_{\mathrm{inv}}BK_d)S_{\mathrm{in}}}_{\text{CORRECTION 历史贡献}} \right] }`,
      ),
      math('1 + 2'),
    ]);
  });

  test('a line that is only $$ opens it, and the next such line closes it', () => {
    expect(parseMarkdown('$$\na = b\n$$')).toEqual([math('a = b')]);
    // What stands between is taken as it is: blank lines, Markdown, a line that only ends with the mark.
    expect(parseMarkdown('$$  \na_1 *b* c_2\n\n# d $$\n- e\n  $$\nafter')).toEqual([math('a_1 *b* c_2\n\n# d $$\n- e'), paragraph('after')]);
  });

  test('both marks on one line, with nothing after the second, are a block too', () => {
    expect(parseMarkdown('$$ a + b $$')).toEqual([math('a + b')]);
    expect(parseMarkdown('$$a_1$$  ')).toEqual([math('a_1')]);
  });

  test('a line that begins with $$ and goes on is closed by the next line that ends with $$', () => {
    expect(parseMarkdown('$$ a = b\n+ c $$')).toEqual([math('a = b\n+ c')]);
    expect(parseMarkdown('$$ a = b\n+ c\n$$\nafter $$')).toEqual([math('a = b\n+ c'), paragraph('after $$')]);
    expect(parseMarkdown('$$a\n\nb $$ c\nd$$')).toEqual([math('a\n\nb $$ c\nd')]);
  });

  test(R`\[ and \] are written in the same three ways`, () => {
    expect(parseMarkdown('\\[\na_i\n\\]')).toEqual([math('a_i')]);
    expect(parseMarkdown('\\[ a_i \\]')).toEqual([math('a_i')]);
    expect(parseMarkdown('\\[ a = b\n+ c \\]')).toEqual([math('a = b\n+ c')]);
    expect(parseMarkdown('\\[ a = b\n+ c\n\\]')).toEqual([math('a = b\n+ c')]);
    // Each mark is closed by its own kind.
    expect(parseMarkdown('$$\na \\]\n$$')).toEqual([math('a \\]')]);
    expect(parseMarkdown('\\[\na $$\n\\]')).toEqual([math('a $$')]);
  });

  test('a fenced block named math holds a formula, once it is closed', () => {
    expect(parseMarkdown('```math\na^2 + b^2\n```')).toEqual([math('a^2 + b^2')]);
    expect(parseMarkdown('~~~ Math\n\\frac{a}{b}\n\nc\n~~~')).toEqual([math('\\frac{a}{b}\n\nc')]);
    // Left open, or blank, it is the code block it always was; so is a block of another name.
    expect(parseMarkdown('```math\na^2')).toEqual([codeBlock('a^2', 'math')]);
    expect(parseMarkdown('```math\n\n```')).toEqual([codeBlock('', 'math')]);
    expect(parseMarkdown('```mathematica\na^2\n```')).toEqual([codeBlock('a^2', 'mathematica')]);
  });

  test('it interrupts a paragraph, and what follows it is a paragraph again', () => {
    expect(parseMarkdown('before\n$$\nx\n$$\nafter')).toEqual([paragraph('before'), math('x'), paragraph('after')]);
    expect(parseMarkdown('before\n$$ x $$\nafter')).toEqual([paragraph('before'), math('x'), paragraph('after')]);
    expect(parseMarkdown('before\n\\[ x\ny \\]\nafter')).toEqual([paragraph('before'), math('x\ny'), paragraph('after')]);
    expect(parseMarkdown('| a |\n|---|\n| b |\n$$ x $$')).toEqual([table([null], ['a'], ['b']), math('x')]);
  });

  test('it stands in a list item or a quote wherever fenced code may', () => {
    expect(parseMarkdown('- item\n  $$\n  x_1\n\n  y\n  $$\n- next')).toEqual([bullets([item('item', math('x_1\n\ny')), item('next')])]);
    expect(parseMarkdown('1. $$ x $$\n2. \\[\n   y\n   \\]')).toEqual([numbered(1, [item(math('x')), item(math('y'))])]);
    expect(parseMarkdown('> $$\n> a\n> $$\n> after')).toEqual([quote(math('a'), paragraph('after'))]);
    expect(parseMarkdown('> - $$ a\n>   b $$')).toEqual([quote(bullets([item(math('a\nb'))]))]);
    // Up to three spaces in, like a fence; further in it is code, or more of the paragraph.
    expect(parseMarkdown('   $$\n   x\n   $$')).toEqual([math('x')]);
    expect(parseMarkdown('    $$\n    x\n    $$\n\n$$ y $$')).toEqual([codeBlock('$$\nx\n$$'), math('y')]);
    expect(parseMarkdown('text\n    $$ x $$\n\n$$ y $$')).toEqual([paragraph('text', SOFT, math('x')), math('y')]);
  });

  test('math is closed inside the quote or the list item it opens in, or it is none', () => {
    const closed = math('y');
    // The quote ends with the line that has no marker, the item with the line that is not indented.
    expect(parseMarkdown('> $$\nx\n$$\n\n$$ y $$')).toEqual([quote(paragraph('$$', SOFT, 'x', SOFT, '$$')), closed]);
    expect(parseMarkdown('- \\[\nx\n\\]\n\n$$ y $$')).toEqual([bullets([item(paragraph('[', SOFT, 'x', SOFT, ']'))]), closed]);
    // Outside its item again, math ends the list and is closed where it is.
    expect(parseMarkdown('- item\n$$\nx\n$$')).toEqual([bullets([item('item')]), math('x')]);
  });

  test('math that is never closed is no math: the text is read as it always was', () => {
    const typed = '# Title\n\n$$\nx = *1*\n\n- a\n- b';
    expect(parseMarkdown(typed)).toEqual([heading(1, 'Title'), paragraph('$$', SOFT, 'x = ', em('1')), bullets([item('a'), item('b')])]);
    expect(parseMarkdown('\\[\nx = *1*\n\n- a')).toEqual([paragraph('[', SOFT, 'x = ', em('1')), bullets([item('a')])]);
    expect(parseMarkdown('$$ x = 1\n\nmore')).toEqual([paragraph('$$ x = 1'), paragraph('more')]);
    // Closed, the same lines are a formula.
    expect(parseMarkdown(`${typed}\n\n$$`)).toEqual([heading(1, 'Title'), math('x = *1*\n\n- a\n- b')]);
    // A mark of the other kind, or one that only ends a line, does not close a mark on a line of its own.
    expect(parseMarkdown('$$\nx\n\\]\ny $$\n\n\\[ z \\]')).toEqual([paragraph('$$', SOFT, 'x', SOFT, ']', SOFT, 'y $$'), math('z')]);
  });

  test('blank math is none', () => {
    expect(parseMarkdown('$$\n$$\n\n$$ $$\n\n$$$$\n\n\\[ \\]\n\n$$ x $$')).toEqual([
      paragraph('$$', SOFT, '$$'),
      paragraph('$$ $$'),
      paragraph('$$$$'),
      paragraph('[ ]'),
      math('x'),
    ]);
    // Two marks with only blank lines between them hold nothing; the second opens what follows.
    expect(parseMarkdown('$$\n\n$$\n1 + 2\n$$')).toEqual([paragraph('$$'), math('1 + 2')]);
    // Nothing but a second pair of marks is nothing either.
    expect(parseMarkdown('$$\n\\[ \\]\n$$\n\n$$ x $$')).toEqual([paragraph('$$', SOFT, '[ ]', SOFT, '$$'), math('x')]);
  });

  test('a second pair of marks around all of it is not part of the formula', () => {
    expect(parseMarkdown('$$\n\\[ a_1 \\]\n$$')).toEqual([math('a_1')]);
    expect(parseMarkdown('$$ \\( a_1 \\) $$')).toEqual([math('a_1')]);
    expect(parseMarkdown('\\[\n$$ a_1 $$\n\\]')).toEqual([math('a_1')]);
    expect(parseMarkdown('$$\n$a_1$\n$$')).toEqual([math('a_1')]);
    expect(parseMarkdown('```math\n\\[\na_1\n\\]\n```')).toEqual([math('a_1')]);
    // Only one pair, and only around all of it: two formulas with something between them are left as written.
    expect(parseMarkdown('$$ \\[ \\( a \\) \\] $$')).toEqual([math('\\( a \\)')]);
    expect(parseMarkdown('$$ \\[ a \\] + \\[ b \\] $$')).toEqual([math('\\[ a \\] + \\[ b \\]')]);
    expect(parseMarkdown('$$ $a$ + $b$ $$')).toEqual([math('$a$ + $b$')]);
    // A bracket after a line break of LaTeX is no mark, and a dollar after a backslash is a dollar.
    expect(parseMarkdown('$$ \\[ a \\\\] $$')).toEqual([math('\\[ a \\\\]')]);
    expect(parseMarkdown('$$ $a = \\$ $$')).toEqual([math('$a = \\$')]);
  });

  test('a line with something after the closing mark is a line of text', () => {
    expect(parseMarkdown('$$ a $$ and more')).toEqual([paragraph(math('a'), ' and more')]);
    expect(parseMarkdown('\\[1\\] a note\n\\[2\\]')).toEqual([paragraph('[1] a note'), math('2')]);
    // Three dollars open nothing.
    expect(parseMarkdown('$$$\nx\n$$$\n\n$$ y $$')).toEqual([paragraph('$$$', SOFT, 'x', SOFT, '$$$'), math('y')]);
  });

  test('a mark after a backslash does not close it', () => {
    expect(parseMarkdown('$$ a\nb \\$$\nc $$')).toEqual([math('a\nb \\$$\nc')]);
    expect(parseMarkdown('\\[ a \\\\]\nb \\]')).toEqual([math('a \\\\]\nb')]);
    expect(parseMarkdown('$$ a \\\\$$')).toEqual([math('a \\\\')]);
  });

  test('a list with math between its items is loose or tight as with any other block', () => {
    expect(parseMarkdown('- a\n  $$ x $$\n- b')).toEqual([bullets([item('a', math('x')), item('b')])]);
    expect(parseMarkdown('- a\n\n  $$\n  x\n  $$\n- b')).toEqual([bullets([item('a', math('x')), item('b')], false)]);
    // A blank line inside the formula is the formula's, not the list's.
    expect(parseMarkdown('- $$\n  x\n\n  y\n  $$\n- b')).toEqual([bullets([item(math('x\n\ny')), item('b')])]);
  });
});

describe('math inside a line', () => {
  test('a dollar on either side holds math, and so do \\( and \\) or two dollars', () => {
    expectParagraph('let $x_i$ be \\(y_j\\) or $$z^2$$ then', 'let ', math('x_i'), ' be ', math('y_j'), ' or ', math('z^2'), ' then');
    expectParagraph('$a$', math('a'));
    expectParagraph('中文$a$中文\\(b\\)。', '中文', math('a'), '中文', math('b'), '。');
    expectParagraph('\\( a + b \\) and $$ c $$ d', math('a + b'), ' and ', math('c'), ' d');
  });

  test('nothing of Markdown applies inside it', () => {
    expectParagraph('$a_1 * b_2 * c$', math('a_1 * b_2 * c'));
    expectParagraph('$[a](b)$ \\(\\[c\\] ~~d~~ &amp; <e> ![f](g)\\)', math('[a](b)'), ' ', math('\\[c\\] ~~d~~ &amp; <e> ![f](g)'));
    expectParagraph('$\\{a\\}$ and $a \\\\ b$', math('\\{a\\}'), ' and ', math('a \\\\ b'));
    // Around it, everything applies as ever.
    expectParagraph('**$a_1$** *b $c*d$ e* [$f$](/u)', strong(math('a_1')), ' ', em('b ', math('c*d'), ' e'), ' ', link('/u', math('f')));
  });

  test('prices are not math: a dollar opens only before something, and closes only after something and before no digit', () => {
    expectParagraph('$5 and $10, but $x$', '$5 and $10, but ', math('x'));
    expectParagraph('$ a$ or $a $ or $a$1, but $a$ 1', '$ a$ or $a $ or $a$1, but ', math('a'), ' 1');
    expectParagraph('from $5-$10 or US$5 to HK$6, but $n$-th', 'from $5-$10 or US$5 to HK$6, but ', math('n'), '-th');
    // The next dollar closes it or nothing does: one that cannot is not skipped for a later one.
    expectParagraph('$a $b$ c$', '$a ', math('b'), ' c$');
  });

  test('a dollar after a backslash is a dollar, outside math and inside it', () => {
    expectParagraph('\\$a$ and \\$5 and $a = \\$5$', '$a$ and $5 and ', math('a = \\$5'));
    expectParagraph('x $$a \\$$ b$$', 'x ', math('a \\$$ b'));
    expectParagraph('\\\\(a\\\\) but \\(a \\\\) b\\)', '\\(a\\) but ', math('a \\\\) b'));
  });

  test('math ends on its line, except between \\( and \\)', () => {
    expectParagraph('$a\nb$ and $c$', '$a', SOFT, 'b$ and ', math('c'));
    expectParagraph('x $$a\nb$$ and $c$', 'x $$a', SOFT, 'b$$ and ', math('c'));
    expectParagraph('x \\(a +\nb\\) y', 'x ', math('a +\nb'), ' y');
    // A backslash at the end of the line does not hide the end of the line.
    expectParagraph('$a \\\nb$ and $c$', '$a', HARD, 'b$ and ', math('c'));
    // Not past the end of its paragraph.
    expect(parseMarkdown('x \\(a\n\nb\\) $c$')).toEqual([paragraph('x (a'), paragraph('b) ', math('c'))]);
  });

  test('blank math is none, and more than two dollars open nothing', () => {
    expectParagraph('\\(\\) \\( \\) $$ $$ $$$a$$$ $ $ $x$', '() ( ) $$ $$ $$$a$$$ $ $ ', math('x'));
  });

  test('code wins over math', () => {
    expectParagraph('`$a$` and $b$', code('$a$'), ' and ', math('b'));
    expectParagraph('$a `b$ c` and $d$', '$a ', code('b$ c'), ' and ', math('d'));
    expectParagraph('\\(a `b\\)` \\(c\\)', '(a ', code('b\\)'), ' ', math('c'));
    expectParagraph('$$a `b$$` $$c$$', '$$a ', code('b$$'), ' ', math('c'));
    // A backtick that opens no code is the formula's own.
    expectParagraph('$a ` b$', math('a ` b'));
    expect(parseMarkdown('```\n$a$\n$$\nb\n$$\n```\n\n    $c$\n\n$d$')).toEqual([codeBlock('$a$\n$$\nb\n$$'), codeBlock('$c$'), paragraph(math('d'))]);
  });

  test('math is not looked for in the address of a link, nor in an address that is a link by itself', () => {
    expectParagraph('[a](/b$c$d "e$f$") $g$', link('/b$c$d', 'a', 'e$f$'), ' ', math('g'));
    expectParagraph('<https://a.bc/$d$e> https://a.bc/$d$ www.a.bc/$d$ $g$', bare('https://a.bc/$d$e'), ' ', bare('https://a.bc/$d$'), ' ', bare('www.a.bc/$d$'), ' ', math('g'));
    expect(parseMarkdown('[a]: /b$c$d\n\n[a] $g$')).toEqual([paragraph(link('/b$c$d', 'a'), ' ', math('g'))]);
    // Nor does math begun before one reach into it.
    expectParagraph('$5 at https://a.bc/d$e and $g$', '$5 at ', bare('https://a.bc/d$e'), ' and ', math('g'));
    expectParagraph('$5 at <https://a.bc/d$e> and $g$', '$5 at ', bare('https://a.bc/d$e'), ' and ', math('g'));
    expectParagraph('[pay $5](b$c.html) and $g$', link('b$c.html', 'pay $5'), ' and ', math('g'));
    // A bracket of the formula's own is no end of a link.
    expectParagraph('[t $a[i](j)$ u](/v)', link('/v', ['t ', math('a[i](j)'), ' u']));
  });

  test('a heading, a list item and a quote hold it like a paragraph', () => {
    expect(parseMarkdown('## Area $\\pi r^2$\n\n- $a_1$ first\n- [x] \\(b\\)\n\n> $c$')).toEqual([
      heading(2, 'Area ', math('\\pi r^2')),
      bullets([item(paragraph(math('a_1'), ' first')), task(true, paragraph(math('b')))]),
      quote(paragraph(math('c'))),
    ]);
    // A heading is one line: two dollars in it are math in that line, not a block.
    expect(parseMarkdown('# $$a$$')).toEqual([heading(1, math('a'))]);
  });

  test('in a table cell, the pipes and the backslashes of math are its own', () => {
    expect(parseMarkdown('| a | b |\n|---|---|\n| $|x|$ | \\(a \\| b\\) |\n| $$c|d$$ | *$e|f$* |')).toEqual([
      table([null, null], ['a', 'b'], [math('|x|'), math('a \\| b')], [math('c|d'), em(math('e|f'))]),
    ]);
    // Code in a cell still wins over math there, and still keeps its pipe.
    const [mixed] = parseMarkdown('| a | b |\n|---|---|\n| `$c|d$` | $e `f|g$` $h$ |');
    expect(mixed.type === 'table' && mixed.rows).toEqual([[toInlines([code('$c|d$')]), toInlines(['$e ', code('f|g$'), ' ', math('h')])]]);
    // Dollars that hold no math leave the cells as they are.
    expect(parseMarkdown('| $5 | $10 |\n|---|---|\n| a$ | \\$b$ |')).toEqual([table([null, null], ['$5', '$10'], ['a$', '$b$'])]);
    // Math in the head counts as one cell there too.
    expect(parseMarkdown('$a|b$ | c\n---|---')).toEqual([table([null, null], [math('a|b'), 'c'])]);
  });

  test('inlineText gives the LaTeX of math', () => {
    const [block] = parseMarkdown('a $x_1$ ![b \\(y\\)](c.png)');
    expect(block.type === 'paragraph' && inlineText(block.children)).toBe('a x_1 b y');
  });
});

describe('hostile math', () => {
  const SIZE = 200_000;
  const fill = (unit: string, size = SIZE): string => unit.repeat(Math.ceil(size / unit.length));
  const HOSTILE: [string, string][] = [
    ['dollars', fill('$')],
    ['dollars with spaces', fill('$ ')],
    ['dollars that open and never close', fill('$a ')],
    ['dollars that close and never opened', fill('a$ ')],
    ['pairs of dollars', fill('$$ ')],
    ['pairs of dollars that open and never close', `$$a ${fill('$b ')}`],
    ['dollars after backslashes', `$a ${fill('\\$ ')}`],
    ['parentheses that open and never close', fill('\\(')],
    ['parentheses that open before code', fill('\\(a `b` ')],
    ['parentheses that open, then close', fill('\\(a ', SIZE / 2) + fill('\\) ', SIZE / 2)],
    ['parentheses that open before brackets that close', `[a\\(${fill('](b ')}`],
    ['dollars before code', fill('$a `b` ')],
    ['dollars before addresses', fill('$a http://b ')],
    ['dollars before angle brackets', fill('$a <b:')],
    ['dollars in links', fill('[a $b](c$d) ')],
    ['dollars before brackets that close, with a definition around', `[x]: /u\n\n[a${fill('$b] ')}`],
    ['lines of two dollars', fill('$$\n')],
    ['lines of two dollars with blank lines between', fill('$$\n\n')],
    ['lines that open math and never close it', fill('$$ a\n')],
    ['lines that open math in brackets and never close it', fill('\\[ a\n')],
    ['lines of an opening bracket', fill('\\[\n')],
    ['one mark and nothing that closes it', `$$\n${fill('a\n')}`],
    ['marks of every kind that are never closed', fill('$$\n$$ a\n\\[\n\\[ a\n> $$\n- \\[\n')],
    ['quoted lines that open math', fill('> $$ a\n')],
    ['quoted lines that open math, each followed by one outside the quote', fill('> $$ a\nb\n')],
    ['items that open math', fill('- $$ a\n')],
    ['lists of one item each, with math that opens outside them', fill('- a\n$$ b\n* a\n$$ b\n')],
    ['items that go deeper and deeper and open math', Array.from({ length: 6000 }, (_, row) => `${' '.repeat(row % 60)}- $$ a`).join('\n')],
    ['math that is closed, again and again', fill('$$\na\n$$\n')],
    ['backslashes before a mark', `$$ a\n${fill('\\')}$$`],
    ['table rows of dollars', `|a|b|\n|-|-|\n${fill('|$a|b$\n')}`],
    ['a table row of dollars and pipes', `${fill('$a|')}\n${fill('-|')}`],
  ];

  test.each(HOSTILE)('%s: 200 kB parse in well under a second, and math after them is still found', (_name, source) => {
    expect(source.length).toBeGreaterThanOrEqual(SIZE * 0.99);
    // Not part of what comes before it, whatever that left open: a blank line above it, and no line that could close a mark.
    const text = `${source}\n\n~~~math\nx\n~~~\n\n$y$`;
    const start = performance.now();
    const blocks = parseMarkdown(text);
    const parsed = performance.now();
    const looks = looksLikeMarkdown(text);
    const end = performance.now();
    expect(parsed - start).toBeLessThan(1000);
    expect(end - parsed).toBeLessThan(1000);
    expect(looks).toBe(true);
    expect(blocks.slice(-2)).toEqual([math('x'), paragraph(math('y'))]);
    expect(() => JSON.stringify(blocks)).not.toThrow();
  });
});

describe('math and looksLikeMarkdown', () => {
  const MARKDOWN: [string, string][] = [
    ['the note it was asked for', COPIED_NOTE],
    ['display math among text', 'The area:\n\n$$\n\\pi r^2\n$$\n\nwhere r is the radius.'],
    ['display math on one line', 'So\n$$ a^2 + b^2 = c^2 $$\nholds.'],
    ['display math in brackets', 'We get\n\\[\nx = 1\n\\]\nand so on.'],
    ['two formulas and nothing else', '$$ a $$\n\n$$ b $$'],
    ['display math in a list item', '- $$ a $$'],
    ['a fence named math', '```math\na\n```'],
    ['math in parentheses among text', 'Let \\(x\\) be the root and \\(y\\) its square.'],
    ['math in parentheses in a single item', '- with \\(x > 0\\)'],
    ['math in parentheses over two lines', 'Let \\(x +\ny\\) be.'],
  ];

  const PLAIN: [string, string][] = [
    ['math between dollars', 'Let $x$ be the root and $y$ its square.'],
    ['two dollars inside a line', 'Let $$x$$ be the root.'],
    ['prices', 'It costs $5, or $10 for two.'],
    ['display math that is never closed', 'The area:\n\n$$\n\\pi r^2\n\nwhere r is the radius.'],
    ['blank display math', 'nothing\n\n$$\n$$'],
    ['an opening parenthesis after a backslash, and no closing one', 'a \\(b and $c$'],
    ['parentheses after backslashes with nothing between them', 'a \\(\\) b'],
    ['parentheses in code', 'run `\\(x\\)` first'],
    ['brackets after backslashes inside a line', 'see \\[1\\] and \\[2\\] below'],
  ];

  test.each(MARKDOWN)('%s is Markdown', (_name, text) => {
    expect(looksLikeMarkdown(text)).toBe(true);
  });

  test.each(PLAIN)('%s is plain text, though the same text with display math is not', (_name, text) => {
    expect(looksLikeMarkdown(text)).toBe(false);
    expect(looksLikeMarkdown(`${text}\n\n$$ x $$`)).toBe(true);
  });
});

// --------------------------------------------------------------------- limits

describe('nesting limit', () => {
  /** How deep quotes and lists go in `blocks`. */
  function blockDepth(blocks: Block[]): number {
    const depths = blocks.map((block) => {
      if (block.type === 'quote') return 1 + blockDepth(block.children);
      if (block.type === 'list') return 1 + Math.max(0, ...block.items.map((entry) => blockDepth(entry.children)));
      return 0;
    });
    return Math.max(0, ...depths);
  }

  /** The innermost blocks of a tree in which every quote and list item holds one block. */
  function innermost(blocks: Block[]): Block[] {
    const [block] = blocks;
    if (block?.type === 'quote') return innermost(block.children);
    if (block?.type === 'list') return innermost(block.items[0].children);
    return blocks;
  }

  function inlineDepth(list: Inline[]): number {
    return Math.max(0, ...list.map((inline) => ('children' in inline ? 1 + inlineDepth(inline.children) : 0)));
  }

  /** The inlines of the paragraph that `source` is. */
  function inlinesOf(source: string): Inline[] {
    const [block] = parseMarkdown(source);
    return block?.type === 'paragraph' ? block.children : [];
  }

  test('quotes nest that deep; further markers are text of the innermost one', () => {
    const blocks = parseMarkdown(`${'>'.repeat(MAX_NESTING + 4)} deep\n${'> '.repeat(MAX_NESTING + 4)}more`);
    expect(blockDepth(blocks)).toBe(MAX_NESTING);
    expect(innermost(blocks)).toEqual([paragraph('>>>> deep', SOFT, '> > > > more')]);
  });

  test('lists nest that deep too, alone or mixed with quotes', () => {
    const lists = parseMarkdown(`${'- '.repeat(MAX_NESTING + 3)}deep`);
    expect(blockDepth(lists)).toBe(MAX_NESTING);
    expect(innermost(lists)).toEqual([paragraph('- - - deep')]);

    const mixed = parseMarkdown(`${'> 1. '.repeat(MAX_NESTING / 2 + 1)}deep`);
    expect(blockDepth(mixed)).toBe(MAX_NESTING);
    expect(innermost(mixed)).toEqual([paragraph('> 1. deep')]);
  });

  test('up to the limit nothing is lost, and siblings at the limit are still items', () => {
    const deepest = '  '.repeat(MAX_NESTING - 1);
    const levels = Array.from({ length: MAX_NESTING }, (_, level) => `${'  '.repeat(level)}- level ${level}`);
    const blocks = parseMarkdown([...levels, `${deepest}- sibling`, `${deepest}  - too deep`].join('\n'));
    expect(blockDepth(blocks)).toBe(MAX_NESTING);
    let list = blocks[0];
    for (let level = 0; level < MAX_NESTING - 1; level++) {
      if (list.type !== 'list') throw new Error(`level ${level} is not a list`);
      expect(list.items[0].children[0]).toEqual(paragraph(`level ${level}`));
      list = list.items[0].children[1];
    }
    expect(list).toEqual(
      bullets([item(`level ${MAX_NESTING - 1}`), item(paragraph('sibling', SOFT, '- too deep'))]),
    );
  });

  test('emphasis nests that deep; deeper marks are put back as text', () => {
    const fits = inlinesOf(`${'*a '.repeat(MAX_NESTING)}x${' a*'.repeat(MAX_NESTING)}`);
    expect(inlineDepth(fits)).toBe(MAX_NESTING);
    expect(inlineText(fits)).toBe(`${'a '.repeat(MAX_NESTING)}x${' a'.repeat(MAX_NESTING)}`);

    const over = inlinesOf(`${'*a '.repeat(MAX_NESTING + 2)}x${' a*'.repeat(MAX_NESTING + 2)}`);
    expect(inlineDepth(over)).toBe(MAX_NESTING);
    expect(inlineText(over)).toBe(`${'a '.repeat(MAX_NESTING)}*a *a x a* a*${' a'.repeat(MAX_NESTING)}`);
  });
});

describe('hostile input', () => {
  const SIZE = 200_000;
  const fill = (unit: string, size = SIZE): string => unit.repeat(Math.ceil(size / unit.length));
  const deeperAndDeeper = Array.from({ length: 6000 }, (_, row) => `${' '.repeat(row % 60)}- a`).join('\n');
  const everyLength = Array.from({ length: 630 }, (_, length) => '`'.repeat(length + 1)).join(' ');
  /** A long first line that starts like a definition, then delimiter rows that never fit the line above them. */
  const almostDefinition = (start: string, end = ''): string =>
    `${start}${fill('c', SIZE / 2)}${end}\n${fill('|-|\n|-|-|\n', SIZE / 2)}`;
  const HOSTILE: [string, string][] = [
    ['stars', fill('*')],
    ['stars after text', `a${fill('*')}`],
    ['opening brackets', fill('[')],
    ['quote markers on one line', fill('> ')],
    ['bullets on one line', fill('- ')],
    ['quote markers without spaces', fill('>')],
    ['empty quoted lines', fill('>\n')],
    ['empty items', fill('-\n')],
    ['nested markers on every line', fill('> - > - a\n')],
    ['items that go deeper and deeper', deeperAndDeeper],
    ['lines that go on a quoted paragraph', `> a\n${fill('b\n')}`],
    ['emphasis that opens and never closes', fill('*a ')],
    ['emphasis that closes and never opened', fill('a* ')],
    ['emphasis that opens, then closes', fill('*a ', SIZE / 2) + fill('a* ', SIZE / 2)],
    ['runs that can do both', fill('*a**b***c')],
    ['strong, emphasis and deleted mixed up', fill('**a _b ~~c* d__ ')],
    ['brackets that open, then close', fill('[', SIZE / 2) + fill(']', SIZE / 2)],
    ['image brackets', fill('![')],
    ['links cut off after the parenthesis', fill('[a](')],
    ['links cut off inside the address', fill('[a](<b')],
    ['links cut off inside the title', fill('[a](b "')],
    ['links with endless parentheses', fill('[a]((')],
    ['links inside links', fill('[a ', SIZE / 2) + fill('](b) ', SIZE / 2)],
    ['images inside images', fill('![a ', SIZE / 2) + fill('](b) ', SIZE / 2)],
    ['references with a definition', `[a]: /x\n\n${fill('[a][b] [a] ')}`],
    ['brackets with a definition around', `[a]: /x\n\n${fill('[', SIZE / 2)}${fill(']', SIZE / 2)}`],
    ['a label that never ends', `[${fill('a')}]: /x`],
    ['definitions', fill('[a]: /x "t"\n')],
    ['backticks', fill('`')],
    ['backtick runs of every length', everyLength],
    ['code spans', fill('`a')],
    ['ampersands', fill('&')],
    ['angle brackets', fill('<')],
    ['unclosed autolinks', fill('<a:')],
    ['backslashes', fill('\\')],
    ['address prefixes', fill('http://')],
    ['addresses cut off by a bracket', fill('http://a]')],
    ['an address of parentheses', `http://a/${fill(')')}`],
    ['an address of dots', `www.a${fill('.')}`],
    ['spaces', fill(' ')],
    ['spaces inside a line', `a${fill(' ')}b`],
    ['spaces inside a heading', `# a${fill(' ')}b`],
    ['tabs', fill('\t')],
    ['blank lines', fill('\n')],
    ['pipes', fill('|')],
    ['a table as wide as it gets', `${fill('a|')}\n${fill('-|')}\n${fill('`|')}`],
    ['a table as long as it gets', `|a|b|\n|-|-|\n${fill('|1|`2\n')}`],
    ['delimiter rows that match no head', `a\n${fill('-|-|-\n-|-\n')}`],
    ['a wide table of short rows', `${'|'.repeat(33_001)}\n${'-|'.repeat(33_000)}\n${fill('x\n', SIZE / 2)}`],
    ['many wide tables of short rows', fill(`${'|'.repeat(225)}\n${'-|'.repeat(224)}\n${'x\n'.repeat(450)}`)],
    ['a title that never ends, above rows that match no head', almostDefinition('[a]: b "c|')],
    ['an address that never ends, above rows that match no head', almostDefinition('[a]: <c|')],
    ['a definition with text after it, above rows that match no head', almostDefinition('[a]: c|', ' x')],
    ['the same in a note with a quote', `> q\n\n${almostDefinition('[a]: b "c|')}`],
    ['a title that never ends, above underlines', `[a]: b "${fill('c', SIZE / 2)}\n${fill('===\n', SIZE / 2)}`],
    ['definitions with a title on the next line', fill('[a]: /x\n"t"\n')],
    ['definitions with a title that is never closed', fill('[a]: /x\n"t\n\n')],
    ['fences', fill('```\n')],
    ['fences of tildes with a word', fill('~~~a\n')],
    ['hashes', fill('#')],
    ['CJK emphasis', fill('中文**粗体**「引用」*强调')],
    ['every mark there is', fill('*_~`[]()<>&\\!#-+|:"\'\n')],
    ['NUL characters and halves of surrogate pairs', fill('\0\uD83D*\uDE00_')],
  ];

  test.each(HOSTILE)('%s: 200 kB parse in well under a second, without an error', (_name, source) => {
    expect(source.length).toBeGreaterThanOrEqual(SIZE * 0.99);
    const start = performance.now();
    const blocks = parseMarkdown(source);
    const parsed = performance.now();
    const looks = looksLikeMarkdown(source);
    const end = performance.now();
    expect(Array.isArray(blocks)).toBe(true);
    expect(typeof looks).toBe('boolean');
    expect(parsed - start).toBeLessThan(1000);
    expect(end - parsed).toBeLessThan(1000);
    // Shallow enough to be walked by recursion, as a renderer will.
    expect(() => JSON.stringify(blocks)).not.toThrow();
  });

  test('what 200 kB of one mark come to', () => {
    expect(parseMarkdown(fill('*'))).toEqual([RULE]);
    expect(parseMarkdown(fill('- '))).toEqual([RULE]);
    expectPlain(fill('['));
    expectPlain(`a${fill('*')}`);
  });

  test('odd characters pass through', () => {
    expectPlain('a\0b \uD83D c\u2028d');
    expectParagraph('\u{1F600}*\u{1F600}*\u{1F600}', '\u{1F600}', em('\u{1F600}'), '\u{1F600}');
  });
});

// ------------------------------------------------------------------ detection

describe('looksLikeMarkdown', () => {
  const MARKDOWN: [string, string][] = [
    ['a closed fence', '```js\nconst a = 1;\n```'],
    ['a fence of tildes', 'before\n~~~\ncode\n~~~'],
    ['an unclosed fence with code after it', 'Run this:\n```\nnpm install'],
    ['an unclosed fence of tildes after a blank line', 'Run this:\n\n~~~\nnpm install'],
    ['a fence inside a list item', '- run this:\n\n  ```sh\n  npm install\n  ```'],
    ['an unclosed fence inside a list item', '- run this:\n  ```\n  npm install'],
    ['a fence on the line of a marker', '1. ```js\n   let a;\n   ```'],
    ['a fence inside a quote', '> ```\n> code\n> ```'],
    ['a heading', '# Title'],
    ['a heading further down', 'Intro\n\n## Section\ntext'],
    ['an indented heading with CJK text', '  ### 第三章'],
    ['a table', '| a | b |\n| --- | --- |\n| 1 | 2 |'],
    ['a table without outer pipes', 'name | size\n:--- | ---:'],
    ['a table inside a list item', '- yes | no\n  --|--'],
    ['two bullets', '- one\n- two'],
    ['two numbered items', '1. one\n2. two'],
    ['two items with a blank line between them', '* one\n\n* two'],
    ['an item and a nested one', '- one\n  - nested'],
    ['an item and one nested further in', '1. one\n      - nested'],
    ['two items with a wrapped line between them', '- one\n  still one\n- two'],
    ['two items with a wrapped line that is indented too little', '10. one\n  still one\n11. two'],
    ['two items with a quote in the first', '- one\n  > quoted\n- two'],
    ['two items with a quote in the first that goes on without its marker', '- > quoted\n  still quoted\n- two'],
    ['two lists of one item each', '- one\n* two'],
    ['numbered items that do not start at 1', '3. Deploy\n4. Verify'],
    ['numbered items after a blank line', 'Remaining steps:\n\n3. Deploy\n4. Verify'],
    ['items after a sentence', 'Shopping:\n+ milk\n+ eggs'],
    ['a task', '- [ ] buy milk'],
    ['a numbered task that is done', '1. [x] done'],
    ['a numbered task after a blank line', 'note\n\n2. [x] done'],
    ['a quote and bold text', '> quoted\n\n**bold** answer'],
    ['a quote and a single item', '> quoted\n\n- item'],
    ['a quote under the text of a single item', '- item\n  > quoted'],
    ['a quote that goes on under the line of a list marker', '- > quoted\n  > still quoted'],
    ['a quote and a rule', '> quoted\n\n---'],
    ['a quote and a link', '> see [the docs](https://example.com)'],
    ['a quote and inline code', '> use `npm test`'],
    ['a heading inside a quote', '> # Title'],
    ['Windows line endings', '# Title\r\n\r\ntext\r\n'],
  ];

  const PLAIN: [string, string][] = [
    ['nothing', ''],
    ['blank lines', '\n  \n'],
    ['a sentence', 'Just a sentence.'],
    ['several lines of prose', 'Two lines\nof prose\n\nand a third.'],
    ['prose with stars and underscores', 'a * b * c, snake_case_name and __init__ and *really*'],
    ['prose with an address', 'Visit https://example.com/path?x=1 or www.example.com for more'],
    ['a single bullet', '- item'],
    ['a single numbered line', '1. only one'],
    ['two items with a sentence between them', '- one\nnot an item\n- two'],
    ['markers with nothing after them', '-\n-\n1.\n2.'],
    ['an item that holds another on its own line', '- - one'],
    ['numbered lines that go on a paragraph', 'Remaining steps:\n3. Deploy\n4. Verify'],
    ['numbered lines with ) that go on a paragraph', 'Agenda\n2) budget\n3) hiring'],
    ['a box on a numbered line that goes on a paragraph', 'note\n2. [x] done'],
    ['a box that starts no item', '[x] done\n[ ] open'],
    ['a hashtag', '#hashtag and #another'],
    ['a # inside a line', 'C# is a language\nIssue #12 is fixed'],
    ['a # with nothing after it', '#\n# \n## ##'],
    ['a quoted line alone', '> just a quoted line'],
    ['a reply quoting mail', '> On Monday, Bob wrote:\n> Hello\n\nThanks, see you then.'],
    ['a quote and an address', '> quoted\n\nhttps://example.com'],
    ['a fence with nothing after it', '```'],
    ['a fence followed by blank lines only', '```js\n\n  \n'],
    ['a row of tildes used as an underline', 'Title\n~~~~~\nbody text\n- one\n- two'],
    ['dashes that are not markers', '5 - 3 = 2\n10 - 4 = 6\n-not a list\n-also not'],
    ['a rule', '- - -'],
    ['a row without a delimiter row', 'a | b\nc | d'],
    ['a delimiter row without a head', '--- | ---'],
    ['a table whose rows do not match', '| a | b |\n| --- |'],
    ['a delimiter row indented so far that it goes on the paragraph', 'yes | no\n    --- | ---'],
    ['a delimiter row that goes on the paragraph of an item', '- yes | no\n--|--'],
    ['a fence indented so far that it goes on the paragraph', 'text\n    ```\n    more'],
    ['a fence indented so far into an item that it is code', '- run:\n\n      ```sh\n      npm install\n      ```'],
    ['an unclosed fence in an item, with the code outside it', '- ```\ncode'],
    ['a heading on the line of a list marker', '- # of items: 3'],
    ['a quote on the line of a list marker', '- > 100 users'],
    ['a quote on the line of a list marker that goes on without its own', '- > 100 users\n  and more\nevery day'],
    ['an underlined title', 'Title\n=====\nbody'],
    ['a heading that is indented code', '    # Title\n\t# Title'],
    ['items and a table that are indented code', '    - one\n    - two\n\n    a | b\n    --|--'],
    ['inline code alone', 'run `npm test` first'],
    ['not a string', undefined as unknown as string],
  ];

  test.each(MARKDOWN)('%s is Markdown', (_name, text) => {
    expect(looksLikeMarkdown(text)).toBe(true);
  });

  test.each(PLAIN)('%s is plain text', (_name, text) => {
    expect(looksLikeMarkdown(text)).toBe(false);
  });

  /** How many there are in `blocks` of each thing that plain text cannot show: items, tasks, and blocks by type. */
  function census(blocks: Block[], counts = new Map<string, number>()): Map<string, number> {
    const count = (kind: string): void => {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    };
    for (const block of blocks) {
      if (block.type !== 'paragraph') count(block.type);
      if (block.type === 'quote') census(block.children, counts);
      if (block.type !== 'list') continue;
      for (const entry of block.items) {
        count(entry.checked === null ? 'item' : 'task');
        census(entry.children, counts);
      }
    }
    return counts;
  }

  /** Whether the parser finds in `text` any of what can make it Markdown at all. */
  function parsesToMarkdown(text: string): boolean {
    const counts = census(parseMarkdown(text));
    const items = (counts.get('item') ?? 0) + (counts.get('task') ?? 0);
    return ['code', 'heading', 'table', 'task', 'quote'].some((kind) => counts.has(kind)) || items >= 2;
  }

  test('whatever counts as Markdown is something the parser finds there', () => {
    for (const [, text] of MARKDOWN) expect(parsesToMarkdown(text)).toBe(true);
  });

  test('lines that only look like Markdown never count, whatever they are put together with', () => {
    const LINES = [
      'text',
      '',
      '3. Deploy',
      '4. Verify',
      '2) budget',
      '1. one',
      '- item',
      '  - nested',
      '-',
      '- [ ] open',
      '2. [x] done',
      'yes | no',
      '- yes | no',
      '--|--',
      '    --- | ---',
      '```',
      '    ```',
      '~~~',
      '# Title',
      '    # Title',
      '- # Title',
      '> quoted',
      '    more',
      '===',
      '---',
      '**bold**',
    ];
    const texts = LINES.flatMap((first) =>
      LINES.flatMap((second) => LINES.map((third) => `${first}\n${second}\n${third}`)),
    );
    const wrong = texts.filter((text) => looksLikeMarkdown(text) && !parsesToMarkdown(text));
    expect(wrong).toEqual([]);
    // And the other way round, for what is Markdown wherever the parser finds it.
    const missed = texts.filter((text) => {
      const counts = census(parseMarkdown(text));
      return (counts.has('table') || counts.has('task')) && !looksLikeMarkdown(text);
    });
    expect(missed).toEqual([]);
  });
});
